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
import {
  isValidSa04StorageDeletionState,
  isValidSa04StorageFileKind,
  isValidSa04StorageSortBy,
  isValidSa04StorageSortDir,
  SA04_STORAGE_ALLOWED_QUERY_KEYS,
  SA04_STORAGE_DEFAULT_PAGE_SIZE,
  SA04_STORAGE_MAX_PAGE_SIZE,
  SA04_STORAGE_MAX_SEARCH_LENGTH,
  type Sa04StorageAppliedFilters,
  type Sa04StorageConsumptionSummary,
  type Sa04StorageDeletionState,
  type Sa04StorageDiagnosticCheck,
  type Sa04StorageFileKind,
  type Sa04StorageFileRecordItem,
  type Sa04StoragePagination,
  type Sa04StoragePhysicalAuditAnomalySample,
  type Sa04StoragePhysicalAuditLimits,
  type Sa04StoragePhysicalBucketAuditReport,
  type Sa04StorageReadOnlyPayload,
  type Sa04StorageRuntimeSummary,
  type Sa04StorageSortBy,
  type Sa04StorageSortDir,
} from "../pdi/superadmin/sa04StorageFoundation.js";
import {
  evaluateStorageQuotaParityReadOnly,
  parseStrictNonNegativeStorageUsedKb,
  type Sa04StorageAccountingRowInput,
  type Sa04StorageProfilesReadSnapshot,
} from "../pdi/superadmin/sa04StorageAccounting.js";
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
const STRICT_POSITIVE_INT_REGEX = /^\d+$/;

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
  | "storage/invalid-query"
  | "storage/read-failed"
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

export const SA04_STORAGE_SUMMARY_PAGE_SIZE = 1000;
export const SA04_STORAGE_SUMMARY_MAX_PAGES = 100;
export const SA04_STORAGE_SUMMARY_MAX_ROWS =
  SA04_STORAGE_SUMMARY_PAGE_SIZE * SA04_STORAGE_SUMMARY_MAX_PAGES;

export const SA04_STORAGE_PHYSICAL_LIST_PAGE_SIZE = 100;
export const SA04_STORAGE_PHYSICAL_MAX_OBJECTS = 5_000;
export const SA04_STORAGE_PHYSICAL_MAX_DEPTH = 4;
export const SA04_STORAGE_PHYSICAL_MAX_FOLDERS = 1_000;
export const SA04_STORAGE_PHYSICAL_MAX_LIST_CALLS = 500;
const SA04_STORAGE_PHYSICAL_MAX_ANOMALY_SAMPLES = 50;
const SA04_STORAGE_PRIVATE_BUCKET = "pdi-project-files" as const;

const SA04_DECEPTIVE_UNICODE_OR_CONTROL_REGEX =
  /[\u0000-\u001F\u007F-\u009F\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180B-\u180E\u200B-\u200F\u202A-\u202E\u2060-\u206F\u3164\uFE00-\uFE0F\uFEFF\uFFA0]/;
const SA04_CANONICAL_SAFE_FILENAME_REGEX =
  /^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)+$/;
const SA04_ALLOWED_STORAGE_EXTENSIONS: ReadonlySet<string> = new Set([
  ".json", ".pdf", ".zip", ".dxf", ".dwg", ".pcf", ".iso", ".stp", ".step",
  ".igs", ".iges", ".ifc", ".kml", ".kmz", ".txt", ".csv", ".png", ".jpg",
  ".jpeg", ".svg", ".webp",
]);
const SA04_FORBIDDEN_EXECUTABLE_EXTENSIONS: ReadonlySet<string> = new Set([
  ".exe", ".dll", ".so", ".dylib", ".msi", ".apk", ".bat", ".cmd", ".sh",
  ".bash", ".ps1", ".vbs", ".vbe", ".js", ".jsx", ".ts", ".tsx", ".mjs",
  ".cjs", ".html", ".htm", ".xhtml", ".shtml", ".php", ".phtml", ".py",
  ".rb", ".pl", ".jar", ".war", ".com", ".scr", ".pif", ".hta", ".cpl",
  ".reg", ".inf", ".scf", ".lnk", ".jsp", ".asp", ".aspx", ".cgi", ".wasm",
]);

export interface Sa04StorageRuntimeSnapshotProvider {
  readonly bucketName: string;
  readonly allowedMimeTypesCount: number;
  readonly allowedExtensionsCount: number;
  readonly resolveRuntimeConfig: () => {
    readonly deploymentTarget: string;
    readonly maxUploadBytes: number;
    readonly maxUploadLabel: string;
    readonly preferredTransport: string;
  };
}

export interface Sa04ServiceOptions {
  readonly storageRuntime?: Sa04StorageRuntimeSnapshotProvider;
  readonly storageSummaryPageSize?: number;
  readonly storageSummaryMaxPages?: number;
  readonly storagePhysicalAuditBounds?: Partial<Sa04StoragePhysicalAuditLimits>;
}

export interface Sa04StorageListInput {
  readonly page?: unknown;
  readonly pageSize?: unknown;
  readonly search?: unknown;
  readonly deletionState?: unknown;
  readonly fileKind?: unknown;
  readonly hasError?: unknown;
  readonly projectId?: unknown;
  readonly ownerId?: unknown;
  readonly sortBy?: unknown;
  readonly sortDir?: unknown;
  readonly rawQueryKeys?: readonly string[];
}

interface RawProjectFileStorageRow {
  readonly id?: string;
  readonly project_id?: string | null;
  readonly owner_id?: string | null;
  readonly name?: string | null;
  readonly file_kind?: string | null;
  readonly mime_type?: string | null;
  readonly size_bytes?: number | string | null;
  readonly storage_bucket?: string | null;
  readonly storage_path?: string | null;
  readonly checksum_sha256?: string | null;
  readonly status?: string | null;
  readonly deletion_state?: string | null;
  readonly deletion_requested_at?: string | null;
  readonly deletion_completed_at?: string | null;
  readonly deletion_attempts?: number | string | null;
  readonly deletion_last_error?: string | null;
  readonly deletion_requested_by?: string | null;
  readonly deletion_lease_token?: string | null;
  readonly deletion_lease_expires_at?: string | null;
  readonly created_at?: string | null;
  readonly updated_at?: string | null;
}

interface ValidatedStorageQuery {
  readonly page: number;
  readonly pageSize: number;
  readonly search: string | null;
  readonly sanitizedPostgrestSearch: string | null;
  readonly deletionState: Sa04StorageDeletionState | null;
  readonly fileKind: Sa04StorageFileKind | null;
  readonly hasError: boolean | null;
  readonly projectId: string | null;
  readonly ownerId: string | null;
  readonly sortBy: Sa04StorageSortBy;
  readonly sortDir: Sa04StorageSortDir;
}

function parseStrictQueryInt(
  raw: unknown,
  fieldName: string,
  min: number,
  max: number,
  defaultValue: number
): number {
  if (raw === undefined || raw === null || raw === "") {
    return defaultValue;
  }
  if (typeof raw === "number") {
    if (!Number.isInteger(raw) || raw < min || raw > max) {
      throw new SupabaseAdminSa04Error(
        "storage/invalid-query",
        400,
        `Invalid '${fieldName}' parameter: expected an integer between ${min} and ${max}.`
      );
    }
    return raw;
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!STRICT_POSITIVE_INT_REGEX.test(trimmed)) {
      throw new SupabaseAdminSa04Error(
        "storage/invalid-query",
        400,
        `Invalid '${fieldName}' parameter: expected a positive integer.`
      );
    }
    const parsed = Number(trimmed);
    if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
      throw new SupabaseAdminSa04Error(
        "storage/invalid-query",
        400,
        `Invalid '${fieldName}' parameter: expected an integer between ${min} and ${max}.`
      );
    }
    return parsed;
  }
  throw new SupabaseAdminSa04Error(
    "storage/invalid-query",
    400,
    `Invalid '${fieldName}' parameter type.`
  );
}

function parseStrictQueryBoolean(
  raw: unknown,
  fieldName: string
): boolean | null {
  if (raw === undefined || raw === null || raw === "") {
    return null;
  }
  if (typeof raw === "boolean") return raw;
  if (typeof raw === "string") {
    const lowered = raw.trim().toLowerCase();
    if (lowered === "true") return true;
    if (lowered === "false") return false;
  }
  throw new SupabaseAdminSa04Error(
    "storage/invalid-query",
    400,
    `Invalid '${fieldName}' parameter: expected 'true' or 'false'.`
  );
}

function parseStrictOptionalUuid(
  raw: unknown,
  fieldName: string
): string | null {
  if (raw === undefined || raw === null || raw === "") {
    return null;
  }
  if (typeof raw !== "string" || !UUID_REGEX.test(raw.trim())) {
    throw new SupabaseAdminSa04Error(
      "storage/invalid-query",
      400,
      `Invalid '${fieldName}' parameter: expected a valid UUID.`
    );
  }
  return raw.trim();
}

function sanitizePostgrestIlikeTerm(input: string): string {
  // Supprime les métacaractères PostgREST `.or()` et wildcards LIKE pour prévenir toute injection de filtre.
  return input.replace(/[(),*%_\\]/g, " ").replace(/\s+/g, " ").trim();
}

