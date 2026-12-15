export const CLARITY_CONSENT_STORAGE_KEY = "pdi.privacy.clarity_consent.v1" as const;
export const CLARITY_CONSENT_POLICY_VERSION = "2026-12-14.v1" as const;
export const CLARITY_CONSENT_MECHANISM_VERSION = "04-C.1.v1" as const;

/**
 * LP-04 Preparation Contract:
 * Zero third-party analytics SDK is embedded or activated in this module.
 */
export const ANALYTICS_SDK_EMBEDDED_IN_LP04 = false as const;

export type ConsentStatus = "unavailable" | "denied" | "granted" | "revoked";
export type PersistedConsentDecision = "granted" | "denied" | "revoked";

export interface StoredConsentRecord {
  readonly policyVersion: typeof CLARITY_CONSENT_POLICY_VERSION;
  readonly mechanismVersion: typeof CLARITY_CONSENT_MECHANISM_VERSION;
  readonly decision: PersistedConsentDecision;
  readonly timestamp: string;
}

export interface MarketingConsentState {
  readonly status: ConsentStatus;
  readonly mechanismAvailable: boolean;
  readonly explicitOptIn: boolean;
  readonly record: StoredConsentRecord | null;
}

export interface AnalyticsEvaluationInput {
  readonly consentFeatureEnabled?: boolean;
  readonly projectId?: string | null;
  readonly consent?: MarketingConsentState;
  readonly isAuthenticated?: boolean;
  readonly isSandbox?: boolean;
  readonly pathname?: string;
  readonly search?: string;
  readonly hash?: string;
  readonly sdkEmbedded?: boolean;
}

export interface AnalyticsEvaluationResult {
  readonly allowed: boolean;
  readonly blockReason: string | null;
}

const ALLOWED_KEYS = new Set<string>([
  "policyVersion",
  "mechanismVersion",
  "decision",
  "timestamp",
]);
const ALLOWED_DECISIONS = new Set<string>(["granted", "denied", "revoked"]);
const ISO_UTC_REGEX = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;
const PROJECT_ID_REGEX = /^[a-z0-9]{6,32}$/i;
const SENSITIVE_ROUTE_REGEX =
  /(?:^|[\s/?#&_=-])(?:auth|login|register|signup|reset-password|recovery|admin|super[_-]?admin|payment|billing|checkout|subscription|license|isometric|sketch|cad|workspace|pdi_workspace=secondary)(?:[\s/?#&_=-]|$)/i;

export function parseStoredConsentRecord(raw: string | null): StoredConsentRecord | null {
  if (!raw || typeof raw !== "string") {
    return null;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return null;
  }

  const obj = parsed as Record<string, unknown>;
  const keys = Object.keys(obj);
  if (keys.length !== ALLOWED_KEYS.size || keys.some((k) => !ALLOWED_KEYS.has(k))) {
    return null;
  }

  if (
    obj.policyVersion !== CLARITY_CONSENT_POLICY_VERSION ||
    obj.mechanismVersion !== CLARITY_CONSENT_MECHANISM_VERSION
  ) {
    return null;
  }

  if (typeof obj.decision !== "string" || !ALLOWED_DECISIONS.has(obj.decision)) {
    return null;
  }

  if (
    typeof obj.timestamp !== "string" ||
    !ISO_UTC_REGEX.test(obj.timestamp) ||
    Number.isNaN(Date.parse(obj.timestamp))
  ) {
    return null;
  }

  return {
    policyVersion: CLARITY_CONSENT_POLICY_VERSION,
    mechanismVersion: CLARITY_CONSENT_MECHANISM_VERSION,
    decision: obj.decision as PersistedConsentDecision,
    timestamp: obj.timestamp,
  };
}

export function buildConsentStateFromStorage(
  storage: Pick<Storage, "getItem"> | null
): MarketingConsentState {
  if (!storage || typeof storage.getItem !== "function") {
    return {
      status: "unavailable",
      mechanismAvailable: false,
      explicitOptIn: false,
      record: null,
    };
  }

  let raw: string | null = null;
  try {
    raw = storage.getItem(CLARITY_CONSENT_STORAGE_KEY);
  } catch {
    return {
      status: "unavailable",
      mechanismAvailable: false,
      explicitOptIn: false,
      record: null,
    };
  }

  const record = parseStoredConsentRecord(raw);
  if (!record) {
    return {
      status: "unavailable",
      mechanismAvailable: true,
      explicitOptIn: false,
      record: null,
    };
  }

  return {
    status: record.decision,
    mechanismAvailable: true,
    explicitOptIn: record.decision === "granted",
    record,
  };
}

export function evaluateMarketingAnalyticsPolicy(
  input: AnalyticsEvaluationInput
): AnalyticsEvaluationResult {
  if (!(input.sdkEmbedded ?? ANALYTICS_SDK_EMBEDDED_IN_LP04)) {
    return { allowed: false, blockReason: "sdk_not_embedded_in_lp04" };
  }

  if (!input.consentFeatureEnabled) {
    return { allowed: false, blockReason: "feature_flag_disabled" };
  }

  if (input.isSandbox) {
    return { allowed: false, blockReason: "sandbox_mode" };
  }

  if (input.isAuthenticated) {
    return { allowed: false, blockReason: "authenticated_session_forbidden" };
  }

  const combinedLocation = `${input.pathname ?? ""} ${input.search ?? ""} ${input.hash ?? ""}`;
  if (SENSITIVE_ROUTE_REGEX.test(combinedLocation)) {
    return { allowed: false, blockReason: "sensitive_route_forbidden" };
  }

  const pid = typeof input.projectId === "string" ? input.projectId.trim() : "";
  if (!pid || !PROJECT_ID_REGEX.test(pid)) {
    return { allowed: false, blockReason: "missing_or_invalid_project_id" };
  }

  const consent = input.consent;
  if (!consent || !consent.mechanismAvailable) {
    return { allowed: false, blockReason: "no_consent_mechanism" };
  }

  if (consent.status === "revoked") {
    return { allowed: false, blockReason: "consent_revoked" };
  }

  if (consent.status !== "granted" || !consent.explicitOptIn) {
    return { allowed: false, blockReason: "consent_not_granted" };
  }

  return { allowed: true, blockReason: null };
}
