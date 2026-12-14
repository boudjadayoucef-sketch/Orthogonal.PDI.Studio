/**
 * ============================================================================
 * ORTHOGONAL PD&I STUDIO — SA-04 LOT 04-A (R1)
 * Wrapper gouverné Microsoft Clarity (Désactivé par défaut — Fail-Closed)
 *
 * Garanties :
 * - Aucune initialisation automatique au démarrage ni sans consentement explicite.
 * - Réutilisation stricte de `isStagingSandboxMode()` (zéro seconde détection env).
 * - Blocage strict sur Super Admin, Auth/Récupération, Paiement/Licences et
 *   tous les écrans ou documents d'ingénierie sensibles.
 * - Révocation effective neutralisant le runtime Clarity et bloquant toute
 *   nouvelle initialisation dans la session.
 * - Zéro `console.log`, zéro exposition d'identifiant de projet ou de secret.
 * ============================================================================
 */

import Clarity from "@microsoft/clarity";
import {
  classifySensitiveClarityContext,
  DEFAULT_UNAVAILABLE_CLARITY_CONSENT,
  evaluateClarityGovernancePolicy,
  isValidClarityProjectId,
  type ClarityBlockReason,
  type ClarityConsentDecision,
  type ClarityConsentStatus,
  type ClarityRuntimeContext,
} from "./clarityGovernance";
import { isStagingSandboxMode } from "./stagingSandbox";

const metaEnv =
  (typeof import.meta !== "undefined" && (import.meta as any)?.env) || {};

export const CLARITY_PROJECT_ID: string =
  typeof metaEnv.VITE_CLARITY_PROJECT_ID === "string"
    ? metaEnv.VITE_CLARITY_PROJECT_ID.trim()
    : "";

export interface ClaritySdkAdapter {
  init: (projectId: string) => void;
  consent?: (consent?: boolean) => void;
  consentV2?: (consentOptions?: {
    ad_Storage: "granted" | "denied";
    analytics_Storage: "granted" | "denied";
  }) => void;
}

export interface InitClarityOptions {
  readonly projectId?: string;
  readonly consent?: ClarityConsentDecision | null;
  readonly context?: ClarityRuntimeContext;
  readonly sdk?: ClaritySdkAdapter;
  readonly doc?: Pick<Document, "getElementById"> | null;
  readonly win?: Record<string, unknown> | null;
}

export interface ClarityGovernanceStateSnapshot {
  readonly configured: boolean;
  readonly initialized: boolean;
  readonly revoked: boolean;
  readonly consentStatus: ClarityConsentStatus;
  readonly lastBlockReason: ClarityBlockReason | null;
}

let isClarityInitialized = false;
let isClarityRevoked = false;
let activeConsentStatus: ClarityConsentStatus = "unavailable";
let lastBlockReason: ClarityBlockReason | null = "no_consent_mechanism";
let activeSdk: ClaritySdkAdapter | null = null;

function resolveDefaultDocument(
  overrideDoc?: Pick<Document, "getElementById"> | null
): Pick<Document, "getElementById"> | null {
  if (overrideDoc !== undefined) {
    return overrideDoc;
  }
  return typeof document !== "undefined" ? document : null;
}

function resolveDefaultWindow(
  overrideWin?: Record<string, unknown> | null
): Record<string, unknown> | null {
  if (overrideWin !== undefined) {
    return overrideWin;
  }
  return typeof window !== "undefined"
    ? (window as unknown as Record<string, unknown>)
    : null;
}

function buildEffectiveRuntimeContext(
  context?: ClarityRuntimeContext,
  overrideWin?: Record<string, unknown> | null
): ClarityRuntimeContext {
  const win = resolveDefaultWindow(overrideWin);
  const loc =
    win && typeof (win as { location?: unknown }).location === "object"
      ? ((win as { location?: Partial<Location> }).location ?? undefined)
      : undefined;

  return {
    isBrowser: context?.isBrowser ?? win !== null,
    pathname: context?.pathname ?? loc?.pathname ?? "",
    search: context?.search ?? loc?.search ?? "",
    hash: context?.hash ?? loc?.hash ?? "",
    activeModule: context?.activeModule,
    stage: context?.stage,
    isAuthenticated: context?.isAuthenticated,
    authMode: context?.authMode,
    env: context?.env,
  };
}

function neutralizeClarityRuntime(
  sdk: ClaritySdkAdapter | null,
  doc: Pick<Document, "getElementById"> | null,
  win: Record<string, unknown> | null
): void {
  try {
    sdk?.consentV2?.({
      ad_Storage: "denied",
      analytics_Storage: "denied",
    });
  } catch {
    // Ignore SDK opt-out errors
  }

  try {
    sdk?.consent?.(false);
  } catch {
    // Ignore SDK opt-out errors
  }

  try {
    const scriptNode = doc?.getElementById?.("clarity-script") as
      | { remove?: () => void }
      | null
      | undefined;
    if (scriptNode && typeof scriptNode.remove === "function") {
      scriptNode.remove();
    }
  } catch {
    // Ignore DOM cleanup errors
  }

  if (win) {
    try {
      const inertClarityStub = Object.assign(() => {}, {
        q: [] as unknown[],
      });
      Object.freeze(inertClarityStub);
      win.clarity = inertClarityStub;
    } catch {
      // Ignore frozen global object errors
    }
  }
}

/**
 * Initialise Microsoft Clarity uniquement si toutes les garanties de
 * gouvernance sont satisfaites (hors Sandbox, contexte non sensible,
 * consentement explicite valide et non révoqué, identifiant configuré).
 *
 * Par défaut (sans mécanisme de consentement explicite disponible),
 * retourne strictement `false` sans initialiser le SDK.
 */
