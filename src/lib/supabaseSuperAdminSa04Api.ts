/**
 * ============================================================================
 * ORTHOGONAL PD&I STUDIO — SA-04 LOT 02 (WORKFLOW 4.3)
 * Client API navigateur sécurisé pour Settings & Country Restrictions :
 * - GET /api/admin/supabase/settings
 * - PUT /api/admin/supabase/settings/:key
 *
 * Aucun import serveur, aucune clé secrète, aucun `service_role`,
 * aucun stockage navigateur persistant côté client.
 * ============================================================================
 */

import type {
  Sa04AllowedSettingKey,
  Sa04CountryRestrictionsValue,
  Sa04SettingsConfigSourceStatus,
} from "../pdi/superadmin/sa04SettingsFoundation";
import {
  getSupabaseAccessToken,
  PdiSupabaseAuthError,
  sanitizeSupabaseAuthErrorText,
  type SupabaseAuthDependencies,
} from "./supabaseAuth";

export interface Sa04ClientSettingItem {
  readonly key: Sa04AllowedSettingKey;
  readonly titleEn: string;
  readonly titleFr: string;
  readonly descriptionEn: string;
  readonly descriptionFr: string;
  readonly value: Sa04CountryRestrictionsValue | null;
  readonly isPublic: boolean;
  readonly updatedBy: string | null;
  readonly updatedByEmail: string | null;
  readonly createdAt: string | null;
  readonly updatedAt: string | null;
  readonly sourceStatus: Sa04SettingsConfigSourceStatus;
  readonly validationError: string | null;
  readonly schemaVersion: 1;
}

export interface Sa04ClientSettingsListResponse {
  readonly ok: true;
  readonly allowedKeys: readonly Sa04AllowedSettingKey[];
  readonly items: readonly Sa04ClientSettingItem[];
  readonly hasInvalidConfig: boolean;
}

export interface Sa04ClientUpdateSettingPayload {
  readonly value: Sa04CountryRestrictionsValue;
  readonly isPublic?: boolean;
  readonly reason?: string;
}

export interface Sa04ClientUpdateSettingResponse {
  readonly ok: true;
  readonly setting: Sa04ClientSettingItem;
  readonly auditRecorded: boolean;
  readonly auditEventId: string | null;
  readonly previousSourceStatus: Sa04SettingsConfigSourceStatus;
}

async function callSettingsAdminApi<T>(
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
      "Unable to reach the Super Admin Settings server.",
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
          "Unable to reach the Super Admin Settings server.",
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
          : "settings/request-failed";
    const rawMsg =
      typeof body.error === "string"
        ? sanitizeSupabaseAuthErrorText(body.error)
        : "Administrative settings request rejected by server.";
    throw new PdiSupabaseAuthError(rawMsg, code, response.status);
  }

  return body as T;
}

export function fetchSa04Settings(
  deps: SupabaseAuthDependencies = {}
): Promise<Sa04ClientSettingsListResponse> {
  return callSettingsAdminApi<Sa04ClientSettingsListResponse>(
    "/api/admin/supabase/settings",
    { method: "GET" },
    deps
  );
}

export function updateSa04Setting(
  key: Sa04AllowedSettingKey,
  payload: Sa04ClientUpdateSettingPayload,
  deps: SupabaseAuthDependencies = {}
): Promise<Sa04ClientUpdateSettingResponse> {
  return callSettingsAdminApi<Sa04ClientUpdateSettingResponse>(
    `/api/admin/supabase/settings/${encodeURIComponent(key)}`,
    {
      method: "PUT",
      body: JSON.stringify(payload),
    },
    deps
  );
}