function validateStorageListInput(
  input: Sa04StorageListInput = {}
): ValidatedStorageQuery {
  if (Array.isArray(input.rawQueryKeys)) {
    for (const key of input.rawQueryKeys) {
      if (!SA04_STORAGE_ALLOWED_QUERY_KEYS.has(key)) {
        throw new SupabaseAdminSa04Error(
          "storage/invalid-query",
          400,
          `Unsupported storage query parameter '${key}'.`
        );
      }
    }
  }

  const page = parseStrictQueryInt(input.page, "page", 1, 100_000, 1);
  const pageSize = parseStrictQueryInt(
    input.pageSize,
    "pageSize",
    1,
    SA04_STORAGE_MAX_PAGE_SIZE,
    SA04_STORAGE_DEFAULT_PAGE_SIZE
  );

  let search: string | null = null;
  let sanitizedPostgrestSearch: string | null = null;
  if (input.search !== undefined && input.search !== null && input.search !== "") {
    if (typeof input.search !== "string") {
      throw new SupabaseAdminSa04Error(
        "storage/invalid-query",
        400,
        "Invalid 'search' parameter: expected a string."
      );
    }
    const trimmed = input.search.trim();
    if (trimmed.length > SA04_STORAGE_MAX_SEARCH_LENGTH) {
      throw new SupabaseAdminSa04Error(
        "storage/invalid-query",
        400,
        `Invalid 'search' parameter: maximum length is ${SA04_STORAGE_MAX_SEARCH_LENGTH} characters.`
      );
    }
    if (trimmed.length > 0) {
      search = trimmed;
      const sanitized = sanitizePostgrestIlikeTerm(trimmed);
      sanitizedPostgrestSearch = sanitized.length > 0 ? sanitized : null;
    }
  }

  let deletionState: Sa04StorageDeletionState | null = null;
  if (
    input.deletionState !== undefined &&
    input.deletionState !== null &&
    input.deletionState !== ""
  ) {
    if (!isValidSa04StorageDeletionState(input.deletionState)) {
      throw new SupabaseAdminSa04Error(
        "storage/invalid-query",
        400,
        "Invalid 'deletionState' parameter: expected 'active', 'deletion_pending', or 'deleted'."
      );
    }
    deletionState = input.deletionState;
  }

  let fileKind: Sa04StorageFileKind | null = null;
  if (
    input.fileKind !== undefined &&
    input.fileKind !== null &&
    input.fileKind !== ""
  ) {
    if (!isValidSa04StorageFileKind(input.fileKind)) {
      throw new SupabaseAdminSa04Error(
        "storage/invalid-query",
        400,
        "Invalid 'fileKind' parameter."
      );
    }
    fileKind = input.fileKind;
  }

  const hasError = parseStrictQueryBoolean(input.hasError, "hasError");
  const projectId = parseStrictOptionalUuid(input.projectId, "projectId");
  const ownerId = parseStrictOptionalUuid(input.ownerId, "ownerId");

  let sortBy: Sa04StorageSortBy = "updated_at";
  if (input.sortBy !== undefined && input.sortBy !== null && input.sortBy !== "") {
    if (!isValidSa04StorageSortBy(input.sortBy)) {
      throw new SupabaseAdminSa04Error(
        "storage/invalid-query",
        400,
        "Invalid 'sortBy' parameter."
      );
    }
    sortBy = input.sortBy;
  }

  let sortDir: Sa04StorageSortDir = "desc";
  if (
    input.sortDir !== undefined &&
    input.sortDir !== null &&
    input.sortDir !== ""
  ) {
    if (!isValidSa04StorageSortDir(input.sortDir)) {
      throw new SupabaseAdminSa04Error(
        "storage/invalid-query",
        400,
        "Invalid 'sortDir' parameter: expected 'asc' or 'desc'."
      );
    }
    sortDir = input.sortDir;
  }

  return {
    page,
    pageSize,
    search,
    sanitizedPostgrestSearch,
    deletionState,
    fileKind,
    hasError,
    projectId,
    ownerId,
    sortBy,
    sortDir,
  };
}

function parseFiniteNonNegativeNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const num = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(num) || num < 0) return null;
  return num;
}

function resolveStorageRuntimeSummary(
  provider?: Sa04StorageRuntimeSnapshotProvider
): Sa04StorageRuntimeSummary {
  const bucketName = provider?.bucketName ?? "pdi-project-files";
  const allowedMimeTypesCount = provider?.allowedMimeTypesCount ?? 13;
  const allowedExtensionsCount = provider?.allowedExtensionsCount ?? 16;

  if (!provider) {
    return {
      bucketName,
      deploymentTarget: null,
      maxUploadBytes: null,
      maxUploadLabel: null,
      preferredTransport: null,
      allowedMimeTypesCount,
      allowedExtensionsCount,
      runtimeConfigStatus: "PASS",
      runtimeConfigError: null,
    };
  }

  try {
    const cfg = provider.resolveRuntimeConfig();
    return {
      bucketName,
      deploymentTarget: cfg.deploymentTarget,
      maxUploadBytes: cfg.maxUploadBytes,
      maxUploadLabel: cfg.maxUploadLabel,
      preferredTransport: cfg.preferredTransport,
      allowedMimeTypesCount,
      allowedExtensionsCount,
      runtimeConfigStatus: "PASS",
      runtimeConfigError: null,
    };
  } catch (err) {
    return {
      bucketName,
      deploymentTarget: null,
      maxUploadBytes: null,
      maxUploadLabel: null,
      preferredTransport: null,
      allowedMimeTypesCount,
      allowedExtensionsCount,
      runtimeConfigStatus: "FAIL",
      runtimeConfigError: sanitizeSupabaseAdminError(err),
    };
  }
}

async function resolveProjectNamesByIds(
  adminClient: SupabaseClient,
  projectIds: readonly string[]
): Promise<Map<string, string>> {
  const nameMap = new Map<string, string>();
  const uniqueIds = Array.from(
    new Set(projectIds.filter((id) => UUID_REGEX.test(id)))
  );
  if (uniqueIds.length === 0) return nameMap;

  try {
    const table = adminClient.from("projects") as unknown as {
      select?: (cols: string) => {
        in?: (col: string, vals: string[]) => Promise<{
          data: Array<{ id?: string; name?: string | null }> | null;
          error: unknown;
        }>;
      };
    };
    if (!table || typeof table.select !== "function") return nameMap;
    const selectCall = table.select("id, name");
    if (!selectCall || typeof selectCall.in !== "function") return nameMap;
    const { data, error } = await selectCall.in("id", uniqueIds);
    if (error || !Array.isArray(data)) return nameMap;
    for (const row of data) {
      if (typeof row?.id === "string" && typeof row?.name === "string") {
        nameMap.set(row.id, row.name);
      }
    }
  } catch {
    // Enrichissement strictement lecture seule et non bloquant
  }
  return nameMap;
}

async function resolveProfileDetailsByIds(
  adminClient: SupabaseClient,
  userIds: readonly string[]
): Promise<Map<string, { email: string | null; name: string | null }>> {
  const detailsMap = new Map<
    string,
    { email: string | null; name: string | null }
  >();
  const uniqueIds = Array.from(
    new Set(userIds.filter((id) => UUID_REGEX.test(id)))
  );
  if (uniqueIds.length === 0) return detailsMap;

  try {
    const table = adminClient.from("profiles") as unknown as {
      select?: (cols: string) => {
        in?: (col: string, vals: string[]) => Promise<{
          data: Array<{
            id?: string;
            email?: string | null;
            name?: string | null;
          }> | null;
          error: unknown;
        }>;
      };
    };
    if (!table || typeof table.select !== "function") return detailsMap;
    const selectCall = table.select("id, email, name");
    if (!selectCall || typeof selectCall.in !== "function") return detailsMap;
    const { data, error } = await selectCall.in("id", uniqueIds);
    if (error || !Array.isArray(data)) return detailsMap;
    for (const row of data) {
      if (typeof row?.id === "string") {
        detailsMap.set(row.id, {
          email: typeof row.email === "string" ? row.email : null,
          name: typeof row.name === "string" ? row.name : null,
        });
      }
    }
  } catch {
    // Enrichissement strictement lecture seule et non bloquant
  }
  return detailsMap;
}

export interface Sa04StorageMetadataComparisonRow {
  readonly id: string;
  readonly ownerId: string | null;
  readonly projectId: string | null;
  readonly fileKind: string;
  readonly storageBucket: string | null;
  readonly storagePath: string | null;
  readonly deletionState: string;
}

interface ExhaustiveProjectFilesAggregation {
  readonly totalMetadataRecords: number;
  readonly pagesFetched: number;
  readonly storageFilesCount: number;
  readonly activeFilesCount: number;
  readonly deletionPendingCount: number;
  readonly deletedFilesCount: number;
  readonly recordsWithDeletionErrorsCount: number;
  readonly activeLeaseCount: number;
  readonly expiredLeaseCount: number;
  readonly recordedActiveBytes: number;
  readonly recordedPendingBytes: number;
  readonly recordedTotalBytes: number;
  readonly recordsMissingSizeBytesCount: number;
  readonly recordsWithChecksumCount: number;
  readonly activeStorageFilesCount: number;
  readonly activeStorageWithChecksumCount: number;
  readonly storageMetadataRows: readonly Sa04StorageMetadataComparisonRow[];
  readonly accountingRows: readonly Sa04StorageAccountingRowInput[];
}

