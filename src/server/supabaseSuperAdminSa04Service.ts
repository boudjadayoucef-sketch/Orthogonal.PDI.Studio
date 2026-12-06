/**
 * ============================================================================
 * ORTHOGONAL PD&I STUDIO — SA-04 LOT 02 (WORKFLOW 4.3)
 * Service serveur autoritatif de gestion des paramètres & restrictions pays :
 * - Lecture / validation stricte de `public.app_settings`
 * - Whitelist explicite (`country_restrictions`)
 * - Rejet des secrets, coercitions silencieuses et surcharges acteur
 * - Journalisation fail-closed dans `public.audit_logs` avec compensation rollback
 * - Résolution canonique des 4 états pour /api/public/countries, register & orders
 *
 * Module 100 % portable Node.js : zéro SDK Vercel, zéro lecture `process.env`.
 * ============================================================================
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import { isVerifiedActiveSuperAdminSubject } from "../pdi/superadmin/supabaseSuperAdminFoundation.js";
import {
  cloneDefaultCountryRestrictionsValue,
  findSensitiveSettingViolation,
  isAllowedSa04SettingKey,
  isPlainRecord,
  isSa04ValidationFailure,
  normalizeCanonicalCountryCode,
  resolveSa04CountryFromCatalog,
  resolveSa04GatewayAndCurrency,
  SA04_ALLOWED_SETTINGS_KEYS,
  SA04_FORBIDDEN_ACTOR_OVERRIDE_FIELDS,
  SA04_FORBIDDEN_SERVER_MANAGED_FIELDS,
  SA04_SETTINGS_DESCRIPTORS,
  validateCountryRestrictionsValue,
  type Sa04AllowedSettingKey,
  type Sa04CountryConfig,
  type Sa04CountryRestrictionsValue,
  type Sa04GatewayCurrencyResolution,
  type Sa04SettingsConfigSourceStatus,
} from "../pdi/superadmin/sa04SettingsFoundation.js";
import { sanitizeSupabaseAdminError } from "./supabaseAdmin.js";
import {
  recordSupabaseAdminAuditEvent,
  SupabaseAdminAuditError,
} from "./supabaseAdminAudit.js";
import type { SupabaseVerifiedSession } from "./supabaseAuth.js";

const ALLOWED_UPDATE_BODY_KEYS = new Set(["value", "isPublic", "reason"]);
const COUNTRY_CODE_REGEX = /^[A-Za-z]{2}$/;
const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type Sa04ErrorCode =
  | "admin/forbidden-client-actor-override"
  | "admin/unverified-actor-session"
  | "admin/audit-write-failed"
  | "admin/rollback-failed"
  | "settings/unsupported-setting-key"
  | "settings/invalid-payload"
  | "settings/forbidden-server-managed-field"
  | "settings/forbidden-sensitive-content"
  | "settings/invalid-is-public"
  | "settings/country-restrictions-invalid"
  | "settings/country-restrictions-unavailable"
  | "settings/setting-update-failed"
  | "server/supabase-database-unavailable";

export class SupabaseAdminSa04Error extends Error {
  public readonly code: Sa04ErrorCode;
  public readonly statusCode: 400 | 403 | 404 | 503 | 409;

  constructor(
    code: Sa04ErrorCode,
    statusCode: 400 | 403 | 404 | 503 | 409,
    message: string
  ) {
    super(message);
    this.name = "SupabaseAdminSa04Error";
    this.code = code;
    this.statusCode = statusCode;
  }
}

export interface Sa04RawAppSettingRow {
  readonly key: string;
  readonly value: unknown;
  readonly is_public?: boolean | null;
  readonly updated_by?: string | null;
  readonly created_at?: string | null;
  readonly updated_at?: string | null;
}

export type CanonicalCountryRestrictionsState =
  | {
      readonly status: "database";
      readonly rowExists: true;
      readonly isPublic: true;
      readonly value: Sa04CountryRestrictionsValue;
      readonly updatedBy: string | null;
      readonly createdAt: string | null;
      readonly updatedAt: string | null;
      readonly errorCode: null;
      readonly errorMessage: null;
    }
  | {
      readonly status: "default_fallback";
      readonly rowExists: false;
      readonly isPublic: true;
      readonly value: Sa04CountryRestrictionsValue;
      readonly updatedBy: null;
      readonly createdAt: null;
      readonly updatedAt: null;
      readonly errorCode: null;
      readonly errorMessage: null;
    }
  | {
      readonly status: "invalid_config";
      readonly rowExists: true;
      readonly isPublic: boolean;
      readonly value: null;
      readonly updatedBy: string | null;
      readonly createdAt: string | null;
      readonly updatedAt: string | null;
      readonly errorCode: "settings/country-restrictions-invalid";
      readonly errorMessage: string;
    }
  | {
      readonly status: "source_unavailable";
      readonly rowExists: false;
      readonly isPublic: false;
      readonly value: null;
      readonly updatedBy: null;
      readonly createdAt: null;
      readonly updatedAt: null;
      readonly errorCode: "settings/country-restrictions-unavailable";
      readonly errorMessage: string;
    };

export interface CountryEligibilitySuccess {
  readonly ok: true;
  readonly country: Sa04CountryConfig;
  readonly sourceStatus: "database" | "default_fallback";
  readonly routing: Sa04GatewayCurrencyResolution;
}

export interface CountryEligibilityFailure {
  readonly ok: false;
  readonly statusCode: 400 | 403 | 503;
  readonly code:
    | "country/invalid-code"
    | "country/not-allowed"
    | "settings/country-restrictions-invalid"
    | "settings/country-restrictions-unavailable";
  readonly error: string;
  readonly sourceStatus: Sa04SettingsConfigSourceStatus | "invalid_input";
  readonly country: Sa04CountryConfig | null;
}

export type CountryEligibilityResult =
  | CountryEligibilitySuccess
  | CountryEligibilityFailure;

export function isCountryEligibilityFailure(
  result: CountryEligibilityResult
): result is CountryEligibilityFailure {
  return result.ok === false;
}

export interface Sa04AdminSettingItem {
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
  readonly versionToken?: string;
  readonly sourceStatus: Sa04SettingsConfigSourceStatus;
  readonly validationError: string | null;
  readonly schemaVersion: 1;
}

export interface Sa04SettingsListResponse {
  readonly allowedKeys: readonly Sa04AllowedSettingKey[];
  readonly items: readonly Sa04AdminSettingItem[];
  readonly hasInvalidConfig: boolean;
}

export interface Sa04UpdateSettingInput {
  readonly actorSession: SupabaseVerifiedSession;
  readonly key: string;
  readonly body: unknown;
  readonly forbiddenClientActorOverride?: unknown;
  readonly expectedUpdatedAt?: string | null;
  readonly expectedVersionToken?: string | null;
  readonly expectAbsent?: boolean;
}

export interface Sa04UpdateSettingResult {
  readonly setting: Sa04AdminSettingItem;
  readonly auditRecorded: boolean;
  readonly auditEventId: string | null;
  readonly previousSourceStatus: Sa04SettingsConfigSourceStatus;
}

function computeSettingVersionToken(row: Sa04RawAppSettingRow | null): string {
  if (!row || !row.updated_at) return "absent_v0";
  return `${row.updated_at}:${String(row.is_public ?? true)}`;
}

function hasForbiddenActorOverrideInBody(body: Record<string, unknown>): boolean {
  for (const field of SA04_FORBIDDEN_ACTOR_OVERRIDE_FIELDS) {
    const val = body[field];
    if (val !== undefined && val !== null && String(val).trim().length > 0) {
      return true;
    }
  }
  return false;
}

type ReadAppSettingRowSuccess = {
  readonly ok: true;
  readonly row: Sa04RawAppSettingRow | null;
  readonly mockSkipped: boolean;
};

type ReadAppSettingRowFailure = {
  readonly ok: false;
  readonly message: string;
};

type ReadAppSettingRowResult = ReadAppSettingRowSuccess | ReadAppSettingRowFailure;

function isReadAppSettingRowFailure(
  result: ReadAppSettingRowResult
): result is ReadAppSettingRowFailure {
  return result.ok === false;
}

async function readAppSettingRow(
  adminClient: SupabaseClient,
  key: Sa04AllowedSettingKey
): Promise<ReadAppSettingRowResult> {
  if (!adminClient || typeof adminClient.from !== "function") {
    return { ok: false, message: "Supabase admin client is unavailable." };
  }

  try {
    const table = adminClient.from("app_settings") as unknown as {
      select?: (cols: string) => {
        eq?: (col: string, val: string) => {
          maybeSingle?: () => Promise<{ data: Sa04RawAppSettingRow | null; error: unknown }>;
        };
      };
    };

    if (!table || typeof table.select !== "function") {
      return { ok: true, row: null, mockSkipped: true };
    }

    const selectRes = table.select(
      "key, value, is_public, updated_by, created_at, updated_at"
    );
    const eqRes = selectRes?.eq?.("key", key);
    if (!eqRes || typeof eqRes.maybeSingle !== "function") {
      return { ok: false, message: "Invalid app_settings query builder." };
    }

    const { data, error } = await eqRes.maybeSingle();
    if (error) {
      return { ok: false, message: sanitizeSupabaseAdminError(error) };
    }

    return { ok: true, row: data ?? null, mockSkipped: false };
  } catch (err) {
    return { ok: false, message: sanitizeSupabaseAdminError(err) };
  }
}

function resolveStateFromRow(
  row: Sa04RawAppSettingRow | null
): CanonicalCountryRestrictionsState {
  if (!row) {
    return {
      status: "default_fallback",
      rowExists: false,
      isPublic: true,
      value: cloneDefaultCountryRestrictionsValue(),
      updatedBy: null,
      createdAt: null,
      updatedAt: null,
      errorCode: null,
      errorMessage: null,
    };
  }

  const rowIsPublic = row.is_public === true;
  if (!rowIsPublic) {
    return {
      status: "invalid_config",
      rowExists: true,
      isPublic: false,
      value: null,
      updatedBy: typeof row.updated_by === "string" ? row.updated_by : null,
      createdAt: typeof row.created_at === "string" ? row.created_at : null,
      updatedAt: typeof row.updated_at === "string" ? row.updated_at : null,
      errorCode: "settings/country-restrictions-invalid",
      errorMessage:
        "Stored country_restrictions setting has is_public=false, which is invalid for public country resolution.",
    };
  }

  const parsed = validateCountryRestrictionsValue(row.value, {
    allowLegacyArray: true,
  });
  if (isSa04ValidationFailure(parsed)) {
    return {
      status: "invalid_config",
      rowExists: true,
      isPublic: true,
      value: null,
      updatedBy: typeof row.updated_by === "string" ? row.updated_by : null,
      createdAt: typeof row.created_at === "string" ? row.created_at : null,
      updatedAt: typeof row.updated_at === "string" ? row.updated_at : null,
      errorCode: "settings/country-restrictions-invalid",
      errorMessage: sanitizeSupabaseAdminError(parsed.error),
    };
  }

  return {
    status: "database",
    rowExists: true,
    isPublic: true,
    value: parsed.data,
    updatedBy: typeof row.updated_by === "string" ? row.updated_by : null,
    createdAt: typeof row.created_at === "string" ? row.created_at : null,
    updatedAt: typeof row.updated_at === "string" ? row.updated_at : null,
    errorCode: null,
    errorMessage: null,
  };
}

/**
 * Source de vérité unique serveur pour `country_restrictions` (4 états explicites).
 */
