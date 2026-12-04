/**
 * ============================================================================
 * ORTHOGONAL PD&I STUDIO — SA-03 (WORKFLOW 4.3)
 * Client API navigateur sécurisé pour la gestion commerciale Super Admin :
 * - Payments (`GET /api/admin/supabase/commercial/payments*`)
 * - Subscriptions (`GET/POST /api/admin/supabase/commercial/subscriptions*`)
 * - License Keys (`GET/POST /api/admin/supabase/commercial/license-keys*`)
 * - Commercial Visits (`GET /api/admin/supabase/commercial/visits`)
 *
 * Aucun import serveur, aucune clé secrète, aucun stockage navigateur non sécurisé,
 * aucune lecture des métadonnées auth non autorisées.
 * ============================================================================
 */

import type {
  Sa03LicenseKeyStatus,
  Sa03SubscriptionPlan,
  Sa03SubscriptionStatus,
} from "../pdi/superadmin/supabaseSuperAdminFoundation";
import {
  getSupabaseAccessToken,
  PdiSupabaseAuthError,
  sanitizeSupabaseAuthErrorText,
  type SupabaseAuthDependencies,
} from "./supabaseAuth";

export interface Sa03ClientPaymentSummary {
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
  readonly currency: string;
  readonly provider: string;
  readonly status: string;
  readonly associationStatus: string;
  readonly providerTransactionId: string | null;
  readonly lastEventId: string | null;
  readonly lastEventType: string | null;
  readonly associatedAt: string | null;
  readonly providerMetadata: Record<string, unknown> | null;
  readonly createdAt: string | null;
  readonly updatedAt: string | null;
}

export interface Sa03ClientWebhookEventSummary {
  readonly documentId: string;
  readonly provider: string;
  readonly eventId: string;
  readonly eventType: string;
  readonly status: string;
  readonly attemptCount: number;
  readonly leaseExpiresAt: string | null;
  readonly completedAt: string | null;
  readonly lastErrorCode: string | null;
  readonly createdAt: string | null;
  readonly updatedAt: string | null;
}

export interface Sa03ClientPaymentsCapabilities {
  readonly refundSupported: boolean;
  readonly manualConfirmSupported: boolean;
  readonly slickPayWebhookActive: boolean;
}

export interface Sa03ClientPaymentsListResponse {
  readonly hasData: boolean;
  readonly items: readonly Sa03ClientPaymentSummary[];
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
  readonly totalPages: number;
  readonly aggregations: {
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
  } | null;
  readonly capabilities: Sa03ClientPaymentsCapabilities;
}

export interface Sa03ClientPaymentDetailResponse {
  readonly payment: Sa03ClientPaymentSummary;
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
  readonly webhookEvents: readonly Sa03ClientWebhookEventSummary[];
  readonly capabilities: Sa03ClientPaymentsCapabilities;
}

export interface Sa03ClientSubscriptionSummary {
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

export interface Sa03ClientSubscriptionsListResponse {
  readonly hasData: boolean;
  readonly items: readonly Sa03ClientSubscriptionSummary[];
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
  readonly totalPages: number;
}

export interface Sa03ClientLicenseKeySummary {
  readonly id: string;
  readonly codeMasked: string;
  readonly codeHashPrefix: string;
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

export interface Sa03ClientLicenseKeysListResponse {
  readonly hasData: boolean;
  readonly items: readonly Sa03ClientLicenseKeySummary[];
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
  readonly totalPages: number;
}

export interface Sa03ClientCommercialVisitEntry {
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

export interface Sa03ClientCommercialVisitsResponse {
  readonly hasData: boolean;
  readonly items: readonly Sa03ClientCommercialVisitEntry[];
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
  readonly totalPages: number;
  readonly aggregations: {
    readonly totalVisits: number;
    readonly linkedProfileVisitsCount: number;
    readonly distinctCountries: number;
    readonly distinctSources: number;
    readonly isSampled: boolean;
    readonly topSources: ReadonlyArray<{ readonly source: string; readonly count: number }>;
    readonly topCountries: ReadonlyArray<{ readonly country: string; readonly count: number }>;
    readonly topPaths: ReadonlyArray<{ readonly pagePath: string; readonly count: number }>;
  } | null;
}

function buildQueryString(
  params: Record<string, string | number | undefined | null>
): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && String(v).trim().length > 0) {
      sp.set(k, String(v).trim());
    }
  }
  const qs = sp.toString();
  return qs ? `?${qs}` : "";
}

async function callCommercialApi<T>(
  path: string,
  init: RequestInit,
  deps: SupabaseAuthDependencies = {}
): Promise<T> {
  const token = await getSupabaseAccessToken(false, deps);
  if (!token) {
    throw new PdiSupabaseAuthError(
      "Session Supabase absente ou expirée.",
      "auth/missing-token",
      401
    );
  }

  const fetchFn = deps.fetchImpl ?? fetch;
  const doFetch = async (bearerToken: string) =>
    fetchFn(path, {
      ...init,
      headers: {
        Accept: "application/json",
        ...(init.body ? { "Content-Type": "application/json" } : {}),
        ...(init.headers ?? {}),
        Authorization: `Bearer ${bearerToken}`,
      },
      cache: "no-store",
    });

  let response: Response;
  try {
    response = await doFetch(token);
  } catch {
    throw new PdiSupabaseAuthError(
      "Impossible de contacter le serveur commercial Super Admin.",
      "server/network-error",
      503
    );
  }

  if (response.status === 401) {
    const refreshed = await getSupabaseAccessToken(true, deps);
    if (refreshed) {
      try {
        response = await doFetch(refreshed);
      } catch {
        throw new PdiSupabaseAuthError(
          "Impossible de contacter le serveur commercial Super Admin.",
          "server/network-error",
          503
        );
      }
    }
  }

  let body: Record<string, unknown> = {};
  try {
    body = (await response.json()) as Record<string, unknown>;
  } catch {
    body = {};
  }

  if (!response.ok || body.ok !== true) {
    const code =
      typeof body.code === "string"
        ? body.code
        : response.status >= 500
          ? "server/unavailable"
          : "commercial/request-failed";
    const rawMsg =
      typeof body.error === "string"
        ? sanitizeSupabaseAuthErrorText(body.error)
        : "Commercial administration request rejected by server.";
    throw new PdiSupabaseAuthError(rawMsg, code, response.status);
  }

  return body as T;
}

