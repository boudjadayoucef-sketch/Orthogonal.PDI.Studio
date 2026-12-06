/**
 * ============================================================================
 * ORTHOGONAL PD&I STUDIO — SA-03 (WORKFLOW 4.3)
 * Service serveur autoritatif de gestion commerciale (100 % Supabase) :
 * - Payments (public.payments + lecture assainie public.payment_webhook_events)
 * - Subscriptions (public.subscriptions + garde-fous paiement/licence + idempotence)
 * - License Keys (public.license_keys + génération CSPRNG + hash audit + révocation)
 * - Commercial Visits (public.commercial_visits + agrégations réelles sans fiction)
 * ============================================================================
 */

import crypto from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  isAllowedLicenseKeyStatusTransition,
  isAllowedSubscriptionStatusTransition,
  isValidSa03SubscriptionPlan,
  isVerifiedActiveSuperAdminSubject,
  SA03_CURRENCIES,
  SA03_LICENSE_KEY_STATUSES,
  SA03_PAYMENT_ASSOCIATION_STATUSES,
  SA03_PAYMENT_PROVIDERS,
  SA03_PAYMENT_STATUSES,
  SA03_SUBSCRIPTION_PLANS,
  SA03_SUBSCRIPTION_STATUSES,
  type Sa03Currency,
  type Sa03LicenseKeyStatus,
  type Sa03PaymentAssociationStatus,
  type Sa03PaymentProvider,
  type Sa03PaymentStatus,
  type Sa03SubscriptionPlan,
  type Sa03SubscriptionStatus,
} from "../pdi/superadmin/supabaseSuperAdminFoundation.js";
import { sanitizeSupabaseAdminError } from "./supabaseAdmin.js";
import {
  recordSupabaseAdminAuditEvent,
  sanitizeAdminAuditMetadata,
  SupabaseAdminAuditError,
} from "./supabaseAdminAudit.js";
import type { SupabaseVerifiedSession } from "./supabaseAuth.js";
import { sanitizeObservabilityText } from "./supabaseSuperAdminSa02Service.js";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const IDEMPOTENCY_KEY_REGEX = /^[A-Za-z0-9_.:-]{8,128}$/;
const LICENSE_TYPE_REGEX = /^[A-Za-z0-9_-]{1,64}$/;

const PLAN_RANK: Readonly<Record<Sa03SubscriptionPlan, number>> = {
  basic: 1,
  pro: 2,
  team: 3,
  enterprise: 4,
};

export const PLAN_MAX_USERS_LIMITS: Readonly<Record<Sa03SubscriptionPlan, number>> = {
  basic: 1,
  pro: 5,
  team: 50,
  enterprise: 1000,
};

export type Sa03ErrorCode =
  | "admin/invalid-query"
  | "admin/forbidden-client-actor-override"
  | "admin/unverified-actor-session"
  | "admin/mutation-verification-failed"
  | "admin/audit-write-failed"
  | "admin/rollback-failed"
  | "commercial/invalid-payment-id"
  | "commercial/payment-not-found"
  | "commercial/invalid-subscription-id"
  | "commercial/subscription-not-found"
  | "commercial/invalid-subscription-action"
  | "commercial/invalid-subscription-transition"
  | "commercial/concurrent-mutation-conflict"
  | "commercial/confirmed-payment-required"
  | "commercial/subscription-period-still-valid"
  | "commercial/subscription-revoked-terminal"
  | "commercial/idempotency-key-required"
  | "commercial/idempotency-key-payload-mismatch"
  | "commercial/atomic-idempotency-migration-required"
  | "commercial/invalid-plan"
  | "commercial/plan-unchanged"
  | "commercial/invalid-license-id"
  | "commercial/license-not-found"
  | "commercial/invalid-license-payload"
  | "commercial/license-terminal-state"
  | "commercial/license-already-activated"
  | "commercial/license-expired"
  | "commercial/license-duplicate-code"
  | "server/supabase-database-unavailable";

export class SupabaseAdminSa03Error extends Error {
  public readonly code: Sa03ErrorCode;
  public readonly statusCode: 400 | 403 | 404 | 409 | 503;

  constructor(
    code: Sa03ErrorCode,
    statusCode: 400 | 403 | 404 | 409 | 503,
    message: string
  ) {
    super(message);
    this.name = "SupabaseAdminSa03Error";
    this.code = code;
    this.statusCode = statusCode;
  }
}

export interface Sa03PaymentSummary {
  readonly id: string;
  readonly orderId: string;
  readonly userId: string;
  readonly subscriptionId: string | null;
  readonly userEmail: string;
  readonly userName: string | null;
  readonly company: string | null;
  readonly country: string | null;
  readonly countryCode: string | null;
  readonly city: string | null;
  readonly plan: string;
  readonly billingCycle: string;
  readonly amount: number;
  readonly currency: Sa03Currency | string;
  readonly provider: Sa03PaymentProvider | string;
  readonly status: Sa03PaymentStatus | string;
  readonly associationStatus: Sa03PaymentAssociationStatus | string;
  readonly providerTransactionId: string | null;
  readonly lastEventId: string | null;
  readonly lastEventType: string | null;
  readonly associatedAt: string | null;
  readonly providerMetadata: Record<string, unknown> | null;
  readonly createdAt: string | null;
  readonly updatedAt: string | null;
}

export interface Sa03WebhookEventSummary {
  readonly documentId: string;
  readonly provider: string;
  readonly eventId: string;
  readonly eventType: string;
  readonly status: "processing" | "completed" | "failed" | string;
  readonly attemptCount: number;
  readonly leaseExpiresAt: string | null;
  readonly completedAt: string | null;
  readonly lastErrorCode: string | null;
  readonly createdAt: string | null;
  readonly updatedAt: string | null;
}

export interface Sa03PaymentsAggregations {
  readonly totalPayments: number;
  readonly completedCount: number;
  readonly pendingCount: number;
  readonly failedCount: number;
  readonly refundedCount: number;
  readonly isSampled: boolean;
  readonly totalsByCurrency: ReadonlyArray<{
    readonly currency: string;
    readonly completedAmount: number;
    readonly pendingAmount: number;
    readonly count: number;
  }>;
}

export interface Sa03PaymentsCapabilities {
  readonly refundSupported: false;
  readonly manualConfirmSupported: false;
  readonly slickPayWebhookActive: false;
}

export interface Sa03PaymentsListQuery {
  readonly search?: string;
  readonly status?: string;
  readonly provider?: string;
  readonly currency?: string;
  readonly associationStatus?: string;
  readonly from?: string;
  readonly to?: string;
  readonly sortDir?: string;
  readonly page?: number;
  readonly pageSize?: number;
}

export interface Sa03PaymentsListPayload {
  readonly hasData: boolean;
  readonly items: readonly Sa03PaymentSummary[];
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
  readonly totalPages: number;
  readonly aggregations: Sa03PaymentsAggregations | null;
  readonly capabilities: Sa03PaymentsCapabilities;
}

export interface Sa03PaymentDetailPayload {
  readonly payment: Sa03PaymentSummary;
  readonly profile: {
    readonly id: string;
    readonly email: string;
    readonly name: string;
    readonly role: string;
    readonly status: string;
    readonly accountType: string;
    readonly subscriptionPlan: string;
  } | null;
  readonly subscription: {
    readonly id: string;
    readonly plan: string;
    readonly billingCycle: string;
    readonly status: string;
    readonly provider: string | null;
    readonly currentPeriodStart: string | null;
    readonly currentPeriodEnd: string | null;
    readonly canceledAt: string | null;
  } | null;
  readonly webhookEvents: readonly Sa03WebhookEventSummary[];
  readonly capabilities: Sa03PaymentsCapabilities;
}

export interface Sa03SubscriptionSummary {
  readonly id: string;
  readonly userId: string;
  readonly userEmail: string | null;
  readonly userName: string | null;
  readonly userRole: string | null;
  readonly userStatus: string | null;
  readonly plan: Sa03SubscriptionPlan | string;
  readonly billingCycle: string;
  readonly status: Sa03SubscriptionStatus | string;
  readonly provider: string | null;
  readonly providerSubscriptionId: string | null;
  readonly licenseKeyId: string | null;
  readonly currentPeriodStart: string | null;
  readonly currentPeriodEnd: string | null;
  readonly canceledAt: string | null;
  readonly createdAt: string | null;
  readonly updatedAt: string | null;
  readonly isPeriodExpired: boolean;
  readonly hasConfirmedPayment: boolean;
  readonly hasActiveLicense: boolean;
  readonly allowedNextStatuses: readonly Sa03SubscriptionStatus[];
}

export interface Sa03SubscriptionsListQuery {
  readonly search?: string;
  readonly status?: string;
  readonly plan?: string;
  readonly billingCycle?: string;
  readonly provider?: string;
  readonly sortDir?: string;
  readonly page?: number;
  readonly pageSize?: number;
}

export interface Sa03SubscriptionsListPayload {
  readonly hasData: boolean;
  readonly items: readonly Sa03SubscriptionSummary[];
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
  readonly totalPages: number;
}

export interface Sa03SubscriptionDetailPayload {
  readonly subscription: Sa03SubscriptionSummary;
  readonly payments: readonly Sa03PaymentSummary[];
  readonly licenseKey: Sa03LicenseKeySummary | null;
}

export type Sa03SubscriptionAction =
  | "suspend"
  | "reactivate"
  | "cancel"
  | "expire"
  | "renew"
  | "change_plan";

export interface Sa03SubscriptionMutationResult {
  readonly subscription: Sa03SubscriptionSummary;
  readonly auditRecorded: true;
  readonly idempotentReplay: boolean;
}

export interface Sa03LicenseKeySummary {
  readonly id: string;
  readonly codeMasked: string;
  readonly type: string;
  readonly plan: Sa03SubscriptionPlan | string;
  readonly status: Sa03LicenseKeyStatus | string;
  readonly assignedToEmail: string | null;
  readonly assignedUserId: string | null;
  readonly activatedByEmail: string | null;
  readonly activatedByUserId: string | null;
  readonly activatedAt: string | null;
  readonly expiresAt: string;
  readonly maxUsers: number;
  readonly isExpiredAtNow: boolean;
  readonly activationObservedCount: number;
  readonly createdAt: string | null;
  readonly updatedAt: string | null;
}

export interface Sa03LicenseKeysListQuery {
  readonly search?: string;
  readonly status?: string;
  readonly plan?: string;
  readonly sortDir?: string;
  readonly page?: number;
  readonly pageSize?: number;
}

export interface Sa03LicenseKeysListPayload {
  readonly hasData: boolean;
  readonly items: readonly Sa03LicenseKeySummary[];
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
  readonly totalPages: number;
}

export type Sa03LicenseKeyAction = "assign" | "revoke" | "expire";

export interface Sa03CommercialVisitEntry {
  readonly id: string;
  readonly visitorUserId: string | null;
  readonly visitorEmail: string | null;
  readonly visitorName: string | null;
  readonly visitorRole: string | null;
  readonly visitorAccountType: string | null;
  readonly country: string | null;
  readonly countryCode: string | null;
  readonly city: string | null;
  readonly source: string | null;
  readonly pagePath: string | null;
  readonly userAgent: string | null;
  readonly createdAt: string;
}

export interface Sa03CommercialVisitsAggregations {
  readonly totalVisits: number;
  readonly linkedProfileVisitsCount: number;
  readonly distinctCountries: number;
  readonly distinctSources: number;
  readonly isSampled: boolean;
  readonly topSources: ReadonlyArray<{ readonly source: string; readonly count: number }>;
  readonly topCountries: ReadonlyArray<{ readonly country: string; readonly count: number }>;
  readonly topPaths: ReadonlyArray<{ readonly pagePath: string; readonly count: number }>;
}

export interface Sa03CommercialVisitsQuery {
  readonly search?: string;
  readonly countryCode?: string;
  readonly source?: string;
  readonly from?: string;
  readonly to?: string;
  readonly sortDir?: string;
  readonly page?: number;
  readonly pageSize?: number;
}

export interface Sa03CommercialVisitsPayload {
  readonly hasData: boolean;
  readonly items: readonly Sa03CommercialVisitEntry[];
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
  readonly totalPages: number;
  readonly aggregations: Sa03CommercialVisitsAggregations | null;
}