export async function getCanonicalCountryRestrictionsState(
  adminClient: SupabaseClient
): Promise<CanonicalCountryRestrictionsState> {
  const readResult = await readAppSettingRow(adminClient, "country_restrictions");
  if (isReadAppSettingRowFailure(readResult)) {
    return {
      status: "source_unavailable",
      rowExists: false,
      isPublic: false,
      value: null,
      updatedBy: null,
      createdAt: null,
      updatedAt: null,
      errorCode: "settings/country-restrictions-unavailable",
      errorMessage: readResult.message,
    };
  }

  return resolveStateFromRow(readResult.row);
}

/**
 * Évalue si un pays est autorisé côté serveur pour inscription ou commande de paiement.
 */
export async function evaluateCountryEligibility(
  adminClient: SupabaseClient,
  rawCountryCode: unknown
): Promise<CountryEligibilityResult> {
  const normalized = normalizeCanonicalCountryCode(rawCountryCode);
  if (!normalized.ok) {
    return {
      ok: false,
      statusCode: 400,
      code: "country/invalid-code",
      error: "Invalid countryCode parameter (2-letter ISO alpha-2 code required).",
      sourceStatus: "invalid_input",
      country: null,
    };
  }

  const state = await getCanonicalCountryRestrictionsState(adminClient);

  if (state.status === "source_unavailable") {
    return {
      ok: false,
      statusCode: 503,
      code: "settings/country-restrictions-unavailable",
      error:
        "Regional country restrictions configuration is temporarily unavailable.",
      sourceStatus: "source_unavailable",
      country: null,
    };
  }

  if (state.status === "invalid_config") {
    return {
      ok: false,
      statusCode: 503,
      code: "settings/country-restrictions-invalid",
      error:
        "Stored country restrictions configuration is invalid; fail-closed rejection enforced.",
      sourceStatus: "invalid_config",
      country: null,
    };
  }

  const catalogResult = resolveSa04CountryFromCatalog(
    state.value.countries,
    normalized.code
  );
  if (!catalogResult.ok) {
    const failed = catalogResult as any;
    return {
      ok: false,
      statusCode: failed.statusCode,
      code: failed.code,
      error: failed.error,
      sourceStatus: state.status,
      country: failed.country,
    };
  }

  return {
    ok: true,
    country: catalogResult.country,
    sourceStatus: state.status,
    routing: catalogResult.routing,
  };
}