function resolveBoundedSummaryConfig(options: Sa04ServiceOptions): {
  readonly pageSize: number;
  readonly maxPages: number;
  readonly maxRows: number;
} {
  const pageSize =
    typeof options.storageSummaryPageSize === "number" &&
    Number.isInteger(options.storageSummaryPageSize) &&
    options.storageSummaryPageSize >= 1 &&
    options.storageSummaryPageSize <= SA04_STORAGE_SUMMARY_PAGE_SIZE
      ? options.storageSummaryPageSize
      : SA04_STORAGE_SUMMARY_PAGE_SIZE;

  const maxPages =
    typeof options.storageSummaryMaxPages === "number" &&
    Number.isInteger(options.storageSummaryMaxPages) &&
    options.storageSummaryMaxPages >= 1 &&
    options.storageSummaryMaxPages <= SA04_STORAGE_SUMMARY_MAX_PAGES
      ? options.storageSummaryMaxPages
      : SA04_STORAGE_SUMMARY_MAX_PAGES;

  return {
    pageSize,
    maxPages,
    maxRows: pageSize * maxPages,
  };
}

function resolveBoundedPhysicalAuditLimits(
  overrides?: Partial<Sa04StoragePhysicalAuditLimits>
): Sa04StoragePhysicalAuditLimits {
  const clamp = (raw: unknown, min: number, max: number, fallback: number): number =>
    typeof raw === "number" && Number.isInteger(raw) && raw >= min && raw <= max
      ? raw
      : fallback;

  return {
    pageSize: clamp(
      overrides?.pageSize,
      1,
      SA04_STORAGE_PHYSICAL_LIST_PAGE_SIZE,
      SA04_STORAGE_PHYSICAL_LIST_PAGE_SIZE
    ),
    maxObjects: clamp(
      overrides?.maxObjects,
      1,
      SA04_STORAGE_PHYSICAL_MAX_OBJECTS,
      SA04_STORAGE_PHYSICAL_MAX_OBJECTS
    ),
    maxDepth: clamp(
      overrides?.maxDepth,
      1,
      SA04_STORAGE_PHYSICAL_MAX_DEPTH,
      SA04_STORAGE_PHYSICAL_MAX_DEPTH
    ),
    maxFolders: clamp(
      overrides?.maxFolders,
      1,
      SA04_STORAGE_PHYSICAL_MAX_FOLDERS,
      SA04_STORAGE_PHYSICAL_MAX_FOLDERS
    ),
    maxListCalls: clamp(
      overrides?.maxListCalls,
      1,
      SA04_STORAGE_PHYSICAL_MAX_LIST_CALLS,
      SA04_STORAGE_PHYSICAL_MAX_LIST_CALLS
    ),
  };
}

function validateCanonicalPhysicalStoragePath(
  storagePath: string,
  expectedOwnerId?: string | null,
  expectedProjectId?: string | null,
  storageBucket?: string | null
): { valid: true } | { valid: false; reason: string } {
  const bucket =
    storageBucket === undefined || storageBucket === null || storageBucket === ""
      ? SA04_STORAGE_PRIVATE_BUCKET
      : typeof storageBucket === "string"
        ? storageBucket.trim()
        : "";
  if (bucket !== SA04_STORAGE_PRIVATE_BUCKET) {
    return { valid: false, reason: "Storage bucket does not match private bucket pdi-project-files." };
  }
  if (typeof storagePath !== "string" || storagePath.length === 0 || storagePath !== storagePath.trim()) {
    return { valid: false, reason: "Storage path is empty or contains leading/trailing whitespace." };
  }
  if (
    storagePath.includes("..") ||
    storagePath.includes("\\") ||
    storagePath.includes("\0") ||
    storagePath.includes("?") ||
    storagePath.includes("#") ||
    storagePath.includes("%") ||
    SA04_DECEPTIVE_UNICODE_OR_CONTROL_REGEX.test(storagePath)
  ) {
    return { valid: false, reason: "Storage path contains traversal, encoded, or control characters." };
  }
  const parts = storagePath.split("/");
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) {
    return { valid: false, reason: "Storage path does not match canonical <owner_uuid>/<project_uuid>/<filename> hierarchy." };
  }
  const [segOwner, segProject, segFile] = parts;
  if (!UUID_REGEX.test(segOwner) || !UUID_REGEX.test(segProject)) {
    return { valid: false, reason: "Storage path owner or project segment is not a valid UUID." };
  }
  if (expectedOwnerId !== undefined) {
    const cleanOwner = typeof expectedOwnerId === "string" ? expectedOwnerId.trim() : "";
    if (!UUID_REGEX.test(cleanOwner) || segOwner.toLowerCase() !== cleanOwner.toLowerCase()) {
      return { valid: false, reason: "Storage path owner segment does not match metadata owner_id." };
    }
  }
  if (expectedProjectId !== undefined) {
    const cleanProject = typeof expectedProjectId === "string" ? expectedProjectId.trim() : "";
    if (!UUID_REGEX.test(cleanProject) || segProject.toLowerCase() !== cleanProject.toLowerCase()) {
      return { valid: false, reason: "Storage path project segment does not match metadata project_id." };
    }
  }
  if (segFile.length < 3 || segFile.length > 155 || !SA04_CANONICAL_SAFE_FILENAME_REGEX.test(segFile)) {
    return { valid: false, reason: "Storage object filename violates canonical character whitelist." };
  }
  const dotSegments = segFile.split(".");
  for (let i = 1; i < dotSegments.length; i++) {
    const ext = `.${dotSegments[i].toLowerCase()}`;
    if (SA04_FORBIDDEN_EXECUTABLE_EXTENSIONS.has(ext)) {
      return { valid: false, reason: `Storage object filename contains forbidden extension '${ext}'.` };
    }
  }
  const finalExt = `.${dotSegments[dotSegments.length - 1].toLowerCase()}`;
  if (!SA04_ALLOWED_STORAGE_EXTENSIONS.has(finalExt)) {
    return { valid: false, reason: `Storage object filename uses disallowed extension '${finalExt}'.` };
  }
  return { valid: true };
}

/**
 * FIX-02.3 : Inspection physique strictement READ-ONLY du bucket privé `pdi-project-files`.
 *
 * Garanties impératives :
 * - Utilise EXCLUSIVEMENT `adminClient.storage.from("pdi-project-files").list(...)`.
 * - Zéro `remove()`, `upload()`, `move()`, `copy()`, `update()`, zéro écriture SQL, zéro RPC.
 * - Parcours borné (pagination, maxObjects, maxDepth, maxFolders, maxListCalls, anti-boucle/cycle).
 * - Ne déclare JAMAIS `PASS` si l'inventaire est tronqué, inaccessible, en erreur ou contient des cas non vérifiables.
 * - Ne traite jamais `deletion_pending` comme un orphelin et n'invente aucune correspondance de chemin.
 */
