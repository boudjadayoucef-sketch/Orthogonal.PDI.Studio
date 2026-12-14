/**
 * ============================================================================
 * ORTHOGONAL PD&I STUDIO — SA-04 / CLARITY 04-C.2
 * Contrats partagés, validation stricte et normalisation des données
 * Microsoft Clarity pour la console Super Admin.
 *
 * Module 100 % pur et portable (zéro DOM, zéro SDK Clarity navigateur,
 * zéro `process.env`, zéro appel réseau, zéro secret).
 * ============================================================================
 */

import { isValidClarityProjectId } from "../../lib/clarityGovernance.js";

export const CLARITY_DATA_EXPORT_API_ENDPOINT =
  "https://www.clarity.ms/export-data/api/v1/project-live-insights" as const;

export const CLARITY_DATA_EXPORT_ALLOWED_DAYS = [1, 2, 3] as const;
export type ClarityExportNumOfDays =
  (typeof CLARITY_DATA_EXPORT_ALLOWED_DAYS)[number];

export const CLARITY_DATA_EXPORT_ALLOWED_DIMENSIONS = [
  "Device",
  "OS",
  "Browser",
  "Country/Region",
  "URL",
  "Source",
  "Channel",
] as const;
export type ClarityExportDimension =
  (typeof CLARITY_DATA_EXPORT_ALLOWED_DIMENSIONS)[number];

export const CLARITY_DAILY_REQUEST_QUOTA = 10 as const;
export const CLARITY_MAX_WINDOW_DAYS = 3 as const;
export const CLARITY_MAX_ROWS_PER_METRIC = 1000 as const;
export const CLARITY_MAX_METRICS_GROUPS = 25 as const;

export const CLARITY_FORBIDDEN_ACTOR_OVERRIDE_FIELDS = [
  "actorUserId",
  "actor_user_id",
  "actorEmail",
  "actor_email",
  "actorId",
  "actor_id",
  "updatedBy",
  "updated_by",
  "isSuperAdmin",
  "adminRole",
  "grantedCapabilities",
] as const;

export type ClarityAnalyticsUnavailableReason =
  | "api_token_missing"
  | "project_id_missing"
  | "project_id_invalid"
  | "sandbox_blocked"
  | "sync_not_executed"
  | "upstream_unauthorized"
  | "upstream_forbidden"
  | "upstream_rate_limited"
  | "upstream_error"
  | "upstream_timeout"
  | "network_error"
  | "invalid_response";

export interface ClarityConsentMechanismMetadata {
  readonly policyVersion: string;
  readonly mechanismVersion: string;
  readonly defaultEnabled: false;
  readonly explicitOptInRequired: true;
  readonly revocable: true;
  readonly landingOnly: true;
  readonly excludesAuthenticatedSessions: true;
  readonly excludesSensitiveZones: true;
}

export interface ClarityIntegrationConfigState {
  readonly projectConfigured: boolean;
  readonly projectIdValid: boolean;
  readonly maskedProjectId: string | null;
  readonly apiTokenConfigured: boolean;
  readonly integrationActive: boolean;
  readonly activationSummary: string;
  readonly cspScriptSrcReady: boolean;
  readonly cspSummary: string;
  readonly sandboxActive: boolean;
  readonly consentMechanism: ClarityConsentMechanismMetadata;
}

export interface ClarityAnalyticsSourceState {
  readonly available: boolean;
  readonly status: "available" | "unavailable";
  readonly reasonCode: ClarityAnalyticsUnavailableReason | null;
  readonly message: string;
  readonly officialEndpoint: typeof CLARITY_DATA_EXPORT_API_ENDPOINT;
  readonly dailyQuotaLimit: typeof CLARITY_DAILY_REQUEST_QUOTA;
  readonly maxWindowDays: typeof CLARITY_MAX_WINDOW_DAYS;
}

export interface ClarityNormalizedMetricRow {
  readonly dimensionValue: string | null;
  readonly values: Readonly<Record<string, number | string>>;
}

export interface ClarityNormalizedMetricGroup {
  readonly metricName: string;
  readonly rowCount: number;
  readonly rows: readonly ClarityNormalizedMetricRow[];
}