export function fetchSa03Payments(
  params: {
    search?: string;
    status?: string;
    provider?: string;
    currency?: string;
    associationStatus?: string;
    from?: string;
    to?: string;
    sortDir?: "asc" | "desc";
    page?: number;
    pageSize?: number;
  } = {},
  deps: SupabaseAuthDependencies = {}
): Promise<Sa03ClientPaymentsListResponse> {
  const qs = buildQueryString(params);
  return callCommercialApi<Sa03ClientPaymentsListResponse>(
    `/api/admin/supabase/commercial/payments${qs}`,
    { method: "GET" },
    deps
  );
}

export function fetchSa03PaymentDetail(
  paymentId: string,
  deps: SupabaseAuthDependencies = {}
): Promise<Sa03ClientPaymentDetailResponse> {
  return callCommercialApi<Sa03ClientPaymentDetailResponse>(
    `/api/admin/supabase/commercial/payments/${encodeURIComponent(paymentId)}`,
    { method: "GET" },
    deps
  );
}

export function fetchSa03Subscriptions(
  params: {
    search?: string;
    status?: string;
    plan?: string;
    billingCycle?: string;
    provider?: string;
    sortDir?: "asc" | "desc";
    page?: number;
    pageSize?: number;
  } = {},
  deps: SupabaseAuthDependencies = {}
): Promise<Sa03ClientSubscriptionsListResponse> {
  const qs = buildQueryString(params);
  return callCommercialApi<Sa03ClientSubscriptionsListResponse>(
    `/api/admin/supabase/commercial/subscriptions${qs}`,
    { method: "GET" },
    deps
  );
}

export function mutateSa03Subscription(
  subscriptionId: string,
  payload: {
    action: "suspend" | "reactivate" | "cancel" | "expire" | "renew" | "change_plan";
    plan?: Sa03SubscriptionPlan;
    idempotencyKey?: string;
    reason?: string;
  },
  deps: SupabaseAuthDependencies = {}
): Promise<{
  readonly subscription: Sa03ClientSubscriptionSummary;
  readonly auditRecorded: boolean;
  readonly idempotentReplay: boolean;
}> {
  return callCommercialApi(
    `/api/admin/supabase/commercial/subscriptions/${encodeURIComponent(subscriptionId)}/action`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
    deps
  );
}

export function fetchSa03LicenseKeys(
  params: {
    search?: string;
    status?: string;
    plan?: string;
    sortDir?: "asc" | "desc";
    page?: number;
    pageSize?: number;
  } = {},
  deps: SupabaseAuthDependencies = {}
): Promise<Sa03ClientLicenseKeysListResponse> {
  const qs = buildQueryString(params);
  return callCommercialApi<Sa03ClientLicenseKeysListResponse>(
    `/api/admin/supabase/commercial/license-keys${qs}`,
    { method: "GET" },
    deps
  );
}

export function createSa03LicenseKey(
  payload: {
    plan: Sa03SubscriptionPlan;
    type: string;
    expiresAt: string;
    maxUsers?: number;
    assignedToEmail?: string;
    reason?: string;
  },
  deps: SupabaseAuthDependencies = {}
): Promise<{
  readonly licenseKey: Sa03ClientLicenseKeySummary;
  readonly issuedCode: string;
  readonly auditRecorded: boolean;
}> {
  return callCommercialApi(
    `/api/admin/supabase/commercial/license-keys`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
    deps
  );
}

export function mutateSa03LicenseKey(
  licenseId: string,
  payload: {
    action: "assign" | "revoke" | "expire";
    assignedToEmail?: string;
    reason?: string;
  },
  deps: SupabaseAuthDependencies = {}
): Promise<{
  readonly licenseKey: Sa03ClientLicenseKeySummary;
  readonly auditRecorded: boolean;
}> {
  return callCommercialApi(
    `/api/admin/supabase/commercial/license-keys/${encodeURIComponent(licenseId)}/action`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
    deps
  );
}

export function fetchSa03CommercialVisits(
  params: {
    search?: string;
    countryCode?: string;
    source?: string;
    from?: string;
    to?: string;
    sortDir?: "asc" | "desc";
    page?: number;
    pageSize?: number;
  } = {},
  deps: SupabaseAuthDependencies = {}
): Promise<Sa03ClientCommercialVisitsResponse> {
  const qs = buildQueryString(params);
  return callCommercialApi<Sa03ClientCommercialVisitsResponse>(
    `/api/admin/supabase/commercial/visits${qs}`,
    { method: "GET" },
    deps
  );
}