export async function inspectPhysicalStorageOrphansReadOnly(
  adminClient: SupabaseClient,
  metadataRows: readonly Sa04StorageMetadataComparisonRow[],
  limitOverrides?: Partial<Sa04StoragePhysicalAuditLimits>
): Promise<Sa04StoragePhysicalBucketAuditReport> {
  const limits = resolveBoundedPhysicalAuditLimits(limitOverrides);
  const anomaliesSample: Sa04StoragePhysicalAuditAnomalySample[] = [];
  const pushSample = (sample: Sa04StoragePhysicalAuditAnomalySample) => {
    if (anomaliesSample.length < SA04_STORAGE_PHYSICAL_MAX_ANOMALY_SAMPLES) {
      anomaliesSample.push({
        ...sample,
        path: sample.path ? sanitizeSupabaseAdminError(sample.path).slice(0, 220) : null,
        reason: sanitizeSupabaseAdminError(sample.reason).slice(0, 240),
      });
    }
  };

  // Filtrer les métadonnées correspondant à des objets Storage (`storage_file` ou `storage_path` non vide)
  const storageMetaRows = metadataRows.filter(
    (row) =>
      row.fileKind === "storage_file" ||
      (typeof row.storagePath === "string" && row.storagePath.trim().length > 0)
  );
  const metadataRecordsInspected = storageMetaRows.length;

  const makeUnavailableReport = (
    reason: string,
    truncationReason: string,
    unverifiableCasesCount = 1
  ): Sa04StoragePhysicalBucketAuditReport => {
    pushSample({
      kind: "unverifiable_entry",
      path: null,
      fileId: null,
      deletionState: null,
      reason,
    });
    return {
      verdict: "NOT_VERIFIABLE",
      bucketName: SA04_STORAGE_PRIVATE_BUCKET,
      physicalObjectsInspected: 0,
      physicalBucketBytes: null,
      metadataRecordsInspected,
      confirmedOrphanObjectsCount: 0,
      missingPhysicalObjectsCount: 0,
      pendingDeletionWithPhysicalObjectCount: 0,
      nonCanonicalOrInconsistentPathsCount: 0,
      unverifiableCasesCount,
      truncated: true,
      truncationReason,
      limits,
      anomaliesSample,
    };
  };

  let bucketListFn:
    | ((
        path?: string,
        options?: {
          limit?: number;
          offset?: number;
          sortBy?: { column?: string; order?: string };
        }
      ) => Promise<{ data?: unknown; error?: unknown }>)
    | null = null;

  try {
    const storageApi = (adminClient as unknown as {
      storage?: { from?: (bucket: string) => { list?: unknown } };
    })?.storage;
    if (!storageApi || typeof storageApi.from !== "function") {
      return makeUnavailableReport(
        "Supabase Storage client API is unavailable for read-only physical bucket listing.",
        "storage_api_unavailable"
      );
    }
    const bucketHandle = storageApi.from(SA04_STORAGE_PRIVATE_BUCKET);
    if (!bucketHandle || typeof bucketHandle.list !== "function") {
      return makeUnavailableReport(
        "Supabase Storage bucket list() method is unavailable for read-only physical inspection.",
        "storage_api_unavailable"
      );
    }
    bucketListFn = bucketHandle.list.bind(bucketHandle) as typeof bucketListFn;
  } catch (err) {
    return makeUnavailableReport(
      `Unable to access read-only Storage bucket listing API: ${sanitizeSupabaseAdminError(err)}`,
      "storage_api_unavailable"
    );
  }

  // 1. Traversée BFS strictement READ-ONLY & bornée via `.list()`
  const queue: Array<{ prefix: string; depth: number }> = [{ prefix: "", depth: 0 }];
  const visitedPrefixes = new Set<string>([""]);
  const physicalObjects: Array<{ path: string; sizeBytes: number | null }> = [];
  const physicalPathSet = new Set<string>();

  let foldersVisited = 0;
  let listCalls = 0;
  let truncated = false;
  let truncationReason: string | null = null;
  let unverifiableCasesCount = 0;

  while (queue.length > 0 && !truncated) {
    const current = queue.shift()!;
    let offset = 0;
    const seenNamesInPrefix = new Set<string>();

    while (!truncated) {
      if (listCalls >= limits.maxListCalls) {
        truncated = true;
        truncationReason = "max_list_calls_reached";
        unverifiableCasesCount += 1;
        pushSample({
          kind: "unverifiable_entry",
          path: current.prefix || "/",
          fileId: null,
          deletionState: null,
          reason: `Reached bounded maxListCalls (${limits.maxListCalls}); inventory truncated.`,
        });
        break;
      }

      listCalls += 1;
      let listRes: { data?: unknown; error?: unknown } | null | undefined;
      try {
        listRes = await bucketListFn!(current.prefix, {
          limit: limits.pageSize,
          offset,
          sortBy: { column: "name", order: "asc" },
        });
      } catch (err) {
        truncated = true;
        truncationReason = "storage_list_error";
        unverifiableCasesCount += 1;
        pushSample({
          kind: "unverifiable_entry",
          path: current.prefix || "/",
          fileId: null,
          deletionState: null,
          reason: `Storage list() threw an exception: ${sanitizeSupabaseAdminError(err)}`,
        });
        break;
      }

      if (!listRes || typeof listRes !== "object" || listRes.error) {
        truncated = true;
        truncationReason = "storage_list_error";
        unverifiableCasesCount += 1;
        pushSample({
          kind: "unverifiable_entry",
          path: current.prefix || "/",
          fileId: null,
          deletionState: null,
          reason: `Storage list() returned an error: ${sanitizeSupabaseAdminError(
            listRes?.error ?? "invalid list response"
          )}`,
        });
        break;
      }

      if (!Array.isArray(listRes.data)) {
        truncated = true;
        truncationReason = "storage_list_invalid_payload";
        unverifiableCasesCount += 1;
        pushSample({
          kind: "unverifiable_entry",
          path: current.prefix || "/",
          fileId: null,
          deletionState: null,
          reason: "Storage list() returned a non-array payload.",
        });
        break;
      }

      const entries = listRes.data as Array<Record<string, unknown>>;
      if (entries.length === 0) {
        break;
      }

      for (const rawEntry of entries) {
        if (!rawEntry || typeof rawEntry !== "object" || Array.isArray(rawEntry)) {
          unverifiableCasesCount += 1;
          pushSample({
            kind: "unverifiable_entry",
            path: current.prefix || "/",
            fileId: null,
            deletionState: null,
            reason: "Malformed Storage list entry (expected object).",
          });
          continue;
        }

        const rawName = rawEntry.name;
        if (typeof rawName !== "string" || rawName.length === 0) {
          unverifiableCasesCount += 1;
          pushSample({
            kind: "unverifiable_entry",
            path: current.prefix || "/",
            fileId: null,
            deletionState: null,
            reason: "Storage list entry has an empty or non-string name.",
          });
          continue;
        }

        if (seenNamesInPrefix.has(rawName)) {
          truncated = true;
          truncationReason = "pagination_loop_detected";
          unverifiableCasesCount += 1;
          pushSample({
            kind: "unverifiable_entry",
            path: current.prefix ? `${current.prefix}/${rawName}` : rawName,
            fileId: null,
            deletionState: null,
            reason: "Duplicate entry name encountered across Storage list() pagination; aborting to prevent infinite loop.",
          });
          break;
        }
        seenNamesInPrefix.add(rawName);

        const fullPath = current.prefix ? `${current.prefix}/${rawName}` : rawName;
        const hasId = typeof rawEntry.id === "string" && rawEntry.id.trim().length > 0;
        const hasMetadataObj =
          rawEntry.metadata !== null &&
          rawEntry.metadata !== undefined &&
          typeof rawEntry.metadata === "object" &&
          !Array.isArray(rawEntry.metadata);
        const isNullId = rawEntry.id === null || rawEntry.id === undefined;
        const isNullMetadata =
          rawEntry.metadata === null || rawEntry.metadata === undefined;

        // Entrée ambiguë (ni dossier pur, ni fichier identifié de manière cohérente)
        if (isNullId && !isNullMetadata) {
          unverifiableCasesCount += 1;
          pushSample({
            kind: "unverifiable_entry",
            path: fullPath,
            fileId: null,
            deletionState: null,
            reason: "Ambiguous Storage entry: id is null while metadata is populated.",
          });
          continue;
        }

        const isFolder = isNullId && isNullMetadata;
        if (isFolder) {
          if (
            rawName === "." ||
            rawName === ".." ||
            rawName.includes("/") ||
            rawName.includes("\\") ||
            visitedPrefixes.has(fullPath)
          ) {
            truncated = true;
            truncationReason = "cycle_detected";
            unverifiableCasesCount += 1;
            pushSample({
              kind: "unverifiable_entry",
              path: fullPath,
              fileId: null,
              deletionState: null,
              reason: "Cyclic or unsafe folder segment detected during Storage traversal.",
            });
            continue;
          }

          if (current.depth + 1 >= limits.maxDepth) {
            truncated = true;
            truncationReason = "max_depth_reached";
            unverifiableCasesCount += 1;
            pushSample({
              kind: "unverifiable_entry",
              path: fullPath,
              fileId: null,
              deletionState: null,
              reason: `Folder exceeds bounded maxDepth (${limits.maxDepth}); subtree not scanned.`,
            });
            continue;
          }

          if (foldersVisited >= limits.maxFolders) {
            truncated = true;
            truncationReason = "max_folders_reached";
            unverifiableCasesCount += 1;
            pushSample({
              kind: "unverifiable_entry",
              path: fullPath,
              fileId: null,
              deletionState: null,
              reason: `Reached bounded maxFolders (${limits.maxFolders}); traversal truncated.`,
            });
            break;
          }

          foldersVisited += 1;
          visitedPrefixes.add(fullPath);
          queue.push({ prefix: fullPath, depth: current.depth + 1 });
          continue;
        }

        if (!hasId && !hasMetadataObj) {
          unverifiableCasesCount += 1;
          pushSample({
            kind: "unverifiable_entry",
            path: fullPath,
            fileId: null,
            deletionState: null,
            reason: "Unable to classify Storage entry as file or folder.",
          });
          continue;
        }

        if (physicalObjects.length >= limits.maxObjects) {
          truncated = true;
          truncationReason = "max_objects_reached";
          unverifiableCasesCount += 1;
          pushSample({
            kind: "unverifiable_entry",
            path: fullPath,
            fileId: null,
            deletionState: null,
            reason: `Reached bounded maxObjects (${limits.maxObjects}); physical object scan truncated.`,
          });
          break;
        }

        const rawSize = hasMetadataObj
          ? (rawEntry.metadata as Record<string, unknown>).size
          : undefined;
        const sizeBytes = parseFiniteNonNegativeNumber(rawSize);

        physicalObjects.push({ path: fullPath, sizeBytes });
        physicalPathSet.add(fullPath);
      }

      if (truncated || entries.length < limits.pageSize) {
        break;
      }
      offset += entries.length;
    }
  }

  // 2. Indexation stricte des métadonnées `public.project_files` (sans inventer de correspondance)
  const activeCanonicalByPath = new Map<string, Sa04StorageMetadataComparisonRow>();
  const pendingCanonicalByPath = new Map<string, Sa04StorageMetadataComparisonRow>();
  const deletedCanonicalByPath = new Map<string, Sa04StorageMetadataComparisonRow>();

  let nonCanonicalOrInconsistentPathsCount = 0;

  for (const row of storageMetaRows) {
    const deletionState =
      typeof row.deletionState === "string" && row.deletionState.trim().length > 0
        ? row.deletionState.trim()
        : "active";

    if (deletionState === "deleted") {
      if (typeof row.storagePath === "string" && row.storagePath.length > 0) {
        deletedCanonicalByPath.set(row.storagePath, row);
      }
      continue;
    }

    if (typeof row.storagePath !== "string" || row.storagePath.length === 0) {
      nonCanonicalOrInconsistentPathsCount += 1;
      pushSample({
        kind: "non_canonical_path",
        path: null,
        fileId: row.id,
        deletionState,
        reason: "Storage metadata record is missing a storage_path.",
      });
      continue;
    }

    const pathCheck = validateCanonicalPhysicalStoragePath(
      row.storagePath,
      row.ownerId,
      row.projectId,
      row.storageBucket
    );
    if (pathCheck.valid === false) {
      nonCanonicalOrInconsistentPathsCount += 1;
      pushSample({
        kind: "non_canonical_path",
        path: row.storagePath,
        fileId: row.id,
        deletionState,
        reason: pathCheck.reason,
      });
      continue;
    }

    if (deletionState === "deletion_pending") {
      if (
        pendingCanonicalByPath.has(row.storagePath) ||
        activeCanonicalByPath.has(row.storagePath)
      ) {
        nonCanonicalOrInconsistentPathsCount += 1;
        pushSample({
          kind: "non_canonical_path",
          path: row.storagePath,
          fileId: row.id,
          deletionState,
          reason: "Multiple active/pending metadata records reference the same storage_path.",
        });
      } else {
        pendingCanonicalByPath.set(row.storagePath, row);
      }
    } else {
      if (
        activeCanonicalByPath.has(row.storagePath) ||
        pendingCanonicalByPath.has(row.storagePath)
      ) {
        nonCanonicalOrInconsistentPathsCount += 1;
        pushSample({
          kind: "non_canonical_path",
          path: row.storagePath,
          fileId: row.id,
          deletionState,
          reason: "Multiple active/pending metadata records reference the same storage_path.",
        });
      } else {
        activeCanonicalByPath.set(row.storagePath, row);
      }
    }
  }

  // 3. Comparaison objets physiques <-> métadonnées
  let confirmedOrphanObjectsCount = 0;
  let pendingDeletionWithPhysicalObjectCount = 0;
  let missingPhysicalObjectsCount = 0;

  let totalPhysicalBytes = 0;
  let allObjectsHaveValidSize = true;

  for (const physObj of physicalObjects) {
    if (physObj.sizeBytes !== null) {
      totalPhysicalBytes += physObj.sizeBytes;
    } else {
      allObjectsHaveValidSize = false;
    }

    const physPathCheck = validateCanonicalPhysicalStoragePath(physObj.path);
    if (physPathCheck.valid === false) {
      nonCanonicalOrInconsistentPathsCount += 1;
      pushSample({
        kind: "non_canonical_path",
        path: physObj.path,
        fileId: null,
        deletionState: null,
        reason: `Physical bucket object has non-canonical path: ${physPathCheck.reason}`,
      });
      continue;
    }

    if (activeCanonicalByPath.has(physObj.path)) {
      continue;
    }

    const pendingRow = pendingCanonicalByPath.get(physObj.path);
    if (pendingRow) {
      // Règle 9 : une métadonnée `deletion_pending` dont l'objet existe encore n'est PAS un orphelin
      pendingDeletionWithPhysicalObjectCount += 1;
      pushSample({
        kind: "pending_deletion_object_present",
        path: physObj.path,
        fileId: pendingRow.id,
        deletionState: "deletion_pending",
        reason: "Physical object is still present while metadata deletion_state is deletion_pending (not an orphan).",
      });
      continue;
    }

    const deletedRow = deletedCanonicalByPath.get(physObj.path);
    confirmedOrphanObjectsCount += 1;
    pushSample({
      kind: "orphan_physical_object",
      path: physObj.path,
      fileId: deletedRow?.id ?? null,
      deletionState: deletedRow ? "deleted" : null,
      reason: deletedRow
        ? "Physical object still exists in bucket after metadata record reached deletion_state='deleted'."
        : "Physical object exists in bucket without any matching active or pending metadata record in public.project_files.",
    });
  }

  // 4. Métadonnées actives sans objet physique (uniquement si le parcours est exhaustif / non tronqué)
  if (!truncated) {
    for (const [canonicalPath, activeRow] of activeCanonicalByPath.entries()) {
      if (!physicalPathSet.has(canonicalPath)) {
        missingPhysicalObjectsCount += 1;
        pushSample({
          kind: "missing_physical_object",
          path: canonicalPath,
          fileId: activeRow.id,
          deletionState: "active",
          reason: "Active storage metadata record has no corresponding physical object in bucket pdi-project-files.",
        });
      }
    }
  }

  // 5. Calcul du verdict global (STRICTEMENT FAIL-CLOSED : jamais PASS si tronqué ou cas non vérifiables)
  let verdict: "PASS" | "FAIL" | "NOT_VERIFIABLE";
  if (truncated || unverifiableCasesCount > 0) {
    verdict = "NOT_VERIFIABLE";
  } else if (
    confirmedOrphanObjectsCount > 0 ||
    missingPhysicalObjectsCount > 0 ||
    nonCanonicalOrInconsistentPathsCount > 0
  ) {
    verdict = "FAIL";
  } else {
    verdict = "PASS";
  }

  return {
    verdict,
    bucketName: SA04_STORAGE_PRIVATE_BUCKET,
    physicalObjectsInspected: physicalObjects.length,
    physicalBucketBytes: !truncated && allObjectsHaveValidSize ? totalPhysicalBytes : null,
    metadataRecordsInspected,
    confirmedOrphanObjectsCount,
    missingPhysicalObjectsCount,
    pendingDeletionWithPhysicalObjectCount,
    nonCanonicalOrInconsistentPathsCount,
    unverifiableCasesCount,
    truncated,
    truncationReason,
    limits,
    anomaliesSample,
  };
}

