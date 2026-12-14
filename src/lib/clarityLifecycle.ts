/**
 * ============================================================================
 * ORTHOGONAL PD&I STUDIO — SA-04 / CLARITY 04-C.1
 * Orchestration pure et testable du cycle de vie Microsoft Clarity.
 *
 * Responsabilités :
 * - Vérifier authReady + absence d'authentification + landing publique +
 *   absence de Sandbox + consentement explicite avant toute initialisation.
 * - Appeler `enforceClarityContextGuard` à chaque transition (stage, module,
 *   authentification, déconnexion, URL, Sandbox).
 * - Neutraliser immédiatement Clarity lors d'une révocation ou transition
 *   vers un contexte interdit (`auth`, `app`, `super_admin_console`, etc.).
 * ============================================================================
 */

import {
  enforceClarityContextGuard,
  getClarityGovernanceState,
  initClarity,
  revokeClarityConsent,
  type ClaritySdkAdapter,
} from "./clarity";
import {
  classifySensitiveClarityContext,
  type ClarityBlockReason,
  type ClarityConsentDecision,
  type ClarityRuntimeContext,
} from "./clarityGovernance";
import { isStagingSandboxMode } from "./stagingSandbox";

export interface ClarityAppContextInput {
  readonly authReady: boolean;
  readonly stage: "landing" | "auth" | "app";
  readonly activeModule: string | null;
  readonly authMode: string | null;
  readonly hasVerifiedSession: boolean;
  readonly hasAuthUser: boolean;
  readonly sandboxActive?: boolean;
  readonly env?: Record<string, unknown>;
  readonly pathname?: string;
  readonly search?: string;
  readonly hash?: string;
  readonly isBrowser?: boolean;
}

export interface ClarityLifecycleSyncInput extends ClarityAppContextInput {
  readonly consent: ClarityConsentDecision;
  readonly projectId?: string;
  readonly sdk?: ClaritySdkAdapter;
  readonly doc?: Pick<Document, "getElementById"> | null;
  readonly win?: Record<string, unknown> | null;
}

export interface ClarityLifecycleSyncResult {
  readonly action:
    | "blocked_auth_pending"
    | "blocked_sensitive_or_sandbox"
    | "blocked_consent_not_granted"
    | "initialized";
  readonly initialized: boolean;
  readonly blockReason: ClarityBlockReason | null;
  readonly consentUiVisible: boolean;
}

export function isAuthenticatedClarityContext(input: {
  readonly authMode: string | null;
  readonly hasVerifiedSession: boolean;
  readonly hasAuthUser: boolean;
}): boolean {
  if (input.hasVerifiedSession || input.hasAuthUser) {
    return true;
  }
  const normalizedAuthMode =
    typeof input.authMode === "string"
      ? input.authMode.trim().toLowerCase()
      : "";
  return normalizedAuthMode.length > 0 && normalizedAuthMode !== "guest";
}

export function buildClarityRuntimeContextFromApp(
  input: ClarityAppContextInput
): ClarityRuntimeContext {
  const isAuthenticated = isAuthenticatedClarityContext(input);
  return {
    isBrowser: input.isBrowser,
    pathname: input.pathname,
    search: input.search,
    hash: input.hash,
    stage: input.stage,
    activeModule: input.stage === "landing" ? "home" : input.activeModule,
    isAuthenticated,
    authMode: input.authMode,
    env: input.env,
  };
}

/**
 * Détermine si l'interface de consentement (bannière / préférences) peut être
 * affichée. Strictement réservée à la landing publique non authentifiée hors Sandbox.
 */
export function shouldRenderClarityConsentUi(
  input: ClarityAppContextInput
): boolean {
  if (!input.authReady) {
    return false;
  }
  if (input.sandboxActive === true || isStagingSandboxMode(input.env)) {
    return false;
  }
  if (isAuthenticatedClarityContext(input)) {
    return false;
  }
  if (input.stage !== "landing") {
    return false;
  }
  const runtimeContext = buildClarityRuntimeContextFromApp(input);
  if (classifySensitiveClarityContext(runtimeContext).isSensitive) {
    return false;
  }
  return true;
}

