/**
 * ============================================================================
 * ORTHOGONAL PD&I STUDIO — SA-04 LOT 04-A (R1)
 * Politique pure de gouvernance, consentement et contexte pour Microsoft Clarity.
 *
 * Responsabilité unique :
 * - Définir les contrats stricts d'autorisation, de consentement et de révocation.
 * - Classifier les contextes interdits (Sandbox, Super Admin, Auth/Récupération,
 *   Paiement/Licences/Facturation, Écrans et données d'ingénierie sensibles).
 * - Aucun appel SDK, aucune mutation DOM, aucun stockage navigateur, aucun log.
 * ============================================================================
 */

import { isStagingSandboxMode } from "./stagingSandbox.js";

export type ClarityConsentStatus =
  | "unavailable"
  | "denied"
  | "granted"
  | "revoked";

export interface ClarityConsentDecision {
  readonly status: ClarityConsentStatus;
  readonly mechanismAvailable: boolean;
  readonly explicitOptIn: boolean;
}

export type ClarityBlockReason =
  | "missing_project_id"
  | "invalid_project_id"
  | "no_consent_mechanism"
  | "consent_not_granted"
  | "consent_revoked"
  | "sandbox_mode"
  | "non_browser_environment"
  | "sensitive_context_super_admin"
  | "sensitive_context_auth_or_recovery"
  | "sensitive_context_billing_or_license"
  | "sensitive_context_engineering"
  | "sensitive_context_secondary_workspace";

export interface ClarityRuntimeContext {
  readonly isBrowser?: boolean;
  readonly pathname?: string;
  readonly search?: string;
  readonly hash?: string;
  readonly activeModule?: string | null;
  readonly stage?: string | null;
  readonly isAuthenticated?: boolean;
  readonly authMode?: string | null;
  readonly env?: Record<string, unknown>;
}

export interface ClaritySensitiveContextResult {
  readonly isSensitive: boolean;
  readonly reason: ClarityBlockReason | null;
  readonly category: string | null;
}

export interface ClarityGovernanceEvaluationInput {
  readonly projectId?: string | null;
  readonly consent?: ClarityConsentDecision | null;
  readonly revoked?: boolean;
  readonly context?: ClarityRuntimeContext;
}

export interface ClarityGovernanceEvaluationResult {
  readonly allowed: boolean;
  readonly blockReason: ClarityBlockReason | null;
  readonly consentStatus: ClarityConsentStatus;
  readonly sensitiveCategory: string | null;
}

/**
 * État par défaut fail-closed : aucun mécanisme de consentement utilisateur
 * auditable n'est encore implémenté dans l'application.
 */
export const DEFAULT_UNAVAILABLE_CLARITY_CONSENT: ClarityConsentDecision =
  Object.freeze({
    status: "unavailable",
    mechanismAvailable: false,
    explicitOptIn: false,
  });

/**
 * Modules applicatifs interdits à tout tracking télémétrique Clarity
 * (Super Admin, Auth/Profil, Abonnements/Licences et tous modules d'ingénierie).
 */
export const CLARITY_FORBIDDEN_MODULES: ReadonlySet<string> = new Set([
  "super_admin_console",
  "profile",
  "subscription",
  "license_keys",
  "isometric",
  "sketch",
  "vision",
  "cad",
  "json",
  "pdf",
  "drive",
  "projects",
  "assistant",
]);

export const CLARITY_PUBLIC_ALLOWED_STAGES: ReadonlySet<string> = new Set([
  "landing",
]);

const CLARITY_PROJECT_ID_REGEX = /^[a-z0-9]{6,32}$/i;

export function isValidClarityProjectId(rawProjectId: unknown): boolean {
  if (typeof rawProjectId !== "string") {
    return false;
  }
  return CLARITY_PROJECT_ID_REGEX.test(rawProjectId.trim());
}

/**
 * Normalise une chaîne d'URL pour classification défensive des contextes sensibles.
 */
function buildNormalizedLocationTarget(context: ClarityRuntimeContext): string {
  const pathname = typeof context.pathname === "string" ? context.pathname : "";
  const search = typeof context.search === "string" ? context.search : "";
  const hash = typeof context.hash === "string" ? context.hash : "";
  return `${pathname} ${search} ${hash}`.toLowerCase();
}

/**
 * Classifie un contexte applicatif et identifie les écrans ou données sensibles
 * où le tracking Clarity doit impérativement rester désactivé.
 */
