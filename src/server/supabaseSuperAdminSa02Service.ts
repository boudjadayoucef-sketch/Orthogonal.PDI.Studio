/**
 * ============================================================================
 * ORTHOGONAL PD&I STUDIO — SA-02 (WORKFLOW 4.3)
 * Service serveur Super Admin :
 * - Users & Accounts (public.profiles + lecture seule public.subscriptions)
 * - Mutations contrôlées de statut et rôle avec vérification post-écriture
 *   et journalisation obligatoire fail-closed dans public.audit_logs
 * - Login Journal (public.connection_logs) avec assainissement strict
 * - Subscriber Usage (public.subscriber_usage) sans métriques fictives
 * ============================================================================
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import {
  getAllowedProfileStatusTransitions,
  isAllowedProfileStatusTransition,
  isProtectedSuperAdminProfile,
  isValidSa02ProfileRole,
  isValidSa02ProfileStatus,
  isVerifiedActiveSuperAdminSubject,
  SA01_PROTECTED_SUPER_ADMIN_EMAIL,
  SA01_PROTECTED_SUPER_ADMIN_UUID,
  type Sa02ProfileRole,
  type Sa02ProfileStatus,
} from "../pdi/superadmin/supabaseSuperAdminFoundation.js";
import { redactSupabaseSecret, sanitizeSupabaseAdminError } from "./supabaseAdmin.js";
import {
  recordSupabaseAdminAuditEvent,
  SupabaseAdminAuditError,
} from "./supabaseAdminAudit.js";
import type { SupabaseVerifiedSession } from "./supabaseAuth.js";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type Sa02ErrorCode =
  | "admin/invalid-query"
  | "admin/invalid-user-id"
  | "admin/user-not-found"
  | "admin/invalid-status"
  | "admin/status-unchanged"
  | "admin/invalid-status-transition"
  | "admin/invalid-role"
  | "admin/role-unchanged"
  | "admin/self-status-mutation-forbidden"
  | "auth/self-demotion-forbidden"
  | "auth/protected-super-admin-immutable"
  | "auth/multiple-super-admins-forbidden"
  | "admin/forbidden-client-actor-override"
  | "admin/unverified-actor-session"
  | "admin/mutation-verification-failed"
  | "admin/audit-write-failed"
  | "server/supabase-database-unavailable";

export class SupabaseAdminSa02Error extends Error {
  public readonly code: Sa02ErrorCode;
  public readonly statusCode: 400 | 403 | 404 | 503;

  constructor(
    code: Sa02ErrorCode,
    statusCode: 400 | 403 | 404 | 503,
    message: string
  ) {
    super(message);
    this.name = "SupabaseAdminSa02Error";
    this.code = code;
    this.statusCode = statusCode;
  }
}

export interface Sa02SubscriptionSummary {
  readonly id: string;
  readonly plan: string;
  readonly billingCycle: string;
  readonly status: string;
  readonly provider: string | null;
  readonly currentPeriodStart: string | null;
  readonly currentPeriodEnd: string | null;
  readonly canceledAt: string | null;
  readonly updatedAt: string | null;
}

export interface Sa02UserAccountSummary {
  readonly id: string;
  readonly email: string;
  readonly name: string;
  readonly displayName: string | null;
  readonly company: string | null;
  readonly country: string | null;
  readonly countryCode: string | null;
  readonly city: string | null;
  readonly role: Sa02ProfileRole;
  readonly accountType: string;
  readonly subscriptionPlan: string;
  readonly status: Sa02ProfileStatus;
  readonly loginCount: number;
  readonly projectsCount: number;
  readonly storageUsedKb: number;
  readonly lastLoginAt: string | null;
  readonly createdAt: string | null;
  readonly updatedAt: string | null;
  readonly isProtectedSuperAdmin: boolean;
  readonly allowedStatusTransitions: readonly Sa02ProfileStatus[];
  readonly subscription: Sa02SubscriptionSummary | null;
}

export interface Sa02ConnectionLogEntry {
  readonly id: string;
  readonly userId: string;
  readonly userEmail: string;
  readonly userName: string | null;
  readonly userRole: string | null;
  readonly accountType: string | null;
  readonly ipAddress: string | null;
  readonly userAgent: string | null;
  readonly device: string | null;
  readonly status: "success" | "failed";
  readonly occurredAt: string;
  readonly createdAt: string | null;
}

export interface Sa02SubscriberUsageEntry {
  readonly id: string;
  readonly userId: string;
  readonly userEmail: string;
  readonly userName: string | null;
  readonly userRole: string | null;
  readonly accountType: string | null;
  readonly subscriptionPlan: string | null;
  readonly userStatus: string | null;
  readonly projectsCount: number | null;
  readonly storageUsedKb: number | null;
  readonly action: string;
  readonly module: string;
  readonly details: string | null;
  readonly occurredAt: string;
  readonly createdAt: string | null;
}

export interface Sa02UserDetailPayload {
  readonly user: Sa02UserAccountSummary;
  readonly subscriptions: readonly Sa02SubscriptionSummary[];
  readonly recentConnectionLogs: readonly Sa02ConnectionLogEntry[];
  readonly connectionLogsTotal: number;
  readonly recentUsageEvents: readonly Sa02SubscriberUsageEntry[];
  readonly usageEventsTotal: number;
}

export interface Sa02UsersListQuery {
  readonly search?: string;
  readonly role?: string;
  readonly status?: string;
  readonly sortBy?: string;
  readonly sortDir?: string;
  readonly page?: number;
  readonly pageSize?: number;
}

export interface Sa02UsersListPayload {
  readonly items: readonly Sa02UserAccountSummary[];
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
  readonly totalPages: number;
}

export interface Sa02ConnectionLogsQuery {
  readonly search?: string;
  readonly status?: string;
  readonly role?: string;
  readonly userId?: string;
  readonly from?: string;
  readonly to?: string;
  readonly sortDir?: string;
  readonly page?: number;
  readonly pageSize?: number;
}

export interface Sa02ConnectionLogsPayload {
  readonly items: readonly Sa02ConnectionLogEntry[];
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
  readonly totalPages: number;
}

export interface Sa02SubscriberUsageQuery {
  readonly search?: string;
  readonly module?: string;
  readonly userId?: string;
  readonly from?: string;
  readonly to?: string;
  readonly sortDir?: string;
  readonly page?: number;
  readonly pageSize?: number;
}

export interface Sa02UsageModuleBreakdown {
  readonly module: string;
  readonly eventsCount: number;
}

export interface Sa02UsageUserSummary {
  readonly userId: string;
  readonly userEmail: string;
  readonly name: string | null;
  readonly accountType: string | null;
  readonly subscriptionPlan: string | null;
  readonly status: string | null;
  readonly projectsCount: number | null;
  readonly storageUsedKb: number | null;
  readonly eventsCount: number;
  readonly lastOccurredAt: string | null;
}

export interface Sa02SubscriberUsageAggregations {
  readonly totalEvents: number;
  readonly distinctUsers: number;
  readonly distinctModules: number;
  readonly isSampled: boolean;
  readonly moduleBreakdown: readonly Sa02UsageModuleBreakdown[];
  readonly topUsers: readonly Sa02UsageUserSummary[];
}

export interface Sa02SubscriberUsagePayload {
  readonly hasData: boolean;
  readonly items: readonly Sa02SubscriberUsageEntry[];
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
  readonly totalPages: number;
  readonly aggregations: Sa02SubscriberUsageAggregations | null;
}

const USER_SORT_COLUMNS = new Set<string>([
  "created_at",
  "last_login_at",
  "email",
  "name",
  "role",
  "status",
]);

const SAFE_PROFILE_SELECT =
  "id, email, name, display_name, company, country, country_code, city, role, account_type, subscription_plan, status, login_count, projects_count, storage_used_kb, last_login_at, created_at, updated_at";

const SAFE_SUBSCRIPTION_SELECT =
  "id, user_id, plan, billing_cycle, status, provider, current_period_start, current_period_end, canceled_at, updated_at";

const SAFE_CONNECTION_LOG_SELECT =
  "id, user_id, user_email, user_name, user_role, account_type, ip_address, user_agent, device, status, occurred_at, created_at";

const SAFE_SUBSCRIBER_USAGE_SELECT =
  "id, user_id, user_email, action, module, details, occurred_at, created_at";

export function sanitizeObservabilityText(
  raw: unknown,
  maxLength = 300
): string | null {
  if (typeof raw !== "string") {
    return null;
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }
  let cleaned = redactSupabaseSecret(trimmed);
  cleaned = cleaned.replace(/Bearer\s+[A-Za-z0-9._~+/-]+=*/gi, "Bearer [REDACTED_TOKEN]");
  cleaned = cleaned.replace(
    /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\b/g,
    "[REDACTED_JWT]"
  );
  cleaned = cleaned.replace(
    /((?:access_token|refresh_token|provider_token|token_hash|authorization|api_key|apikey|secret|password|passwd|pwd|cookie|session_key|token)\s*[=:]\s*)[^\s&;,"']+/gi,
    "$1[REDACTED]"
  );
  cleaned = cleaned.replace(/sk_(?:live|test)_[0-9a-zA-Z]+/g, "[REDACTED_SECRET]");
  cleaned = cleaned.replace(/pdl_ntfset_[0-9a-zA-Z_]+/g, "[REDACTED_SECRET]");
  return cleaned.slice(0, maxLength);
}

