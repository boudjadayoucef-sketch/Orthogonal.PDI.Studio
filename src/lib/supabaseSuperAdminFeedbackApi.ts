/**
 * ============================================================================
 * ORTHOGONAL PD&I STUDIO — SA-04 LOT 03 (WORKFLOW 4.3)
 * Client API navigateur sécurisé pour la gestion des retours utilisateurs :
 * - GET   /api/admin/supabase/feedback
 * - GET   /api/admin/supabase/feedback/:id
 * - PATCH /api/admin/supabase/feedback/:id
 *
 * Aucun import serveur, aucune clé secrète, aucun `service_role`,
 * aucun stockage navigateur persistant côté client.
 * ============================================================================
 */

import type {
  Sa04FeedbackCategory,
  Sa04FeedbackStatus,
} from "../pdi/superadmin/sa04FeedbackFoundation";
import {
  getSupabaseAccessToken,
  PdiSupabaseAuthError,
  sanitizeSupabaseAuthErrorText,
  type SupabaseAuthDependencies,
} from "./supabaseAuth";

export interface Sa04ClientFeedbackItem {
  readonly id: string;
  readonly userId: string;
  readonly userEmail: string;
  readonly userName: string | null;
  readonly userRole: string | null;
  readonly userProfileStatus: string | null;
  readonly category: Sa04FeedbackCategory | string;
  readonly rating: number;
  readonly title: string;
  readonly message: string;
  readonly status: Sa04FeedbackStatus | string;
  readonly adminNotes: string | null;
  readonly createdAt: string | null;
  readonly updatedAt: string | null;
  readonly versionToken: string;
  readonly allowedNextStatuses: readonly Sa04FeedbackStatus[];
}

export interface Sa04ClientFeedbackAggregations {
  readonly totalFeedback: number;
  readonly averageRating: number | null;
  readonly isSampled: boolean;
  readonly byStatus: Readonly<Record<Sa04FeedbackStatus, number>>;
  readonly byCategory: Readonly<Record<Sa04FeedbackCategory, number>>;
}

export interface Sa04ClientFeedbackListResponse {
  readonly ok: true;
  readonly hasData: boolean;
  readonly items: readonly Sa04ClientFeedbackItem[];
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
  readonly totalPages: number;
  readonly aggregations: Sa04ClientFeedbackAggregations | null;
}

export interface Sa04ClientFeedbackDetailResponse {
  readonly ok: true;
  readonly feedback: Sa04ClientFeedbackItem;
  readonly profile: {
    readonly id: string;
    readonly email: string;
    readonly name: string;
    readonly displayName: string | null;
    readonly role: string;
    readonly status: string;
    readonly accountType: string;
    readonly subscriptionPlan: string;
    readonly company: string | null;
    readonly country: string | null;
    readonly countryCode: string | null;
  } | null;
}

export interface Sa04FeedbackListParams {
  readonly search?: string;
  readonly category?: string;
  readonly status?: string;
  readonly rating?: string | number;
  readonly sortDir?: "asc" | "desc";
  readonly page?: number;
  readonly pageSize?: number;
}

export interface Sa04ClientFeedbackUpdatePayload {
  readonly status?: Sa04FeedbackStatus;
  readonly adminNotes?: string | null;
  readonly expectedUpdatedAt?: string | null;
  readonly expectedVersionToken?: string | null;
  readonly reason?: string;
}

export interface Sa04ClientFeedbackUpdateResponse {
  readonly ok: true;
  readonly feedback: Sa04ClientFeedbackItem;
  readonly auditRecorded: boolean;
  readonly auditEventId: string | null;
  readonly previousStatus: Sa04FeedbackStatus | string;
}

async function callFeedbackAdminApi<T>(
  path: string,
  init: RequestInit,
  deps: SupabaseAuthDependencies = {}
): Promise<T> {
  const token = await getSupabaseAccessToken(false, deps);
  if (!token) {
    throw new PdiSupabaseAuthError(
      "Missing or expired Supabase authentication session.",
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
      "Unable to reach the Super Admin Feedback server.",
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
          "Unable to reach the Super Admin Feedback server.",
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
          : "feedback/request-failed";
    const rawMsg =
      typeof body.error === "string"
        ? sanitizeSupabaseAuthErrorText(body.error)
        : "Feedback administration request rejected by server.";
    throw new PdiSupabaseAuthError(rawMsg, code, response.status);
  }

  return body as T;
}

function buildFeedbackQueryString(params: Sa04FeedbackListParams = {}): string {
  const qs = new URLSearchParams();
  if (params.search && params.search.trim().length > 0) {
    qs.set("search", params.search.trim());
  }
  if (params.category && params.category !== "all") {
    qs.set("category", params.category);
  }
  if (params.status && params.status !== "all") {
    qs.set("status", params.status);
  }
  if (
    params.rating !== undefined &&
    params.rating !== null &&
    String(params.rating).trim() !== "" &&
    String(params.rating).trim() !== "all"
  ) {
    qs.set("rating", String(params.rating));
  }
  if (params.sortDir) {
    qs.set("sortDir", params.sortDir);
  }
  if (params.page !== undefined) {
    qs.set("page", String(params.page));
  }
  if (params.pageSize !== undefined) {
    qs.set("pageSize", String(params.pageSize));
  }
  const encoded = qs.toString();
  return encoded ? `?${encoded}` : "";
}

export function fetchSa04FeedbackList(
  params: Sa04FeedbackListParams = {},
  deps: SupabaseAuthDependencies = {}
): Promise<Sa04ClientFeedbackListResponse> {
  const qs = buildFeedbackQueryString(params);
  return callFeedbackAdminApi<Sa04ClientFeedbackListResponse>(
    `/api/admin/supabase/feedback${qs}`,
    { method: "GET" },
    deps
  );
}

export function fetchSa04FeedbackDetail(
  feedbackId: string,
  deps: SupabaseAuthDependencies = {}
): Promise<Sa04ClientFeedbackDetailResponse> {
  return callFeedbackAdminApi<Sa04ClientFeedbackDetailResponse>(
    `/api/admin/supabase/feedback/${encodeURIComponent(feedbackId)}`,
    { method: "GET" },
    deps
  );
}

export function updateSa04Feedback(
  feedbackId: string,
  payload: Sa04ClientFeedbackUpdatePayload,
  deps: SupabaseAuthDependencies = {}
): Promise<Sa04ClientFeedbackUpdateResponse> {
  return callFeedbackAdminApi<Sa04ClientFeedbackUpdateResponse>(
    `/api/admin/supabase/feedback/${encodeURIComponent(feedbackId)}`,
    {
      method: "PATCH",
      body: JSON.stringify(payload),
    },
    deps
  );
}