async function resolveProfileEmailsByIds(
  adminClient: SupabaseClient,
  userIds: readonly string[]
): Promise<Map<string, string>> {
  const emailMap = new Map<string, string>();
  const uniqueIds = Array.from(
    new Set(userIds.filter((id) => UUID_REGEX.test(id)))
  );
  if (uniqueIds.length === 0) return emailMap;

  try {
    const table = adminClient.from("profiles") as unknown as {
      select?: (cols: string) => {
        in?: (col: string, vals: string[]) => Promise<{
          data: Array<{ id?: string; email?: string | null }> | null;
          error: unknown;
        }>;
      };
    };
    if (!table || typeof table.select !== "function") return emailMap;
    const selectCall = table.select("id, email");
    if (!selectCall || typeof selectCall.in !== "function") return emailMap;
    const { data, error } = await selectCall.in("id", uniqueIds);
    if (error || !Array.isArray(data)) return emailMap;
    for (const row of data) {
      if (typeof row?.id === "string" && typeof row?.email === "string") {
        emailMap.set(row.id, row.email);
      }
    }
  } catch {
    // Non-bloquant : `updatedByEmail` est purement informatif
  }
  return emailMap;
}

export interface SupabaseSuperAdminSa04Service {
  getCanonicalCountryRestrictionsState(): Promise<CanonicalCountryRestrictionsState>;
  evaluateCountryEligibility(countryCode: unknown): Promise<CountryEligibilityResult>;
  listSettings(): Promise<Sa04SettingsListResponse>;
  updateSetting(input: Sa04UpdateSettingInput): Promise<Sa04UpdateSettingResult>;
}