/**
 * Agrégation globale strictement READ-ONLY, exhaustive, déterministe et bornée
 * de `public.project_files`.
 *
 * Garanties fail-closed :
 * - Parcourt les pages triées de manière déterministe par clé primaire (`id ASC`)
 *   en avançant l'offset du nombre réel de lignes reçues (compatible avec tout
 *   plafond `max-rows` PostgREST, ex. 500 ou 1000).
 * - Exige `count: "exact"` sur chaque page et vérifie l'absence de dérive ou de doublon.
 * - Refuse toute agrégation partielle : en cas d'erreur de page, de page vide prématurée,
 *   de `count` absent/incohérent, de doublon d'ID ou de dépassement de borne (`maxPages`/`maxRows`),
 *   lève `SupabaseAdminSa04Error("storage/read-failed", 503)` et ne produit jamais un diagnostic PASS.
 */
async function aggregateProjectFilesExhaustivelyReadOnly(
  adminClient: SupabaseClient,
  nowMs: number,
  bounds: { readonly pageSize: number; readonly maxPages: number; readonly maxRows: number }
): Promise<ExhaustiveProjectFilesAggregation> {
  const summaryColumns =
    "id, owner_id, project_id, file_kind, storage_bucket, storage_path, size_bytes, checksum_sha256, deletion_state, deletion_last_error, deletion_lease_token, deletion_lease_expires_at";

  let storageFilesCount = 0;
  let activeFilesCount = 0;
  let deletionPendingCount = 0;
  let deletedFilesCount = 0;
  let recordsWithDeletionErrorsCount = 0;
  let activeLeaseCount = 0;
  let expiredLeaseCount = 0;
  let recordedActiveBytes = 0;
  let recordedPendingBytes = 0;
  let recordedTotalBytes = 0;
  let recordsMissingSizeBytesCount = 0;
  let recordsWithChecksumCount = 0;
  let activeStorageFilesCount = 0;
  let activeStorageWithChecksumCount = 0;

  let offset = 0;
  let pagesFetched = 0;
  let rowsProcessed = 0;
  let expectedTotalCount: number | null = null;
  const seenRowIds = new Set<string>();
  const storageMetadataRows: Sa04StorageMetadataComparisonRow[] = [];
  const accountingRows: Sa04StorageAccountingRowInput[] = [];

  while (pagesFetched < bounds.maxPages) {
    pagesFetched += 1;
    const rangeEnd = offset + bounds.pageSize - 1;

    let pageData: RawProjectFileStorageRow[] | null = null;
    let pageError: unknown = null;
    let pageCount: number | null | undefined = undefined;

    try {
      const response = await (adminClient
        .from("project_files")
        .select(summaryColumns, { count: "exact" })
        .order("id", { ascending: true })
        .range(offset, rangeEnd) as unknown as Promise<{
        data: RawProjectFileStorageRow[] | null;
        error: unknown;
        count?: number | null;
      }>);
      pageData = response?.data ?? null;
      pageError = response?.error ?? null;
      pageCount = response?.count;
    } catch (err) {
      throw new SupabaseAdminSa04Error(
        "storage/read-failed",
        503,
        `Failed to aggregate storage summary page ${pagesFetched} from public.project_files: ${sanitizeSupabaseAdminError(err)}`
      );
    }

    if (pageError) {
      throw new SupabaseAdminSa04Error(
        "storage/read-failed",
        503,
        `Failed to aggregate storage summary page ${pagesFetched} from public.project_files: ${sanitizeSupabaseAdminError(pageError)}`
      );
    }

    if (!Array.isArray(pageData)) {
      throw new SupabaseAdminSa04Error(
        "storage/read-failed",
        503,
        `Invalid storage summary payload on page ${pagesFetched}: expected row array; refusing partial aggregation.`
      );
    }

    if (
      typeof pageCount !== "number" ||
      !Number.isInteger(pageCount) ||
      pageCount < 0
    ) {
      throw new SupabaseAdminSa04Error(
        "storage/read-failed",
        503,
        `Missing exact row count on storage summary page ${pagesFetched}; refusing potentially truncated aggregation.`
      );
    }

    if (expectedTotalCount === null) {
      expectedTotalCount = pageCount;
      if (expectedTotalCount > bounds.maxRows) {
        throw new SupabaseAdminSa04Error(
          "storage/read-failed",
          503,
          `Storage summary row count (${expectedTotalCount}) exceeds bounded read-only aggregation limit (${bounds.maxRows}); refusing partial aggregation.`
        );
      }
    } else if (pageCount !== expectedTotalCount) {
      throw new SupabaseAdminSa04Error(
        "storage/read-failed",
        503,
        `Concurrent public.project_files count change detected during storage summary pagination (${expectedTotalCount} -> ${pageCount}); refusing inconsistent partial aggregation.`
      );
    }

    if (expectedTotalCount === 0) {
      if (pageData.length !== 0) {
        throw new SupabaseAdminSa04Error(
          "storage/read-failed",
          503,
          "Inconsistent storage summary response: exact count is 0 but rows were returned."
        );
      }
      break;
    }

    if (pageData.length === 0) {
      throw new SupabaseAdminSa04Error(
        "storage/read-failed",
        503,
        `Incomplete storage summary pagination: received empty page ${pagesFetched} after ${rowsProcessed}/${expectedTotalCount} rows; refusing partial aggregation.`
      );
    }

    for (const row of pageData) {
      if (typeof row?.id === "string" && row.id.trim().length > 0) {
        const cleanId = row.id.trim();
        if (seenRowIds.has(cleanId)) {
          throw new SupabaseAdminSa04Error(
            "storage/read-failed",
            503,
            `Duplicate row detected during storage summary pagination on page ${pagesFetched}; refusing inconsistent aggregation.`
          );
        }
        seenRowIds.add(cleanId);
      }

      const isStorageFile =
        row.file_kind === "storage_file" ||
        (typeof row.storage_path === "string" &&
          row.storage_path.trim().length > 0);
      if (isStorageFile) storageFilesCount += 1;

      const deletionState =
        typeof row.deletion_state === "string" &&
        row.deletion_state.trim().length > 0
          ? row.deletion_state
          : "active";

      const sizeBytes = parseFiniteNonNegativeNumber(row.size_bytes);
      if (sizeBytes !== null) {
        recordedTotalBytes += sizeBytes;
      } else if (isStorageFile && deletionState !== "deleted") {
        recordsMissingSizeBytesCount += 1;
      }

      const hasChecksum =
        typeof row.checksum_sha256 === "string" &&
        row.checksum_sha256.trim().length > 0;
      if (hasChecksum) recordsWithChecksumCount += 1;

      if (deletionState === "deletion_pending") {
        deletionPendingCount += 1;
        if (sizeBytes !== null) recordedPendingBytes += sizeBytes;
      } else if (deletionState === "deleted") {
        deletedFilesCount += 1;
      } else {
        activeFilesCount += 1;
        if (sizeBytes !== null) recordedActiveBytes += sizeBytes;
        if (isStorageFile) {
          activeStorageFilesCount += 1;
          if (hasChecksum) activeStorageWithChecksumCount += 1;
        }
      }

      if (
        typeof row.deletion_last_error === "string" &&
        row.deletion_last_error.trim().length > 0
      ) {
        recordsWithDeletionErrorsCount += 1;
      }

      const hasLeaseToken =
        typeof row.deletion_lease_token === "string" &&
        row.deletion_lease_token.trim().length > 0;
      if (hasLeaseToken) {
        const expiresMs =
          typeof row.deletion_lease_expires_at === "string"
            ? Date.parse(row.deletion_lease_expires_at)
            : NaN;
        if (Number.isFinite(expiresMs) && expiresMs <= nowMs) {
          expiredLeaseCount += 1;
        } else {
          activeLeaseCount += 1;
        }
      }

      if (isStorageFile) {
        storageMetadataRows.push({
          id: typeof row.id === "string" ? row.id : "",
          ownerId: typeof row.owner_id === "string" ? row.owner_id : null,
          projectId: typeof row.project_id === "string" ? row.project_id : null,
          fileKind: typeof row.file_kind === "string" ? row.file_kind : "storage_file",
          storageBucket:
            typeof row.storage_bucket === "string" ? row.storage_bucket : null,
          storagePath: typeof row.storage_path === "string" ? row.storage_path : null,
          deletionState,
        });
      }

      accountingRows.push({
        id: typeof row.id === "string" ? row.id : "",
        ownerId: typeof row.owner_id === "string" ? row.owner_id : null,
        fileKind: typeof row.file_kind === "string" ? row.file_kind : null,
        storagePath: typeof row.storage_path === "string" ? row.storage_path : null,
        sizeBytes: row.size_bytes,
        deletionState:
          typeof row.deletion_state === "string" ? row.deletion_state : null,
      });

      rowsProcessed += 1;
    }

    offset += pageData.length;

    if (rowsProcessed > expectedTotalCount) {
      throw new SupabaseAdminSa04Error(
        "storage/read-failed",
        503,
        `Inconsistent storage summary pagination: aggregated ${rowsProcessed} rows exceeding exact count ${expectedTotalCount}; refusing inconsistent aggregation.`
      );
    }

    if (rowsProcessed === expectedTotalCount) {
      break;
    }
  }

  if (expectedTotalCount === null || rowsProcessed !== expectedTotalCount) {
    throw new SupabaseAdminSa04Error(
      "storage/read-failed",
      503,
      `Storage summary pagination did not reach exhaustiveness (${rowsProcessed}/${expectedTotalCount ?? "unknown"} rows across ${pagesFetched}/${bounds.maxPages} pages); refusing partial aggregation.`
    );
  }

  return {
    totalMetadataRecords: rowsProcessed,
    pagesFetched,
    storageFilesCount,
    activeFilesCount,
    deletionPendingCount,
    deletedFilesCount,
    recordsWithDeletionErrorsCount,
    activeLeaseCount,
    expiredLeaseCount,
    recordedActiveBytes,
    recordedPendingBytes,
    recordedTotalBytes,
    recordsMissingSizeBytesCount,
    recordsWithChecksumCount,
    activeStorageFilesCount,
    activeStorageWithChecksumCount,
    storageMetadataRows,
    accountingRows,
  };
}