export interface SupabaseSuperAdminSa03Service {
  listPayments(query?: Sa03PaymentsListQuery): Promise<Sa03PaymentsListPayload>;
  getPaymentDetail(paymentId: string): Promise<Sa03PaymentDetailPayload>;
  listSubscriptions(
    query?: Sa03SubscriptionsListQuery
  ): Promise<Sa03SubscriptionsListPayload>;
  getSubscriptionDetail(
    subscriptionId: string
  ): Promise<Sa03SubscriptionDetailPayload>;
  mutateSubscription(input: {
    actorSession: SupabaseVerifiedSession;
    subscriptionId: string;
    action: string;
    plan?: string | null;
    idempotencyKey?: string | null;
    reason?: string | null;
    forbiddenClientActorOverride?: string | null;
  }): Promise<Sa03SubscriptionMutationResult>;
  listLicenseKeys(
    query?: Sa03LicenseKeysListQuery
  ): Promise<Sa03LicenseKeysListPayload>;
  createLicenseKey(input: {
    actorSession: SupabaseVerifiedSession;
    plan: string;
    type: string;
    expiresAt: string;
    maxUsers?: number;
    assignedToEmail?: string | null;
    reason?: string | null;
    forbiddenClientActorOverride?: string | null;
  }): Promise<{
    readonly licenseKey: Sa03LicenseKeySummary;
    readonly issuedCode: string;
    readonly auditRecorded: true;
  }>;
  mutateLicenseKey(input: {
    actorSession: SupabaseVerifiedSession;
    licenseId: string;
    action: string;
    assignedToEmail?: string | null;
    reason?: string | null;
    forbiddenClientActorOverride?: string | null;
  }): Promise<{
    readonly licenseKey: Sa03LicenseKeySummary;
    readonly auditRecorded: true;
  }>;
  validateLicenseKey(input: {
    licenseCode: string;
    userEmail?: string | null;
  }): Promise<{
    readonly valid: boolean;
    readonly code: string;
    readonly licenseKey: Sa03LicenseKeySummary | null;
  }>;
  listCommercialVisits(
    query?: Sa03CommercialVisitsQuery
  ): Promise<Sa03CommercialVisitsPayload>;
}

const PAYMENTS_CAPABILITIES: Sa03PaymentsCapabilities = {
  refundSupported: false,
  manualConfirmSupported: false,
  slickPayWebhookActive: false,
} as const;

function normalizePagination(
  pageRaw: unknown,
  pageSizeRaw: unknown,
  maxPageSize = 100
): { page: number; pageSize: number; from: number; to: number } {
  const page =
    typeof pageRaw === "number" && Number.isInteger(pageRaw) && pageRaw >= 1
      ? pageRaw
      : typeof pageRaw === "string" && /^\d+$/.test(pageRaw.trim())
        ? Math.max(1, Number.parseInt(pageRaw.trim(), 10))
        : 1;

  const parsedSize =
    typeof pageSizeRaw === "number" && Number.isInteger(pageSizeRaw)
      ? pageSizeRaw
      : typeof pageSizeRaw === "string" && /^\d+$/.test(pageSizeRaw.trim())
        ? Number.parseInt(pageSizeRaw.trim(), 10)
        : 20;

  if (parsedSize < 1 || parsedSize > maxPageSize || page > 10_000) {
    throw new SupabaseAdminSa03Error(
      "admin/invalid-query",
      400,
      `Pagination invalide : page doit être entre 1 et 10000 et pageSize entre 1 et ${maxPageSize}.`
    );
  }

  const from = (page - 1) * parsedSize;
  const to = from + parsedSize - 1;
  return { page, pageSize: parsedSize, from, to };
}

function escapePostgrestIlike(value: string): string {
  return value.replace(/[\\%_,()]/g, " ").trim().slice(0, 120);
}

function normalizeIsoDateBoundary(
  raw: unknown,
  boundName: "from" | "to"
): string | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "string") {
    throw new SupabaseAdminSa03Error(
      "admin/invalid-query",
      400,
      `Paramètre de date '${boundName}' invalide.`
    );
  }
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) {
    throw new SupabaseAdminSa03Error(
      "admin/invalid-query",
      400,
      `Format de date '${boundName}' invalide (ISO 8601 attendu).`
    );
  }
  return parsed.toISOString();
}

function normalizeReason(reasonRaw: unknown): string | null {
  if (reasonRaw === undefined || reasonRaw === null) return null;
  if (typeof reasonRaw !== "string") {
    throw new SupabaseAdminSa03Error(
      "admin/invalid-query",
      400,
      "Le motif administratif doit être une chaîne de caractères."
    );
  }
  const cleaned = sanitizeObservabilityText(reasonRaw, 300);
  return cleaned;
}

function assertAuthorizedSuperAdminActor(
  actorSession: SupabaseVerifiedSession,
  forbiddenClientActorOverride?: string | null
): void {
  if (
    typeof forbiddenClientActorOverride === "string" &&
    forbiddenClientActorOverride.trim().length > 0
  ) {
    throw new SupabaseAdminSa03Error(
      "admin/forbidden-client-actor-override",
      403,
      "Forbidden: Client-supplied actor override is strictly prohibited."
    );
  }

  if (
    !actorSession ||
    !isVerifiedActiveSuperAdminSubject({
      userId: actorSession.userId,
      email: actorSession.email,
      role: actorSession.role,
      status: actorSession.status,
      emailConfirmed: actorSession.emailConfirmed,
      emailConfirmedAt: actorSession.emailConfirmedAt,
      isSuperAdmin: actorSession.isSuperAdmin,
    })
  ) {
    throw new SupabaseAdminSa03Error(
      "admin/unverified-actor-session",
      403,
      "Forbidden: A server-verified active Super Admin session is required."
    );
  }
}

function throwDatabaseError(rawError: unknown, fallbackMessage: string): never {
  const safeMsg = sanitizeSupabaseAdminError(rawError);
  throw new SupabaseAdminSa03Error(
    "server/supabase-database-unavailable",
    503,
    `${fallbackMessage} (${safeMsg})`
  );
}

function sanitizeProviderMetadata(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return null;
  }
  const sanitized = sanitizeAdminAuditMetadata(raw as Record<string, unknown>);
  return Object.keys(sanitized).length > 0 ? sanitized : null;
}

function mapPaymentRow(row: Record<string, unknown>): Sa03PaymentSummary {
  return {
    id: String(row.id ?? ""),
    orderId: String(row.order_id ?? ""),
    userId: String(row.user_id ?? ""),
    subscriptionId:
      typeof row.subscription_id === "string" && row.subscription_id
        ? row.subscription_id
        : null,
    userEmail: String(row.user_email ?? ""),
    userName:
      typeof row.user_name === "string" && row.user_name.trim()
        ? row.user_name.trim()
        : null,
    company:
      typeof row.company === "string" && row.company.trim()
        ? row.company.trim()
        : null,
    country:
      typeof row.country === "string" && row.country.trim()
        ? row.country.trim()
        : null,
    countryCode:
      typeof row.country_code === "string" && row.country_code.trim()
        ? row.country_code.trim()
        : null,
    city:
      typeof row.city === "string" && row.city.trim()
        ? row.city.trim()
        : null,
    plan: String(row.plan ?? ""),
    billingCycle: String(row.billing_cycle ?? ""),
    amount: Number(row.amount ?? 0),
    currency: String(row.currency ?? ""),
    provider: String(row.provider ?? ""),
    status: String(row.status ?? ""),
    associationStatus: String(row.association_status ?? "unassociated"),
    providerTransactionId:
      typeof row.provider_transaction_id === "string" &&
      row.provider_transaction_id.trim()
        ? row.provider_transaction_id.trim()
        : null,
    lastEventId:
      typeof row.last_event_id === "string" && row.last_event_id.trim()
        ? row.last_event_id.trim()
        : null,
    lastEventType:
      typeof row.last_event_type === "string" && row.last_event_type.trim()
        ? row.last_event_type.trim()
        : null,
    associatedAt:
      typeof row.associated_at === "string" ? row.associated_at : null,
    providerMetadata: sanitizeProviderMetadata(row.provider_metadata),
    createdAt: typeof row.created_at === "string" ? row.created_at : null,
    updatedAt: typeof row.updated_at === "string" ? row.updated_at : null,
  };
}

function mapWebhookEventRow(row: Record<string, unknown>): Sa03WebhookEventSummary {
  return {
    documentId: String(row.document_id ?? ""),
    provider: String(row.provider ?? ""),
    eventId: String(row.event_id ?? ""),
    eventType: String(row.event_type ?? ""),
    status: String(row.status ?? "processing"),
    attemptCount: Number(row.attempt_count ?? 0),
    leaseExpiresAt:
      typeof row.lease_expires_at === "string" ? row.lease_expires_at : null,
    completedAt:
      typeof row.completed_at === "string" ? row.completed_at : null,
    lastErrorCode:
      typeof row.last_error_code === "string" && row.last_error_code.trim()
        ? row.last_error_code.trim()
        : null,
    createdAt: typeof row.created_at === "string" ? row.created_at : null,
    updatedAt: typeof row.updated_at === "string" ? row.updated_at : null,
  };
}

/**
 * Projection administrative sûre : strictement limitée aux métadonnées UI Super Admin.
 * Interdiction absolue d'y inclure `code` ou `code_hash`.
 */
export const LICENSE_KEYS_ADMIN_SAFE_PROJECTION =
  "id, code_masked, type, plan, status, assigned_to_email, assigned_user_id, activated_by_email, activated_by_user_id, activated_at, expires_at, max_users, created_at, updated_at";

/**
 * Projection interne serveur pour la validation canonique sur `code_hash` uniquement.
 * Ne sélectionne pas `code` et ne doit jamais être exposée au navigateur.
 */
export const LICENSE_KEYS_VALIDATION_INTERNAL_PROJECTION =
  "id, code_hash, code_masked, type, plan, status, assigned_to_email, assigned_user_id, activated_by_email, activated_by_user_id, activated_at, expires_at, max_users, created_at, updated_at";

/**
 * Projection interne serveur dédiée au repli legacy (clés pré-migration sans `code_hash`).
 */
export const LICENSE_KEYS_LEGACY_VALIDATION_PROJECTION =
  "id, code, code_masked, type, plan, status, assigned_to_email, assigned_user_id, activated_by_email, activated_by_user_id, activated_at, expires_at, max_users, created_at, updated_at";

/**
 * Projection minimale de vérification post-écriture à la création :
 * contrôle uniquement la persistance canonique (`code`, `code_hash`, `code_masked`) et les invariants créés.
 */
export const LICENSE_KEYS_CREATE_VERIFY_PROJECTION =
  "id, code, code_hash, code_masked, status, plan, expires_at, max_users";

/**
 * Projection minimale de vérification post-mutation administrative (`assign`, `revoke`, `expire`) :
 * aucun accès à `code` ni `code_hash`.
 */
export const LICENSE_KEYS_MUTATION_VERIFY_PROJECTION =
  "id, code_masked, status, assigned_to_email, assigned_user_id, expires_at, updated_at";

/**
 * Projection minimale de vérification après rollback d'une mutation de licence.
 */
export const LICENSE_KEYS_ROLLBACK_VERIFY_PROJECTION =
  "id, status, assigned_to_email, assigned_user_id, expires_at";

export function normalizeLicenseCodeForHash(rawCode: string): string {
  return rawCode.trim().toUpperCase();
}

export function isRawLicenseHashInput(rawCode: string): boolean {
  const trimmed = rawCode.trim();
  return /^sha256:/i.test(trimmed) || /^[0-9a-f]{64}$/i.test(trimmed);
}

export function isCanonicalLicenseCodeHash(value: unknown): boolean {
  return typeof value === "string" && /^[0-9a-f]{64}$/.test(value.trim());
}

export function hashLicenseCodeSha256(rawCode: string): string {
  return crypto
    .createHash("sha256")
    .update(normalizeLicenseCodeForHash(rawCode), "utf8")
    .digest("hex");
}

export function toHashedLicenseStorageCode(rawCode: string): string {
  return `SHA256:${hashLicenseCodeSha256(rawCode).toUpperCase()}`;
}

export function isHashedLicenseStorageCode(storedCode: string): boolean {
  return /^sha256:[0-9a-f]{64}$/i.test(storedCode.trim());
}

export function computeSubscriptionIdempotencyRequestHash(params: {
  actorUserId: string;
  scope: string;
  resourceId: string;
  action: string;
  plan?: string | null;
  reason?: string | null;
}): string {
  const canonical = [
    params.actorUserId.trim().toLowerCase(),
    params.scope.trim(),
    params.resourceId.trim().toLowerCase(),
    params.action.trim(),
    (params.plan ?? "").trim().toLowerCase(),
    (params.reason ?? "").trim(),
  ].join("\x1f");
  return crypto.createHash("sha256").update(canonical, "utf8").digest("hex");
}

