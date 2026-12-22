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
  validateSa04StorageReadOnlyPayload,
  type Sa04StorageDeletionState,
  type Sa04StorageFileKind,
  type Sa04StorageReadOnlyPayload,
  type Sa04StorageSortBy,
  type Sa04StorageSortDir,
} from "../pdi/superadmin/sa04StorageFoundation";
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

export interface Sa04ClientStorageQueryParams {
  readonly page?: number;
  readonly pageSize?: number;
  readonly search?: string;
  readonly deletionState?: Sa04StorageDeletionState | "";
  readonly fileKind?: Sa04StorageFileKind | "";
  readonly hasError?: boolean | null;
  readonly projectId?: string;
  readonly ownerId?: string;
  readonly sortBy?: Sa04StorageSortBy;
  readonly sortDir?: Sa04StorageSortDir;
}

export async function fetchSa04StorageOverview(
  params: Sa04ClientStorageQueryParams = {},
  deps: SupabaseAuthDependencies = {}
): Promise<Sa04StorageReadOnlyPayload> {
  const qs = new URLSearchParams();
  if (typeof params.page === "number") qs.set("page", String(params.page));
  if (typeof params.pageSize === "number") {
    qs.set("pageSize", String(params.pageSize));
  }
  if (typeof params.search === "string" && params.search.trim().length > 0) {
    qs.set("search", params.search.trim());
  }
  if (params.deletionState) {
    qs.set("deletionState", params.deletionState);
  }
  if (params.fileKind) {
    qs.set("fileKind", params.fileKind);
  }
  if (typeof params.hasError === "boolean") {
    qs.set("hasError", String(params.hasError));
  }
  if (typeof params.projectId === "string" && params.projectId.trim().length > 0) {
    qs.set("projectId", params.projectId.trim());
  }
  if (typeof params.ownerId === "string" && params.ownerId.trim().length > 0) {
    qs.set("ownerId", params.ownerId.trim());
  }
  if (params.sortBy) {
    qs.set("sortBy", params.sortBy);
  }
  if (params.sortDir) {
    qs.set("sortDir", params.sortDir);
  }

  const queryString = qs.toString();
  const path = queryString
    ? `/api/admin/supabase/storage?${queryString}`
    : "/api/admin/supabase/storage";

  const rawBody = await callSettingsAdminApi<Record<string, unknown>>(
    path,
    { method: "GET" },
    deps
  );

  const validated = validateSa04StorageReadOnlyPayload(rawBody);
  if (!validated) {
    throw new PdiSupabaseAuthError(
      "Server returned an invalid read-only storage payload.",
      "storage/invalid-payload",
      502
    );
  }

  return validated;
}