/**
 * Lecture strictement READ-ONLY, exhaustive, déterministe et bornée de
 * `public.profiles (id, storage_used_kb)` pour le diagnostic de parité FIX-03.4.
 *
 * Fail-closed : toute erreur, page tronquée, dérive de `count`, doublon d'ID ou
 * dépassement de borne retourne `complete: false` avec une raison explicite,
 * empêchant toute production d'un faux verdict `PASS`.
 */
export async function readProfilesStorageUsedKbExhaustivelyReadOnly(
  adminClient: SupabaseClient,
  bounds: { readonly pageSize: number; readonly maxPages: number; readonly maxRows: number }
): Promise<Sa04StorageProfilesReadSnapshot> {
  const fail = (
    failureReason: string,
    pagesFetched: number
  ): Sa04StorageProfilesReadSnapshot => ({
    complete: false,
    failureReason,
    pagesFetched,
    profiles: [],
  });

  try {
    const profiles: Array<{ readonly id: string; readonly rawStorageUsedKb: unknown }> = [];
    let offset = 0;
    let pagesFetched = 0;
    let rowsProcessed = 0;
    let expectedTotalCount: number | null = null;
    const seenIds = new Set<string>();

    while (pagesFetched < bounds.maxPages) {
      pagesFetched += 1;
      const table = adminClient.from("profiles") as unknown as {
        select?: (
          cols: string,
          opts?: { count?: string }
        ) => {
          order?: (
            col: string,
            opts?: { ascending?: boolean }
          ) => {
            range?: (
              from: number,
              to: number
            ) => Promise<{
              data: Array<{ id?: unknown; storage_used_kb?: unknown }> | null;
              error: unknown;
              count?: number | null;
            }>;
          };
        };
      };
      if (!table || typeof table.select !== "function") {
        return fail("profiles_table_unavailable", pagesFetched);
      }
      const selectCall = table.select("id, storage_used_kb", { count: "exact" });
      if (!selectCall || typeof selectCall.order !== "function") {
        return fail("profiles_table_unavailable", pagesFetched);
      }
      const orderCall = selectCall.order("id", { ascending: true });
      if (!orderCall || typeof orderCall.range !== "function") {
        return fail("profiles_table_unavailable", pagesFetched);
      }

      const res = await orderCall.range(offset, offset + bounds.pageSize - 1);
      if (!res || res.error) {
        return fail("profiles_read_error", pagesFetched);
      }
      if (!Array.isArray(res.data)) {
        return fail("profiles_invalid_payload", pagesFetched);
      }
      if (
        typeof res.count !== "number" ||
        !Number.isInteger(res.count) ||
        res.count < 0
      ) {
        return fail("profiles_missing_exact_count", pagesFetched);
      }

      if (expectedTotalCount === null) {
        expectedTotalCount = res.count;
        if (expectedTotalCount > bounds.maxRows) {
          return fail("profiles_exceeds_max_rows", pagesFetched);
        }
      } else if (res.count !== expectedTotalCount) {
        return fail("profiles_count_drift_detected", pagesFetched);
      }

      if (expectedTotalCount === 0) {
        return res.data.length === 0
          ? { complete: true, failureReason: null, pagesFetched, profiles: [] }
          : fail("profiles_inconsistent_zero_count", pagesFetched);
      }
      if (res.data.length === 0) {
        return fail("profiles_empty_page_before_total", pagesFetched);
      }

      for (const row of res.data) {
        if (typeof row?.id !== "string" || row.id.trim().length === 0) {
          return fail("profiles_missing_id", pagesFetched);
        }
        const cleanId = row.id.trim();
        if (seenIds.has(cleanId)) {
          return fail("profiles_duplicate_id_detected", pagesFetched);
        }
        seenIds.add(cleanId);
        profiles.push({
          id: cleanId,
          rawStorageUsedKb: row.storage_used_kb,
        });
        rowsProcessed += 1;
      }

      offset += res.data.length;
      if (rowsProcessed > expectedTotalCount) {
        return fail("profiles_row_count_overflow", pagesFetched);
      }
      if (rowsProcessed === expectedTotalCount) {
        return {
          complete: true,
          failureReason: null,
          pagesFetched,
          profiles,
        };
      }
    }

    return fail("profiles_max_pages_exceeded", pagesFetched);
  } catch {
    return fail("profiles_read_exception", 0);
  }
}

