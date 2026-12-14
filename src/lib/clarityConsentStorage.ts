/**
 * ============================================================================
 * ORTHOGONAL PD&I STUDIO — SA-04 / CLARITY 04-C.1
 * Persistance locale versionnée et fail-closed du consentement Microsoft Clarity.
 *
 * Garanties :
 * - Stocke exclusivement : policyVersion, mechanismVersion, decision, timestamp.
 * - Zéro donnée personnelle (aucun e-mail, uid, token, IP ou identifiant).
 * - Toute valeur absente, version inconnue, JSON corrompu, champ inattendu ou
 *   stockage indisponible maintient Clarity strictement désactivé (`unavailable`).
 * - Ne migre jamais silencieusement un ancien consentement non versionné en opt-in.
 * - La révocation neutralise immédiatement et persiste à travers les rechargements.
 * ============================================================================
 */

import type { ClarityConsentDecision, ClarityConsentStatus } from "./clarityGovernance.js";
import { resolveScopedStorageKey } from "./stagingSandbox.js";

export const CLARITY_CONSENT_STORAGE_KEY = "pdi.privacy.clarity_consent.v1" as const;
export const CLARITY_CONSENT_POLICY_VERSION = "2026-12-14.v1" as const;
export const CLARITY_CONSENT_MECHANISM_VERSION = "04-C.1.v1" as const;

export type PersistedClarityConsentDecision = "granted" | "denied" | "revoked";

export interface StoredClarityConsentRecord {
  readonly policyVersion: typeof CLARITY_CONSENT_POLICY_VERSION;
  readonly mechanismVersion: typeof CLARITY_CONSENT_MECHANISM_VERSION;
  readonly decision: PersistedClarityConsentDecision;
  readonly timestamp: string;
}

export interface ClarityConsentState extends ClarityConsentDecision {
  readonly status: ClarityConsentStatus;
  readonly mechanismAvailable: boolean;
  readonly explicitOptIn: boolean;
  readonly hasStoredDecision: boolean;
  readonly record: StoredClarityConsentRecord | null;
  readonly invalidReason?: string;
}

export type ClarityConsentStorageAdapter = Pick<
  Storage,
  "getItem" | "setItem" | "removeItem"
>;

export interface ClarityConsentStorageOptions {
  readonly storage?: ClarityConsentStorageAdapter | null;
  readonly env?: Record<string, unknown>;
  readonly now?: () => Date;
}

const ALLOWED_PERSISTED_DECISIONS = new Set<string>([
  "granted",
  "denied",
  "revoked",
]);

const ALLOWED_RECORD_KEYS = new Set<string>([
  "policyVersion",
  "mechanismVersion",
  "decision",
  "timestamp",
]);

const ISO_TIMESTAMP_REGEX =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;

function resolveDefaultConsentStorage(
  overrideStorage?: ClarityConsentStorageAdapter | null
): ClarityConsentStorageAdapter | null {
  if (overrideStorage !== undefined) {
    return overrideStorage;
  }
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      return window.localStorage;
    }
    if (typeof localStorage !== "undefined") {
      return localStorage;
    }
  } catch {
    return null;
  }
  return null;
}

function buildUnavailableState(
  mechanismAvailable: boolean,
  invalidReason?: string
): ClarityConsentState {
  return {
    status: "unavailable",
    mechanismAvailable,
    explicitOptIn: false,
    hasStoredDecision: false,
    record: null,
    ...(invalidReason ? { invalidReason } : {}),
  };
}

/**
 * Analyse et valide strictement un enregistrement brut de consentement stocké.
 * Rejette toute version inconnue, tout champ supplémentaire (anti-PII), tout
 * horodatage invalide ou toute valeur non strictement conforme.
 */
export function parseStoredClarityConsentRecord(rawValue: string | null): {
  readonly valid: boolean;
  readonly record: StoredClarityConsentRecord | null;
  readonly reason?: string;
} {
  if (rawValue === null || typeof rawValue !== "string" || rawValue.trim() === "") {
    return { valid: false, record: null, reason: "absent" };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawValue);
  } catch {
    return { valid: false, record: null, reason: "corrupted_json" };
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { valid: false, record: null, reason: "invalid_shape" };
  }

  const recordObj = parsed as Record<string, unknown>;
  const keys = Object.keys(recordObj);
  if (keys.length !== ALLOWED_RECORD_KEYS.size) {
    return { valid: false, record: null, reason: "unexpected_or_missing_keys" };
  }
  for (const key of keys) {
    if (!ALLOWED_RECORD_KEYS.has(key)) {
      return { valid: false, record: null, reason: "unexpected_key" };
    }
  }

  if (recordObj.policyVersion !== CLARITY_CONSENT_POLICY_VERSION) {
    return { valid: false, record: null, reason: "unknown_policy_version" };
  }

  if (recordObj.mechanismVersion !== CLARITY_CONSENT_MECHANISM_VERSION) {
    return { valid: false, record: null, reason: "unknown_mechanism_version" };
  }

  if (
    typeof recordObj.decision !== "string" ||
    !ALLOWED_PERSISTED_DECISIONS.has(recordObj.decision)
  ) {
    return { valid: false, record: null, reason: "invalid_decision" };
  }

  if (
    typeof recordObj.timestamp !== "string" ||
    !ISO_TIMESTAMP_REGEX.test(recordObj.timestamp) ||
    Number.isNaN(Date.parse(recordObj.timestamp))
  ) {
    return { valid: false, record: null, reason: "invalid_timestamp" };
  }

  return {
    valid: true,
    record: {
      policyVersion: CLARITY_CONSENT_POLICY_VERSION,
      mechanismVersion: CLARITY_CONSENT_MECHANISM_VERSION,
      decision: recordObj.decision as PersistedClarityConsentDecision,
      timestamp: recordObj.timestamp,
    },
  };
}