export interface ClarityNormalizedInsightsSnapshot {
  readonly sourceEndpoint: typeof CLARITY_DATA_EXPORT_API_ENDPOINT;
  readonly periodDays: ClarityExportNumOfDays;
  readonly periodLabel: string;
  readonly dimension1: ClarityExportDimension | null;
  readonly collectedAt: string;
  readonly metrics: readonly ClarityNormalizedMetricGroup[];
}

export interface Sa04ClarityStatusResponse {
  readonly ok: true;
  readonly checkedAt: string;
  readonly lastVerifiedAt: string | null;
  readonly lastSyncAt: string | null;
  readonly config: ClarityIntegrationConfigState;
  readonly analyticsSource: ClarityAnalyticsSourceState;
  readonly insights: ClarityNormalizedInsightsSnapshot | null;
}

const SECRET_PATTERN_LIST: readonly RegExp[] = [
  /\bBearer\s+[A-Za-z0-9._~+/-]{8,}=*/i,
  /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}/,
  /\bsb_secret_[0-9a-zA-Z_-]{8,}\b/i,
  /\bsbp_[0-9a-zA-Z_-]{8,}\b/i,
  /\bsk_(?:live|test)_[0-9a-zA-Z_-]{8,}\b/i,
  /-----BEGIN\s+[A-Z0-9\s]*PRIVATE KEY-----/i,
];

const RESERVED_METRIC_NAME_REGEX = /^[A-Za-z0-9 _./-]{1,64}$/;
const SAFE_FIELD_KEY_REGEX = /^[A-Za-z0-9_-]{1,64}$/;

export function isPlainClarityRecord(
  value: unknown
): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype
  );
}

export function containsClaritySensitiveSecret(value: string): boolean {
  return SECRET_PATTERN_LIST.some((pattern) => pattern.test(value));
}

/**
 * Masque l'identifiant du projet Clarity pour l'affichage Super Admin
 * sans jamais exposer la chaîne brute complète.
 */
export function maskClarityProjectId(rawProjectId: unknown): string | null {
  if (typeof rawProjectId !== "string") {
    return null;
  }
  const trimmed = rawProjectId.trim();
  if (!trimmed || !isValidClarityProjectId(trimmed)) {
    return null;
  }
  if (trimmed.length <= 4) {
    return "•".repeat(trimmed.length);
  }
  const prefix = trimmed.slice(0, 2);
  const suffix = trimmed.slice(-2);
  const maskedLength = Math.min(8, Math.max(4, trimmed.length - 4));
  return `${prefix}${"•".repeat(maskedLength)}${suffix}`;
}

export function isAllowedClarityNumOfDays(
  value: unknown
): value is ClarityExportNumOfDays {
  return value === 1 || value === 2 || value === 3;
}

export function isAllowedClarityDimension(
  value: unknown
): value is ClarityExportDimension {
  return (
    typeof value === "string" &&
    (CLARITY_DATA_EXPORT_ALLOWED_DIMENSIONS as readonly string[]).includes(value)
  );
}

export function formatClarityPeriodLabel(numOfDays: ClarityExportNumOfDays): string {
  switch (numOfDays) {
    case 1:
      return "Last 24h (UTC)";
    case 2:
      return "Last 48h (UTC)";
    case 3:
      return "Last 72h (UTC)";
  }
}

export function detectClarityForbiddenActorOverride(
  payload: unknown
): string | null {
  if (!isPlainClarityRecord(payload)) {
    return null;
  }
  for (const field of CLARITY_FORBIDDEN_ACTOR_OVERRIDE_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(payload, field)) {
      return field;
    }
  }
  return null;
}

function normalizeMetricFieldValue(raw: unknown): number | string | null {
  if (typeof raw === "number") {
    return Number.isFinite(raw) ? raw : null;
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed || trimmed.length > 160) {
      return null;
    }
    if (containsClaritySensitiveSecret(trimmed)) {
      return null;
    }
    if (/^-?\d+(?:\.\d+)?$/.test(trimmed)) {
      const num = Number(trimmed);
      if (Number.isFinite(num)) {
        return num;
      }
    }
    return trimmed;
  }
  return null;
}

/**
 * Valide et normalise strictement une réponse JSON retournée par
 * `GET https://www.clarity.ms/export-data/api/v1/project-live-insights`.
 * Refuse toute réponse non conforme sans jamais inventer de métriques.
 */