export function createSupabaseSuperAdminSa04Service(
  adminClient: SupabaseClient
): SupabaseSuperAdminSa04Service {
  return {
    getCanonicalCountryRestrictionsState: () =>
      getCanonicalCountryRestrictionsState(adminClient),

    evaluateCountryEligibility: (countryCode: unknown) =>
      evaluateCountryEligibility(adminClient, countryCode),

    async listSettings(): Promise<Sa04SettingsListResponse> {
      const state = await getCanonicalCountryRestrictionsState(adminClient);
      if (state.status === "source_unavailable") {
        throw new SupabaseAdminSa04Error(
          "settings/country-restrictions-unavailable",
          503,
          `Failed to read app_settings from Supabase: ${state.errorMessage}`
        );
      }

      const descriptor = SA04_SETTINGS_DESCRIPTORS.country_restrictions;
      const emailMap = state.updatedBy
        ? await resolveProfileEmailsByIds(adminClient, [state.updatedBy])
        : new Map<string, string>();

      const rawRowForToken: Sa04RawAppSettingRow | null = state.rowExists
        ? {
            key: "country_restrictions",
            value: state.value,
            is_public: state.isPublic,
            updated_by: state.updatedBy,
            created_at: state.createdAt,
            updated_at: state.updatedAt,
          }
        : null;

      const item: Sa04AdminSettingItem = {
        key: "country_restrictions",
        titleEn: descriptor.titleEn,
        titleFr: descriptor.titleFr,
        descriptionEn: descriptor.descriptionEn,
        descriptionFr: descriptor.descriptionFr,
        value: state.value,
        isPublic: state.isPublic,
        updatedBy: state.updatedBy,
        updatedByEmail: state.updatedBy ? emailMap.get(state.updatedBy) ?? null : null,
        createdAt: state.createdAt,
        updatedAt: state.updatedAt,
        versionToken: computeSettingVersionToken(rawRowForToken),
        sourceStatus: state.status,
        validationError:
          state.status === "invalid_config" ? state.errorMessage : null,
        schemaVersion: 1,
      };

      return {
        allowedKeys: SA04_ALLOWED_SETTINGS_KEYS,
        items: [item],
        hasInvalidConfig: state.status === "invalid_config",
      };
    },

    async updateSetting(
      input: Sa04UpdateSettingInput
    ): Promise<Sa04UpdateSettingResult> {
      if (
        input.forbiddenClientActorOverride !== undefined &&
        input.forbiddenClientActorOverride !== null &&
        String(input.forbiddenClientActorOverride).trim().length > 0
      ) {
        throw new SupabaseAdminSa04Error(
          "admin/forbidden-client-actor-override",
          403,
          "Forbidden: Actor identity cannot be supplied or overridden by client requests."
        );
      }

      if (
        !input.actorSession ||
        !isVerifiedActiveSuperAdminSubject(input.actorSession)
      ) {
        throw new SupabaseAdminSa04Error(
          "admin/unverified-actor-session",
          403,
          "Forbidden: Verified active super_admin server session is required."
        );
      }

      const rawKey = typeof input.key === "string" ? input.key.trim() : "";
      if (!isAllowedSa04SettingKey(rawKey)) {
        throw new SupabaseAdminSa04Error(
          "settings/unsupported-setting-key",
          400,
          `Setting key '${rawKey || "(empty)"}' is not in the SA-04 whitelist.`
        );
      }

      if (!isPlainRecord(input.body)) {
        throw new SupabaseAdminSa04Error(
          "settings/invalid-payload",
          400,
          "Settings update payload must be a JSON object."
        );
      }

      if (hasForbiddenActorOverrideInBody(input.body)) {
        throw new SupabaseAdminSa04Error(
          "admin/forbidden-client-actor-override",
          403,
          "Forbidden: Actor identity cannot be supplied or overridden by client requests."
        );
      }

      for (const serverField of SA04_FORBIDDEN_SERVER_MANAGED_FIELDS) {
        if (Object.prototype.hasOwnProperty.call(input.body, serverField)) {
          throw new SupabaseAdminSa04Error(
            "settings/forbidden-server-managed-field",
            400,
            `Client cannot supply server-managed field '${serverField}'.`
          );
        }
      }

      for (const bodyKey of Object.keys(input.body)) {
        if (!ALLOWED_UPDATE_BODY_KEYS.has(bodyKey)) {
          throw new SupabaseAdminSa04Error(
            "settings/invalid-payload",
            400,
            `Unknown property '${bodyKey}' in settings update payload.`
          );
        }
      }

      const secretViolation = findSensitiveSettingViolation(input.body, "body");
      if (secretViolation) {
        throw new SupabaseAdminSa04Error(
          "settings/forbidden-sensitive-content",
          400,
          secretViolation
        );
      }

      let isPublic = SA04_SETTINGS_DESCRIPTORS[rawKey].isPublicRequired;
      if (input.body.isPublic !== undefined) {
        if (typeof input.body.isPublic !== "boolean") {
          throw new SupabaseAdminSa04Error(
            "settings/invalid-is-public",
            400,
            "Field 'isPublic' must strictly be a boolean."
          );
        }
        if (
          SA04_SETTINGS_DESCRIPTORS[rawKey].isPublicRequired &&
          input.body.isPublic !== true
        ) {
          throw new SupabaseAdminSa04Error(
            "settings/invalid-is-public",
            400,
            `Setting '${rawKey}' must remain public (isPublic: true) for registration and order verification.`
          );
        }
        isPublic = input.body.isPublic;
      }

      let cleanReason: string | null = null;
      if (input.body.reason !== undefined && input.body.reason !== null) {
        if (typeof input.body.reason !== "string") {
          throw new SupabaseAdminSa04Error(
            "settings/invalid-payload",
            400,
            "Field 'reason' must be a string when provided."
          );
        }
        const trimmedReason = input.body.reason.trim().slice(0, 300);
        cleanReason = trimmedReason.length > 0 ? trimmedReason : null;
      }

      const valueValidation = validateCountryRestrictionsValue(input.body.value, {
        allowLegacyArray: false,
      });
      if (isSa04ValidationFailure(valueValidation)) {
        throw new SupabaseAdminSa04Error(
          valueValidation.code === "settings/forbidden-sensitive-content"
            ? "settings/forbidden-sensitive-content"
            : "settings/invalid-payload",
          400,
          valueValidation.error
        );
      }

      // Lecture préalable de l'état existant pour capturer previousSourceStatus et calculer expectedUpdatedAt si non fourni
      const existingRead = await readAppSettingRow(adminClient, rawKey);
      if (isReadAppSettingRowFailure(existingRead)) {
        throw new SupabaseAdminSa04Error(
          "settings/country-restrictions-unavailable",
          503,
          `Failed to inspect existing setting '${rawKey}': ${existingRead.message}`
        );
      }

      const previousRow = existingRead.row;
      const previousState = resolveStateFromRow(previousRow);

      let expectedUpdatedAt: string | null = null;
      if (input.expectedUpdatedAt !== undefined) {
        expectedUpdatedAt = input.expectedUpdatedAt ?? null;
      } else if (input.expectedVersionToken) {
        const parts = input.expectedVersionToken.split(":");
        expectedUpdatedAt = parts[0] && parts[0] !== "absent_v0" ? parts[0] : null;
      } else {
        expectedUpdatedAt = previousRow?.updated_at ?? null;
      }

      const expectAbsent = input.expectAbsent ?? (previousRow === null);

      // Appel de la RPC atomique PostgreSQL `public.sa04_update_app_setting_atomic`
      let rpcData: any = null;
      let rpcError: any = null;
      try {
        const rpcCall = await adminClient.rpc("sa04_update_app_setting_atomic", {
          p_actor_user_id: input.actorSession.userId,
          p_key: rawKey,
          p_value: valueValidation.data,
          p_is_public: isPublic,
          p_reason: cleanReason,
          p_expected_updated_at: expectedUpdatedAt,
          p_expected_value: previousRow?.value ?? null,
          p_expected_is_public: previousRow?.is_public ?? null,
          p_expect_absent: expectAbsent,
        });
        rpcData = rpcCall.data;
        rpcError = rpcCall.error;
      } catch (err: any) {
        rpcError = err;
      }

      // Si la RPC atomique n'est pas encore déployée sur la base distante (ex: PGRST202 / 42883),
      // nous levons 503 FAIL-CLOSED (zéro fallback non-atomique).
      if (
        rpcError ||
        !rpcData ||
        typeof rpcData !== "object" ||
        (rpcData.ok === false && rpcData.statusCode === 42883)
      ) {
        const errObj = rpcError ?? rpcData;
        const errMessage = sanitizeSupabaseAdminError(errObj?.message || errObj || "RPC unavailable");
        const pgCode = String((errObj as any)?.code ?? "");
        if (pgCode === "42883" || pgCode === "PGRST202" || /function public\.sa04_update_app_setting_atomic.*does not exist/i.test(errMessage)) {
          throw new SupabaseAdminSa04Error(
            "settings/country-restrictions-unavailable",
            503,
            "Atomic settings RPC 'sa04_update_app_setting_atomic' is not installed in Supabase DB. Apply migration SA-04_LOT02_FIX01."
          );
        }
        if (rpcData && typeof rpcData === "object" && rpcData.ok === false) {
          const status = rpcData.statusCode === 409 ? 409 : rpcData.statusCode === 403 ? 403 : 400;
          throw new SupabaseAdminSa04Error(
            rpcData.code === "settings/version-conflict" ? "settings/setting-update-failed" : "settings/setting-update-failed",
            status,
            rpcData.error || "Atomic setting update rejected by database."
          );
        }
        throw new SupabaseAdminSa04Error(
          "settings/setting-update-failed",
          503,
          `Failed to execute atomic setting update RPC: ${errMessage}`
        );
      }

      if (rpcData.ok === false) {
        const httpStatus = Number(rpcData.statusCode) === 409 ? 409 : Number(rpcData.statusCode) === 503 ? 503 : Number(rpcData.statusCode) || 400;
        const errCode = rpcData.code === "admin/audit-write-failed" ? "admin/audit-write-failed" : "settings/setting-update-failed";
        throw new SupabaseAdminSa04Error(
          errCode as any,
          httpStatus as any,
          rpcData.error || "Concurrent modification or version conflict detected."
        );
      }

      const savedRow = rpcData.setting as Sa04RawAppSettingRow;
      const savedState = resolveStateFromRow(savedRow);
      const descriptor = SA04_SETTINGS_DESCRIPTORS[rawKey];
      const emailMap = savedRow.updated_by
        ? await resolveProfileEmailsByIds(adminClient, [savedRow.updated_by])
        : new Map<string, string>();

      return {
        setting: {
          key: rawKey,
          titleEn: descriptor.titleEn,
          titleFr: descriptor.titleFr,
          descriptionEn: descriptor.descriptionEn,
          descriptionFr: descriptor.descriptionFr,
          value: savedState.value ?? valueValidation.data,
          isPublic: Boolean(savedRow.is_public),
          updatedBy:
            typeof savedRow.updated_by === "string"
              ? savedRow.updated_by
              : input.actorSession.userId,
          updatedByEmail:
            typeof savedRow.updated_by === "string"
              ? emailMap.get(savedRow.updated_by) ?? input.actorSession.email
              : input.actorSession.email,
          createdAt:
            typeof savedRow.created_at === "string"
              ? savedRow.created_at
              : null,
          updatedAt:
            typeof savedRow.updated_at === "string"
              ? savedRow.updated_at
              : new Date().toISOString(),
          versionToken: computeSettingVersionToken(savedRow),
          sourceStatus: "database",
          validationError: null,
          schemaVersion: 1,
        },
        auditRecorded: true,
        auditEventId: typeof rpcData.auditEventId === "string" ? rpcData.auditEventId : null,
        previousSourceStatus: previousState.status,
      };
    },
  };
}