function sanitizeSearchTerm(raw: unknown): string {
  if (typeof raw !== "string") {
    return "";
  }
  return raw
    .trim()
    .replace(/[%_\\,()'"`]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
}

function normalizePagination(pageRaw?: number, pageSizeRaw?: number): {
  page: number;
  pageSize: number;
  fromIndex: number;
  toIndex: number;
} {
  const page =
    typeof pageRaw === "number" && Number.isFinite(pageRaw) && pageRaw >= 1
      ? Math.floor(pageRaw)
      : 1;
  const pageSize =
    typeof pageSizeRaw === "number" && Number.isFinite(pageSizeRaw) && pageSizeRaw >= 1
      ? Math.min(100, Math.floor(pageSizeRaw))
      : 20;
  const fromIndex = (page - 1) * pageSize;
  const toIndex = fromIndex + pageSize - 1;
  return { page, pageSize, fromIndex, toIndex };
}

function validateIsoDateParam(raw: unknown, fieldName: string): string | null {
  if (raw === undefined || raw === null || String(raw).trim() === "") {
    return null;
  }
  const str = String(raw).trim();
  const parsed = new Date(str);
  if (Number.isNaN(parsed.getTime())) {
    throw new SupabaseAdminSa02Error(
      "admin/invalid-query",
      400,
      `Invalid date filter for '${fieldName}'.`
    );
  }
  return parsed.toISOString();
}

function mapSubscriptionRow(row: Record<string, unknown>): Sa02SubscriptionSummary {
  return {
    id: String(row.id),
    plan: String(row.plan ?? "basic"),
    billingCycle: String(row.billing_cycle ?? "monthly"),
    status: String(row.status ?? "pending_activation"),
    provider: typeof row.provider === "string" ? row.provider : null,
    currentPeriodStart:
      typeof row.current_period_start === "string" ? row.current_period_start : null,
    currentPeriodEnd:
      typeof row.current_period_end === "string" ? row.current_period_end : null,
    canceledAt: typeof row.canceled_at === "string" ? row.canceled_at : null,
    updatedAt: typeof row.updated_at === "string" ? row.updated_at : null,
  };
}

function mapProfileRow(
  row: Record<string, unknown>,
  subscription: Sa02SubscriptionSummary | null
): Sa02UserAccountSummary {
  const id = String(row.id ?? "");
  const email = String(row.email ?? "");
  const role: Sa02ProfileRole = isValidSa02ProfileRole(row.role) ? row.role : "client";
  const status: Sa02ProfileStatus = isValidSa02ProfileStatus(row.status)
    ? row.status
    : "disabled";
  const protectedSuperAdmin = isProtectedSuperAdminProfile({ id, email, role });

  return {
    id,
    email,
    name: sanitizeObservabilityText(row.name, 120) ?? email,
    displayName: sanitizeObservabilityText(row.display_name, 120),
    company: sanitizeObservabilityText(row.company, 150),
    country: sanitizeObservabilityText(row.country, 100),
    countryCode: typeof row.country_code === "string" ? row.country_code : null,
    city: sanitizeObservabilityText(row.city, 100),
    role,
    accountType: String(row.account_type ?? "basic"),
    subscriptionPlan: String(row.subscription_plan ?? "monthly"),
    status,
    loginCount:
      typeof row.login_count === "number" && Number.isFinite(row.login_count)
        ? row.login_count
        : 0,
    projectsCount:
      typeof row.projects_count === "number" && Number.isFinite(row.projects_count)
        ? row.projects_count
        : 0,
    storageUsedKb:
      typeof row.storage_used_kb === "number" && Number.isFinite(row.storage_used_kb)
        ? row.storage_used_kb
        : 0,
    lastLoginAt: typeof row.last_login_at === "string" ? row.last_login_at : null,
    createdAt: typeof row.created_at === "string" ? row.created_at : null,
    updatedAt: typeof row.updated_at === "string" ? row.updated_at : null,
    isProtectedSuperAdmin: protectedSuperAdmin,
    allowedStatusTransitions: protectedSuperAdmin
      ? []
      : getAllowedProfileStatusTransitions(status),
    subscription,
  };
}

function mapConnectionLogRow(row: Record<string, unknown>): Sa02ConnectionLogEntry {
  return {
    id: String(row.id),
    userId: String(row.user_id),
    userEmail: sanitizeObservabilityText(row.user_email, 320) ?? "",
    userName: sanitizeObservabilityText(row.user_name, 100),
    userRole: typeof row.user_role === "string" ? row.user_role : null,
    accountType: typeof row.account_type === "string" ? row.account_type : null,
    ipAddress: sanitizeObservabilityText(row.ip_address, 64),
    userAgent: sanitizeObservabilityText(row.user_agent, 500),
    device: sanitizeObservabilityText(row.device, 100),
    status: row.status === "failed" ? "failed" : "success",
    occurredAt:
      typeof row.occurred_at === "string"
        ? row.occurred_at
        : typeof row.created_at === "string"
          ? row.created_at
          : "",
    createdAt: typeof row.created_at === "string" ? row.created_at : null,
  };
}

function mapSubscriberUsageRow(
  row: Record<string, unknown>,
  profileMap: ReadonlyMap<string, Record<string, unknown>>
): Sa02SubscriberUsageEntry {
  const userId = String(row.user_id ?? "");
  const profile = profileMap.get(userId);
  return {
    id: String(row.id),
    userId,
    userEmail: sanitizeObservabilityText(row.user_email, 320) ?? "",
    userName: profile ? sanitizeObservabilityText(profile.name, 120) : null,
    userRole: profile && typeof profile.role === "string" ? profile.role : null,
    accountType:
      profile && typeof profile.account_type === "string" ? profile.account_type : null,
    subscriptionPlan:
      profile && typeof profile.subscription_plan === "string"
        ? profile.subscription_plan
        : null,
    userStatus: profile && typeof profile.status === "string" ? profile.status : null,
    projectsCount:
      profile && typeof profile.projects_count === "number" ? profile.projects_count : null,
    storageUsedKb:
      profile && typeof profile.storage_used_kb === "number" ? profile.storage_used_kb : null,
    action: sanitizeObservabilityText(row.action, 128) ?? "",
    module: sanitizeObservabilityText(row.module, 64) ?? "",
    details: sanitizeObservabilityText(row.details, 1000),
    occurredAt:
      typeof row.occurred_at === "string"
        ? row.occurred_at
        : typeof row.created_at === "string"
          ? row.created_at
          : "",
    createdAt: typeof row.created_at === "string" ? row.created_at : null,
  };
}

export function createSupabaseSuperAdminSa02Service(adminClient: SupabaseClient) {
  async function loadLatestSubscriptionsByUserIds(
    userIds: readonly string[]
  ): Promise<Map<string, Sa02SubscriptionSummary>> {
    const map = new Map<string, Sa02SubscriptionSummary>();
    if (userIds.length === 0) {
      return map;
    }

    const { data, error } = await adminClient
      .from("subscriptions")
      .select(SAFE_SUBSCRIPTION_SELECT)
      .in("user_id", [...userIds])
      .order("updated_at", { ascending: false });

    if (error) {
      throw new SupabaseAdminSa02Error(
        "server/supabase-database-unavailable",
        503,
        `Supabase subscriptions lookup failed: ${sanitizeSupabaseAdminError(error)}`
      );
    }

    const rows = (data ?? []) as Array<Record<string, unknown>>;
    for (const row of rows) {
      const uid = typeof row.user_id === "string" ? row.user_id : "";
      if (!uid) continue;
      if (!map.has(uid)) {
        map.set(uid, mapSubscriptionRow(row));
      } else {
        const existing = map.get(uid)!;
        if (existing.status !== "active" && row.status === "active") {
          map.set(uid, mapSubscriptionRow(row));
        }
      }
    }
    return map;
  }

  return {
    async listUsers(query: Sa02UsersListQuery = {}): Promise<Sa02UsersListPayload> {
      const { page, pageSize, fromIndex, toIndex } = normalizePagination(
        query.page,
        query.pageSize
      );
      const search = sanitizeSearchTerm(query.search);

      if (query.role !== undefined && query.role !== "" && !isValidSa02ProfileRole(query.role)) {
        throw new SupabaseAdminSa02Error(
          "admin/invalid-query",
          400,
          `Invalid role filter: ${String(query.role)}`
        );
      }

      if (
        query.status !== undefined &&
        query.status !== "" &&
        !isValidSa02ProfileStatus(query.status)
      ) {
        throw new SupabaseAdminSa02Error(
          "admin/invalid-query",
          400,
          `Invalid status filter: ${String(query.status)}`
        );
      }

      const sortBy =
        query.sortBy && USER_SORT_COLUMNS.has(query.sortBy) ? query.sortBy : "created_at";
      const ascending = query.sortDir === "asc";

      let dbQuery = adminClient
        .from("profiles")
        .select(SAFE_PROFILE_SELECT, { count: "exact" });

      if (query.role) {
        dbQuery = dbQuery.eq("role", query.role);
      }
      if (query.status) {
        dbQuery = dbQuery.eq("status", query.status);
      }
      if (search) {
        dbQuery = dbQuery.or(
          `email.ilike.%${search}%,name.ilike.%${search}%,company.ilike.%${search}%`
        );
      }

      const { data, error, count } = await dbQuery
        .order(sortBy, { ascending })
        .range(fromIndex, toIndex);

      if (error) {
        throw new SupabaseAdminSa02Error(
          "server/supabase-database-unavailable",
          503,
          `Supabase profiles list failed: ${sanitizeSupabaseAdminError(error)}`
        );
      }

      const rows = (data ?? []) as Array<Record<string, unknown>>;
      const total = typeof count === "number" ? count : rows.length;
      const userIds = rows
        .map((r) => (typeof r.id === "string" ? r.id : ""))
        .filter((id) => id.length > 0);
      const subMap = await loadLatestSubscriptionsByUserIds(userIds);

      const items = rows.map((row) => {
        const id = typeof row.id === "string" ? row.id : "";
        return mapProfileRow(row, subMap.get(id) ?? null);
      });

      return {
        items,
        total,
        page,
        pageSize,
        totalPages: total === 0 ? 0 : Math.ceil(total / pageSize),
      };
    },

    async getUserDetail(userIdRaw: string): Promise<Sa02UserDetailPayload> {
      const userId = typeof userIdRaw === "string" ? userIdRaw.trim() : "";
      if (!UUID_REGEX.test(userId)) {
        throw new SupabaseAdminSa02Error(
          "admin/invalid-user-id",
          400,
          "Invalid target userId UUID."
        );
      }

      const { data: profileRow, error: profileErr } = await adminClient
        .from("profiles")
        .select(SAFE_PROFILE_SELECT)
        .eq("id", userId)
        .maybeSingle();

      if (profileErr) {
        throw new SupabaseAdminSa02Error(
          "server/supabase-database-unavailable",
          503,
          `Supabase profile detail lookup failed: ${sanitizeSupabaseAdminError(profileErr)}`
        );
      }
      if (!profileRow) {
        throw new SupabaseAdminSa02Error(
          "admin/user-not-found",
          404,
          "Target user profile not found."
        );
      }

      const [subsRes, connRes, usageRes] = await Promise.all([
        adminClient
          .from("subscriptions")
          .select(SAFE_SUBSCRIPTION_SELECT)
          .eq("user_id", userId)
          .order("updated_at", { ascending: false })
          .limit(5),
        adminClient
          .from("connection_logs")
          .select(SAFE_CONNECTION_LOG_SELECT, { count: "exact" })
          .eq("user_id", userId)
          .order("occurred_at", { ascending: false })
          .limit(5),
        adminClient
          .from("subscriber_usage")
          .select(SAFE_SUBSCRIBER_USAGE_SELECT, { count: "exact" })
          .eq("user_id", userId)
          .order("occurred_at", { ascending: false })
          .limit(5),
      ]);

      if (subsRes.error) {
        throw new SupabaseAdminSa02Error(
          "server/supabase-database-unavailable",
          503,
          `Supabase subscriptions detail lookup failed: ${sanitizeSupabaseAdminError(subsRes.error)}`
        );
      }
      if (connRes.error) {
        throw new SupabaseAdminSa02Error(
          "server/supabase-database-unavailable",
          503,
          `Supabase connection_logs detail lookup failed: ${sanitizeSupabaseAdminError(connRes.error)}`
        );
      }
      if (usageRes.error) {
        throw new SupabaseAdminSa02Error(
          "server/supabase-database-unavailable",
          503,
          `Supabase subscriber_usage detail lookup failed: ${sanitizeSupabaseAdminError(usageRes.error)}`
        );
      }

      const subscriptions = ((subsRes.data ?? []) as Array<Record<string, unknown>>).map(
        mapSubscriptionRow
      );
      const primarySub =
        subscriptions.find((s) => s.status === "active") ?? subscriptions[0] ?? null;

      const typedProfileRow = profileRow as Record<string, unknown>;
      const profileMap = new Map<string, Record<string, unknown>>([[userId, typedProfileRow]]);

      const recentConnectionLogs = (
        (connRes.data ?? []) as Array<Record<string, unknown>>
      ).map(mapConnectionLogRow);
      const recentUsageEvents = (
        (usageRes.data ?? []) as Array<Record<string, unknown>>
      ).map((row) => mapSubscriberUsageRow(row, profileMap));

      return {
        user: mapProfileRow(typedProfileRow, primarySub),
        subscriptions,
        recentConnectionLogs,
        connectionLogsTotal:
          typeof connRes.count === "number" ? connRes.count : recentConnectionLogs.length,
        recentUsageEvents,
        usageEventsTotal:
          typeof usageRes.count === "number" ? usageRes.count : recentUsageEvents.length,
      };
    },

    async updateUserStatus(input: {
      readonly actorSession: SupabaseVerifiedSession;
      readonly targetUserId: string;
      readonly nextStatus: unknown;
      readonly reason?: unknown;
      readonly forbiddenClientActorOverride?: unknown;
    }): Promise<{
      readonly user: Sa02UserAccountSummary;
      readonly previousStatus: Sa02ProfileStatus;
      readonly newStatus: Sa02ProfileStatus;
      readonly auditEventId: string | null;
    }> {
      if (
        input.forbiddenClientActorOverride !== undefined &&
        input.forbiddenClientActorOverride !== null &&
        String(input.forbiddenClientActorOverride).trim().length > 0
      ) {
        throw new SupabaseAdminSa02Error(
          "admin/forbidden-client-actor-override",
          403,
          "Forbidden: Actor identity cannot be supplied by client."
        );
      }

      if (!isVerifiedActiveSuperAdminSubject(input.actorSession)) {
        throw new SupabaseAdminSa02Error(
          "admin/unverified-actor-session",
          403,
          "Forbidden: Verified active super_admin session is required."
        );
      }

      const targetUserId =
        typeof input.targetUserId === "string" ? input.targetUserId.trim() : "";
      if (!UUID_REGEX.test(targetUserId)) {
        throw new SupabaseAdminSa02Error(
          "admin/invalid-user-id",
          400,
          "Invalid target userId UUID."
        );
      }

      if (!isValidSa02ProfileStatus(input.nextStatus)) {
        throw new SupabaseAdminSa02Error(
          "admin/invalid-status",
          400,
          `Invalid target status: ${String(input.nextStatus)}`
        );
      }
      const nextStatus = input.nextStatus;

      if (targetUserId.toLowerCase() === SA01_PROTECTED_SUPER_ADMIN_UUID) {
        throw new SupabaseAdminSa02Error(
          "auth/protected-super-admin-immutable",
          403,
          "Protected Super Admin account cannot be suspended, disabled, or revoked."
        );
      }

      if (targetUserId.toLowerCase() === input.actorSession.userId.trim().toLowerCase()) {
        throw new SupabaseAdminSa02Error(
          "admin/self-status-mutation-forbidden",
          403,
          "A Super Admin cannot alter their own account status."
        );
      }

      const { data: existingRow, error: fetchErr } = await adminClient
        .from("profiles")
        .select(SAFE_PROFILE_SELECT)
        .eq("id", targetUserId)
        .maybeSingle();

      if (fetchErr) {
        throw new SupabaseAdminSa02Error(
          "server/supabase-database-unavailable",
          503,
          `Supabase target profile lookup failed: ${sanitizeSupabaseAdminError(fetchErr)}`
        );
      }
      if (!existingRow) {
        throw new SupabaseAdminSa02Error(
          "admin/user-not-found",
          404,
          "Target user profile not found."
        );
      }

      const typedExisting = existingRow as Record<string, unknown>;
      if (
        isProtectedSuperAdminProfile({
          id: String(typedExisting.id ?? ""),
          email: String(typedExisting.email ?? ""),
          role: String(typedExisting.role ?? ""),
        })
      ) {
        throw new SupabaseAdminSa02Error(
          "auth/protected-super-admin-immutable",
          403,
          "Super Admin accounts cannot be suspended, disabled, or revoked."
        );
      }

      const currentStatus = isValidSa02ProfileStatus(typedExisting.status)
        ? typedExisting.status
        : "disabled";

      if (currentStatus === nextStatus) {
        throw new SupabaseAdminSa02Error(
          "admin/status-unchanged",
          400,
          `Account is already in '${nextStatus}' status.`
        );
      }

      if (!isAllowedProfileStatusTransition(currentStatus, nextStatus)) {
        throw new SupabaseAdminSa02Error(
          "admin/invalid-status-transition",
          400,
          `Transition from '${currentStatus}' to '${nextStatus}' is forbidden.`
        );
      }

      const nowIso = new Date().toISOString();
      const { data: updatedRow, error: updateErr } = await adminClient
        .from("profiles")
        .update({ status: nextStatus, updated_at: nowIso })
        .eq("id", targetUserId)
        .select(SAFE_PROFILE_SELECT)
        .maybeSingle();

      if (updateErr) {
        throw new SupabaseAdminSa02Error(
          "server/supabase-database-unavailable",
          503,
          `Supabase profiles status update failed: ${sanitizeSupabaseAdminError(updateErr)}`
        );
      }

      const typedUpdated = updatedRow as Record<string, unknown> | null;
      if (!typedUpdated || typedUpdated.status !== nextStatus) {
        throw new SupabaseAdminSa02Error(
          "admin/mutation-verification-failed",
          503,
          "Post-mutation verification failed: account status did not persist as expected."
        );
      }

      const safeReason = sanitizeObservabilityText(input.reason, 240);
      let auditRecord;
      try {
        auditRecord = await recordSupabaseAdminAuditEvent(adminClient, {
          actorSession: input.actorSession,
          targetUserId,
          eventType: "admin_account_status_updated",
          resourceType: "profiles",
          resourceId: targetUserId,
          severity: nextStatus === "revoked" ? "critical" : "warning",
          capability: "admin.accounts.manage",
          context: {
            previousStatus: currentStatus,
            newStatus: nextStatus,
            ...(safeReason ? { reason: safeReason } : {}),
          },
        });
      } catch (auditErr) {
        // Compensating rollback so no un-audited mutation remains persisted
        try {
          await adminClient
            .from("profiles")
            .update({ status: currentStatus, updated_at: new Date().toISOString() })
            .eq("id", targetUserId);
        } catch {
          // Best-effort rollback before failing closed
        }
        if (auditErr instanceof SupabaseAdminAuditError && auditErr.statusCode === 403) {
          throw new SupabaseAdminSa02Error(
            "admin/forbidden-client-actor-override",
            403,
            auditErr.message
          );
        }
        throw new SupabaseAdminSa02Error(
          "admin/audit-write-failed",
          503,
          "Account status change aborted because mandatory audit logging failed."
        );
      }

      const subMap = await loadLatestSubscriptionsByUserIds([targetUserId]);
      return {
        user: mapProfileRow(typedUpdated, subMap.get(targetUserId) ?? null),
        previousStatus: currentStatus,
        newStatus: nextStatus,
        auditEventId: auditRecord.id,
      };
    },

    async updateUserRole(input: {
      readonly actorSession: SupabaseVerifiedSession;
      readonly targetUserId: string;
      readonly nextRole: unknown;
      readonly reason?: unknown;
      readonly forbiddenClientActorOverride?: unknown;
    }): Promise<{
      readonly user: Sa02UserAccountSummary;
      readonly previousRole: Sa02ProfileRole;
      readonly newRole: Sa02ProfileRole;
      readonly auditEventId: string | null;
    }> {
      if (
        input.forbiddenClientActorOverride !== undefined &&
        input.forbiddenClientActorOverride !== null &&
        String(input.forbiddenClientActorOverride).trim().length > 0
      ) {
        throw new SupabaseAdminSa02Error(
          "admin/forbidden-client-actor-override",
          403,
          "Forbidden: Actor identity cannot be supplied by client."
        );
      }

      if (!isVerifiedActiveSuperAdminSubject(input.actorSession)) {
        throw new SupabaseAdminSa02Error(
          "admin/unverified-actor-session",
          403,
          "Forbidden: Verified active super_admin session is required."
        );
      }

      const targetUserId =
        typeof input.targetUserId === "string" ? input.targetUserId.trim() : "";
      if (!UUID_REGEX.test(targetUserId)) {
        throw new SupabaseAdminSa02Error(
          "admin/invalid-user-id",
          400,
          "Invalid target userId UUID."
        );
      }

      if (!isValidSa02ProfileRole(input.nextRole)) {
        throw new SupabaseAdminSa02Error(
          "admin/invalid-role",
          400,
          `Invalid target role: ${String(input.nextRole)}`
        );
      }
      const nextRole = input.nextRole;

      if (targetUserId.toLowerCase() === SA01_PROTECTED_SUPER_ADMIN_UUID) {
        throw new SupabaseAdminSa02Error(
          "auth/protected-super-admin-immutable",
          403,
          "The primary Super Admin account role is strictly immutable."
        );
      }

      if (nextRole === "super_admin") {
        throw new SupabaseAdminSa02Error(
          "auth/multiple-super-admins-forbidden",
          403,
          "Promoting or creating a second Super Admin account is strictly forbidden."
        );
      }

      if (targetUserId.toLowerCase() === input.actorSession.userId.trim().toLowerCase()) {
        throw new SupabaseAdminSa02Error(
          "auth/self-demotion-forbidden",
          403,
          "A Super Admin cannot demote their own account."
        );
      }

      const { data: existingRow, error: fetchErr } = await adminClient
        .from("profiles")
        .select(SAFE_PROFILE_SELECT)
        .eq("id", targetUserId)
        .maybeSingle();

      if (fetchErr) {
        throw new SupabaseAdminSa02Error(
          "server/supabase-database-unavailable",
          503,
          `Supabase target profile lookup failed: ${sanitizeSupabaseAdminError(fetchErr)}`
        );
      }
      if (!existingRow) {
        throw new SupabaseAdminSa02Error(
          "admin/user-not-found",
          404,
          "Target user profile not found."
        );
      }

      const typedExisting = existingRow as Record<string, unknown>;
      const existingEmail = String(typedExisting.email ?? "").trim().toLowerCase();
      const existingRole: Sa02ProfileRole = isValidSa02ProfileRole(typedExisting.role)
        ? typedExisting.role
        : "client";

      if (
        existingEmail === SA01_PROTECTED_SUPER_ADMIN_EMAIL ||
        existingRole === "super_admin"
      ) {
        throw new SupabaseAdminSa02Error(
          "auth/protected-super-admin-immutable",
          403,
          "Super Admin account role cannot be modified."
        );
      }

      if (existingRole === nextRole) {
        throw new SupabaseAdminSa02Error(
          "admin/role-unchanged",
          400,
          `Account already holds role '${nextRole}'.`
        );
      }

      const nowIso = new Date().toISOString();
      const { data: updatedRow, error: updateErr } = await adminClient
        .from("profiles")
        .update({ role: nextRole, updated_at: nowIso })
        .eq("id", targetUserId)
        .select(SAFE_PROFILE_SELECT)
        .maybeSingle();

      if (updateErr) {
        throw new SupabaseAdminSa02Error(
          "server/supabase-database-unavailable",
          503,
          `Supabase profiles role update failed: ${sanitizeSupabaseAdminError(updateErr)}`
        );
      }

      const typedUpdated = updatedRow as Record<string, unknown> | null;
      if (!typedUpdated || typedUpdated.role !== nextRole) {
        throw new SupabaseAdminSa02Error(
          "admin/mutation-verification-failed",
          503,
          "Post-mutation verification failed: account role did not persist as expected."
        );
      }

      const safeReason = sanitizeObservabilityText(input.reason, 240);
      let auditRecord;
      try {
        auditRecord = await recordSupabaseAdminAuditEvent(adminClient, {
          actorSession: input.actorSession,
          targetUserId,
          eventType: "admin_role_updated",
          resourceType: "profiles",
          resourceId: targetUserId,
          severity: "warning",
          capability: "admin.accounts.manage",
          context: {
            previousRole: existingRole,
            newRole: nextRole,
            ...(safeReason ? { reason: safeReason } : {}),
          },
        });
      } catch (auditErr) {
        try {
          await adminClient
            .from("profiles")
            .update({ role: existingRole, updated_at: new Date().toISOString() })
            .eq("id", targetUserId);
        } catch {
          // Best-effort rollback before failing closed
        }
        if (auditErr instanceof SupabaseAdminAuditError && auditErr.statusCode === 403) {
          throw new SupabaseAdminSa02Error(
            "admin/forbidden-client-actor-override",
            403,
            auditErr.message
          );
        }
        throw new SupabaseAdminSa02Error(
          "admin/audit-write-failed",
          503,
          "Account role change aborted because mandatory audit logging failed."
        );
      }

      const subMap = await loadLatestSubscriptionsByUserIds([targetUserId]);
      return {
        user: mapProfileRow(typedUpdated, subMap.get(targetUserId) ?? null),
        previousRole: existingRole,
        newRole: nextRole,
        auditEventId: auditRecord.id,
      };
    },

    async listConnectionLogs(
      query: Sa02ConnectionLogsQuery = {}
    ): Promise<Sa02ConnectionLogsPayload> {
      const { page, pageSize, fromIndex, toIndex } = normalizePagination(
        query.page,
        query.pageSize
      );
      const search = sanitizeSearchTerm(query.search);

      if (
        query.status !== undefined &&
        query.status !== "" &&
        query.status !== "success" &&
        query.status !== "failed"
      ) {
        throw new SupabaseAdminSa02Error(
          "admin/invalid-query",
          400,
          `Invalid connection log status: ${String(query.status)}`
        );
      }

      if (query.role !== undefined && query.role !== "" && !isValidSa02ProfileRole(query.role)) {
        throw new SupabaseAdminSa02Error(
          "admin/invalid-query",
          400,
          `Invalid role filter: ${String(query.role)}`
        );
      }

      let userIdFilter: string | null = null;
      if (query.userId !== undefined && query.userId !== "") {
        const cleanedUid = query.userId.trim();
        if (!UUID_REGEX.test(cleanedUid)) {
          throw new SupabaseAdminSa02Error(
            "admin/invalid-user-id",
            400,
            "Invalid userId filter UUID."
          );
        }
        userIdFilter = cleanedUid;
      }

      const fromIso = validateIsoDateParam(query.from, "from");
      const toIso = validateIsoDateParam(query.to, "to");
      const ascending = query.sortDir === "asc";

      let dbQuery = adminClient
        .from("connection_logs")
        .select(SAFE_CONNECTION_LOG_SELECT, { count: "exact" });

      if (query.status) {
        dbQuery = dbQuery.eq("status", query.status);
      }
      if (query.role) {
        dbQuery = dbQuery.eq("user_role", query.role);
      }
      if (userIdFilter) {
        dbQuery = dbQuery.eq("user_id", userIdFilter);
      }
      if (fromIso) {
        dbQuery = dbQuery.gte("occurred_at", fromIso);
      }
      if (toIso) {
        dbQuery = dbQuery.lte("occurred_at", toIso);
      }
      if (search) {
        dbQuery = dbQuery.or(
          `user_email.ilike.%${search}%,user_name.ilike.%${search}%,ip_address.ilike.%${search}%,device.ilike.%${search}%`
        );
      }

      const { data, error, count } = await dbQuery
        .order("occurred_at", { ascending })
        .range(fromIndex, toIndex);

      if (error) {
        throw new SupabaseAdminSa02Error(
          "server/supabase-database-unavailable",
          503,
          `Supabase connection_logs list failed: ${sanitizeSupabaseAdminError(error)}`
        );
      }

      const rows = (data ?? []) as Array<Record<string, unknown>>;
      const total = typeof count === "number" ? count : rows.length;

      return {
        items: rows.map(mapConnectionLogRow),
        total,
        page,
        pageSize,
        totalPages: total === 0 ? 0 : Math.ceil(total / pageSize),
      };
    },

    async listSubscriberUsage(
      query: Sa02SubscriberUsageQuery = {}
    ): Promise<Sa02SubscriberUsagePayload> {
      const { page, pageSize, fromIndex, toIndex } = normalizePagination(
        query.page,
        query.pageSize
      );
      const search = sanitizeSearchTerm(query.search);
      const moduleFilter =
        typeof query.module === "string" ? query.module.trim().slice(0, 64) : "";

      let userIdFilter: string | null = null;
      if (query.userId !== undefined && query.userId !== "") {
        const cleanedUid = query.userId.trim();
        if (!UUID_REGEX.test(cleanedUid)) {
          throw new SupabaseAdminSa02Error(
            "admin/invalid-user-id",
            400,
            "Invalid userId filter UUID."
          );
        }
        userIdFilter = cleanedUid;
      }

      const fromIso = validateIsoDateParam(query.from, "from");
      const toIso = validateIsoDateParam(query.to, "to");
      const ascending = query.sortDir === "asc";

      const applyFilters = (q: any) => {
        let filtered = q;
        if (moduleFilter) {
          filtered = filtered.eq("module", moduleFilter);
        }
        if (userIdFilter) {
          filtered = filtered.eq("user_id", userIdFilter);
        }
        if (fromIso) {
          filtered = filtered.gte("occurred_at", fromIso);
        }
        if (toIso) {
          filtered = filtered.lte("occurred_at", toIso);
        }
        if (search) {
          filtered = filtered.or(
            `user_email.ilike.%${search}%,action.ilike.%${search}%,module.ilike.%${search}%,details.ilike.%${search}%`
          );
        }
        return filtered;
      };

      const pagedQuery = applyFilters(
        adminClient
          .from("subscriber_usage")
          .select(SAFE_SUBSCRIBER_USAGE_SELECT, { count: "exact" })
      );

      const { data, error, count } = await pagedQuery
        .order("occurred_at", { ascending })
        .range(fromIndex, toIndex);

      if (error) {
        throw new SupabaseAdminSa02Error(
          "server/supabase-database-unavailable",
          503,
          `Supabase subscriber_usage list failed: ${sanitizeSupabaseAdminError(error)}`
        );
      }

      const rows = (data ?? []) as Array<Record<string, unknown>>;
      const total = typeof count === "number" ? count : rows.length;

      if (total === 0) {
        return {
          hasData: false,
          items: [],
          total: 0,
          page,
          pageSize,
          totalPages: 0,
          aggregations: null,
        };
      }

      // Aggregations strictly computed from real filtered rows (max 1000 rows sample)
      let summaryRows: Array<Record<string, unknown>> = rows;
      if (total > rows.length || page > 1) {
        const aggQuery = applyFilters(
          adminClient
            .from("subscriber_usage")
            .select("user_id, user_email, module, occurred_at")
        );
        const aggRes = await aggQuery
          .order("occurred_at", { ascending: false })
          .range(0, 999);

        if (aggRes.error) {
          throw new SupabaseAdminSa02Error(
            "server/supabase-database-unavailable",
            503,
            `Supabase subscriber_usage aggregation failed: ${sanitizeSupabaseAdminError(aggRes.error)}`
          );
        }
        summaryRows = (aggRes.data ?? []) as Array<Record<string, unknown>>;
      }

      const distinctUserIds = new Set<string>();
      for (const r of rows) {
        if (typeof r.user_id === "string" && r.user_id) distinctUserIds.add(r.user_id);
      }
      for (const r of summaryRows) {
        if (typeof r.user_id === "string" && r.user_id) distinctUserIds.add(r.user_id);
      }

      const profileMap = new Map<string, Record<string, unknown>>();
      if (distinctUserIds.size > 0) {
        const { data: profilesData, error: profilesErr } = await adminClient
          .from("profiles")
          .select(
            "id, email, name, role, account_type, subscription_plan, status, projects_count, storage_used_kb"
          )
          .in("id", [...distinctUserIds]);

        if (profilesErr) {
          throw new SupabaseAdminSa02Error(
            "server/supabase-database-unavailable",
            503,
            `Supabase profiles enrichment failed: ${sanitizeSupabaseAdminError(profilesErr)}`
          );
        }

        for (const p of (profilesData ?? []) as Array<Record<string, unknown>>) {
          if (typeof p.id === "string") {
            profileMap.set(p.id, p);
          }
        }
      }

      const items = rows.map((row) => mapSubscriberUsageRow(row, profileMap));

      const moduleCounts = new Map<string, number>();
      const userStats = new Map<
        string,
        {
          userId: string;
          userEmail: string;
          eventsCount: number;
          lastOccurredAt: string | null;
        }
      >();

      for (const r of summaryRows) {
        const mod = sanitizeObservabilityText(r.module, 64) ?? "unknown";
        moduleCounts.set(mod, (moduleCounts.get(mod) ?? 0) + 1);

        const uid = typeof r.user_id === "string" ? r.user_id : "";
        if (!uid) continue;
        const email = sanitizeObservabilityText(r.user_email, 320) ?? "";
        const occurredAt = typeof r.occurred_at === "string" ? r.occurred_at : null;
        const current = userStats.get(uid);
        if (!current) {
          userStats.set(uid, {
            userId: uid,
            userEmail: email,
            eventsCount: 1,
            lastOccurredAt: occurredAt,
          });
        } else {
          current.eventsCount += 1;
          if (
            occurredAt &&
            (!current.lastOccurredAt || occurredAt > current.lastOccurredAt)
          ) {
            current.lastOccurredAt = occurredAt;
          }
        }
      }

      const moduleBreakdown: Sa02UsageModuleBreakdown[] = [...moduleCounts.entries()]
        .map(([module, eventsCount]) => ({ module, eventsCount }))
        .sort((a, b) => b.eventsCount - a.eventsCount || a.module.localeCompare(b.module));

      const topUsers: Sa02UsageUserSummary[] = [...userStats.values()]
        .sort(
          (a, b) =>
            b.eventsCount - a.eventsCount || a.userEmail.localeCompare(b.userEmail)
        )
        .slice(0, 25)
        .map((u) => {
          const p = profileMap.get(u.userId);
          return {
            userId: u.userId,
            userEmail: u.userEmail,
            name: p ? sanitizeObservabilityText(p.name, 120) : null,
            accountType: p && typeof p.account_type === "string" ? p.account_type : null,
            subscriptionPlan:
              p && typeof p.subscription_plan === "string" ? p.subscription_plan : null,
            status: p && typeof p.status === "string" ? p.status : null,
            projectsCount:
              p && typeof p.projects_count === "number" ? p.projects_count : null,
            storageUsedKb:
              p && typeof p.storage_used_kb === "number" ? p.storage_used_kb : null,
            eventsCount: u.eventsCount,
            lastOccurredAt: u.lastOccurredAt,
          };
        });

      return {
        hasData: true,
        items,
        total,
        page,
        pageSize,
        totalPages: Math.ceil(total / pageSize),
        aggregations: {
          totalEvents: total,
          distinctUsers: userStats.size,
          distinctModules: moduleBreakdown.length,
          isSampled: total > 1000,
          moduleBreakdown,
          topUsers,
        },
      };
    },
  };
}

export type SupabaseSuperAdminSa02Service = ReturnType<
  typeof createSupabaseSuperAdminSa02Service
>;
