/**
 * ============================================================================
 * ORTHOGONAL PD&I STUDIO — SA-04 / CLARITY 04-C.2
 * Client API navigateur sécurisé pour la section Super Admin Clarity :
 * - GET  /api/admin/supabase/clarity
 * - POST /api/admin/supabase/clarity/verify
 * - POST /api/admin/supabase/clarity/sync
 *
 * Zéro import serveur, zéro clé API Clarity, zéro contournement du consentement.
 * ============================================================================
 */

import type {
  ClarityExportDimension,
  ClarityExportNumOfDays,
  Sa04ClarityStatusResponse,
} from "../pdi/superadmin/sa04ClarityFoundation";
import {
  getSupabaseAccessToken,
  PdiSupabaseAuthError,
  sanitizeSupabaseAuthErrorText,
  type SupabaseAuthDependencies,
} from "./supabaseAuth";

export interface Sa04ClientClarityMutationResponse {
  readonly ok: true;
  readonly status: Sa04ClarityStatusResponse;
  readonly auditRecorded: boolean;
  readonly auditEventId: string | null;
}

export interface Sa04ClaritySyncPayload {
  readonly numOfDays?: ClarityExportNumOfDays;
  readonly dimension1?: ClarityExportDimension | null;
  readonly reason?: string;
}

async function callClarityAdminApi<T>(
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
      "Unable to reach the Super Admin Clarity server.",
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
          "Unable to reach the Super Admin Clarity server.",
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
          : "clarity/request-failed";
    const rawMsg =
      typeof body.error === "string"
        ? sanitizeSupabaseAuthErrorText(body.error)
        : "Clarity administration request rejected by server.";
    throw new PdiSupabaseAuthError(rawMsg, code, response.status);
  }

  return body as T;
}

export function fetchSa04ClarityStatus(
  deps: SupabaseAuthDependencies = {}
): Promise<Sa04ClarityStatusResponse> {
  return callClarityAdminApi<Sa04ClarityStatusResponse>(
    "/api/admin/supabase/clarity",
    { method: "GET" },
    deps
  );
}

export function verifySa04ClarityConfig(
  payload: { readonly reason?: string } = {},
  deps: SupabaseAuthDependencies = {}
): Promise<Sa04ClientClarityMutationResponse> {
  return callClarityAdminApi<Sa04ClientClarityMutationResponse>(
    "/api/admin/supabase/clarity/verify",
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
    deps
  );
}

export function syncSa04ClarityInsights(
  payload: Sa04ClaritySyncPayload = {},
  deps: SupabaseAuthDependencies = {}
): Promise<Sa04ClientClarityMutationResponse> {
  return callClarityAdminApi<Sa04ClientClarityMutationResponse>(
    "/api/admin/supabase/clarity/sync",
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
    deps
  );
}