export function normalizeClarityExportApiPayload(
  rawPayload: unknown,
  options: {
    readonly numOfDays: ClarityExportNumOfDays;
    readonly dimension1?: ClarityExportDimension | null;
    readonly collectedAt: string;
  }
):
  | { readonly ok: true; readonly data: ClarityNormalizedInsightsSnapshot }
  | {
      readonly ok: false;
      readonly code: "clarity/invalid-response";
      readonly error: string;
    } {
  if (!Array.isArray(rawPayload)) {
    return {
      ok: false,
      code: "clarity/invalid-response",
      error:
        "Microsoft Clarity Data Export API returned a non-array payload.",
    };
  }

  if (rawPayload.length > CLARITY_MAX_METRICS_GROUPS) {
    return {
      ok: false,
      code: "clarity/invalid-response",
      error:
        "Microsoft Clarity Data Export API returned more metric groups than permitted.",
    };
  }

  const normalizedMetrics: ClarityNormalizedMetricGroup[] = [];

  for (const item of rawPayload) {
    if (!isPlainClarityRecord(item)) {
      return {
        ok: false,
        code: "clarity/invalid-response",
        error: "Malformed metric entry in Microsoft Clarity response.",
      };
    }

    const rawMetricName =
      typeof item.metricName === "string" ? item.metricName.trim() : "";
    if (!rawMetricName || !RESERVED_METRIC_NAME_REGEX.test(rawMetricName)) {
      return {
        ok: false,
        code: "clarity/invalid-response",
        error: "Missing or invalid metricName in Microsoft Clarity response.",
      };
    }

    if (!Array.isArray(item.information)) {
      return {
        ok: false,
        code: "clarity/invalid-response",
        error: `Metric '${rawMetricName}' is missing its 'information' array.`,
      };
    }

    if (item.information.length > CLARITY_MAX_ROWS_PER_METRIC) {
      return {
        ok: false,
        code: "clarity/invalid-response",
        error: `Metric '${rawMetricName}' exceeds the 1000-row API bound.`,
      };
    }

    const normalizedRows: ClarityNormalizedMetricRow[] = [];

    for (const rawRow of item.information) {
      if (!isPlainClarityRecord(rawRow)) {
        return {
          ok: false,
          code: "clarity/invalid-response",
          error: `Malformed row inside metric '${rawMetricName}'.`,
        };
      }

      const rowValues: Record<string, number | string> = {};
      let dimensionValue: string | null = null;
      const dimensionKey = options.dimension1 ?? null;

      for (const [rawKey, rawVal] of Object.entries(rawRow)) {
        const key = rawKey.trim();
        if (!SAFE_FIELD_KEY_REGEX.test(key)) {
          continue;
        }
        const normalizedVal = normalizeMetricFieldValue(rawVal);
        if (normalizedVal === null) {
          return {
            ok: false,
            code: "clarity/invalid-response",
            error: `Invalid or unsafe field value for '${key}' in metric '${rawMetricName}'.`,
          };
        }
        if (
          dimensionKey &&
          key.toLowerCase() === dimensionKey.toLowerCase() &&
          typeof normalizedVal === "string"
        ) {
          dimensionValue = normalizedVal;
        } else {
          rowValues[key] = normalizedVal;
        }
      }

      if (Object.keys(rowValues).length === 0 && dimensionValue === null) {
        return {
          ok: false,
          code: "clarity/invalid-response",
          error: `Empty information row in metric '${rawMetricName}'.`,
        };
      }

      normalizedRows.push({
        dimensionValue,
        values: rowValues,
      });
    }

    normalizedMetrics.push({
      metricName: rawMetricName,
      rowCount: normalizedRows.length,
      rows: normalizedRows,
    });
  }

  return {
    ok: true,
    data: {
      sourceEndpoint: CLARITY_DATA_EXPORT_API_ENDPOINT,
      periodDays: options.numOfDays,
      periodLabel: formatClarityPeriodLabel(options.numOfDays),
      dimension1: options.dimension1 ?? null,
      collectedAt: options.collectedAt,
      metrics: normalizedMetrics,
    },
  };
}