/**
 * Synchronise le cycle de vie Clarity lors des changements d'état applicatif :
 * - Si `authReady === false` -> bloque en fail-closed.
 * - Appelle systématiquement `enforceClarityContextGuard`.
 * - Initialise Clarity uniquement si toutes les conditions sont réunies.
 */
export function syncClarityLifecycle(
  input: ClarityLifecycleSyncInput
): ClarityLifecycleSyncResult {
  const runtimeContext = buildClarityRuntimeContextFromApp(input);
  const ioOptions = {
    sdk: input.sdk,
    doc: input.doc,
    win: input.win,
  };

  if (!input.authReady) {
    const guard = enforceClarityContextGuard(
      {
        ...runtimeContext,
        stage: "auth",
        isAuthenticated: true,
      },
      ioOptions
    );
    return {
      action: "blocked_auth_pending",
      initialized: false,
      blockReason: guard.blockReason,
      consentUiVisible: false,
    };
  }

  const sandbox = input.sandboxActive === true || isStagingSandboxMode(input.env);
  const sensitiveCheck = classifySensitiveClarityContext(runtimeContext);
  const guard = enforceClarityContextGuard(
    sandbox ? { ...runtimeContext, env: { ...(input.env ?? {}), PDI_ENV: "sandbox", VITE_PDI_ENV: "sandbox", NODE_ENV: "development" } } : runtimeContext,
    ioOptions
  );

  const consentUiVisible = shouldRenderClarityConsentUi(input);

  if (sandbox || sensitiveCheck.isSensitive) {
    return {
      action: "blocked_sensitive_or_sandbox",
      initialized: false,
      blockReason: guard.blockReason,
      consentUiVisible,
    };
  }

  const hasValidOptIn =
    input.consent.mechanismAvailable === true &&
    input.consent.status === "granted" &&
    input.consent.explicitOptIn === true;

  if (!hasValidOptIn) {
    if (getClarityGovernanceState(input.projectId).initialized) {
      initClarity({
        projectId: input.projectId,
        consent: input.consent,
        context: runtimeContext,
        ...ioOptions,
      });
    }
    return {
      action: "blocked_consent_not_granted",
      initialized: false,
      blockReason:
        input.consent.status === "revoked"
          ? "consent_revoked"
          : input.consent.mechanismAvailable
            ? "consent_not_granted"
            : "no_consent_mechanism",
      consentUiVisible,
    };
  }

  const started = initClarity({
    projectId: input.projectId,
    consent: input.consent,
    context: runtimeContext,
    ...ioOptions,
  });

  const snapshot = getClarityGovernanceState(input.projectId);
  return {
    action: started ? "initialized" : "blocked_consent_not_granted",
    initialized: started,
    blockReason: started ? null : snapshot.lastBlockReason,
    consentUiVisible,
  };
}

/**
 * Neutralise immédiatement Clarity lors d'une déconnexion ou d'un retrait explicite.
 */
export function neutralizeClarityOnLogoutOrExit(options?: {
  readonly sdk?: ClaritySdkAdapter;
  readonly doc?: Pick<Document, "getElementById"> | null;
  readonly win?: Record<string, unknown> | null;
  readonly stage?: "landing" | "auth" | "app";
  readonly activeModule?: string | null;
}): void {
  enforceClarityContextGuard(
    {
      stage: options?.stage ?? "auth",
      activeModule: options?.activeModule ?? "home",
      isAuthenticated: false,
      authMode: "guest",
    },
    {
      sdk: options?.sdk,
      doc: options?.doc,
      win: options?.win,
    }
  );
}

export { revokeClarityConsent };