export interface SupabaseSuperAdminSa04Service {
  getCanonicalCountryRestrictionsState(): Promise<CanonicalCountryRestrictionsState>;
  evaluateCountryEligibility(countryCode: unknown): Promise<CountryEligibilityResult>;
  listSettings(): Promise<Sa04SettingsListResponse>;
  updateSetting(input: Sa04UpdateSettingInput): Promise<Sa04UpdateSettingResult>;
  listStorageReadOnly(
    input?: Sa04StorageListInput
  ): Promise<Sa04StorageReadOnlyPayload>;
}

export function createSupabaseSuperAdminSa04Service(
  adminClient: SupabaseClient,
  options: Sa04ServiceOptions = {}
): SupabaseSuperAdminSa04Service {
  return {
    getCanonicalCountryRestrictionsState: () =>
      getCanonicalCountryRestrictionsState(adminClient),

    evaluateCountryEligibility: (countryCode: unknown) =>
      evaluateCountryEligibility(adminClient, countryCode),

    async listStorageReadOnly(
      input: Sa04StorageListInput = {}
    ): Promise<Sa04StorageReadOnlyPayload> {
      const validated = validateStorageListInput(input);

      if (!adminClient || typeof adminClient.from !== "function") {
        throw new SupabaseAdminSa04Error(
          "server/supabase-database-unavailable",
          503,
          "Supabase admin client is unavailable for Storage read-only inspection."
        );
      }

      const nowMs = Date.now();
      const fromIndex = (validated.page - 1) * validated.pageSize;
      const toIndex = fromIndex + validated.pageSize - 1;

      const selectColumns =
        "id, project_id, owner_id, name, file_kind, mime_type, size_bytes, storage_bucket, storage_path, checksum_sha256, status, deletion_state, deletion_requested_at, deletion_completed_at, deletion_attempts, deletion_last_error, deletion_requested_by, deletion_lease_token, deletion_lease_expires_at, created_at, updated_at";

      // 1. Lecture paginée et filtrée côté serveur de `public.project_files` (strictement READ-ONLY)
      let pagedRows: RawProjectFileStorageRow[] = [];
      let exactTotal = 0;
      try {
        let query: any = adminClient
          .from("project_files")
          .select(selectColumns, { count: "exact" });

        if (validated.deletionState) {
          query = query.eq("deletion_state", validated.deletionState);
        }
        if (validated.fileKind) {
          query = query.eq("file_kind", validated.fileKind);
        }
        if (validated.projectId) {
          query = query.eq("project_id", validated.projectId);
        }
        if (validated.ownerId) {
          query = query.eq("owner_id", validated.ownerId);
        }
        if (validated.hasError === true) {
          query = query.not("deletion_last_error", "is", null);
        } else if (validated.hasError === false) {
          query = query.is("deletion_last_error", null);
        }
        if (validated.sanitizedPostgrestSearch) {
          const term = validated.sanitizedPostgrestSearch;
          query = query.or(
            `name.ilike.%${term}%,storage_path.ilike.%${term}%,mime_type.ilike.%${term}%`
          );
        }

        query = query
          .order(validated.sortBy, { ascending: validated.sortDir === "asc" })
          .range(fromIndex, toIndex);

        const { data, error, count } = await query;
        if (error) {
          throw new SupabaseAdminSa04Error(
            "storage/read-failed",
            503,
            `Failed to read storage metadata from public.project_files: ${sanitizeSupabaseAdminError(error)}`
          );
        }
        pagedRows = Array.isArray(data)
          ? (data as RawProjectFileStorageRow[])
          : [];
        exactTotal =
          typeof count === "number" && Number.isFinite(count) && count >= 0
            ? count
            : pagedRows.length;
      } catch (err) {
        if (err instanceof SupabaseAdminSa04Error) throw err;
        throw new SupabaseAdminSa04Error(
          "storage/read-failed",
          503,
          `Failed to read storage metadata from public.project_files: ${sanitizeSupabaseAdminError(err)}`
        );
      }

      // 2. Agrégation globale exhaustive, déterministe et bornée de `public.project_files` (strictement READ-ONLY)
      const summaryBounds = resolveBoundedSummaryConfig(options);
      const aggregated = await aggregateProjectFilesExhaustivelyReadOnly(
        adminClient,
        nowMs,
        summaryBounds
      );

      // 3. Enrichissement non bloquant & strictement READ-ONLY (`public.projects` + `public.profiles`)
      const projectIds = pagedRows
        .map((r) => r.project_id)
        .filter((id): id is string => typeof id === "string");
      const ownerIds = pagedRows
        .map((r) => r.owner_id)
        .filter((id): id is string => typeof id === "string");

      const [
        projectNameMap,
        profileDetailsMap,
        profilesSnapshot,
        physicalBucketAudit,
      ] = await Promise.all([
        resolveProjectNamesByIds(adminClient, projectIds),
        resolveProfileDetailsByIds(adminClient, ownerIds),
        readProfilesStorageUsedKbExhaustivelyReadOnly(adminClient, summaryBounds),
        inspectPhysicalStorageOrphansReadOnly(
          adminClient,
          aggregated.storageMetadataRows,
          options.storagePhysicalAuditBounds
        ),
      ]);

      const profilesReportedStorageUsedKb: number | null = profilesSnapshot.complete
        ? profilesSnapshot.profiles.reduce((sum, profile) => {
            const kb = parseStrictNonNegativeStorageUsedKb(profile.rawStorageUsedKb);
            return kb !== null ? sum + kb : sum;
          }, 0)
        : null;

      const quotaParityAudit = evaluateStorageQuotaParityReadOnly({
        metadataRows: aggregated.accountingRows,
        profilesSnapshot,
        physicalBucketAudit,
        toleranceKb: 0,
      });

      const runtime = resolveStorageRuntimeSummary(options.storageRuntime);

      const isPhysicalScanComplete = !physicalBucketAudit.truncated;
      const summary: Sa04StorageConsumptionSummary = {
        totalMetadataRecords: aggregated.totalMetadataRecords,
        storageFilesCount: aggregated.storageFilesCount,
        activeFilesCount: aggregated.activeFilesCount,
        deletionPendingCount: aggregated.deletionPendingCount,
        deletedFilesCount: aggregated.deletedFilesCount,
        recordsWithDeletionErrorsCount: aggregated.recordsWithDeletionErrorsCount,
        activeLeaseCount: aggregated.activeLeaseCount,
        expiredLeaseCount: aggregated.expiredLeaseCount,
        recordedActiveBytes: aggregated.recordedActiveBytes,
        recordedPendingBytes: aggregated.recordedPendingBytes,
        recordedTotalBytes: aggregated.recordedTotalBytes,
        recordsMissingSizeBytesCount: aggregated.recordsMissingSizeBytesCount,
        recordsWithChecksumCount: aggregated.recordsWithChecksumCount,
        profilesReportedStorageUsedKb,
        physicalBucketBytes: physicalBucketAudit.physicalBucketBytes,
        physicalBucketObjectCount: isPhysicalScanComplete
          ? physicalBucketAudit.physicalObjectsInspected
          : null,
        physicalBucketVerificationStatus: physicalBucketAudit.verdict,
      };

      const physicalAuditDetail =
        physicalBucketAudit.verdict === "PASS"
          ? `Read-only scan of '${physicalBucketAudit.bucketName}' verified ${physicalBucketAudit.physicalObjectsInspected} physical object(s) against ${physicalBucketAudit.metadataRecordsInspected} storage metadata record(s): 0 confirmed orphans, 0 missing physical objects, 0 non-canonical paths (${physicalBucketAudit.pendingDeletionWithPhysicalObjectCount} deletion_pending object(s) tracked separately).`
          : physicalBucketAudit.verdict === "FAIL"
            ? `Read-only scan of '${physicalBucketAudit.bucketName}' inspected ${physicalBucketAudit.physicalObjectsInspected} physical object(s) and ${physicalBucketAudit.metadataRecordsInspected} metadata record(s): ${physicalBucketAudit.confirmedOrphanObjectsCount} confirmed orphan(s), ${physicalBucketAudit.missingPhysicalObjectsCount} missing physical object(s), ${physicalBucketAudit.nonCanonicalOrInconsistentPathsCount} non-canonical path(s), ${physicalBucketAudit.pendingDeletionWithPhysicalObjectCount} pending deletion object(s).`
            : `Physical bucket audit is NOT_VERIFIABLE (truncated=${String(physicalBucketAudit.truncated)}, reason=${physicalBucketAudit.truncationReason ?? "unverifiable_entries"}): inspected ${physicalBucketAudit.physicalObjectsInspected} object(s), ${physicalBucketAudit.metadataRecordsInspected} metadata record(s), ${physicalBucketAudit.confirmedOrphanObjectsCount} confirmed orphan(s), ${physicalBucketAudit.nonCanonicalOrInconsistentPathsCount} non-canonical path(s), ${physicalBucketAudit.unverifiableCasesCount} unverifiable case(s).`;

      const diagnostics: Sa04StorageDiagnosticCheck[] = [
        {
          id: "server_upload_runtime_config",
          labelEn: "Server upload runtime configuration",
          labelFr: "Configuration runtime d'upload serveur",
          verdict: runtime.runtimeConfigStatus,
          source: "src/server/supabaseRepositories.ts (resolveServerUploadRuntimeConfig)",
          detail:
            runtime.runtimeConfigStatus === "PASS"
              ? runtime.deploymentTarget
                ? `Bucket '${runtime.bucketName}', target '${runtime.deploymentTarget}', max ${runtime.maxUploadLabel ?? "unknown"}, transport '${runtime.preferredTransport ?? "unknown"}'.`
                : `Bucket '${runtime.bucketName}' configured (${runtime.allowedMimeTypesCount} MIME types, ${runtime.allowedExtensionsCount} extensions).`
              : runtime.runtimeConfigError ??
                "Invalid server upload runtime configuration.",
        },
        {
          id: "project_files_metadata_read",
          labelEn: "PostgreSQL metadata table (public.project_files)",
          labelFr: "Table de métadonnées PostgreSQL (public.project_files)",
          verdict: "PASS",
          source: "public.project_files (read-only bounded paginated SELECT)",
          detail: `${summary.totalMetadataRecords} metadata record(s) exhaustively aggregated across ${aggregated.pagesFetched} page(s) (${summary.activeFilesCount} active, ${summary.deletionPendingCount} deletion_pending, ${summary.deletedFilesCount} deleted).`,
        },
        {
          id: "pending_deletions_health",
          labelEn: "Pending deletions & reconciliation lease health",
          labelFr: "Santé des suppressions en attente et baux de réconciliation",
          verdict:
            summary.recordsWithDeletionErrorsCount > 0 ||
            summary.expiredLeaseCount > 0
              ? "FAIL"
              : "PASS",
          source: "public.project_files (deletion_state, deletion_last_error, lease expiry)",
          detail:
            summary.recordsWithDeletionErrorsCount > 0 ||
            summary.expiredLeaseCount > 0
              ? `${summary.recordsWithDeletionErrorsCount} record(s) with deletion_last_error and ${summary.expiredLeaseCount} expired lease(s) detected.`
              : `${summary.deletionPendingCount} pending deletion(s), 0 recorded deletion errors, 0 expired leases.`,
        },
        {
          id: "checksum_coverage",
          labelEn: "SHA-256 checksum coverage (active storage files)",
          labelFr: "Couverture des empreintes SHA-256 (fichiers actifs)",
          verdict:
            aggregated.activeStorageFilesCount === 0
              ? "NOT_VERIFIABLE"
              : aggregated.activeStorageWithChecksumCount ===
                  aggregated.activeStorageFilesCount
                ? "PASS"
                : "FAIL",
          source: "public.project_files.checksum_sha256",
          detail:
            aggregated.activeStorageFilesCount === 0
              ? "No active storage_file rows exist in public.project_files to verify SHA-256 coverage."
              : `${aggregated.activeStorageWithChecksumCount}/${aggregated.activeStorageFilesCount} active storage file(s) carry a SHA-256 checksum.`,
        },
        {
          id: "physical_bucket_objects_audit",
          labelEn: "Physical bucket occupancy & orphan object scan",
          labelFr: "Occupation physique du bucket et détection d'orphelins",
          verdict: physicalBucketAudit.verdict,
          source:
            "Supabase Storage bucket API (pdi-project-files, read-only bounded list()) vs public.project_files",
          detail: physicalAuditDetail,
        },
        {
          id: "storage_rls_and_privileges_live",
          labelEn: "Live PostgreSQL RLS policies & bucket privileges",
          labelFr: "Politiques RLS PostgreSQL et privilèges bucket en production",
          verdict: "NOT_VERIFIABLE",
          source: "PostgreSQL pg_catalog / storage.buckets (not introspected via REST API)",
          detail:
            "Live database RLS policies, GRANTs, and private bucket flags cannot be verified from read-only application queries without direct SQL catalog access.",
        },
        {
          id: "profiles_storage_quota_sync",
          labelEn: "Quota parity (profiles.storage_used_kb vs metadata & physical bucket)",
          labelFr: "Parité de quota (profiles.storage_used_kb vs métadonnées et bucket physique)",
          verdict: quotaParityAudit.verdict,
          source:
            "public.profiles.storage_used_kb vs public.project_files.size_bytes (+ FIX-02 physical bucket)",
          detail: quotaParityAudit.detail,
        },
      ];

      // 5. Projection sans secret (`deletion_lease_token` jamais exposé)
      const items: Sa04StorageFileRecordItem[] = pagedRows.map((row) => {
        const projectId =
          typeof row.project_id === "string" ? row.project_id : null;
        const ownerId = typeof row.owner_id === "string" ? row.owner_id : null;
        const ownerDetails = ownerId ? profileDetailsMap.get(ownerId) : undefined;
        const hasLeaseToken =
          typeof row.deletion_lease_token === "string" &&
          row.deletion_lease_token.trim().length > 0;
        const leaseExpiresAt =
          typeof row.deletion_lease_expires_at === "string"
            ? row.deletion_lease_expires_at
            : null;
        const leaseExpiresMs = leaseExpiresAt ? Date.parse(leaseExpiresAt) : NaN;
        const hasActiveLease =
          hasLeaseToken &&
          (!Number.isFinite(leaseExpiresMs) || leaseExpiresMs > nowMs);
        const checksum =
          typeof row.checksum_sha256 === "string" &&
          row.checksum_sha256.trim().length > 0
            ? row.checksum_sha256.trim()
            : null;
        const rawLastError =
          typeof row.deletion_last_error === "string" &&
          row.deletion_last_error.trim().length > 0
            ? sanitizeSupabaseAdminError(row.deletion_last_error)
            : null;
        const attempts = parseFiniteNonNegativeNumber(row.deletion_attempts) ?? 0;

        return {
          id: typeof row.id === "string" ? row.id : "",
          projectId,
          projectName: projectId ? projectNameMap.get(projectId) ?? null : null,
          ownerId,
          ownerEmail: ownerDetails?.email ?? null,
          ownerName: ownerDetails?.name ?? null,
          name: typeof row.name === "string" ? row.name : "(unnamed)",
          fileKind:
            typeof row.file_kind === "string" ? row.file_kind : "storage_file",
          mimeType:
            typeof row.mime_type === "string"
              ? row.mime_type
              : "application/octet-stream",
          sizeBytes: parseFiniteNonNegativeNumber(row.size_bytes),
          storageBucket:
            typeof row.storage_bucket === "string" ? row.storage_bucket : null,
          storagePath:
            typeof row.storage_path === "string" ? row.storage_path : null,
          checksumSha256: checksum,
          hasChecksum: checksum !== null,
          status: typeof row.status === "string" ? row.status : "ready",
          deletionState:
            typeof row.deletion_state === "string"
              ? row.deletion_state
              : "active",
          deletionRequestedAt:
            typeof row.deletion_requested_at === "string"
              ? row.deletion_requested_at
              : null,
          deletionCompletedAt:
            typeof row.deletion_completed_at === "string"
              ? row.deletion_completed_at
              : null,
          deletionAttempts: Math.floor(attempts),
          deletionLastError: rawLastError,
          deletionRequestedBy:
            typeof row.deletion_requested_by === "string"
              ? row.deletion_requested_by
              : null,
          hasActiveLease,
          deletionLeaseExpiresAt: leaseExpiresAt,
          createdAt:
            typeof row.created_at === "string" ? row.created_at : null,
          updatedAt:
            typeof row.updated_at === "string" ? row.updated_at : null,
        };
      });

      const totalPages =
        exactTotal === 0 ? 0 : Math.ceil(exactTotal / validated.pageSize);

      const pagination: Sa04StoragePagination = {
        page: validated.page,
        pageSize: validated.pageSize,
        total: exactTotal,
        totalPages,
        hasNextPage: totalPages > 0 && validated.page < totalPages,
        hasPrevPage: validated.page > 1,
      };

      const appliedFilters: Sa04StorageAppliedFilters = {
        search: validated.search,
        deletionState: validated.deletionState,
        fileKind: validated.fileKind,
        hasError: validated.hasError,
        projectId: validated.projectId,
        ownerId: validated.ownerId,
        sortBy: validated.sortBy,
        sortDir: validated.sortDir,
      };

      return {
        readOnly: true,
        generatedAt: new Date(nowMs).toISOString(),
        dataSources: {
          metadataTable: "public.project_files",
          projectsTable: "public.projects",
          profilesTable: "public.profiles",
          physicalBucket:
            physicalBucketAudit.verdict === "NOT_VERIFIABLE"
              ? "NOT_VERIFIABLE"
              : "pdi-project-files",
        },
        runtime,
        summary,
        physicalBucketAudit,
        quotaParityAudit,
        diagnostics,
        items,
        pagination,
        appliedFilters,
      };
    },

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