export function initClarity(
  optionsOrProjectId?: InitClarityOptions | string
): boolean {
  const options: InitClarityOptions =
    typeof optionsOrProjectId === "string"
      ? { projectId: optionsOrProjectId }
      : (optionsOrProjectId ?? {});

  const resolvedProjectId =
    typeof options.projectId === "string"
      ? options.projectId.trim()
      : CLARITY_PROJECT_ID;

  const doc = resolveDefaultDocument(options.doc);
  const win = resolveDefaultWindow(options.win);
  const effectiveContext = buildEffectiveRuntimeContext(options.context, win);
  const consent = options.consent ?? DEFAULT_UNAVAILABLE_CLARITY_CONSENT;
  const sdk = options.sdk ?? Clarity;

  const evaluation = evaluateClarityGovernancePolicy({
    projectId: resolvedProjectId,
    consent,
    revoked: isClarityRevoked,
    context: effectiveContext,
  });

  if (!evaluation.allowed) {
    activeConsentStatus = evaluation.consentStatus;
    lastBlockReason = evaluation.blockReason;
    if (isClarityInitialized) {
      neutralizeClarityRuntime(activeSdk ?? sdk, doc, win);
      isClarityInitialized = false;
      activeSdk = null;
    }
    return false;
  }

  if (isClarityInitialized) {
    return true;
  }

  try {
    sdk.init(resolvedProjectId);
    sdk.consentV2?.({
      ad_Storage: "denied",
      analytics_Storage: "granted",
    });
    sdk.consent?.(true);
    isClarityInitialized = true;
    activeSdk = sdk;
    activeConsentStatus = "granted";
    lastBlockReason = null;
    return true;
  } catch {
    isClarityInitialized = false;
    activeSdk = null;
    lastBlockReason = "no_consent_mechanism";
    return false;
  }
}

/**
 * Révoque le consentement Clarity pour la session courante :
 * - bascule l'état interne sur `revoked` ;
 * - transmet les signaux de refus au SDK s'il était actif ;
 * - supprime la balise `#clarity-script` et neutralise `window.clarity` ;
 * - interdit toute nouvelle initialisation ou transmission ultérieure.
 */
export function revokeClarityConsent(options?: {
  readonly sdk?: ClaritySdkAdapter;
  readonly doc?: Pick<Document, "getElementById"> | null;
  readonly win?: Record<string, unknown> | null;
}): boolean {
  const doc = resolveDefaultDocument(options?.doc);
  const win = resolveDefaultWindow(options?.win);
  const sdk = options?.sdk ?? activeSdk ?? Clarity;

  isClarityRevoked = true;
  isClarityInitialized = false;
  activeConsentStatus = "revoked";
  lastBlockReason = "consent_revoked";

  neutralizeClarityRuntime(sdk, doc, win);
  activeSdk = null;
  return true;
}

/**
 * Vérifie dynamiquement qu'un contexte applicatif reste autorisé et neutralise
 * immédiatement tout tracking actif lors d'une transition vers un contexte interdit.
 */
export function enforceClarityContextGuard(
  context: ClarityRuntimeContext,
  options?: {
    readonly sdk?: ClaritySdkAdapter;
    readonly doc?: Pick<Document, "getElementById"> | null;
    readonly win?: Record<string, unknown> | null;
  }
): { readonly allowed: boolean; readonly blockReason: ClarityBlockReason | null } {
  const doc = resolveDefaultDocument(options?.doc);
  const win = resolveDefaultWindow(options?.win);
  const effectiveContext = buildEffectiveRuntimeContext(context, win);

  if (isStagingSandboxMode(effectiveContext.env)) {
    lastBlockReason = "sandbox_mode";
    if (isClarityInitialized) {
      neutralizeClarityRuntime(options?.sdk ?? activeSdk ?? Clarity, doc, win);
      isClarityInitialized = false;
      activeSdk = null;
    }
    return { allowed: false, blockReason: "sandbox_mode" };
  }

  const sensitiveCheck = classifySensitiveClarityContext(effectiveContext);
  if (sensitiveCheck.isSensitive) {
    lastBlockReason = sensitiveCheck.reason;
    if (isClarityInitialized) {
      neutralizeClarityRuntime(options?.sdk ?? activeSdk ?? Clarity, doc, win);
      isClarityInitialized = false;
      activeSdk = null;
    }
    return { allowed: false, blockReason: sensitiveCheck.reason };
  }

  if (isClarityRevoked) {
    return { allowed: false, blockReason: "consent_revoked" };
  }

  if (activeConsentStatus !== "granted") {
    return {
      allowed: false,
      blockReason: lastBlockReason ?? "no_consent_mechanism",
    };
  }

  return { allowed: true, blockReason: null };
}

/**
 * Retourne l'état courant assaini de gouvernance Clarity (sans jamais exposer
 * l'identifiant de projet ni aucun secret).
 */
export function getClarityGovernanceState(
  explicitProjectId?: string
): ClarityGovernanceStateSnapshot {
  const targetId =
    typeof explicitProjectId === "string"
      ? explicitProjectId.trim()
      : CLARITY_PROJECT_ID;
  return {
    configured: isValidClarityProjectId(targetId),
    initialized: isClarityInitialized,
    revoked: isClarityRevoked,
    consentStatus: activeConsentStatus,
    lastBlockReason,
  };
}

/**
 * Réinitialise uniquement l'état mémoire du module dans le cadre des tests unitaires.
 */
export function resetClarityGovernanceForTesting(): void {
  isClarityInitialized = false;
  isClarityRevoked = false;
  activeConsentStatus = "unavailable";
  lastBlockReason = "no_consent_mechanism";
  activeSdk = null;
}