/**
 * Lit de manière robuste l'état de consentement Clarity depuis le stockage local.
 * Ne jette jamais d'erreur et échoue toujours en mode fermé (`unavailable` / refus).
 */
export function readClarityConsentState(
  options: ClarityConsentStorageOptions = {}
): ClarityConsentState {
  const storage = resolveDefaultConsentStorage(options.storage);
  if (
    !storage ||
    typeof storage.getItem !== "function" ||
    typeof storage.setItem !== "function"
  ) {
    return buildUnavailableState(false, "storage_unavailable");
  }

  const scopedKey = resolveScopedStorageKey(
    CLARITY_CONSENT_STORAGE_KEY,
    options.env
  );

  let rawValue: string | null;
  try {
    rawValue = storage.getItem(scopedKey);
  } catch {
    return buildUnavailableState(false, "storage_read_error");
  }

  const parsed = parseStoredClarityConsentRecord(rawValue);
  if (!parsed.valid || !parsed.record) {
    return buildUnavailableState(true, parsed.reason);
  }

  const { record } = parsed;
  if (record.decision === "granted") {
    return {
      status: "granted",
      mechanismAvailable: true,
      explicitOptIn: true,
      hasStoredDecision: true,
      record,
    };
  }

  if (record.decision === "revoked") {
    return {
      status: "revoked",
      mechanismAvailable: true,
      explicitOptIn: false,
      hasStoredDecision: true,
      record,
    };
  }

  return {
    status: "denied",
    mechanismAvailable: true,
    explicitOptIn: false,
    hasStoredDecision: true,
    record,
  };
}

/**
 * Persiste une décision explicite de consentement (`granted`, `denied` ou `revoked`).
 * Si l'écriture échoue, retourne `ok: false` et force l'état `unavailable`
 * (mechanismAvailable: false) pour garantir que Clarity reste désactivé.
 */
export function saveClarityConsentDecision(
  decision: PersistedClarityConsentDecision,
  options: ClarityConsentStorageOptions = {}
): {
  readonly ok: boolean;
  readonly state: ClarityConsentState;
} {
  if (!ALLOWED_PERSISTED_DECISIONS.has(decision)) {
    return {
      ok: false,
      state: buildUnavailableState(false, "invalid_decision_write"),
    };
  }

  const storage = resolveDefaultConsentStorage(options.storage);
  if (
    !storage ||
    typeof storage.getItem !== "function" ||
    typeof storage.setItem !== "function"
  ) {
    return {
      ok: false,
      state: buildUnavailableState(false, "storage_unavailable"),
    };
  }

  const nowDate = options.now ? options.now() : new Date();
  const timestamp = Number.isNaN(nowDate.getTime())
    ? new Date().toISOString()
    : nowDate.toISOString();

  const record: StoredClarityConsentRecord = {
    policyVersion: CLARITY_CONSENT_POLICY_VERSION,
    mechanismVersion: CLARITY_CONSENT_MECHANISM_VERSION,
    decision,
    timestamp,
  };

  const scopedKey = resolveScopedStorageKey(
    CLARITY_CONSENT_STORAGE_KEY,
    options.env
  );
  const serialized = JSON.stringify(record);

  try {
    storage.setItem(scopedKey, serialized);
    const readBack = storage.getItem(scopedKey);
    if (readBack !== serialized) {
      return {
        ok: false,
        state: buildUnavailableState(false, "storage_verification_failed"),
      };
    }
  } catch {
    return {
      ok: false,
      state: buildUnavailableState(false, "storage_write_error"),
    };
  }

  return {
    ok: true,
    state: {
      status: decision,
      mechanismAvailable: true,
      explicitOptIn: decision === "granted",
      hasStoredDecision: true,
      record,
    },
  };
}
