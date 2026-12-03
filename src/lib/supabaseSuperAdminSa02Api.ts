/**
 * ============================================================================
 * ORTHOGONAL PD&I STUDIO — SA-02 (WORKFLOW 4.3)
 * Client API navigateur sécurisé pour la console Super Admin Supabase :
 * - Users & Accounts (`GET/POST /api/admin/supabase/users*`)
 * - Login Journal (`GET /api/admin/supabase/connection-logs`)
 * - Subscriber Usage (`GET /api/admin/supabase/subscriber-usage`)
 *
 * Aucun import serveur, aucune clé secrète, aucun stockage navigateur non sécurisé,
 * aucune lecture des métadonnées auth non autorisées.
 * ============================================================================
 */

import type {
  Sa02MutableProfileRole,
  Sa02ProfileRole,
  Sa02ProfileStatus,
} from "../pdi/superadmin/supabaseSuperAdminFoundation";
import {
  getSupabaseAccessToken,
  PdiSupabaseAuthError,
  sanitizeSupabaseAuthErrorText,
  type SupabaseAuthDependencies,
} from "./supabaseAuth";

export interface Sa02ClientSubscriptionSummary {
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

export interface Sa02ClientUserAccount {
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
  readonly subscription: Sa02ClientSubscriptionSummary | null;
}

export interface Sa02ClientUsersListResponse {
  readonly items: readonly Sa02ClientUserAccount[];
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
  readonly totalPages: number;
}

export interface Sa02ClientConnectionLog {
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

export interface Sa02ClientConnectionLogsResponse {
  readonly items: readonly Sa02ClientConnectionLog[];
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
  readonly totalPages: number;
}

export interface Sa02ClientSubscriberUsageEvent {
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

export interface Sa02ClientSubscriberUsageAggregations {
  readonly totalEvents: number;
  readonly distinctUsers: number;
  readonly distinctModules: number;
  readonly isSampled: boolean;
  readonly moduleBreakdown: ReadonlyArray<{
    readonly module: string;
    readonly eventsCount: number;
  }>;
  readonly topUsers: ReadonlyArray<{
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
  }>;
}

export interface Sa02ClientSubscriberUsageResponse {
  readonly hasData: boolean;
  readonly items: readonly Sa02ClientSubscriberUsageEvent[];
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
  readonly totalPages: number;
  readonly aggregations: Sa02ClientSubscriberUsageAggregations | null;
}

export interface Sa02ClientUserDetailResponse {
  readonly user: Sa02ClientUserAccount;
  readonly subscriptions: readonly Sa02ClientSubscriptionSummary[];
  readonly recentConnectionLogs: readonly Sa02ClientConnectionLog[];
  readonly connectionLogsTotal: number;
  readonly recentUsageEvents: readonly Sa02ClientSubscriberUsageEvent[];
  readonly usageEventsTotal: number;
}

export interface Sa02UsersQueryParams {
  readonly search?: string;
  readonly role?: string;
  readonly status?: string;
  readonly sortBy?: string;
  readonly sortDir?: "asc" | "desc";
  readonly page?: number;
  readonly pageSize?: number;
}

export interface Sa02ConnectionLogsQueryParams {
  readonly search?: string;
  readonly status?: string;
  readonly role?: string;
  readonly userId?: string;
  readonly from?: string;
  readonly to?: string;
  readonly sortDir?: "asc" | "desc";
  readonly page?: number;
  readonly pageSize?: number;
}

export interface Sa02SubscriberUsageQueryParams {
  readonly search?: string;
  readonly module?: string;
  readonly userId?: string;
  readonly from?: string;
  readonly to?: string;
  readonly sortDir?: "asc" | "desc";
  readonly page?: number;
  readonly pageSize?: number;
}

function buildQueryString(params: Record<string, string | number | undefined>): string {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null) continue;
    const str = String(v).trim();
    if (str.length > 0) {
      qs.set(k, str);
    }
  }
  const encoded = qs.toString();
  return encoded ? `?${encoded}` : "";
}

async function callAuthorizedAdminApi<T>(
  url: string,
  init: { method: "GET" | "POST"; body?: Record<string, unknown> },
  deps: SupabaseAuthDependencies = {}
): Promise<T> {
  const token = await getSupabaseAccessToken(false, deps);
  if (!token) {
    throw new PdiSupabaseAuthError(
      "Missing or expired Supabase session.",
      "auth/missing-token",
      401
    );
  }

  const fetchFn = deps.fetchImpl ?? fetch;
  const doFetch = async (bearerToken: string): Promise<Response> => {
    try {
      return await fetchFn(url, {
        method: init.method,
        headers: {
          Authorization: `Bearer ${bearerToken}`,
          Accept: "application/json",
          ...(init.body ? { "Content-Type": "application/json" } : {}),
        },
        ...(init.body ? { body: JSON.stringify(init.body) } : {}),
        cache: "no-store",
      });
    } catch {
      throw new PdiSupabaseAuthError(
        "Network error while contacting Supabase admin server.",
        "server/network-error",
        503
      );
    }
  };

  let response = await doFetch(token);
  if (response.status === 401) {
    const refreshed = await getSupabaseAccessToken(true, deps);
    if (refreshed) {
      response = await doFetch(refreshed);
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
        : response.status === 401
          ? "auth/unauthorized"
          : response.status === 403
            ? "auth/forbidden-super-admin"
            : "server/admin-request-failed";
    const rawMsg =
      typeof body.error === "string"
        ? sanitizeSupabaseAuthErrorText(body.error)
        : "Super Admin request rejected by server.";
    throw new PdiSupabaseAuthError(rawMsg, code, response.status);
  }

  return body as unknown as T;
}

export async function fetchSupabaseAdminUsers(
  params: Sa02UsersQueryParams = {},
  deps: SupabaseAuthDependencies = {}
): Promise<Sa02ClientUsersListResponse> {
  const qs = buildQueryString({
    search: params.search,
    role: params.role,
    status: params.status,
    sortBy: params.sortBy,
    sortDir: params.sortDir,
    page: params.page,
    pageSize: params.pageSize,
  });
  return callAuthorizedAdminApi<Sa02ClientUsersListResponse>(
    `/api/admin/supabase/users${qs}`,
    { method: "GET" },
    deps
  );
}

export async function fetchSupabaseAdminUserDetail(
  userId: string,
  deps: SupabaseAuthDependencies = {}
): Promise<Sa02ClientUserDetailResponse> {
  return callAuthorizedAdminApi<Sa02ClientUserDetailResponse>(
    `/api/admin/supabase/users/${encodeURIComponent(userId)}`,
    { method: "GET" },
    deps
  );
}

export async function updateSupabaseAdminUserStatus(
  userId: string,
  payload: { readonly status: Sa02ProfileStatus; readonly reason?: string },
  deps: SupabaseAuthDependencies = {}
): Promise<{
  readonly user: Sa02ClientUserAccount;
  readonly previousStatus: Sa02ProfileStatus;
  readonly newStatus: Sa02ProfileStatus;
  readonly auditEventId: string | null;
}> {
  return callAuthorizedAdminApi(
    `/api/admin/supabase/users/${encodeURIComponent(userId)}/status`,
    { method: "POST", body: payload },
    deps
  );
}

export async function updateSupabaseAdminUserRole(
  userId: string,
  payload: { readonly role: Sa02MutableProfileRole; readonly reason?: string },
  deps: SupabaseAuthDependencies = {}
): Promise<{
  readonly user: Sa02ClientUserAccount;
  readonly previousRole: Sa02ProfileRole;
  readonly newRole: Sa02ProfileRole;
  readonly auditEventId: string | null;
}> {
  return callAuthorizedAdminApi(
    `/api/admin/supabase/users/${encodeURIComponent(userId)}/role`,
    { method: "POST", body: payload },
    deps
  );
}

export async function fetchSupabaseAdminConnectionLogs(
  params: Sa02ConnectionLogsQueryParams = {},
  deps: SupabaseAuthDependencies = {}
): Promise<Sa02ClientConnectionLogsResponse> {
  const qs = buildQueryString({
    search: params.search,
    status: params.status,
    role: params.role,
    userId: params.userId,
    from: params.from,
    to: params.to,
    sortDir: params.sortDir,
    page: params.page,
    pageSize: params.pageSize,
  });
  return callAuthorizedAdminApi<Sa02ClientConnectionLogsResponse>(
    `/api/admin/supabase/connection-logs${qs}`,
    { method: "GET" },
    deps
  );
}

export async function fetchSupabaseAdminSubscriberUsage(
  params: Sa02SubscriberUsageQueryParams = {},
  deps: SupabaseAuthDependencies = {}
): Promise<Sa02ClientSubscriberUsageResponse> {
  const qs = buildQueryString({
    search: params.search,
    module: params.module,
    userId: params.userId,
    from: params.from,
    to: params.to,
    sortDir: params.sortDir,
    page: params.page,
    pageSize: params.pageSize,
  });
  return callAuthorizedAdminApi<Sa02ClientSubscriberUsageResponse>(
    `/api/admin/supabase/subscriber-usage${qs}`,
    { method: "GET" },
    deps
  );
}