export function maskLicenseCodeForDisplay(rawCode: string): string {
  const normalized = rawCode.trim().toUpperCase();
  if (isHashedLicenseStorageCode(normalized) || /^[0-9A-F]{64}$/.test(normalized)) {
    return "PDI-****-****-****-****";
  }
  if (normalized.length <= 8) {
    return `${normalized.slice(0, 2)}****${normalized.slice(-2)}`;
  }
  const parts = normalized.split("-");
  if (parts.length >= 4) {
    return `${parts[0]}-${parts[1]}-****-****-${parts[parts.length - 1]}`;
  }
  return `${normalized.slice(0, 4)}-****-${normalized.slice(-4)}`;
}

export function maskStoredLicenseCodeForDisplay(
  storedCode: string,
  plan?: string,
  rowId?: string
): string {
  const normalized = storedCode.trim();
  if (
    !normalized ||
    isHashedLicenseStorageCode(normalized) ||
    /^[0-9a-f]{64}$/i.test(normalized)
  ) {
    const planTag =
      typeof plan === "string" && plan.trim()
        ? plan.trim().slice(0, 4).toUpperCase()
        : "LIC";
    const idTag =
      typeof rowId === "string"
        ? rowId.replace(/[^0-9A-Za-z]/g, "").slice(-4).toUpperCase() || "HASH"
        : "HASH";
    return `PDI-${planTag}-****-****-${idTag}`;
  }
  return maskLicenseCodeForDisplay(normalized);
}

export function deriveLicenseMaskedCode(
  rawOrStoredCode: string,
  plan?: string,
  rowId?: string
): string {
  return maskStoredLicenseCodeForDisplay(rawOrStoredCode, plan, rowId);
}

export function generateCryptographicLicenseCode(plan: Sa03SubscriptionPlan): string {
  const planTag = plan.slice(0, 4).toUpperCase();
  const hex = crypto.randomBytes(16).toString("hex").toUpperCase();
  return `PDI-${planTag}-${hex.slice(0, 4)}-${hex.slice(4, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 24)}-${hex.slice(24, 28)}-${hex.slice(28, 32)}`;
}

function mapLicenseKeyRow(
  row: Record<string, unknown>,
  nowMs = Date.now(),
  overrideCodeMasked?: string
): Sa03LicenseKeySummary {
  const rawCode = String(row.code ?? "");
  const expiresAt = String(row.expires_at ?? "");
  const expiresMs = Date.parse(expiresAt);
  const status = String(row.status ?? "generated");
  const isExpiredAtNow =
    status === "expired" || (!Number.isNaN(expiresMs) && expiresMs <= nowMs);
  const activatedAt =
    typeof row.activated_at === "string" ? row.activated_at : null;
  const codeMasked =
    overrideCodeMasked ||
    (typeof row.code_masked === "string" && row.code_masked.trim().length > 0
      ? row.code_masked.trim()
      : maskStoredLicenseCodeForDisplay(
          rawCode,
          String(row.plan ?? ""),
          String(row.id ?? "")
        ));

  return {
    id: String(row.id ?? ""),
    codeMasked,
    type: String(row.type ?? ""),
    plan: String(row.plan ?? ""),
    status,
    assignedToEmail:
      typeof row.assigned_to_email === "string" && row.assigned_to_email.trim()
        ? row.assigned_to_email.trim()
        : null,
    assignedUserId:
      typeof row.assigned_user_id === "string" && row.assigned_user_id
        ? row.assigned_user_id
        : null,
    activatedByEmail:
      typeof row.activated_by_email === "string" && row.activated_by_email.trim()
        ? row.activated_by_email.trim()
        : null,
    activatedByUserId:
      typeof row.activated_by_user_id === "string" && row.activated_by_user_id
        ? row.activated_by_user_id
        : null,
    activatedAt,
    expiresAt,
    maxUsers: Number(row.max_users ?? 1),
    isExpiredAtNow,
    activationObservedCount: activatedAt ? 1 : 0,
    createdAt: typeof row.created_at === "string" ? row.created_at : null,
    updatedAt: typeof row.updated_at === "string" ? row.updated_at : null,
  };
}

export function computeNextRenewalPeriodEnd(
  baseIso: string,
  billingCycle: string
): string {
  const baseDate = new Date(baseIso);
  const next = new Date(
    Number.isNaN(baseDate.getTime()) ? Date.now() : baseDate.getTime()
  );
  if (billingCycle === "yearly") {
    next.setUTCFullYear(next.getUTCFullYear() + 1);
  } else if (billingCycle === "trial") {
    next.setUTCDate(next.getUTCDate() + 7);
  } else {
    next.setUTCDate(next.getUTCDate() + 30);
  }
  return next.toISOString();
}