export function classifySensitiveClarityContext(
  context: ClarityRuntimeContext = {}
): ClaritySensitiveContextResult {
  const combinedUrl = buildNormalizedLocationTarget(context);
  const rawModule =
    typeof context.activeModule === "string"
      ? context.activeModule.trim().toLowerCase()
      : null;
  const rawStage =
    typeof context.stage === "string"
      ? context.stage.trim().toLowerCase()
      : null;
  const rawAuthMode =
    typeof context.authMode === "string"
      ? context.authMode.trim().toLowerCase()
      : null;

  // 0. Session authentifiée (même sur la landing publique -> interdiction absolue)
  if (
    context.isAuthenticated === true ||
    (rawAuthMode !== null && rawAuthMode !== "" && rawAuthMode !== "guest")
  ) {
    return {
      isSensitive: true,
      reason: "sensitive_context_auth_or_recovery",
      category: "authenticated_session",
    };
  }

  // 1. Écran secondaire multi-moniteur (3D, spool, BOM/MTO, bibliothèque, documents)
  if (
    /[?&]pdi_workspace=secondary\b/i.test(combinedUrl) ||
    /[?&]view=(?:3d|spool|properties|library|bom|tree|documents)\b/i.test(
      combinedUrl
    )
  ) {
    return {
      isSensitive: true,
      reason: "sensitive_context_secondary_workspace",
      category: "secondary_engineering_workspace",
    };
  }

  // 2. Super Admin (module ou URL)
  if (
    rawModule === "super_admin_console" ||
    /(?:^|[\s/?#&_=-])(?:super[_-]?admin|admin)(?:[\s/?#&_=-]|$)/i.test(
      combinedUrl
    )
  ) {
    return {
      isSensitive: true,
      reason: "sensitive_context_super_admin",
      category: "super_admin",
    };
  }

  // 3. Authentification, profil et récupération de compte
  if (
    rawStage === "auth" ||
    rawModule === "profile" ||
    /(?:^|[\s/?#&_=-])(?:auth|login|register|signup|reset-password|recovery|token_hash|access_token|refresh_token)(?:[\s/?#&_=-]|$)/i.test(
      combinedUrl
    )
  ) {
    return {
      isSensitive: true,
      reason: "sensitive_context_auth_or_recovery",
      category: "authentication_or_recovery",
    };
  }

  // 4. Paiement, abonnement, licences et facturation
  if (
    rawModule === "subscription" ||
    rawModule === "license_keys" ||
    /(?:^|[\s/?#&_=-])(?:payment|payments|billing|checkout|subscription|license|licenses|paddle|slickpay)(?:[\s/?#&_=-]|$)/i.test(
      combinedUrl
    )
  ) {
    return {
      isSensitive: true,
      reason: "sensitive_context_billing_or_license",
      category: "billing_or_license",
    };
  }

  // 5. Modules et documents d'ingénierie sensibles (P&ID, isométriques, BOQ/MTO, plans)
  if (
    (rawModule !== null && CLARITY_FORBIDDEN_MODULES.has(rawModule)) ||
    rawStage === "workspace" ||
    /(?:^|[\s/?#&_=-])(?:isometric|sketch|cad|pid|p-id|boq|mto|bom|spool|welding|vision|projects|drive|pdf|json|engineering|workspace)(?:[\s/?#&_=-]|$)/i.test(
      combinedUrl
    )
  ) {
    return {
      isSensitive: true,
      reason: "sensitive_context_engineering",
      category: "engineering_or_confidential_data",
    };
  }

  // Si un stage est fourni explicitement hors landing public -> refuser en fail-closed
  if (rawStage !== null && !CLARITY_PUBLIC_ALLOWED_STAGES.has(rawStage)) {
    return {
      isSensitive: true,
      reason: "sensitive_context_engineering",
      category: "non_public_stage",
    };
  }

  return {
    isSensitive: false,
    reason: null,
    category: null,
  };
}

/**
 * Évalue de manière déterministe et fail-closed si l'initialisation Clarity est autorisée.
 */
export function evaluateClarityGovernancePolicy(
  input: ClarityGovernanceEvaluationInput = {}
): ClarityGovernanceEvaluationResult {
  const context = input.context ?? {};
  const consent = input.consent ?? DEFAULT_UNAVAILABLE_CLARITY_CONSENT;
  const isBrowser =
    context.isBrowser !== undefined
      ? context.isBrowser
      : typeof window !== "undefined";

  if (!isBrowser) {
    return {
      allowed: false,
      blockReason: "non_browser_environment",
      consentStatus: consent.status,
      sensitiveCategory: null,
    };
  }

  // Réutilisation exclusive du garde-fou Sandbox existant (`isStagingSandboxMode`)
  if (isStagingSandboxMode(context.env)) {
    return {
      allowed: false,
      blockReason: "sandbox_mode",
      consentStatus: consent.status,
      sensitiveCategory: "sandbox",
    };
  }

  // Exclusion stricte de tout écran ou contexte sensible
  const sensitiveCheck = classifySensitiveClarityContext(context);
  if (sensitiveCheck.isSensitive) {
    return {
      allowed: false,
      blockReason: sensitiveCheck.reason,
      consentStatus: consent.status,
      sensitiveCategory: sensitiveCheck.category,
    };
  }

  // Révocation prioritaire sur toute autre condition
  if (input.revoked === true || consent.status === "revoked") {
    return {
      allowed: false,
      blockReason: "consent_revoked",
      consentStatus: "revoked",
      sensitiveCategory: null,
    };
  }

  // Validation de configuration sans erreur bloquante
  const trimmedId =
    typeof input.projectId === "string" ? input.projectId.trim() : "";
  if (!trimmedId) {
    return {
      allowed: false,
      blockReason: "missing_project_id",
      consentStatus: consent.status,
      sensitiveCategory: null,
    };
  }
  if (!isValidClarityProjectId(trimmedId)) {
    return {
      allowed: false,
      blockReason: "invalid_project_id",
      consentStatus: consent.status,
      sensitiveCategory: null,
    };
  }

  // Désactivation stricte par défaut si aucun mécanisme de consentement réel n'est disponible
  if (!consent.mechanismAvailable) {
    return {
      allowed: false,
      blockReason: "no_consent_mechanism",
      consentStatus: "unavailable",
      sensitiveCategory: null,
    };
  }

  if (consent.status !== "granted" || consent.explicitOptIn !== true) {
    return {
      allowed: false,
      blockReason: "consent_not_granted",
      consentStatus: consent.status,
      sensitiveCategory: null,
    };
  }

  return {
    allowed: true,
    blockReason: null,
    consentStatus: "granted",
    sensitiveCategory: null,
  };
}