export function createSupabaseSuperAdminSa03Service(
  adminClient: SupabaseClient
): SupabaseSuperAdminSa03Service {
  const resourceLocks = new Map<string, Promise<void>>();

  const withResourceLock = async <T>(
    lockKey: string,
    fn: () => Promise<T>
  ): Promise<T> => {
    const prev = resourceLocks.get(lockKey) ?? Promise.resolve();
    let release!: () => void;
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    const chained = prev.catch(() => undefined).then(() => next);
    resourceLocks.set(lockKey, chained);
    await prev.catch(() => undefined);
    try {
      return await fn();
    } finally {
      release();
      if (resourceLocks.get(lockKey) === chained) {
        resourceLocks.delete(lockKey);
      }
    }
  };

  const emitReconciliationAlertBestEffort = async (params: {
    actorSession: SupabaseVerifiedSession;
    targetUserId: string;
    resourceType: "subscriptions" | "license_keys";
    resourceId: string;
    operation: string;
    reasonMessage: string;
  }): Promise<void> => {
    try {
      await recordSupabaseAdminAuditEvent(adminClient, {
        actorSession: params.actorSession,
        targetUserId: params.targetUserId,
        eventType: "commercial_reconciliation_required",
        resourceType: params.resourceType,
        resourceId: params.resourceId,
        severity: "critical",
        metadata: {
          operation: params.operation,
          reason: sanitizeObservabilityText(params.reasonMessage, 240),
        },
      });
    } catch {
      // L'audit étant potentiellement en panne, l'appelant lève explicitement `admin/rollback-failed`.
    }
  };

  const isMissingSqlRpcError = (err: unknown): boolean => {
    if (!err || typeof err !== "object") return false;
    const rec = err as Record<string, unknown>;
    const code = String(rec.code ?? "");
    const msg = String(rec.message ?? "");
    return (
      code === "42883" ||
      code === "PGRST202" ||
      /does not exist|Could not find the function|Unknown RPC/i.test(msg)
    );
  };
  const fetchProfilesMap = async (
    userIds: readonly string[]
  ): Promise<Map<string, Record<string, unknown>>> => {
    const uniqueIds = Array.from(new Set(userIds.filter((id) => Boolean(id))));
    const map = new Map<string, Record<string, unknown>>();
    if (uniqueIds.length === 0) return map;

    const { data, error } = await adminClient
      .from("profiles")
      .select("id, email, name, display_name, role, status, account_type, subscription_plan")
      .in("id", uniqueIds);

    if (error) {
      throwDatabaseError(error, "Impossible de lire public.profiles pour l'enrichissement commercial");
    }

    for (const row of (data ?? []) as Array<Record<string, unknown>>) {
      if (typeof row.id === "string") {
        map.set(row.id, row);
      }
    }
    return map;
  };

  const resolveSubscriptionEntitlement = async (
    subRow: Record<string, unknown>,
    requiredPlan?: string
  ): Promise<{
    hasConfirmedPayment: boolean;
    confirmedPaymentId: string | null;
    hasActiveLicense: boolean;
    activeLicenseId: string | null;
  }> => {
    const subId = String(subRow.id ?? "");
    const userId = String(subRow.user_id ?? "");
    const licenseKeyId =
      typeof subRow.license_key_id === "string" && subRow.license_key_id
        ? subRow.license_key_id
        : null;

    let confirmedPaymentId: string | null = null;
    const { data: userPayments, error: payErr } = await adminClient
      .from("payments")
      .select("id, subscription_id, user_id, plan, status")
      .eq("user_id", userId)
      .eq("status", "completed")
      .order("created_at", { ascending: false })
      .limit(50);

    if (payErr) {
      throwDatabaseError(payErr, "Impossible de vérifier les paiements confirmés");
    }

    for (const p of (userPayments ?? []) as Array<Record<string, unknown>>) {
      const pSubId = typeof p.subscription_id === "string" ? p.subscription_id : null;
      const matchesSub = pSubId === subId || pSubId === null;
      const matchesPlan =
        !requiredPlan || String(p.plan ?? "") === String(requiredPlan);
      if (matchesSub && matchesPlan) {
        confirmedPaymentId = String(p.id);
        break;
      }
    }

    let activeLicenseId: string | null = null;
    if (licenseKeyId) {
      const { data: licRow, error: licErr } = await adminClient
        .from("license_keys")
        .select("id, status, plan, expires_at")
        .eq("id", licenseKeyId)
        .maybeSingle();

      if (licErr) {
        throwDatabaseError(licErr, "Impossible de vérifier la clé de licence liée");
      }

      if (licRow) {
        const expMs = Date.parse(String(licRow.expires_at ?? ""));
        const validExpiry = !Number.isNaN(expMs) && expMs > Date.now();
        const matchesPlan =
          !requiredPlan || String(licRow.plan ?? "") === String(requiredPlan);
        if (licRow.status === "active" && validExpiry && matchesPlan) {
          activeLicenseId = String(licRow.id);
        }
      }
    }

    return {
      hasConfirmedPayment: confirmedPaymentId !== null,
      confirmedPaymentId,
      hasActiveLicense: activeLicenseId !== null,
      activeLicenseId,
    };
  };

  const buildSubscriptionSummary = async (
    subRow: Record<string, unknown>,
    profilesMap?: Map<string, Record<string, unknown>>
  ): Promise<Sa03SubscriptionSummary> => {
    const userId = String(subRow.user_id ?? "");
    const resolvedMap = profilesMap ?? (await fetchProfilesMap([userId]));
    const profile = resolvedMap.get(userId);
    const entitlement = await resolveSubscriptionEntitlement(subRow);
    const currentStatus = String(subRow.status ?? "pending_activation");
    const periodEnd =
      typeof subRow.current_period_end === "string"
        ? subRow.current_period_end
        : null;
    const periodEndMs = periodEnd ? Date.parse(periodEnd) : NaN;
    const isPeriodExpired =
      String(subRow.billing_cycle ?? "") !== "lifetime" &&
      !Number.isNaN(periodEndMs) &&
      periodEndMs <= Date.now();

    const allowedNextStatuses = (
      SA03_SUBSCRIPTION_STATUSES.filter((next) =>
        isAllowedSubscriptionStatusTransition(currentStatus, next)
      ) as Sa03SubscriptionStatus[]
    );

    return {
      id: String(subRow.id ?? ""),
      userId,
      userEmail: typeof profile?.email === "string" ? profile.email : null,
      userName:
        typeof profile?.display_name === "string" && profile.display_name.trim()
          ? profile.display_name.trim()
          : typeof profile?.name === "string"
            ? profile.name
            : null,
      userRole: typeof profile?.role === "string" ? profile.role : null,
      userStatus: typeof profile?.status === "string" ? profile.status : null,
      plan: String(subRow.plan ?? ""),
      billingCycle: String(subRow.billing_cycle ?? ""),
      status: currentStatus,
      provider:
        typeof subRow.provider === "string" && subRow.provider.trim()
          ? subRow.provider.trim()
          : null,
      providerSubscriptionId:
        typeof subRow.provider_subscription_id === "string" &&
        subRow.provider_subscription_id.trim()
          ? subRow.provider_subscription_id.trim()
          : null,
      licenseKeyId:
        typeof subRow.license_key_id === "string" && subRow.license_key_id
          ? subRow.license_key_id
          : null,
      currentPeriodStart:
        typeof subRow.current_period_start === "string"
          ? subRow.current_period_start
          : null,
      currentPeriodEnd: periodEnd,
      canceledAt:
        typeof subRow.canceled_at === "string" ? subRow.canceled_at : null,
      createdAt:
        typeof subRow.created_at === "string" ? subRow.created_at : null,
      updatedAt:
        typeof subRow.updated_at === "string" ? subRow.updated_at : null,
      isPeriodExpired,
      hasConfirmedPayment: entitlement.hasConfirmedPayment,
      hasActiveLicense: entitlement.hasActiveLicense,
      allowedNextStatuses,
    };
  };

  return {
    async listPayments(
      query: Sa03PaymentsListQuery = {}
    ): Promise<Sa03PaymentsListPayload> {
      const { page, pageSize, from: rangeFrom, to: rangeTo } = normalizePagination(
        query.page,
        query.pageSize,
        100
      );

      if (
        query.status &&
        query.status !== "all" &&
        !(SA03_PAYMENT_STATUSES as readonly string[]).includes(query.status)
      ) {
        throw new SupabaseAdminSa03Error(
          "admin/invalid-query",
          400,
          `Statut de paiement invalide : '${query.status}'.`
        );
      }

      if (
        query.provider &&
        query.provider !== "all" &&
        !(SA03_PAYMENT_PROVIDERS as readonly string[]).includes(query.provider)
      ) {
        throw new SupabaseAdminSa03Error(
          "admin/invalid-query",
          400,
          `Fournisseur de paiement invalide : '${query.provider}'.`
        );
      }

      if (
        query.currency &&
        query.currency !== "all" &&
        !(SA03_CURRENCIES as readonly string[]).includes(query.currency)
      ) {
        throw new SupabaseAdminSa03Error(
          "admin/invalid-query",
          400,
          `Devise invalide : '${query.currency}'.`
        );
      }

      if (
        query.associationStatus &&
        query.associationStatus !== "all" &&
        !(SA03_PAYMENT_ASSOCIATION_STATUSES as readonly string[]).includes(
          query.associationStatus
        )
      ) {
        throw new SupabaseAdminSa03Error(
          "admin/invalid-query",
          400,
          `Statut d'association invalide : '${query.associationStatus}'.`
        );
      }

      const fromIso = normalizeIsoDateBoundary(query.from, "from");
      const toIso = normalizeIsoDateBoundary(query.to, "to");
      const sortAsc = query.sortDir === "asc";
      const safeSearch =
        typeof query.search === "string"
          ? escapePostgrestIlike(query.search)
          : "";

      const applyFilters = (qb: any) => {
        let next = qb;
        if (query.status && query.status !== "all") {
          next = next.eq("status", query.status);
        }
        if (query.provider && query.provider !== "all") {
          next = next.eq("provider", query.provider);
        }
        if (query.currency && query.currency !== "all") {
          next = next.eq("currency", query.currency);
        }
        if (query.associationStatus && query.associationStatus !== "all") {
          next = next.eq("association_status", query.associationStatus);
        }
        if (fromIso) {
          next = next.gte("created_at", fromIso);
        }
        if (toIso) {
          next = next.lte("created_at", toIso);
        }
        if (safeSearch) {
          next = next.or(
            `order_id.ilike.%${safeSearch}%,user_email.ilike.%${safeSearch}%,user_name.ilike.%${safeSearch}%,company.ilike.%${safeSearch}%,provider_transaction_id.ilike.%${safeSearch}%`
          );
        }
        return next;
      };

      const PAYMENT_SELECT =
        "id, order_id, user_id, subscription_id, user_email, user_name, company, country, country_code, city, plan, billing_cycle, amount, currency, provider, status, association_status, provider_transaction_id, last_event_id, last_event_type, associated_at, provider_metadata, created_at, updated_at";

      const pagedQuery = applyFilters(
        adminClient.from("payments").select(PAYMENT_SELECT, { count: "exact" })
      )
        .order("created_at", { ascending: sortAsc })
        .range(rangeFrom, rangeTo);

      const { data: rows, count, error } = await pagedQuery;
      if (error) {
        throwDatabaseError(error, "Impossible de charger public.payments");
      }

      const items = ((rows ?? []) as Array<Record<string, unknown>>).map(
        mapPaymentRow
      );
      const total = typeof count === "number" ? count : items.length;
      const totalPages = Math.max(1, Math.ceil(total / pageSize));

      if (total === 0) {
        return {
          hasData: false,
          items: [],
          total: 0,
          page: 1,
          pageSize,
          totalPages: 1,
          aggregations: null,
          capabilities: PAYMENTS_CAPABILITIES,
        };
      }

      const aggSampleQuery = applyFilters(
        adminClient.from("payments").select("status, currency, amount")
      )
        .order("created_at", { ascending: false })
        .limit(1000);

      const { data: sampleRows, error: aggErr } = await aggSampleQuery;
      if (aggErr) {
        throwDatabaseError(
          aggErr,
          "Impossible d'agréger public.payments"
        );
      }

      const sample = (sampleRows ?? []) as Array<Record<string, unknown>>;
      let completedCount = 0;
      let pendingCount = 0;
      let failedCount = 0;
      let refundedCount = 0;

      const currencyBuckets = new Map<
        string,
        { completedAmount: number; pendingAmount: number; count: number }
      >();

      for (const r of sample) {
        const st = String(r.status ?? "");
        const cur = String(r.currency ?? "UNKNOWN");
        const amt = Number(r.amount ?? 0);
        if (st === "completed") completedCount += 1;
        else if (st === "pending") pendingCount += 1;
        else if (st === "failed") failedCount += 1;
        else if (st === "refunded") refundedCount += 1;

        const bucket = currencyBuckets.get(cur) ?? {
          completedAmount: 0,
          pendingAmount: 0,
          count: 0,
        };
        bucket.count += 1;
        if (st === "completed") {
          bucket.completedAmount = Number(
            (bucket.completedAmount + amt).toFixed(2)
          );
        } else if (st === "pending") {
          bucket.pendingAmount = Number((bucket.pendingAmount + amt).toFixed(2));
        }
        currencyBuckets.set(cur, bucket);
      }

      return {
        hasData: true,
        items,
        total,
        page,
        pageSize,
        totalPages,
        aggregations: {
          totalPayments: total,
          completedCount,
          pendingCount,
          failedCount,
          refundedCount,
          isSampled: total > sample.length,
          totalsByCurrency: Array.from(currencyBuckets.entries()).map(
            ([currency, stats]) => ({
              currency,
              completedAmount: stats.completedAmount,
              pendingAmount: stats.pendingAmount,
              count: stats.count,
            })
          ),
        },
        capabilities: PAYMENTS_CAPABILITIES,
      };
    },

    async getPaymentDetail(paymentId: string): Promise<Sa03PaymentDetailPayload> {
      const cleanedId = String(paymentId ?? "").trim();
      if (!UUID_REGEX.test(cleanedId)) {
        throw new SupabaseAdminSa03Error(
          "commercial/invalid-payment-id",
          400,
          "Identifiant de paiement UUID invalide."
        );
      }

      const { data: row, error } = await adminClient
        .from("payments")
        .select(
          "id, order_id, user_id, subscription_id, user_email, user_name, company, country, country_code, city, plan, billing_cycle, amount, currency, provider, status, association_status, provider_transaction_id, last_event_id, last_event_type, associated_at, provider_metadata, created_at, updated_at"
        )
        .eq("id", cleanedId)
        .maybeSingle();

      if (error) {
        throwDatabaseError(error, "Impossible de consulter le paiement");
      }
      if (!row) {
        throw new SupabaseAdminSa03Error(
          "commercial/payment-not-found",
          404,
          "Transaction de paiement introuvable."
        );
      }

      const payment = mapPaymentRow(row as Record<string, unknown>);
      const profilesMap = await fetchProfilesMap([payment.userId]);
      const pRow = profilesMap.get(payment.userId);

      let subscription: Sa03PaymentDetailPayload["subscription"] = null;
      if (payment.subscriptionId) {
        const { data: subRow, error: subErr } = await adminClient
          .from("subscriptions")
          .select(
            "id, plan, billing_cycle, status, provider, current_period_start, current_period_end, canceled_at"
          )
          .eq("id", payment.subscriptionId)
          .maybeSingle();
        if (subErr) {
          throwDatabaseError(subErr, "Impossible de charger l'abonnement lié");
        }
        if (subRow) {
          subscription = {
            id: String(subRow.id),
            plan: String(subRow.plan),
            billingCycle: String(subRow.billing_cycle),
            status: String(subRow.status),
            provider:
              typeof subRow.provider === "string" ? subRow.provider : null,
            currentPeriodStart:
              typeof subRow.current_period_start === "string"
                ? subRow.current_period_start
                : null,
            currentPeriodEnd:
              typeof subRow.current_period_end === "string"
                ? subRow.current_period_end
                : null,
            canceledAt:
              typeof subRow.canceled_at === "string" ? subRow.canceled_at : null,
          };
        }
      }

      // Lecture strictement sans lease_token sur public.payment_webhook_events
      let webhookEvents: Sa03WebhookEventSummary[] = [];
      if (payment.lastEventId) {
        const { data: evtRows, error: evtErr } = await adminClient
          .from("payment_webhook_events")
          .select(
            "document_id, provider, event_id, event_type, status, attempt_count, lease_expires_at, completed_at, last_error_code, created_at, updated_at"
          )
          .eq("provider", payment.provider)
          .eq("event_id", payment.lastEventId)
          .order("created_at", { ascending: false })
          .limit(20);
        if (evtErr) {
          throwDatabaseError(evtErr, "Impossible de charger les événements webhook");
        }
        webhookEvents = ((evtRows ?? []) as Array<Record<string, unknown>>).map(
          mapWebhookEventRow
        );
      }

      return {
        payment,
        profile: pRow
          ? {
              id: String(pRow.id),
              email: String(pRow.email ?? ""),
              name: String(pRow.display_name ?? pRow.name ?? pRow.email ?? ""),
              role: String(pRow.role ?? ""),
              status: String(pRow.status ?? ""),
              accountType: String(pRow.account_type ?? ""),
              subscriptionPlan: String(pRow.subscription_plan ?? ""),
            }
          : null,
        subscription,
        webhookEvents,
        capabilities: PAYMENTS_CAPABILITIES,
      };
    },

    async listSubscriptions(
      query: Sa03SubscriptionsListQuery = {}
    ): Promise<Sa03SubscriptionsListPayload> {
      const { page, pageSize, from: rangeFrom, to: rangeTo } = normalizePagination(
        query.page,
        query.pageSize,
        100
      );

      if (
        query.status &&
        query.status !== "all" &&
        !(SA03_SUBSCRIPTION_STATUSES as readonly string[]).includes(query.status)
      ) {
        throw new SupabaseAdminSa03Error(
          "admin/invalid-query",
          400,
          `Statut d'abonnement invalide : '${query.status}'.`
        );
      }

      if (
        query.plan &&
        query.plan !== "all" &&
        !(SA03_SUBSCRIPTION_PLANS as readonly string[]).includes(query.plan)
      ) {
        throw new SupabaseAdminSa03Error(
          "admin/invalid-query",
          400,
          `Plan d'abonnement invalide : '${query.plan}'.`
        );
      }

      const safeSearch =
        typeof query.search === "string"
          ? escapePostgrestIlike(query.search)
          : "";
      const sortAsc = query.sortDir === "asc";

      let matchingUserIds: string[] | null = null;
      if (safeSearch) {
        const { data: profileMatches, error: profErr } = await adminClient
          .from("profiles")
          .select("id")
          .or(
            `email.ilike.%${safeSearch}%,name.ilike.%${safeSearch}%,company.ilike.%${safeSearch}%`
          )
          .limit(200);
        if (profErr) {
          throwDatabaseError(profErr, "Impossible de rechercher les abonnés");
        }
        matchingUserIds = (profileMatches ?? []).map((r: any) => String(r.id));
        if (matchingUserIds.length === 0) {
          return {
            hasData: false,
            items: [],
            total: 0,
            page: 1,
            pageSize,
            totalPages: 1,
          };
        }
      }

      let qb: any = adminClient
        .from("subscriptions")
        .select(
          "id, user_id, plan, billing_cycle, status, provider, provider_subscription_id, license_key_id, current_period_start, current_period_end, canceled_at, created_at, updated_at",
          { count: "exact" }
        );

      if (query.status && query.status !== "all") {
        qb = qb.eq("status", query.status);
      }
      if (query.plan && query.plan !== "all") {
        qb = qb.eq("plan", query.plan);
      }
      if (query.billingCycle && query.billingCycle !== "all") {
        qb = qb.eq("billing_cycle", query.billingCycle);
      }
      if (query.provider && query.provider !== "all") {
        qb = qb.eq("provider", query.provider);
      }
      if (matchingUserIds) {
        qb = qb.in("user_id", matchingUserIds);
      }

      const { data: rows, count, error } = await qb
        .order("updated_at", { ascending: sortAsc })
        .range(rangeFrom, rangeTo);

      if (error) {
        throwDatabaseError(error, "Impossible de charger public.subscriptions");
      }

      const rawRows = (rows ?? []) as Array<Record<string, unknown>>;
      const total = typeof count === "number" ? count : rawRows.length;
      const totalPages = Math.max(1, Math.ceil(total / pageSize));

      if (rawRows.length === 0) {
        return {
          hasData: total > 0,
          items: [],
          total,
          page,
          pageSize,
          totalPages,
        };
      }

      const profilesMap = await fetchProfilesMap(
        rawRows.map((r) => String(r.user_id ?? ""))
      );
      const items = await Promise.all(
        rawRows.map((r) => buildSubscriptionSummary(r, profilesMap))
      );

      return {
        hasData: total > 0,
        items,
        total,
        page,
        pageSize,
        totalPages,
      };
    },

    async getSubscriptionDetail(
      subscriptionId: string
    ): Promise<Sa03SubscriptionDetailPayload> {
      const cleanedId = String(subscriptionId ?? "").trim();
      if (!UUID_REGEX.test(cleanedId)) {
        throw new SupabaseAdminSa03Error(
          "commercial/invalid-subscription-id",
          400,
          "Identifiant d'abonnement UUID invalide."
        );
      }

      const { data: subRow, error } = await adminClient
        .from("subscriptions")
        .select(
          "id, user_id, plan, billing_cycle, status, provider, provider_subscription_id, license_key_id, current_period_start, current_period_end, canceled_at, created_at, updated_at"
        )
        .eq("id", cleanedId)
        .maybeSingle();

      if (error) {
        throwDatabaseError(error, "Impossible de consulter l'abonnement");
      }
      if (!subRow) {
        throw new SupabaseAdminSa03Error(
          "commercial/subscription-not-found",
          404,
          "Abonnement introuvable."
        );
      }

      const subscription = await buildSubscriptionSummary(
        subRow as Record<string, unknown>
      );

      const { data: payRows, error: payErr } = await adminClient
        .from("payments")
        .select(
          "id, order_id, user_id, subscription_id, user_email, user_name, company, country, country_code, city, plan, billing_cycle, amount, currency, provider, status, association_status, provider_transaction_id, last_event_id, last_event_type, associated_at, provider_metadata, created_at, updated_at"
        )
        .eq("user_id", subscription.userId)
        .order("created_at", { ascending: false })
        .limit(20);

      if (payErr) {
        throwDatabaseError(payErr, "Impossible de charger les paiements liés");
      }

      const payments = ((payRows ?? []) as Array<Record<string, unknown>>).map(
        mapPaymentRow
      );

      let licenseKey: Sa03LicenseKeySummary | null = null;
      if (subscription.licenseKeyId) {
        const { data: licRow, error: licErr } = await adminClient
          .from("license_keys")
          .select(LICENSE_KEYS_ADMIN_SAFE_PROJECTION)
          .eq("id", subscription.licenseKeyId)
          .maybeSingle();
        if (licErr) {
          throwDatabaseError(licErr, "Impossible de charger la licence liée");
        }
        if (licRow) {
          licenseKey = mapLicenseKeyRow(licRow as Record<string, unknown>);
        }
      }

      return {
        subscription,
        payments,
        licenseKey,
      };
    },

    async mutateSubscription(input): Promise<Sa03SubscriptionMutationResult> {
      assertAuthorizedSuperAdminActor(
        input.actorSession,
        input.forbiddenClientActorOverride
      );

      const subId = String(input.subscriptionId ?? "").trim();
      if (!UUID_REGEX.test(subId)) {
        throw new SupabaseAdminSa03Error(
          "commercial/invalid-subscription-id",
          400,
          "Identifiant d'abonnement UUID invalide."
        );
      }

      const action = String(input.action ?? "").trim() as Sa03SubscriptionAction;
      if (
        !["suspend", "reactivate", "cancel", "expire", "renew", "change_plan"].includes(
          action
        )
      ) {
        throw new SupabaseAdminSa03Error(
          "commercial/invalid-subscription-action",
          400,
          `Action d'abonnement non supportée : '${action}'.`
        );
      }

      const safeReason = normalizeReason(input.reason);

      return withResourceLock(`subscription:${subId}`, async () => {
        const rawKey =
          typeof input.idempotencyKey === "string"
            ? input.idempotencyKey.trim()
            : input.idempotencyKey === undefined || input.idempotencyKey === null
              ? ""
              : String(input.idempotencyKey).trim();

        if (action === "renew" && !IDEMPOTENCY_KEY_REGEX.test(rawKey)) {
          throw new SupabaseAdminSa03Error(
            "commercial/idempotency-key-required",
            400,
            "Une clé d'idempotence valide (8 à 128 caractères alphanumériques) est obligatoire pour renouveler un abonnement."
          );
        }
        if (rawKey.length > 0 && !IDEMPOTENCY_KEY_REGEX.test(rawKey)) {
          throw new SupabaseAdminSa03Error(
            "commercial/idempotency-key-required",
            400,
            "Format de clé d'idempotence invalide (8 à 128 caractères autorisés : A-Z, a-z, 0-9, _, ., :, -)."
          );
        }
        const cleanedKey = rawKey;

        const nextPlanInput =
          action === "change_plan" ? String(input.plan ?? "").trim() : null;
        if (action === "change_plan" && !isValidSa03SubscriptionPlan(String(nextPlanInput ?? ""))) {
          throw new SupabaseAdminSa03Error(
            "commercial/invalid-plan",
            400,
            `Plan cible invalide : '${String(nextPlanInput ?? "")}'.`
          );
        }

        // Chemin SQL atomique transactionnel (obligatoire pour `renew` et toute mutation idempotente)
        const rpcFn = (adminClient as unknown as {
          rpc?: (
            name: string,
            args: Record<string, unknown>
          ) => Promise<{ data: any; error: unknown }>;
        }).rpc;

        let atomicRpcMissing = typeof rpcFn !== "function";

        if (typeof rpcFn === "function") {
          const { data: rpcData, error: rpcErr } = await rpcFn.call(
            adminClient,
            "sa03_mutate_subscription_atomic",
            {
              p_actor_user_id: input.actorSession.userId,
              p_subscription_id: subId,
              p_action: action,
              p_plan: nextPlanInput,
              p_idempotency_key: cleanedKey || null,
              p_reason: safeReason,
            }
          );

          if (!rpcErr && rpcData && typeof rpcData === "object") {
            if (rpcData.ok !== true) {
              throw new SupabaseAdminSa03Error(
                (rpcData.code as Sa03ErrorCode) ||
                  "commercial/invalid-subscription-transition",
                (rpcData.statusCode as 400 | 403 | 404 | 409 | 503) || 409,
                String(rpcData.error ?? "Mutation d'abonnement refusée par le moteur SQL.")
              );
            }
            const subscription = await buildSubscriptionSummary(
              rpcData.subscription as Record<string, unknown>
            );
            return {
              subscription,
              auditRecorded: true,
              idempotentReplay: Boolean(rpcData.idempotentReplay),
            };
          }

          if (rpcErr && !isMissingSqlRpcError(rpcErr)) {
            const safeMsg = sanitizeSupabaseAdminError(rpcErr);
            if (/audit/i.test(safeMsg)) {
              throw new SupabaseAdminSa03Error(
                "admin/audit-write-failed",
                503,
                `Transaction d'abonnement annulée par PostgreSQL : l'écriture dans public.audit_logs a échoué (${safeMsg}).`
              );
            }
            throwDatabaseError(
              rpcErr,
              "Échec de la RPC transactionnelle sa03_mutate_subscription_atomic"
            );
          }

          if (rpcErr && isMissingSqlRpcError(rpcErr)) {
            atomicRpcMissing = true;
          }
        }

        // Fail-closed strict : aucune idempotence simulée par scan de `audit_logs`
        if (atomicRpcMissing && (action === "renew" || cleanedKey.length > 0)) {
          throw new SupabaseAdminSa03Error(
            "commercial/atomic-idempotency-migration-required",
            503,
            "Idempotence atomique SQL indisponible : la RPC sa03_mutate_subscription_atomic (SA-03-FIX-01-R2) est requise pour cette mutation."
          );
        }

        const { data: existing, error: fetchErr } = await adminClient
          .from("subscriptions")
          .select(
            "id, user_id, plan, billing_cycle, status, provider, provider_subscription_id, license_key_id, current_period_start, current_period_end, canceled_at, created_at, updated_at"
          )
          .eq("id", subId)
          .maybeSingle();

        if (fetchErr) {
          throwDatabaseError(fetchErr, "Impossible de charger l'abonnement cible");
        }
        if (!existing) {
          throw new SupabaseAdminSa03Error(
            "commercial/subscription-not-found",
            404,
            "Abonnement introuvable."
          );
        }

        const prevRow = existing as Record<string, unknown>;
        const prevStatus = String(prevRow.status ?? "");
        const prevPlan = String(prevRow.plan ?? "");
        const prevCycle = String(prevRow.billing_cycle ?? "");
        const prevPeriodEnd = String(prevRow.current_period_end ?? "");
        const nowIso = new Date().toISOString();
        const nowMs = Date.parse(nowIso);

        if (prevStatus === "revoked") {
          throw new SupabaseAdminSa03Error(
            "commercial/subscription-revoked-terminal",
            409,
            "Un abonnement révoqué est dans un état terminal irréversible."
          );
        }

        let updatePatch: Record<string, unknown> = {};
        let eventType = "";
        let auditSeverity: "info" | "warning" | "critical" = "warning";
        const idempotencyKeyUsed: string | null = null;

        if (action === "suspend") {
          if (!isAllowedSubscriptionStatusTransition(prevStatus, "suspended")) {
            throw new SupabaseAdminSa03Error(
              "commercial/invalid-subscription-transition",
              409,
              `Transition interdite : impossible de suspendre un abonnement au statut '${prevStatus}'.`
            );
          }
          updatePatch = { status: "suspended", updated_at: nowIso };
          eventType = "commercial_subscription_suspended";
          auditSeverity = "warning";
        } else if (action === "cancel") {
          if (!isAllowedSubscriptionStatusTransition(prevStatus, "canceled")) {
            throw new SupabaseAdminSa03Error(
              "commercial/invalid-subscription-transition",
              409,
              `Transition interdite : impossible d'annuler un abonnement au statut '${prevStatus}'.`
            );
          }
          updatePatch = {
            status: "canceled",
            canceled_at: nowIso,
            updated_at: nowIso,
          };
          eventType = "commercial_subscription_canceled";
          auditSeverity = "warning";
        } else if (action === "expire") {
          if (!isAllowedSubscriptionStatusTransition(prevStatus, "expired")) {
            throw new SupabaseAdminSa03Error(
              "commercial/invalid-subscription-transition",
              409,
              `Transition interdite : impossible d'expirer un abonnement au statut '${prevStatus}'.`
            );
          }
          const endMs = Date.parse(prevPeriodEnd);
          if (prevCycle === "lifetime" || (!Number.isNaN(endMs) && endMs > nowMs)) {
            throw new SupabaseAdminSa03Error(
              "commercial/subscription-period-still-valid",
              409,
              "Impossible de marquer l'abonnement expiré avant l'échéance réelle (current_period_end)."
            );
          }
          updatePatch = { status: "expired", updated_at: nowIso };
          eventType = "commercial_subscription_expired";
          auditSeverity = "warning";
        } else if (action === "reactivate") {
          if (!isAllowedSubscriptionStatusTransition(prevStatus, "active")) {
            throw new SupabaseAdminSa03Error(
              "commercial/invalid-subscription-transition",
              409,
              `Transition interdite : impossible de réactiver directement un abonnement '${prevStatus}'.`
            );
          }
          const endMs = Date.parse(prevPeriodEnd);
          if (prevCycle !== "lifetime" && !Number.isNaN(endMs) && endMs <= nowMs) {
            throw new SupabaseAdminSa03Error(
              "commercial/invalid-subscription-transition",
              409,
              "La période de facturation est déjà échue : utilisez un renouvellement idempotent après paiement confirmé."
            );
          }
          const entitlement = await resolveSubscriptionEntitlement(prevRow, prevPlan);
          if (!entitlement.hasConfirmedPayment && !entitlement.hasActiveLicense) {
            throw new SupabaseAdminSa03Error(
              "commercial/confirmed-payment-required",
              409,
              "Activation refusée : aucun paiement serveur confirmé (completed) ou clé de licence active vérifiée n'est associé à cet abonnement."
            );
          }
          updatePatch = { status: "active", canceled_at: null, updated_at: nowIso };
          eventType = "commercial_subscription_reactivated";
          auditSeverity = "info";
        } else if (action === "renew") {
          throw new SupabaseAdminSa03Error(
            "commercial/atomic-idempotency-migration-required",
            503,
            "Idempotence atomique SQL indisponible pour le renouvellement d'abonnement."
          );
        } else if (action === "change_plan") {
          const nextPlan = String(nextPlanInput ?? "");
          if (!isValidSa03SubscriptionPlan(nextPlan)) {
            throw new SupabaseAdminSa03Error(
              "commercial/invalid-plan",
              400,
              `Plan cible invalide : '${nextPlan}'.`
            );
          }
          if (nextPlan === prevPlan) {
            throw new SupabaseAdminSa03Error(
              "commercial/plan-unchanged",
              400,
              `L'abonnement utilise déjà le plan '${nextPlan}'.`
            );
          }
          if (prevStatus === "expired") {
            throw new SupabaseAdminSa03Error(
              "commercial/invalid-subscription-transition",
              409,
              "Impossible de changer le plan d'un abonnement expiré."
            );
          }

          const prevRank =
            PLAN_RANK[prevPlan as Sa03SubscriptionPlan] ?? 0;
          const nextRank = PLAN_RANK[nextPlan];
          if (nextRank > prevRank) {
            const entitlement = await resolveSubscriptionEntitlement(
              prevRow,
              nextPlan
            );
            if (!entitlement.hasConfirmedPayment && !entitlement.hasActiveLicense) {
              throw new SupabaseAdminSa03Error(
                "commercial/confirmed-payment-required",
                409,
                `Montée en gamme vers '${nextPlan}' refusée sans paiement confirmé ou licence active pour ce plan.`
              );
            }
          }

          updatePatch = { plan: nextPlan, updated_at: nowIso };
          eventType = "commercial_subscription_plan_changed";
          auditSeverity = "warning";
        }

        // CAS optimiste sur les colonnes critiques pour bloquer toute course inter-processus
        let updQuery: any = adminClient
          .from("subscriptions")
          .update(updatePatch)
          .eq("id", subId)
          .eq("status", prevStatus)
          .eq("plan", prevPlan);

        if (
          typeof prevRow.current_period_end === "string" &&
          prevRow.current_period_end.length > 0
        ) {
          updQuery = updQuery.eq("current_period_end", prevRow.current_period_end);
        }
        if (typeof updQuery.select === "function") {
          updQuery = updQuery.select("id");
        }

        const { data: updRows, error: updErr } = await updQuery;
        if (updErr) {
          throwDatabaseError(updErr, "Échec de mise à jour de public.subscriptions");
        }
        if (Array.isArray(updRows) && updRows.length === 0) {
          throw new SupabaseAdminSa03Error(
            "commercial/concurrent-mutation-conflict",
            409,
            "Conflit de concurrence détecté : l'abonnement a été modifié simultanément par une autre opération."
          );
        }

        const rollbackAndVerifySubscription = async (
          triggerReason: string
        ): Promise<never> => {
          const { error: rbErr } = await adminClient
            .from("subscriptions")
            .update({
              status: prevRow.status,
              plan: prevRow.plan,
              current_period_start: prevRow.current_period_start ?? null,
              current_period_end: prevRow.current_period_end ?? null,
              canceled_at: prevRow.canceled_at ?? null,
              updated_at: prevRow.updated_at ?? nowIso,
            })
            .eq("id", subId);

          const { data: rbRow, error: rbReadErr } = await adminClient
            .from("subscriptions")
            .select(
              "id, status, plan, current_period_start, current_period_end, canceled_at"
            )
            .eq("id", subId)
            .maybeSingle();

          const restored =
            !rbErr &&
            !rbReadErr &&
            Boolean(rbRow) &&
            rbRow!.status === prevRow.status &&
            rbRow!.plan === prevRow.plan &&
            (rbRow!.current_period_start ?? null) ===
              (prevRow.current_period_start ?? null) &&
            (rbRow!.current_period_end ?? null) ===
              (prevRow.current_period_end ?? null) &&
            (rbRow!.canceled_at ?? null) === (prevRow.canceled_at ?? null);

          if (!restored) {
            await emitReconciliationAlertBestEffort({
              actorSession: input.actorSession,
              targetUserId: String(prevRow.user_id ?? input.actorSession.userId),
              resourceType: "subscriptions",
              resourceId: subId,
              operation: `subscription_${action}`,
              reasonMessage: `Rollback mismatch after ${triggerReason}`,
            });
            throw new SupabaseAdminSa03Error(
              "admin/rollback-failed",
              503,
              "Échec critique : la compensation après erreur d'audit n'a pas pu restaurer l'abonnement ; réconciliation manuelle requise."
            );
          }

          throw new SupabaseAdminSa03Error(
            "admin/audit-write-failed",
            503,
            "Opération annulée et restaurée : l'écriture obligatoire dans public.audit_logs a échoué."
          );
        };

        const { data: verifiedRow, error: verifyErr } = await adminClient
          .from("subscriptions")
          .select(
            "id, user_id, plan, billing_cycle, status, provider, provider_subscription_id, license_key_id, current_period_start, current_period_end, canceled_at, created_at, updated_at"
          )
          .eq("id", subId)
          .maybeSingle();

        if (verifyErr || !verifiedRow) {
          throw new SupabaseAdminSa03Error(
            "admin/mutation-verification-failed",
            503,
            "La vérification post-écriture de l'abonnement a échoué."
          );
        }

        if (
          (updatePatch.status !== undefined &&
            verifiedRow.status !== updatePatch.status) ||
          (updatePatch.plan !== undefined && verifiedRow.plan !== updatePatch.plan) ||
          (updatePatch.current_period_end !== undefined &&
            verifiedRow.current_period_end !== updatePatch.current_period_end)
        ) {
          throw new SupabaseAdminSa03Error(
            "admin/mutation-verification-failed",
            503,
            "Incohérence détectée lors de la vérification post-écriture de l'abonnement."
          );
        }

        try {
          await recordSupabaseAdminAuditEvent(adminClient, {
            actorSession: input.actorSession,
            targetUserId: String(verifiedRow.user_id),
            eventType,
            resourceType: "subscriptions",
            resourceId: subId,
            severity: auditSeverity,
            metadata: {
              action,
              previousStatus: prevStatus,
              newStatus: verifiedRow.status,
              previousPlan: prevPlan,
              newPlan: verifiedRow.plan,
              previousPeriodEnd: prevPeriodEnd,
              newPeriodEnd: verifiedRow.current_period_end,
              ...(idempotencyKeyUsed ? { idempotencyKey: idempotencyKeyUsed } : {}),
              ...(safeReason ? { reason: safeReason } : {}),
            },
          });
        } catch (auditErr) {
          return rollbackAndVerifySubscription(
            auditErr instanceof SupabaseAdminAuditError
              ? auditErr.code
              : "audit-write-failed"
          );
        }

        const subscription = await buildSubscriptionSummary(
          verifiedRow as Record<string, unknown>
        );
        return {
          subscription,
          auditRecorded: true,
          idempotentReplay: false,
        };
      });
    },

    async listLicenseKeys(
      query: Sa03LicenseKeysListQuery = {}
    ): Promise<Sa03LicenseKeysListPayload> {
      const { page, pageSize, from: rangeFrom, to: rangeTo } = normalizePagination(
        query.page,
        query.pageSize,
        100
      );

      if (
        query.status &&
        query.status !== "all" &&
        !(SA03_LICENSE_KEY_STATUSES as readonly string[]).includes(query.status)
      ) {
        throw new SupabaseAdminSa03Error(
          "admin/invalid-query",
          400,
          `Statut de clé de licence invalide : '${query.status}'.`
        );
      }

      if (
        query.plan &&
        query.plan !== "all" &&
        !(SA03_SUBSCRIPTION_PLANS as readonly string[]).includes(query.plan)
      ) {
        throw new SupabaseAdminSa03Error(
          "admin/invalid-query",
          400,
          `Plan de clé invalide : '${query.plan}'.`
        );
      }

      const sortAsc = query.sortDir === "asc";
      const rawSearch =
        typeof query.search === "string" ? query.search.trim().slice(0, 120) : "";
      const safeSearch = escapePostgrestIlike(rawSearch);

      let qb: any = adminClient
        .from("license_keys")
        .select(LICENSE_KEYS_ADMIN_SAFE_PROJECTION, { count: "exact" });

      if (query.status && query.status !== "all") {
        qb = qb.eq("status", query.status);
      }
      if (query.plan && query.plan !== "all") {
        qb = qb.eq("plan", query.plan);
      }
      if (safeSearch) {
        // Recherche exacte par hash si l'opérateur saisit un code complet (zéro ilike sur code/code_hash)
        const looksLikeFullCode =
          !/\s/.test(rawSearch) &&
          !rawSearch.includes("@") &&
          rawSearch.length >= 6 &&
          rawSearch.length <= 64 &&
          !isRawLicenseHashInput(rawSearch) &&
          !/^[0-9a-f]{32,}$/i.test(rawSearch);

        if (looksLikeFullCode) {
          const canonicalHash = hashLicenseCodeSha256(rawSearch);
          const hashedUpper = toHashedLicenseStorageCode(rawSearch);
          const hashedLower = `sha256:${canonicalHash}`;
          const legacyUpper = rawSearch.replace(/[^A-Za-z0-9_-]/g, "").toUpperCase();
          const codeFilters = [
            `code_hash.eq.${canonicalHash}`,
            `code.eq.${hashedUpper}`,
            `code.eq.${hashedLower}`,
            ...(legacyUpper.length >= 6 ? [`code.eq.${legacyUpper}`] : []),
          ];
          qb = qb.or(
            `assigned_to_email.ilike.%${safeSearch}%,activated_by_email.ilike.%${safeSearch}%,type.ilike.%${safeSearch}%,${codeFilters.join(",")}`
          );
        } else {
          qb = qb.or(
            `assigned_to_email.ilike.%${safeSearch}%,activated_by_email.ilike.%${safeSearch}%,type.ilike.%${safeSearch}%`
          );
        }
      }

      const { data: rows, count, error } = await qb
        .order("created_at", { ascending: sortAsc })
        .range(rangeFrom, rangeTo);

      if (error) {
        throwDatabaseError(error, "Impossible de charger public.license_keys");
      }

      const nowMs = Date.now();
      const items = ((rows ?? []) as Array<Record<string, unknown>>).map((r) =>
        mapLicenseKeyRow(r, nowMs)
      );
      const total = typeof count === "number" ? count : items.length;
      const totalPages = Math.max(1, Math.ceil(total / pageSize));

      return {
        hasData: total > 0,
        items,
        total,
        page,
        pageSize,
        totalPages,
      };
    },

    async createLicenseKey(input) {
      assertAuthorizedSuperAdminActor(
        input.actorSession,
        input.forbiddenClientActorOverride
      );

      const plan = String(input.plan ?? "").trim();
      if (!isValidSa03SubscriptionPlan(plan)) {
        throw new SupabaseAdminSa03Error(
          "commercial/invalid-license-payload",
          400,
          `Plan de licence invalide : '${plan}'.`
        );
      }

      const type = String(input.type ?? "").trim();
      if (!LICENSE_TYPE_REGEX.test(type)) {
        throw new SupabaseAdminSa03Error(
          "commercial/invalid-license-payload",
          400,
          "Le type de licence doit comporter 1 à 64 caractères alphanumériques (- ou _)."
        );
      }

      const expiresDate = new Date(String(input.expiresAt ?? "").trim());
      if (
        Number.isNaN(expiresDate.getTime()) ||
        expiresDate.getTime() <= Date.now()
      ) {
        throw new SupabaseAdminSa03Error(
          "commercial/invalid-license-payload",
          400,
          "La date d'expiration (expiresAt) doit être une date ISO future valide."
        );
      }

      let maxUsers = 1;
      if (input.maxUsers !== undefined) {
        if (
          typeof input.maxUsers !== "number" ||
          !Number.isFinite(input.maxUsers) ||
          !Number.isInteger(input.maxUsers)
        ) {
          throw new SupabaseAdminSa03Error(
            "commercial/invalid-license-payload",
            400,
            "maxUsers doit être un entier numérique strict (aucune coercition implicite autorisée)."
          );
        }
        maxUsers = input.maxUsers;
      }
      const planMaxAllowed = PLAN_MAX_USERS_LIMITS[plan];
      if (maxUsers < 1 || maxUsers > 1000 || maxUsers > planMaxAllowed) {
        throw new SupabaseAdminSa03Error(
          "commercial/invalid-license-payload",
          400,
          `maxUsers doit être un entier compris entre 1 et ${planMaxAllowed} pour le plan '${plan}'.`
        );
      }

      let assignedEmail: string | null = null;
      let assignedUserId: string | null = null;
      if (
        typeof input.assignedToEmail === "string" &&
        input.assignedToEmail.trim().length > 0
      ) {
        assignedEmail = input.assignedToEmail.trim().toLowerCase();
        if (!EMAIL_REGEX.test(assignedEmail) || assignedEmail.length > 254) {
          throw new SupabaseAdminSa03Error(
            "commercial/invalid-license-payload",
            400,
            "Adresse email d'attribution invalide."
          );
        }
        const { data: prof } = await adminClient
          .from("profiles")
          .select("id")
          .eq("email", assignedEmail)
          .maybeSingle();
        if (prof && typeof prof.id === "string") {
          assignedUserId = prof.id;
        }
      }

      const safeReason = normalizeReason(input.reason);
      const generatedCode = generateCryptographicLicenseCode(plan);
      const canonicalCodeHash = hashLicenseCodeSha256(generatedCode);
      const storedCodeHash = toHashedLicenseStorageCode(generatedCode);
      const safeMasked = maskLicenseCodeForDisplay(generatedCode);
      const nowIso = new Date().toISOString();

      const { data: inserted, error: insertErr } = await adminClient
        .from("license_keys")
        .insert({
          code: storedCodeHash,
          code_hash: canonicalCodeHash,
          code_masked: safeMasked,
          type,
          plan,
          status: "generated",
          assigned_to_email: assignedEmail,
          assigned_user_id: assignedUserId,
          expires_at: expiresDate.toISOString(),
          max_users: maxUsers,
          created_at: nowIso,
          updated_at: nowIso,
        })
        .select(LICENSE_KEYS_CREATE_VERIFY_PROJECTION)
        .single();

      if (insertErr) {
        if (String((insertErr as any)?.code ?? "") === "23505") {
          throw new SupabaseAdminSa03Error(
            "commercial/license-duplicate-code",
            409,
            "Collision d'empreinte de clé détectée, veuillez réessayer."
          );
        }
        throwDatabaseError(insertErr, "Impossible de créer la clé de licence");
      }

      const createdRow = (inserted ?? {}) as Record<string, unknown>;
      const createdId = String(createdRow.id ?? "");
      if (!createdId) {
        throw new SupabaseAdminSa03Error(
          "admin/mutation-verification-failed",
          503,
          "La création de clé n'a pas retourné d'identifiant valide."
        );
      }

      const compensateCreatedLicenseRow = async (
        reasonMessage: string,
        failureError: SupabaseAdminSa03Error
      ): Promise<never> => {
        const { error: delErr } = await adminClient
          .from("license_keys")
          .delete()
          .eq("id", createdId);
        const { data: stillExists, error: readBackErr } = await adminClient
          .from("license_keys")
          .select("id")
          .eq("id", createdId)
          .maybeSingle();

        if (delErr || readBackErr || Boolean(stillExists)) {
          await emitReconciliationAlertBestEffort({
            actorSession: input.actorSession,
            targetUserId: assignedUserId ?? input.actorSession.userId,
            resourceType: "license_keys",
            resourceId: createdId,
            operation: "license_key_create",
            reasonMessage,
          });
          throw new SupabaseAdminSa03Error(
            "admin/rollback-failed",
            503,
            "Échec critique : la suppression compensatoire de la clé de licence a échoué ; réconciliation requise."
          );
        }

        throw failureError;
      };

      // Vérification post-écriture stricte des 3 colonnes canoniques (code, code_hash, code_masked)
      const storedRowCode = String(createdRow.code ?? "");
      const storedRowCodeHash = String(createdRow.code_hash ?? "");
      const storedRowCodeMasked = String(createdRow.code_masked ?? "");

      if (
        storedRowCode !== storedCodeHash ||
        storedRowCode === generatedCode ||
        storedRowCodeHash !== canonicalCodeHash ||
        !isCanonicalLicenseCodeHash(storedRowCodeHash) ||
        storedRowCodeMasked !== safeMasked ||
        !storedRowCodeMasked.includes("****")
      ) {
        return compensateCreatedLicenseRow(
          "Compensating delete triggered after post-write canonical license storage verification failed",
          new SupabaseAdminSa03Error(
            "admin/mutation-verification-failed",
            503,
            "Incohérence de sécurité post-écriture : code, code_hash et code_masked doivent être tous renseignés sous forme hachée canonique."
          )
        );
      }

      try {
        await recordSupabaseAdminAuditEvent(adminClient, {
          actorSession: input.actorSession,
          targetUserId: assignedUserId ?? input.actorSession.userId,
          eventType: "commercial_license_key_generated",
          resourceType: "license_keys",
          resourceId: createdId,
          severity: "info",
          metadata: {
            plan,
            type,
            maxUsers,
            expiresAt: expiresDate.toISOString(),
            assignedToEmail: assignedEmail,
            codeMasked: safeMasked,
            hashAlgorithm: "sha256",
            keyStoredHashed: true,
            canonicalHashStored: true,
            ...(safeReason ? { reason: safeReason } : {}),
          },
        });
      } catch {
        return compensateCreatedLicenseRow(
          "Compensating delete verification failed after audit error",
          new SupabaseAdminSa03Error(
            "admin/audit-write-failed",
            503,
            "Création de clé annulée et supprimée : l'écriture obligatoire dans public.audit_logs a échoué."
          )
        );
      }

      return {
        licenseKey: mapLicenseKeyRow(
          {
            id: createdId,
            code_masked: storedRowCodeMasked,
            type,
            plan: createdRow.plan ?? plan,
            status: createdRow.status ?? "generated",
            assigned_to_email: assignedEmail,
            assigned_user_id: assignedUserId,
            activated_by_email: null,
            activated_by_user_id: null,
            activated_at: null,
            expires_at: createdRow.expires_at ?? expiresDate.toISOString(),
            max_users: createdRow.max_users ?? maxUsers,
            created_at: nowIso,
            updated_at: nowIso,
          },
          Date.now(),
          safeMasked
        ),
        issuedCode: generatedCode,
        auditRecorded: true,
      };
    },

    async mutateLicenseKey(input) {
      assertAuthorizedSuperAdminActor(
        input.actorSession,
        input.forbiddenClientActorOverride
      );

      const licenseId = String(input.licenseId ?? "").trim();
      if (!UUID_REGEX.test(licenseId)) {
        throw new SupabaseAdminSa03Error(
          "commercial/invalid-license-id",
          400,
          "Identifiant de clé de licence UUID invalide."
        );
      }

      const action = String(input.action ?? "").trim() as Sa03LicenseKeyAction;
      if (!["assign", "revoke", "expire"].includes(action)) {
        throw new SupabaseAdminSa03Error(
          "commercial/invalid-license-payload",
          400,
          `Action sur clé non supportée : '${action}'.`
        );
      }

      const safeReason = normalizeReason(input.reason);

      return withResourceLock(`license:${licenseId}`, async () => {
        const { data: existing, error: fetchErr } = await adminClient
          .from("license_keys")
          .select(LICENSE_KEYS_ADMIN_SAFE_PROJECTION)
          .eq("id", licenseId)
          .maybeSingle();

        if (fetchErr) {
          throwDatabaseError(fetchErr, "Impossible de charger la clé de licence");
        }
        if (!existing) {
          throw new SupabaseAdminSa03Error(
            "commercial/license-not-found",
            404,
            "Clé de licence introuvable."
          );
        }

        const prevRow = existing as Record<string, unknown>;
        const prevStatus = String(prevRow.status ?? "");
        const prevExpiresAt = String(prevRow.expires_at ?? "");
        const nowIso = new Date().toISOString();
        const nowMs = Date.parse(nowIso);
        const expMs = Date.parse(prevExpiresAt);

        if (prevStatus === "revoked") {
          throw new SupabaseAdminSa03Error(
            "commercial/license-terminal-state",
            409,
            "Une clé révoquée ne peut plus être modifiée ni réactivée."
          );
        }

        let updatePatch: Record<string, unknown> = {};
        let eventType = "";
        let severity: "info" | "warning" | "critical" = "warning";
        let targetUserId: string =
          (typeof prevRow.assigned_user_id === "string" &&
            prevRow.assigned_user_id) ||
          (typeof prevRow.activated_by_user_id === "string" &&
            prevRow.activated_by_user_id) ||
          input.actorSession.userId;

        if (action === "assign") {
          if (prevStatus === "active") {
            throw new SupabaseAdminSa03Error(
              "commercial/license-already-activated",
              409,
              "Impossible de réattribuer une clé déjà activée."
            );
          }
          if (prevStatus === "expired" || (!Number.isNaN(expMs) && expMs <= nowMs)) {
            throw new SupabaseAdminSa03Error(
              "commercial/license-expired",
              409,
              "Impossible d'attribuer une clé expirée."
            );
          }
          const cleanedEmail = String(input.assignedToEmail ?? "")
            .trim()
            .toLowerCase();
          if (!EMAIL_REGEX.test(cleanedEmail) || cleanedEmail.length > 254) {
            throw new SupabaseAdminSa03Error(
              "commercial/invalid-license-payload",
              400,
              "Adresse email d'attribution valide requise."
            );
          }
          let assignedUserId: string | null = null;
          const { data: prof } = await adminClient
            .from("profiles")
            .select("id")
            .eq("email", cleanedEmail)
            .maybeSingle();
          if (prof && typeof prof.id === "string") {
            assignedUserId = prof.id;
            targetUserId = prof.id;
          }
          updatePatch = {
            assigned_to_email: cleanedEmail,
            assigned_user_id: assignedUserId,
            updated_at: nowIso,
          };
          eventType = "commercial_license_key_assigned";
          severity = "info";
        } else if (action === "revoke") {
          if (!isAllowedLicenseKeyStatusTransition(prevStatus, "revoked")) {
            throw new SupabaseAdminSa03Error(
              "commercial/license-terminal-state",
              409,
              `Impossible de révoquer la clé depuis le statut '${prevStatus}'.`
            );
          }
          updatePatch = { status: "revoked", updated_at: nowIso };
          eventType = "commercial_license_key_revoked";
          severity = "critical";
        } else if (action === "expire") {
          if (!isAllowedLicenseKeyStatusTransition(prevStatus, "expired")) {
            throw new SupabaseAdminSa03Error(
              "commercial/license-terminal-state",
              409,
              `Impossible de marquer expirée une clé au statut '${prevStatus}'.`
            );
          }
          updatePatch = {
            status: "expired",
            expires_at: !Number.isNaN(expMs) && expMs > nowMs ? nowIso : prevExpiresAt,
            updated_at: nowIso,
          };
          eventType = "commercial_license_key_expired";
          severity = "warning";
        }

        let updQuery: any = adminClient
          .from("license_keys")
          .update(updatePatch)
          .eq("id", licenseId)
          .eq("status", prevStatus);
        if (typeof updQuery.select === "function") {
          updQuery = updQuery.select("id");
        }
        const { data: updRows, error: updErr } = await updQuery;

        if (updErr) {
          throwDatabaseError(updErr, "Échec de mise à jour de public.license_keys");
        }
        if (Array.isArray(updRows) && updRows.length === 0) {
          throw new SupabaseAdminSa03Error(
            "commercial/concurrent-mutation-conflict",
            409,
            "Conflit de concurrence détecté : la clé de licence a été modifiée simultanément."
          );
        }

        const { data: verifiedRow, error: verifyErr } = await adminClient
          .from("license_keys")
          .select(LICENSE_KEYS_MUTATION_VERIFY_PROJECTION)
          .eq("id", licenseId)
          .maybeSingle();

        if (verifyErr || !verifiedRow) {
          throw new SupabaseAdminSa03Error(
            "admin/mutation-verification-failed",
            503,
            "La vérification post-écriture de la clé de licence a échoué."
          );
        }

        if (
          updatePatch.status !== undefined &&
          verifiedRow.status !== updatePatch.status
        ) {
          throw new SupabaseAdminSa03Error(
            "admin/mutation-verification-failed",
            503,
            "Incohérence post-écriture détectée sur la clé de licence."
          );
        }

        const safeMasked =
          typeof verifiedRow.code_masked === "string" &&
          verifiedRow.code_masked.trim().length > 0
            ? verifiedRow.code_masked.trim()
            : typeof prevRow.code_masked === "string" &&
                prevRow.code_masked.trim().length > 0
              ? prevRow.code_masked.trim()
              : maskStoredLicenseCodeForDisplay(
                  "",
                  String(prevRow.plan ?? ""),
                  licenseId
                );
        try {
          await recordSupabaseAdminAuditEvent(adminClient, {
            actorSession: input.actorSession,
            targetUserId,
            eventType,
            resourceType: "license_keys",
            resourceId: licenseId,
            severity,
            metadata: {
              action,
              previousStatus: prevStatus,
              newStatus: verifiedRow.status,
              assignedToEmail: verifiedRow.assigned_to_email ?? null,
              codeMasked: safeMasked,
              ...(safeReason ? { reason: safeReason } : {}),
            },
          });
        } catch {
          const { error: rbErr } = await adminClient
            .from("license_keys")
            .update({
              status: prevRow.status,
              assigned_to_email: prevRow.assigned_to_email ?? null,
              assigned_user_id: prevRow.assigned_user_id ?? null,
              expires_at: prevRow.expires_at,
              updated_at: prevRow.updated_at ?? nowIso,
            })
            .eq("id", licenseId);

          const { data: rbRow, error: rbReadErr } = await adminClient
            .from("license_keys")
            .select(LICENSE_KEYS_ROLLBACK_VERIFY_PROJECTION)
            .eq("id", licenseId)
            .maybeSingle();

          const restored =
            !rbErr &&
            !rbReadErr &&
            Boolean(rbRow) &&
            rbRow!.status === prevRow.status &&
            (rbRow!.assigned_to_email ?? null) ===
              (prevRow.assigned_to_email ?? null) &&
            (rbRow!.assigned_user_id ?? null) ===
              (prevRow.assigned_user_id ?? null) &&
            rbRow!.expires_at === prevRow.expires_at;

          if (!restored) {
            await emitReconciliationAlertBestEffort({
              actorSession: input.actorSession,
              targetUserId,
              resourceType: "license_keys",
              resourceId: licenseId,
              operation: `license_key_${action}`,
              reasonMessage: "Compensating update verification failed after audit error",
            });
            throw new SupabaseAdminSa03Error(
              "admin/rollback-failed",
              503,
              "Échec critique : la compensation sur la clé de licence après erreur d'audit a échoué ; réconciliation requise."
            );
          }

          throw new SupabaseAdminSa03Error(
            "admin/audit-write-failed",
            503,
            "Opération annulée et restaurée : l'écriture obligatoire dans public.audit_logs a échoué."
          );
        }

        return {
          licenseKey: mapLicenseKeyRow({
            ...prevRow,
            ...verifiedRow,
          }),
          auditRecorded: true,
        };
      });
    },

    async validateLicenseKey(input) {
      const cleanCode =
        typeof input.licenseCode === "string" ? input.licenseCode.trim() : "";
      if (
        cleanCode.length < 6 ||
        cleanCode.length > 64 ||
        isRawLicenseHashInput(cleanCode)
      ) {
        return {
          valid: false,
          code: "license/invalid-code",
          licenseKey: null,
        };
      }

      const canonicalHash = hashLicenseCodeSha256(cleanCode);
      const hashedUpper = toHashedLicenseStorageCode(cleanCode);
      const hashedLower = `sha256:${canonicalHash}`;
      const legacyPlain = normalizeLicenseCodeForHash(cleanCode);

      let found: Record<string, unknown> | null = null;

      // 1. Lookup canonique sur code_hash (tolère l'absence de colonne avant migration SQL)
      const { data: canonicalRow, error: canonicalErr } = await adminClient
        .from("license_keys")
        .select(LICENSE_KEYS_VALIDATION_INTERNAL_PROJECTION)
        .eq("code_hash", canonicalHash)
        .maybeSingle();

      if (canonicalErr) {
        const pgCode = String(
          (canonicalErr as unknown as Record<string, unknown>)?.code ?? ""
        );
        if (pgCode !== "42703" && pgCode !== "PGRST204") {
          throwDatabaseError(
            canonicalErr,
            "Impossible de valider la clé de licence côté serveur"
          );
        }
      } else if (canonicalRow) {
        found = canonicalRow as Record<string, unknown>;
      }

      // 2. Compatibilité ascendante explicite sans réécriture silencieuse (SHA256:<HEX>, sha256:<hex>, legacy plaintext)
      if (!found) {
        for (const candidate of [hashedUpper, hashedLower, legacyPlain]) {
          const { data, error } = await adminClient
            .from("license_keys")
            .select(LICENSE_KEYS_LEGACY_VALIDATION_PROJECTION)
            .eq("code", candidate)
            .maybeSingle();
          if (error) {
            throwDatabaseError(
              error,
              "Impossible de valider la clé de licence côté serveur"
            );
          }
          if (data) {
            found = data as Record<string, unknown>;
            break;
          }
        }
      }

      if (!found) {
        return {
          valid: false,
          code: "license/not-found",
          licenseKey: null,
        };
      }

      const summary = mapLicenseKeyRow(found);
      if (summary.status === "revoked") {
        return {
          valid: false,
          code: "commercial/license-terminal-state",
          licenseKey: summary,
        };
      }

      if (summary.status === "expired" || summary.isExpiredAtNow) {
        return {
          valid: false,
          code: "license/expired",
          licenseKey: summary,
        };
      }

      if (summary.status !== "generated") {
        return {
          valid: false,
          code: "license/already-used",
          licenseKey: summary,
        };
      }

      if (
        input.userEmail &&
        summary.assignedToEmail &&
        summary.assignedToEmail.trim().toLowerCase() !==
          input.userEmail.trim().toLowerCase()
      ) {
        return {
          valid: false,
          code: "license/email-mismatch",
          licenseKey: summary,
        };
      }

      return {
        valid: true,
        code: "license/valid",
        licenseKey: summary,
      };
    },

    async listCommercialVisits(
      query: Sa03CommercialVisitsQuery = {}
    ): Promise<Sa03CommercialVisitsPayload> {
      const { page, pageSize, from: rangeFrom, to: rangeTo } = normalizePagination(
        query.page,
        query.pageSize,
        100
      );

      const fromIso = normalizeIsoDateBoundary(query.from, "from");
      const toIso = normalizeIsoDateBoundary(query.to, "to");
      const sortAsc = query.sortDir === "asc";
      const safeSearch =
        typeof query.search === "string"
          ? escapePostgrestIlike(query.search)
          : "";
      const countryCode =
        typeof query.countryCode === "string" &&
        query.countryCode.trim() &&
        query.countryCode !== "all"
          ? query.countryCode.trim().toUpperCase()
          : "";
      if (countryCode && !/^[A-Z]{2}$/.test(countryCode)) {
        throw new SupabaseAdminSa03Error(
          "admin/invalid-query",
          400,
          "Code pays ISO-2 invalide."
        );
      }

      const sourceFilter =
        typeof query.source === "string" &&
        query.source.trim() &&
        query.source !== "all"
          ? query.source.trim().slice(0, 80)
          : "";

      const applyFilters = (qb: any) => {
        let next = qb;
        if (countryCode) {
          next = next.eq("country_code", countryCode);
        }
        if (sourceFilter) {
          next = next.eq("source", sourceFilter);
        }
        if (fromIso) {
          next = next.gte("created_at", fromIso);
        }
        if (toIso) {
          next = next.lte("created_at", toIso);
        }
        if (safeSearch) {
          next = next.or(
            `visitor_email.ilike.%${safeSearch}%,country.ilike.%${safeSearch}%,city.ilike.%${safeSearch}%,source.ilike.%${safeSearch}%,page_path.ilike.%${safeSearch}%`
          );
        }
        return next;
      };

      const { data: rows, count, error } = await applyFilters(
        adminClient
          .from("commercial_visits")
          .select(
            "id, visitor_user_id, visitor_email, country, country_code, city, source, page_path, user_agent, created_at",
            { count: "exact" }
          )
      )
        .order("created_at", { ascending: sortAsc })
        .range(rangeFrom, rangeTo);

      if (error) {
        throwDatabaseError(error, "Impossible de charger public.commercial_visits");
      }

      const rawRows = (rows ?? []) as Array<Record<string, unknown>>;
      const total = typeof count === "number" ? count : rawRows.length;
      const totalPages = Math.max(1, Math.ceil(total / pageSize));

      if (total === 0) {
        return {
          hasData: false,
          items: [],
          total: 0,
          page: 1,
          pageSize,
          totalPages: 1,
          aggregations: null,
        };
      }

      const profilesMap = await fetchProfilesMap(
        rawRows
          .map((r) =>
            typeof r.visitor_user_id === "string" ? r.visitor_user_id : ""
          )
          .filter(Boolean)
      );

      const items: Sa03CommercialVisitEntry[] = rawRows.map((r) => {
        const uid =
          typeof r.visitor_user_id === "string" && r.visitor_user_id
            ? r.visitor_user_id
            : null;
        const p = uid ? profilesMap.get(uid) : undefined;
        return {
          id: String(r.id ?? ""),
          visitorUserId: uid,
          visitorEmail:
            typeof r.visitor_email === "string" && r.visitor_email.trim()
              ? r.visitor_email.trim()
              : typeof p?.email === "string"
                ? p.email
                : null,
          visitorName:
            typeof p?.display_name === "string" && p.display_name.trim()
              ? p.display_name.trim()
              : typeof p?.name === "string"
                ? p.name
                : null,
          visitorRole: typeof p?.role === "string" ? p.role : null,
          visitorAccountType:
            typeof p?.account_type === "string" ? p.account_type : null,
          country:
            typeof r.country === "string" && r.country.trim()
              ? r.country.trim()
              : null,
          countryCode:
            typeof r.country_code === "string" && r.country_code.trim()
              ? r.country_code.trim()
              : null,
          city:
            typeof r.city === "string" && r.city.trim() ? r.city.trim() : null,
          source:
            typeof r.source === "string" && r.source.trim()
              ? r.source.trim()
              : null,
          pagePath:
            typeof r.page_path === "string" && r.page_path.trim()
              ? r.page_path.trim()
              : null,
          userAgent: sanitizeObservabilityText(r.user_agent, 180),
          createdAt: String(r.created_at ?? ""),
        };
      });

      const { data: sampleRows, error: aggErr } = await applyFilters(
        adminClient
          .from("commercial_visits")
          .select("visitor_user_id, country, country_code, source, page_path")
      )
        .order("created_at", { ascending: false })
        .limit(1000);

      if (aggErr) {
        throwDatabaseError(
          aggErr,
          "Impossible d'agréger public.commercial_visits"
        );
      }

      const sample = (sampleRows ?? []) as Array<Record<string, unknown>>;
      let linkedProfileVisitsCount = 0;
      const countryCounts = new Map<string, number>();
      const sourceCounts = new Map<string, number>();
      const pathCounts = new Map<string, number>();

      for (const s of sample) {
        if (typeof s.visitor_user_id === "string" && s.visitor_user_id) {
          linkedProfileVisitsCount += 1;
        }
        const countryLabel =
          typeof s.country === "string" && s.country.trim()
            ? s.country.trim()
            : typeof s.country_code === "string" && s.country_code.trim()
              ? s.country_code.trim()
              : null;
        if (countryLabel) {
          countryCounts.set(countryLabel, (countryCounts.get(countryLabel) ?? 0) + 1);
        }
        if (typeof s.source === "string" && s.source.trim()) {
          const src = s.source.trim();
          sourceCounts.set(src, (sourceCounts.get(src) ?? 0) + 1);
        }
        if (typeof s.page_path === "string" && s.page_path.trim()) {
          const p = s.page_path.trim();
          pathCounts.set(p, (pathCounts.get(p) ?? 0) + 1);
        }
      }

      const topSources = Array.from(sourceCounts.entries())
        .sort((a, b) => b[1] - a[1])
        .slice(0, 8)
        .map(([source, countVal]) => ({ source, count: countVal }));

      const topCountries = Array.from(countryCounts.entries())
        .sort((a, b) => b[1] - a[1])
        .slice(0, 8)
        .map(([country, countVal]) => ({ country, count: countVal }));

      const topPaths = Array.from(pathCounts.entries())
        .sort((a, b) => b[1] - a[1])
        .slice(0, 8)
        .map(([pagePath, countVal]) => ({ pagePath, count: countVal }));

      return {
        hasData: true,
        items,
        total,
        page,
        pageSize,
        totalPages,
        aggregations: {
          totalVisits: total,
          linkedProfileVisitsCount,
          distinctCountries: countryCounts.size,
          distinctSources: sourceCounts.size,
          isSampled: total > sample.length,
          topSources,
          topCountries,
          topPaths,
        },
      };
    },
  };
}
