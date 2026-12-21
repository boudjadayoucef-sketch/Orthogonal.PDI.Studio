/**
 * ============================================================================
 * ORTHOGONAL PD&I STUDIO — SA-04 LOT 04-A (R1)
 * Suite de tests de gouvernance, confidentialité et sécurité Microsoft Clarity
 *
 * Couvre les 11 exigences obligatoires :
 *  1. Absence de configuration : aucune initialisation.
 *  2. Absence de consentement : aucune initialisation.
 *  3. Consentement explicite : initialisation uniquement si mécanisme réel disponible.
 *  4. Révocation : arrêt, nettoyage DOM/window.clarity et blocage de toute ré-init.
 *  5. Sandbox : réutilisation de isStagingSandboxMode() -> aucune initialisation.
 *  6. Super Admin : aucune initialisation + neutralisation dynamique.
 *  7. Authentification, récupération de compte et paiement/licences : aucune initialisation.
 *  8. Écrans et documents d'ingénierie sensibles (P&ID, ISO, BOQ/MTO, etc.) : aucune initialisation.
 *  9. Aucun identifiant Clarity dans les logs console ni appel boot dans main.tsx.
 * 10. Aucun secret ou stockage non auditable dans les modules client ou le bundle.
 * 11. Conservation intégrale des protections CSP et non-régression SEC-01.
 * ============================================================================
 */

import fs from "node:fs";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  enforceClarityContextGuard,
  getClarityGovernanceState,
  initClarity,
  resetClarityGovernanceForTesting,
  revokeClarityConsent,
  type ClaritySdkAdapter,
} from "../../lib/clarity";
import {
  classifySensitiveClarityContext,
  DEFAULT_UNAVAILABLE_CLARITY_CONSENT,
  evaluateClarityGovernancePolicy,
  type ClarityConsentDecision,
} from "../../lib/clarityGovernance";
import {
  CLARITY_CONSENT_MECHANISM_VERSION,
  CLARITY_CONSENT_POLICY_VERSION,
  CLARITY_CONSENT_STORAGE_KEY,
  parseStoredClarityConsentRecord,
  readClarityConsentState,
  saveClarityConsentDecision,
  type ClarityConsentStorageAdapter,
} from "../../lib/clarityConsentStorage";
import {
  neutralizeClarityOnLogoutOrExit,
  shouldRenderClarityConsentUi,
  syncClarityLifecycle,
} from "../../lib/clarityLifecycle";
import { ClarityConsentBanner } from "../../components/ClarityConsentBanner";
import { setStagingSandboxTestOverride } from "../../lib/stagingSandbox";
import {
  buildContentSecurityPolicy,
  verifyProductionConfig,
} from "../sec01SecurityService";
import { startServer, type StartedPdiServer } from "../../../server.ts";
import {
  CLARITY_DATA_EXPORT_API_ENDPOINT,
  detectClarityForbiddenActorOverride,
  maskClarityProjectId,
  normalizeClarityExportApiPayload,
  type Sa04ClarityStatusResponse,
} from "../../pdi/superadmin/sa04ClarityFoundation";
import {
  createSupabaseSuperAdminClarityService,
  SupabaseAdminClarityError,
} from "../../server/supabaseSuperAdminClarityService";
import {
  fetchSa04ClarityStatus,
  syncSa04ClarityInsights,
} from "../../lib/supabaseSuperAdminClarityApi";
import { Sa04ClaritySection } from "../../pdi/superadmin/Sa04ClaritySection";
import { PdiSupabaseSuperAdminPanelView } from "../../pdi/superadmin/PdiSupabaseSuperAdminPanel";
import {
  ALL_SUPABASE_ADMIN_CAPABILITIES,
  getSupabaseSuperAdminSection,
} from "../../pdi/superadmin/supabaseSuperAdminFoundation";
import type {
  SupabaseServerAuthGateway,
  SupabaseVerifiedSession,
} from "../../server/supabaseAuth";

const ROOT = process.cwd();
const TEST_PROJECT_ID = "clarity9xyz01";

function createInstrumentedSdk() {
  const calls: Array<{ method: string; args: unknown[] }> = [];
  const sdk: ClaritySdkAdapter = {
    init: vi.fn((projectId: string) => {
      calls.push({ method: "init", args: [projectId] });
    }),
    consent: vi.fn((granted?: boolean) => {
      calls.push({ method: "consent", args: [granted] });
    }),
    consentV2: vi.fn((opts) => {
      calls.push({ method: "consentV2", args: [opts] });
    }),
  };
  return { sdk, calls };
}

function createFakeDomAndWindow() {
  const removeScript = vi.fn();
  let scriptPresent = true;
  const doc = {
    getElementById: vi.fn((id: string) => {
      if (id === "clarity-script" && scriptPresent) {
        return {
          remove: () => {
            scriptPresent = false;
            removeScript();
          },
        };
      }
      return null;
    }),
  };
  const win: Record<string, unknown> = {
    location: {
      pathname: "/",
      search: "",
      hash: "",
    },
    clarity: Object.assign(vi.fn(), { q: [["set", "test", "val"]] }),
  };
  return {
    doc: doc as unknown as Pick<Document, "getElementById">,
    win,
    removeScript,
    isScriptPresent: () => scriptPresent,
  };
}

const EXPLICIT_GRANTED_CONSENT: ClarityConsentDecision = {
  status: "granted",
  mechanismAvailable: true,
  explicitOptIn: true,
};

describe("SA-04 Lot 04-A — Clarity Privacy & Tracking Governance Baseline", () => {
  beforeEach(() => {
    resetClarityGovernanceForTesting();
    setStagingSandboxTestOverride(null);
  });

  // =========================================================================
  // 1. ABSENCE DE CONFIGURATION
  // =========================================================================
  it("1. n'initialise pas Clarity si projectId est absent ou invalide, sans erreur bloquante", () => {
    const { sdk } = createInstrumentedSdk();
    const { doc, win } = createFakeDomAndWindow();

    for (const badId of ["", "   ", "bad", "id with spaces!"]) {
      const result = initClarity({
        projectId: badId,
        consent: EXPLICIT_GRANTED_CONSENT,
        context: { isBrowser: true, stage: "landing", activeModule: "home" },
        sdk,
        doc,
        win,
      });
      expect(result).toBe(false);
    }

    expect(sdk.init).not.toHaveBeenCalled();
    const state = getClarityGovernanceState("");
    expect(state.configured).toBe(false);
    expect(state.initialized).toBe(false);
  });

  // =========================================================================
  // 2. ABSENCE DE CONSENTEMENT EXPLICITE (DÉSACTIVATION PAR DÉFAUT)
  // =========================================================================
  it("2. maintient Clarity strictement désactivé par défaut sans mécanisme de consentement ou avec navigation simple", () => {
    const { sdk } = createInstrumentedSdk();
    const { doc, win } = createFakeDomAndWindow();

    // Appel sans arguments ni consentement
    expect(initClarity()).toBe(false);

    // Appel avec un projectId string direct sans consentement explicite
    expect(initClarity(TEST_PROJECT_ID)).toBe(false);

    // Appel avec consentement par défaut indisponible
    expect(
      initClarity({
        projectId: TEST_PROJECT_ID,
        consent: DEFAULT_UNAVAILABLE_CLARITY_CONSENT,
        context: { isBrowser: true, stage: "landing", activeModule: "home" },
        sdk,
        doc,
        win,
      })
    ).toBe(false);

    // Consentement non explicite ou mécanisme indisponible même si status=granted -> refus
    expect(
      initClarity({
        projectId: TEST_PROJECT_ID,
        consent: {
          status: "granted",
          mechanismAvailable: false,
          explicitOptIn: true,
        },
        context: { isBrowser: true, stage: "landing", activeModule: "home" },
        sdk,
        doc,
        win,
      })
    ).toBe(false);

    expect(
      initClarity({
        projectId: TEST_PROJECT_ID,
        consent: {
          status: "denied",
          mechanismAvailable: true,
          explicitOptIn: false,
        },
        context: { isBrowser: true, stage: "landing", activeModule: "home" },
        sdk,
        doc,
        win,
      })
    ).toBe(false);

    expect(sdk.init).not.toHaveBeenCalled();
    expect(getClarityGovernanceState(TEST_PROJECT_ID).initialized).toBe(false);
    expect(getClarityGovernanceState(TEST_PROJECT_ID).lastBlockReason).toBe(
      "consent_not_granted"
    );
  });

  // =========================================================================
  // 3. CONSENTEMENT EXPLICITE (UNIQUEMENT SI MÉCANISME DISPONIBLE & CONTEXTE PUBLIC)
  // =========================================================================
  it("3. initialise Clarity uniquement lorsqu'un consentement explicite vérifié est fourni en contexte public hors sandbox", () => {
    const { sdk, calls } = createInstrumentedSdk();
    const { doc, win } = createFakeDomAndWindow();

    const started = initClarity({
      projectId: TEST_PROJECT_ID,
      consent: EXPLICIT_GRANTED_CONSENT,
      context: {
        isBrowser: true,
        pathname: "/",
        stage: "landing",
        activeModule: "home",
        env: { NODE_ENV: "production", PDI_ENV: "production", VITE_PDI_ENV: "production" },
      },
      sdk,
      doc,
      win,
    });

    expect(started).toBe(true);
    expect(sdk.init).toHaveBeenCalledTimes(1);
    expect(sdk.init).toHaveBeenCalledWith(TEST_PROJECT_ID);
    expect(sdk.consentV2).toHaveBeenCalledWith({
      ad_Storage: "denied",
      analytics_Storage: "granted",
    });
    expect(sdk.consent).toHaveBeenCalledWith(true);
    expect(calls[0].method).toBe("init");

    // Appel idempotent : ne réinitialise pas une deuxième fois
    expect(
      initClarity({
        projectId: TEST_PROJECT_ID,
        consent: EXPLICIT_GRANTED_CONSENT,
        context: {
          isBrowser: true,
          pathname: "/",
          stage: "landing",
          activeModule: "home",
          env: { NODE_ENV: "production", PDI_ENV: "production", VITE_PDI_ENV: "production" },
        },
        sdk,
        doc,
        win,
      })
    ).toBe(true);
    expect(sdk.init).toHaveBeenCalledTimes(1);
  });

  // =========================================================================
  // 4. RÉVOCATION EFFECTIVE & BLOCAGE DE TOUTE RÉ-INITIALISATION
  // =========================================================================
  it("4. révoque effectivement le tracking, nettoie le DOM/window.clarity et bloque toute nouvelle initialisation", () => {
    const { sdk } = createInstrumentedSdk();
    const { doc, win, removeScript, isScriptPresent } = createFakeDomAndWindow();

    const started = initClarity({
      projectId: TEST_PROJECT_ID,
      consent: EXPLICIT_GRANTED_CONSENT,
      context: {
        isBrowser: true,
        stage: "landing",
        activeModule: "home",
        env: { NODE_ENV: "production", PDI_ENV: "production", VITE_PDI_ENV: "production" },
      },
      sdk,
      doc,
      win,
    });
    expect(started).toBe(true);
    expect(isScriptPresent()).toBe(true);

    const revoked = revokeClarityConsent({ sdk, doc, win });
    expect(revoked).toBe(true);
    expect(sdk.consentV2).toHaveBeenLastCalledWith({
      ad_Storage: "denied",
      analytics_Storage: "denied",
    });
    expect(sdk.consent).toHaveBeenLastCalledWith(false);
    expect(removeScript).toHaveBeenCalledTimes(1);
    expect(isScriptPresent()).toBe(false);

    // window.clarity neutralisé en stub inerte gelé (aucune file ou émission)
    const stub = win.clarity as ((...args: unknown[]) => void) & { q?: unknown[] };
    expect(typeof stub).toBe("function");
    expect(Object.isFrozen(stub)).toBe(true);
    expect(Array.isArray(stub.q)).toBe(true);
    expect(stub.q).toHaveLength(0);
    stub("event", "should_not_queue");
    expect(stub.q).toHaveLength(0);

    // Toute nouvelle tentative d'initialisation dans la même session est bloquée
    const reinitAttempt = initClarity({
      projectId: TEST_PROJECT_ID,
      consent: EXPLICIT_GRANTED_CONSENT,
      context: {
        isBrowser: true,
        stage: "landing",
        activeModule: "home",
        env: { NODE_ENV: "production", PDI_ENV: "production", VITE_PDI_ENV: "production" },
      },
      sdk,
      doc,
      win,
    });
    expect(reinitAttempt).toBe(false);
    expect(sdk.init).toHaveBeenCalledTimes(1);
    expect(getClarityGovernanceState(TEST_PROJECT_ID).revoked).toBe(true);
    expect(getClarityGovernanceState(TEST_PROJECT_ID).initialized).toBe(false);
  });

  // =========================================================================
  // 5. MODE SANDBOX / STAGING (RÉUTILISATION isStagingSandboxMode)
  // =========================================================================
  it("5. bloque strictement Clarity en mode staging/sandbox (isStagingSandboxMode)", () => {
    const { sdk } = createInstrumentedSdk();
    const { doc, win } = createFakeDomAndWindow();

    // Via env sandbox explicite
    const resEnv = initClarity({
      projectId: TEST_PROJECT_ID,
      consent: EXPLICIT_GRANTED_CONSENT,
      context: {
        isBrowser: true,
        stage: "landing",
        activeModule: "home",
        env: { NODE_ENV: "development", PDI_ENV: "sandbox", VITE_PDI_ENV: "sandbox" },
      },
      sdk,
      doc,
      win,
    });
    expect(resEnv).toBe(false);

    // Via override global sandbox de stagingSandbox.ts
    setStagingSandboxTestOverride(true);
    const resOverride = initClarity({
      projectId: TEST_PROJECT_ID,
      consent: EXPLICIT_GRANTED_CONSENT,
      context: { isBrowser: true, stage: "landing", activeModule: "home" },
      sdk,
      doc,
      win,
    });
    expect(resOverride).toBe(false);
    expect(sdk.init).not.toHaveBeenCalled();
    expect(getClarityGovernanceState(TEST_PROJECT_ID).lastBlockReason).toBe(
      "sandbox_mode"
    );
  });

  // =========================================================================
  // 6. SUPER ADMIN
  // =========================================================================
  it("6. interdit toute initialisation sur Super Admin et neutralise un tracking actif lors d'une transition", () => {
    const { sdk } = createInstrumentedSdk();
    const { doc, win, removeScript } = createFakeDomAndWindow();

    for (const adminCtx of [
      { isBrowser: true, activeModule: "super_admin_console", stage: "workspace" },
      { isBrowser: true, pathname: "/super-admin" },
      { isBrowser: true, hash: "#super_admin" },
      { isBrowser: true, pathname: "/admin/feedback" },
    ]) {
      const allowed = initClarity({
        projectId: TEST_PROJECT_ID,
        consent: EXPLICIT_GRANTED_CONSENT,
        context: adminCtx,
        sdk,
        doc,
        win,
      });
      expect(allowed).toBe(false);
    }
    expect(sdk.init).not.toHaveBeenCalled();

    // Transition dynamique depuis landing -> super_admin_console neutralise Clarity
    expect(
      initClarity({
        projectId: TEST_PROJECT_ID,
        consent: EXPLICIT_GRANTED_CONSENT,
        context: {
          isBrowser: true,
          stage: "landing",
          activeModule: "home",
          env: { NODE_ENV: "production", PDI_ENV: "production", VITE_PDI_ENV: "production" },
        },
        sdk,
        doc,
        win,
      })
    ).toBe(true);

    const guard = enforceClarityContextGuard(
      { isBrowser: true, activeModule: "super_admin_console", stage: "workspace" },
      { sdk, doc, win }
    );
    expect(guard.allowed).toBe(false);
    expect(guard.blockReason).toBe("sensitive_context_super_admin");
    expect(removeScript).toHaveBeenCalled();
    expect(getClarityGovernanceState(TEST_PROJECT_ID).initialized).toBe(false);
  });

  // =========================================================================
  // 7. AUTHENTIFICATION, RÉCUPÉRATION DE COMPTE, PAIEMENT & LICENCES
  // =========================================================================
  it("7. interdit toute initialisation sur authentification, récupération de compte, paiement, abonnement et licences", () => {
    const { sdk } = createInstrumentedSdk();
    const { doc, win } = createFakeDomAndWindow();

    const sensitiveContexts = [
      { isBrowser: true, stage: "auth" },
      { isBrowser: true, pathname: "/auth/reset-password", search: "?type=recovery" },
      { isBrowser: true, search: "?token_hash=abc123&type=recovery" },
      { isBrowser: true, hash: "#auth" },
      { isBrowser: true, activeModule: "profile", stage: "workspace" },
      { isBrowser: true, activeModule: "subscription", stage: "workspace" },
      { isBrowser: true, activeModule: "license_keys", stage: "workspace" },
      { isBrowser: true, pathname: "/payment/checkout" },
      { isBrowser: true, pathname: "/billing/paddle" },
      { isBrowser: true, pathname: "/slickpay/return" },
    ];

    for (const ctx of sensitiveContexts) {
      const ok = initClarity({
        projectId: TEST_PROJECT_ID,
        consent: EXPLICIT_GRANTED_CONSENT,
        context: ctx,
        sdk,
        doc,
        win,
      });
      expect(ok).toBe(false);
      const classified = classifySensitiveClarityContext(ctx);
      expect(classified.isSensitive).toBe(true);
    }

    expect(sdk.init).not.toHaveBeenCalled();
  });

  // =========================================================================
  // 8. ÉCRANS ET DOCUMENTS D'INGÉNIERIE SENSIBLES (P&ID, ISO, BOQ/MTO, PLANS)
  // =========================================================================
  it("8. interdit toute initialisation sur les écrans d'ingénierie sensibles (P&ID, isométriques, BOQ/MTO, plans, écran secondaire)", () => {
    const { sdk } = createInstrumentedSdk();
    const { doc, win } = createFakeDomAndWindow();

    const engineeringContexts = [
      { isBrowser: true, activeModule: "isometric", stage: "workspace" },
      { isBrowser: true, activeModule: "sketch", stage: "workspace" },
      { isBrowser: true, activeModule: "cad", stage: "workspace" },
      { isBrowser: true, activeModule: "vision", stage: "workspace" },
      { isBrowser: true, activeModule: "json", stage: "workspace" },
      { isBrowser: true, activeModule: "pdf", stage: "workspace" },
      { isBrowser: true, activeModule: "drive", stage: "workspace" },
      { isBrowser: true, activeModule: "projects", stage: "workspace" },
      { isBrowser: true, activeModule: "assistant", stage: "workspace" },
      { isBrowser: true, search: "?pdi_workspace=secondary&view=bom" },
      { isBrowser: true, search: "?pdi_workspace=secondary&view=3d" },
      { isBrowser: true, pathname: "/workspace/pid-editor" },
      { isBrowser: true, pathname: "/projects/boq-mto-export" },
    ];

    for (const ctx of engineeringContexts) {
      const ok = initClarity({
        projectId: TEST_PROJECT_ID,
        consent: EXPLICIT_GRANTED_CONSENT,
        context: ctx,
        sdk,
        doc,
        win,
      });
      expect(ok).toBe(false);
    }

    expect(sdk.init).not.toHaveBeenCalled();
  });

  // =========================================================================
  // 9. ZÉRO IDENTIFIANT CLARITY DANS LES LOGS & ZÉRO BOOT CALL DANS MAIN.TSX
  // =========================================================================
  it("9. n'émet jamais l'identifiant Clarity dans console.* et supprime tout appel boot dans src/main.tsx", () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const infoSpy = vi.spyOn(console, "info").mockImplementation(() => {});

    try {
      const { sdk } = createInstrumentedSdk();
      const { doc, win } = createFakeDomAndWindow();

      initClarity({ projectId: TEST_PROJECT_ID, sdk, doc, win });
      initClarity({
        projectId: TEST_PROJECT_ID,
        consent: EXPLICIT_GRANTED_CONSENT,
        context: {
          isBrowser: true,
          stage: "landing",
          activeModule: "home",
          env: { NODE_ENV: "production", PDI_ENV: "production", VITE_PDI_ENV: "production" },
        },
        sdk,
        doc,
        win,
      });
      revokeClarityConsent({ sdk, doc, win });

      const allLogMessages = [
        ...logSpy.mock.calls,
        ...warnSpy.mock.calls,
        ...errorSpy.mock.calls,
        ...infoSpy.mock.calls,
      ]
        .flat()
        .map((v) => String(v))
        .join("\n");

      expect(allLogMessages).not.toContain(TEST_PROJECT_ID);

      // Snapshot de gouvernance sans exposition d'ID
      const snapJson = JSON.stringify(getClarityGovernanceState(TEST_PROJECT_ID));
      expect(snapJson).not.toContain(TEST_PROJECT_ID);
    } finally {
      logSpy.mockRestore();
      warnSpy.mockRestore();
      errorSpy.mockRestore();
      infoSpy.mockRestore();
    }

    // src/main.tsx ne doit plus importer ni appeler initClarity au démarrage
    const mainTsx = fs.readFileSync(path.join(ROOT, "src/main.tsx"), "utf8");
    expect(mainTsx).not.toMatch(/\binitClarity\s*\(/);
    expect(mainTsx).not.toMatch(/from\s+["']\.\/lib\/clarity/);
  });

  // =========================================================================
  // 10. ZÉRO SECRET, ZÉRO IMPORT SERVEUR & ZÉRO STOCKAGE CONSENTEMENT INVENTÉ
  // =========================================================================
  it("10. garantit l'absence de secrets, tokens serveur ou faux stockage de consentement dans les modules client Clarity", () => {
    const claritySrc = fs.readFileSync(path.join(ROOT, "src/lib/clarity.ts"), "utf8");
    const govSrc = fs.readFileSync(
      path.join(ROOT, "src/lib/clarityGovernance.ts"),
      "utf8"
    );

    for (const src of [claritySrc, govSrc]) {
      expect(src).not.toContain("CLARITY_API_TOKEN");
      expect(src).not.toContain("SUPABASE_SECRET_KEY");
      expect(src).not.toContain("service_role");
      expect(src).not.toContain("../server/");
      expect(src).not.toContain("localStorage");
      expect(src).not.toContain("sessionStorage");
      expect(src).not.toContain("document.cookie");
      expect(src).not.toMatch(/\bconsole\.(?:log|info|warn|error)\s*\(/);
    }

    // Vérifie qu'en évaluation pure, sans explicitOptIn ou mechanismAvailable, allowed reste false
    const evalDefault = evaluateClarityGovernancePolicy({
      projectId: TEST_PROJECT_ID,
      context: { isBrowser: true, stage: "landing", activeModule: "home" },
    });
    expect(evalDefault.allowed).toBe(false);
    expect(evalDefault.blockReason).toBe("no_consent_mechanism");
  });

  // =========================================================================
  // 11. CONSERVATION INTEGRALE DES PROTECTIONS CSP & NON-RÉGRESSION SEC-01
  // =========================================================================
  it("11. conserve strictement la politique CSP SEC-01 avec uniquement les origines Clarity explicites sans wildcard", () => {
    const prodCsp = buildContentSecurityPolicy({
      NODE_ENV: "production",
      PDI_ENV: "production",
      VITE_PDI_ENV: "production",
      APP_URL: "https://orthogonal-pdi.dz",
      ALLOWED_ORIGINS: "https://orthogonal-pdi.dz",
      CSP_FRAME_ANCESTORS: "'self' https://orthogonal-pdi.dz",
    });

    expect(prodCsp.frameAncestors.isValid).toBe(true);
    expect(prodCsp.scriptSrc).not.toContain("*");
    expect(prodCsp.headerValue).not.toContain("*");
    expect(prodCsp.scriptSrc).toContain("https://www.clarity.ms");
    expect(prodCsp.scriptSrc).toContain("https://scripts.clarity.ms");
    expect(prodCsp.headerValue).toContain("default-src 'self'");
    expect(prodCsp.headerValue).toContain("base-uri 'self'");
    expect(prodCsp.headerValue).toContain("form-action 'self'");
    expect(prodCsp.headerValue).toContain("object-src 'none'");
  });
});

function createMemoryStorage(): ClarityConsentStorageAdapter & {
  dump: () => Record<string, string>;
} {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => (map.has(key) ? map.get(key)! : null),
    setItem: (key: string, value: string) => {
      map.set(key, String(value));
    },
    removeItem: (key: string) => {
      map.delete(key);
    },
    dump: () => Object.fromEntries(map.entries()),
  };
}

const PROD_ENV = {
  NODE_ENV: "production",
  PDI_ENV: "production",
  VITE_PDI_ENV: "production",
};

describe("SA-04 / CLARITY 04-C.1 — Consentement explicite, persistance, révocation et raccordement applicatif", () => {
  beforeEach(() => {
    resetClarityGovernanceForTesting();
    setStagingSandboxTestOverride(null);
  });

  // =========================================================================
  // A. CONSENTEMENT ET PERSISTANCE VERSIONNÉE
  // =========================================================================
  it("A1. absence de décision stockée maintient l'état unavailable sans opt-in", () => {
    const storage = createMemoryStorage();
    const state = readClarityConsentState({ storage, env: PROD_ENV });

    expect(state.status).toBe("unavailable");
    expect(state.mechanismAvailable).toBe(true);
    expect(state.explicitOptIn).toBe(false);
    expect(state.hasStoredDecision).toBe(false);
    expect(state.record).toBeNull();
  });

  it("A2. enregistre l'acceptation explicite, le refus et la révocation avec schéma versionné sans PII et persistance après rechargement", () => {
    const storage = createMemoryStorage();
    const fixedNow = () => new Date("2026-12-14T15:00:00.000Z");

    // 1. Acceptation explicite
    const accepted = saveClarityConsentDecision("granted", {
      storage,
      env: PROD_ENV,
      now: fixedNow,
    });
    expect(accepted.ok).toBe(true);
    expect(accepted.state.status).toBe("granted");
    expect(accepted.state.explicitOptIn).toBe(true);
    expect(accepted.state.hasStoredDecision).toBe(true);

    const rawAfterAccept = storage.getItem(CLARITY_CONSENT_STORAGE_KEY);
    expect(rawAfterAccept).toBeTruthy();
    const parsedAccept = JSON.parse(rawAfterAccept!);
    expect(Object.keys(parsedAccept).sort()).toEqual([
      "decision",
      "mechanismVersion",
      "policyVersion",
      "timestamp",
    ]);
    expect(parsedAccept).toEqual({
      policyVersion: CLARITY_CONSENT_POLICY_VERSION,
      mechanismVersion: CLARITY_CONSENT_MECHANISM_VERSION,
      decision: "granted",
      timestamp: "2026-12-14T15:00:00.000Z",
    });

    // Simulation de rechargement : relecture depuis le même storage
    const reloadedGrant = readClarityConsentState({ storage, env: PROD_ENV });
    expect(reloadedGrant.status).toBe("granted");
    expect(reloadedGrant.explicitOptIn).toBe(true);

    // 2. Refus explicite
    const rejected = saveClarityConsentDecision("denied", {
      storage,
      env: PROD_ENV,
      now: fixedNow,
    });
    expect(rejected.ok).toBe(true);
    expect(rejected.state.status).toBe("denied");
    expect(rejected.state.explicitOptIn).toBe(false);
    expect(readClarityConsentState({ storage, env: PROD_ENV }).status).toBe("denied");

    // 3. Révocation persistante après rechargement
    const revoked = saveClarityConsentDecision("revoked", {
      storage,
      env: PROD_ENV,
      now: fixedNow,
    });
    expect(revoked.ok).toBe(true);
    expect(revoked.state.status).toBe("revoked");
    expect(revoked.state.explicitOptIn).toBe(false);

    const reloadedRevoked = readClarityConsentState({ storage, env: PROD_ENV });
    expect(reloadedRevoked.status).toBe("revoked");
    expect(reloadedRevoked.explicitOptIn).toBe(false);
    expect(reloadedRevoked.hasStoredDecision).toBe(true);
  });

  it("A3. rejette en fail-closed toute version inconnue, donnée corrompue ou champ PII inattendu sans jamais convertir en opt-in", () => {
    const storage = createMemoryStorage();

    const invalidPayloads = [
      "{not-json",
      "true",
      "[]",
      JSON.stringify({ granted: true }),
      JSON.stringify({
        policyVersion: "legacy-v0",
        mechanismVersion: CLARITY_CONSENT_MECHANISM_VERSION,
        decision: "granted",
        timestamp: "2026-12-14T15:00:00.000Z",
      }),
      JSON.stringify({
        policyVersion: CLARITY_CONSENT_POLICY_VERSION,
        mechanismVersion: "unknown-mech",
        decision: "granted",
        timestamp: "2026-12-14T15:00:00.000Z",
      }),
      JSON.stringify({
        policyVersion: CLARITY_CONSENT_POLICY_VERSION,
        mechanismVersion: CLARITY_CONSENT_MECHANISM_VERSION,
        decision: "accepted",
        timestamp: "2026-12-14T15:00:00.000Z",
      }),
      JSON.stringify({
        policyVersion: CLARITY_CONSENT_POLICY_VERSION,
        mechanismVersion: CLARITY_CONSENT_MECHANISM_VERSION,
        decision: "granted",
        timestamp: "not-a-date",
      }),
      JSON.stringify({
        policyVersion: CLARITY_CONSENT_POLICY_VERSION,
        mechanismVersion: CLARITY_CONSENT_MECHANISM_VERSION,
        decision: "granted",
        timestamp: "2026-12-14T15:00:00.000Z",
        email: "leak@orthogonal.dz",
      }),
    ];

    for (const payload of invalidPayloads) {
      storage.setItem(CLARITY_CONSENT_STORAGE_KEY, payload);
      const parsed = parseStoredClarityConsentRecord(payload);
      expect(parsed.valid).toBe(false);

      const state = readClarityConsentState({ storage, env: PROD_ENV });
      expect(state.status).toBe("unavailable");
      expect(state.explicitOptIn).toBe(false);
      expect(state.hasStoredDecision).toBe(false);
    }
  });

  it("A4. maintient Clarity strictement désactivé si le stockage local est indisponible ou échoue", () => {
    const unavailableRead = readClarityConsentState({ storage: null, env: PROD_ENV });
    expect(unavailableRead.status).toBe("unavailable");
    expect(unavailableRead.mechanismAvailable).toBe(false);
    expect(unavailableRead.explicitOptIn).toBe(false);

    const throwingStorage: ClarityConsentStorageAdapter = {
      getItem: () => {
        throw new Error("SecurityError: localStorage disabled");
      },
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
      removeItem: () => {
        throw new Error("SecurityError");
      },
    };

    const readErr = readClarityConsentState({ storage: throwingStorage, env: PROD_ENV });
    expect(readErr.status).toBe("unavailable");
    expect(readErr.mechanismAvailable).toBe(false);

    const writeErr = saveClarityConsentDecision("granted", {
      storage: throwingStorage,
      env: PROD_ENV,
    });
    expect(writeErr.ok).toBe(false);
    expect(writeErr.state.status).toBe("unavailable");
    expect(writeErr.state.mechanismAvailable).toBe(false);
    expect(writeErr.state.explicitOptIn).toBe(false);
  });

  // =========================================================================
  // B. INITIALISATION & EXCLUSION DES SESSIONS AUTHENTIFIÉES
  // =========================================================================
  it("B1. n'appelle jamais le SDK sans consentement, avant authReady, ou pour une session authentifiée même sur la landing", () => {
    const storage = createMemoryStorage();
    const { sdk } = createInstrumentedSdk();
    const { doc, win } = createFakeDomAndWindow();

    // 1. Sans consentement sur landing
    const noConsent = syncClarityLifecycle({
      authReady: true,
      stage: "landing",
      activeModule: "home",
      authMode: "guest",
      hasVerifiedSession: false,
      hasAuthUser: false,
      sandboxActive: false,
      env: PROD_ENV,
      consent: readClarityConsentState({ storage, env: PROD_ENV }),
      projectId: TEST_PROJECT_ID,
      sdk,
      doc,
      win,
    });
    expect(noConsent.initialized).toBe(false);
    expect(sdk.init).not.toHaveBeenCalled();

    // Consentement explicite enregistré
    const granted = saveClarityConsentDecision("granted", { storage, env: PROD_ENV }).state;

    // 2. Avant résolution authReady (même avec consentement granted) -> bloqué
    const pendingAuth = syncClarityLifecycle({
      authReady: false,
      stage: "landing",
      activeModule: "home",
      authMode: "guest",
      hasVerifiedSession: false,
      hasAuthUser: false,
      sandboxActive: false,
      env: PROD_ENV,
      consent: granted,
      projectId: TEST_PROJECT_ID,
      sdk,
      doc,
      win,
    });
    expect(pendingAuth.initialized).toBe(false);
    expect(pendingAuth.action).toBe("blocked_auth_pending");
    expect(pendingAuth.consentUiVisible).toBe(false);
    expect(sdk.init).not.toHaveBeenCalled();

    // 3. Utilisateur authentifié sur landing (client, super_admin, session vérifiée, authUser) -> STRICTEMENT BLOQUÉ
    for (const authCase of [
      { authMode: "client", hasVerifiedSession: true, hasAuthUser: true },
      { authMode: "super_admin", hasVerifiedSession: true, hasAuthUser: true },
      { authMode: "pending_email", hasVerifiedSession: false, hasAuthUser: true },
      { authMode: "guest", hasVerifiedSession: true, hasAuthUser: false },
      { authMode: "guest", hasVerifiedSession: false, hasAuthUser: true },
    ]) {
      const res = syncClarityLifecycle({
        authReady: true,
        stage: "landing",
        activeModule: "home",
        ...authCase,
        sandboxActive: false,
        env: PROD_ENV,
        consent: granted,
        projectId: TEST_PROJECT_ID,
        sdk,
        doc,
        win,
      });
      expect(res.initialized).toBe(false);
      expect(res.action).toBe("blocked_sensitive_or_sandbox");
      expect(res.consentUiVisible).toBe(false);
    }

    expect(sdk.init).not.toHaveBeenCalled();
  });

  it("B2. initialise de manière unique (idempotente StrictMode) après opt-in valide et empêche toute ré-init après refus ou révocation", () => {
    const storage = createMemoryStorage();
    const { sdk } = createInstrumentedSdk();
    const { doc, win, removeScript } = createFakeDomAndWindow();

    const granted = saveClarityConsentDecision("granted", { storage, env: PROD_ENV }).state;

    // Double appel (simulation React StrictMode)
    const first = syncClarityLifecycle({
      authReady: true,
      stage: "landing",
      activeModule: "home",
      authMode: "guest",
      hasVerifiedSession: false,
      hasAuthUser: false,
      sandboxActive: false,
      env: PROD_ENV,
      consent: granted,
      projectId: TEST_PROJECT_ID,
      sdk,
      doc,
      win,
    });
    const second = syncClarityLifecycle({
      authReady: true,
      stage: "landing",
      activeModule: "home",
      authMode: "guest",
      hasVerifiedSession: false,
      hasAuthUser: false,
      sandboxActive: false,
      env: PROD_ENV,
      consent: granted,
      projectId: TEST_PROJECT_ID,
      sdk,
      doc,
      win,
    });

    expect(first.initialized).toBe(true);
    expect(second.initialized).toBe(true);
    expect(sdk.init).toHaveBeenCalledTimes(1);

    // Révocation immédiate + persistance
    revokeClarityConsent({ sdk, doc, win });
    const revoked = saveClarityConsentDecision("revoked", { storage, env: PROD_ENV }).state;
    expect(removeScript).toHaveBeenCalledTimes(1);

    // Toute ré-initialisation dans la même session (ou avec un état reloaded) est bloquée
    const afterRevokeSameSession = syncClarityLifecycle({
      authReady: true,
      stage: "landing",
      activeModule: "home",
      authMode: "guest",
      hasVerifiedSession: false,
      hasAuthUser: false,
      sandboxActive: false,
      env: PROD_ENV,
      consent: granted,
      projectId: TEST_PROJECT_ID,
      sdk,
      doc,
      win,
    });
    expect(afterRevokeSameSession.initialized).toBe(false);
    expect(sdk.init).toHaveBeenCalledTimes(1);

    // Simulation de rechargement : l'état stocké est "revoked" -> toujours bloqué
    resetClarityGovernanceForTesting();
    const reloadedRevoked = readClarityConsentState({ storage, env: PROD_ENV });
    const afterReloadRevoked = syncClarityLifecycle({
      authReady: true,
      stage: "landing",
      activeModule: "home",
      authMode: "guest",
      hasVerifiedSession: false,
      hasAuthUser: false,
      sandboxActive: false,
      env: PROD_ENV,
      consent: reloadedRevoked,
      projectId: TEST_PROJECT_ID,
      sdk,
      doc,
      win,
    });
    expect(afterReloadRevoked.initialized).toBe(false);
    expect(afterReloadRevoked.blockReason).toBe("consent_revoked");
    expect(sdk.init).toHaveBeenCalledTimes(1);

    // Refus explicite -> bloqué également
    resetClarityGovernanceForTesting();
    const denied = saveClarityConsentDecision("denied", { storage, env: PROD_ENV }).state;
    const afterDenied = syncClarityLifecycle({
      authReady: true,
      stage: "landing",
      activeModule: "home",
      authMode: "guest",
      hasVerifiedSession: false,
      hasAuthUser: false,
      sandboxActive: false,
      env: PROD_ENV,
      consent: denied,
      projectId: TEST_PROJECT_ID,
      sdk,
      doc,
      win,
    });
    expect(afterDenied.initialized).toBe(false);
    expect(afterDenied.blockReason).toBe("consent_not_granted");
    expect(sdk.init).toHaveBeenCalledTimes(1);
  });

  // =========================================================================
  // C. TRANSITIONS APPLICATIVES COMPLÈTES & SANDBOX
  // =========================================================================
  it("C1. neutralise immédiatement Clarity sur landing -> auth -> app -> super_admin_console, déconnexion, retour landing, sandbox et modules", () => {
    const storage = createMemoryStorage();
    const { sdk } = createInstrumentedSdk();
    const { doc, win, removeScript, isScriptPresent } = createFakeDomAndWindow();
    const granted = saveClarityConsentDecision("granted", { storage, env: PROD_ENV }).state;

    // 1. Démarrage légitime sur landing invité
    const landingRes = syncClarityLifecycle({
      authReady: true,
      stage: "landing",
      activeModule: "home",
      authMode: "guest",
      hasVerifiedSession: false,
      hasAuthUser: false,
      sandboxActive: false,
      env: PROD_ENV,
      consent: granted,
      projectId: TEST_PROJECT_ID,
      sdk,
      doc,
      win,
    });
    expect(landingRes.initialized).toBe(true);
    expect(isScriptPresent()).toBe(true);

    // 2. Transition landing -> auth : neutralisation immédiate
    const authRes = syncClarityLifecycle({
      authReady: true,
      stage: "auth",
      activeModule: "home",
      authMode: "guest",
      hasVerifiedSession: false,
      hasAuthUser: false,
      sandboxActive: false,
      env: PROD_ENV,
      consent: granted,
      projectId: TEST_PROJECT_ID,
      sdk,
      doc,
      win,
    });
    expect(authRes.initialized).toBe(false);
    expect(authRes.consentUiVisible).toBe(false);
    expect(isScriptPresent()).toBe(false);
    expect(removeScript).toHaveBeenCalledTimes(1);
    expect(getClarityGovernanceState(TEST_PROJECT_ID).initialized).toBe(false);

    // 3. Transition auth -> app (isometric, sketch, subscription, license_keys, profile) -> bloqué
    for (const mod of [
      "isometric",
      "sketch",
      "cad",
      "drive",
      "projects",
      "subscription",
      "license_keys",
      "profile",
    ]) {
      const appRes = syncClarityLifecycle({
        authReady: true,
        stage: "app",
        activeModule: mod,
        authMode: "client",
        hasVerifiedSession: true,
        hasAuthUser: true,
        sandboxActive: false,
        env: PROD_ENV,
        consent: granted,
        projectId: TEST_PROJECT_ID,
        sdk,
        doc,
        win,
      });
      expect(appRes.initialized).toBe(false);
      expect(appRes.consentUiVisible).toBe(false);
    }

    // 4. Transition app -> super_admin_console -> bloqué
    const superAdminRes = syncClarityLifecycle({
      authReady: true,
      stage: "app",
      activeModule: "super_admin_console",
      authMode: "super_admin",
      hasVerifiedSession: true,
      hasAuthUser: true,
      sandboxActive: false,
      env: PROD_ENV,
      consent: granted,
      projectId: TEST_PROJECT_ID,
      sdk,
      doc,
      win,
    });
    expect(superAdminRes.initialized).toBe(false);
    expect(superAdminRes.blockReason).toBe("sensitive_context_auth_or_recovery");
    expect(superAdminRes.consentUiVisible).toBe(false);

    // 5. Transition inverse : super_admin_console -> landing (toujours authentifié) -> STRICTEMENT BLOQUÉ
    const backToLandingAuth = syncClarityLifecycle({
      authReady: true,
      stage: "landing",
      activeModule: "home",
      authMode: "super_admin",
      hasVerifiedSession: true,
      hasAuthUser: true,
      sandboxActive: false,
      env: PROD_ENV,
      consent: granted,
      projectId: TEST_PROJECT_ID,
      sdk,
      doc,
      win,
    });
    expect(backToLandingAuth.initialized).toBe(false);
    expect(backToLandingAuth.consentUiVisible).toBe(false);

    // 6. Déconnexion explicite
    neutralizeClarityOnLogoutOrExit({ sdk, doc, win });
    expect(getClarityGovernanceState(TEST_PROJECT_ID).initialized).toBe(false);

    // 7. Sandbox -> strictement bloqué même sur landing
    const sandboxRes = syncClarityLifecycle({
      authReady: true,
      stage: "landing",
      activeModule: "home",
      authMode: "guest",
      hasVerifiedSession: false,
      hasAuthUser: false,
      sandboxActive: true,
      env: { NODE_ENV: "development", PDI_ENV: "sandbox", VITE_PDI_ENV: "sandbox" },
      consent: granted,
      projectId: TEST_PROJECT_ID,
      sdk,
      doc,
      win,
    });
    expect(sandboxRes.initialized).toBe(false);
    expect(sandboxRes.consentUiVisible).toBe(false);

    // Aucun init supplémentaire ne doit avoir eu lieu durant toutes ces transitions interdites
    expect(sdk.init).toHaveBeenCalledTimes(1);
  });

  // =========================================================================
  // D. INTERFACE UTILISATEUR & PROTECTION PII
  // =========================================================================
  it("D1. rend la bannière et les préférences sans case précochée, avec masquage DOM, et masque l'UI hors landing publique", () => {
    const storage = createMemoryStorage();
    const initialState = readClarityConsentState({ storage, env: PROD_ENV });

    const bannerHtml = renderToStaticMarkup(
      React.createElement(ClarityConsentBanner, {
        consentState: initialState,
        sessionRevoked: false,
        onAccept: () => {},
        onReject: () => {},
        onRevoke: () => {},
      })
    );

    expect(bannerHtml).toContain("Accept analytics");
    expect(bannerHtml).toContain("Reject analytics");
    expect(bannerHtml).toContain("Manage privacy preferences");
    expect(bannerHtml).toContain('data-clarity-mask="true"');
    expect(bannerHtml).not.toMatch(/type="checkbox"[^>]*checked/i);

    // Après refus, le bandeau initial n'apparaît plus, seul l'accès permanent reste
    const deniedState = saveClarityConsentDecision("denied", {
      storage,
      env: PROD_ENV,
    }).state;
    const deniedHtml = renderToStaticMarkup(
      React.createElement(ClarityConsentBanner, {
        consentState: deniedState,
        sessionRevoked: false,
        onAccept: () => {},
        onReject: () => {},
        onRevoke: () => {},
      })
    );
    expect(deniedHtml).not.toContain('data-testid="clarity-consent-banner"');
    expect(deniedHtml).toContain("Manage privacy preferences");

    // Vérifie que l'UI est uniquement visible sur landing publique non authentifiée hors Sandbox
    expect(
      shouldRenderClarityConsentUi({
        authReady: true,
        stage: "landing",
        activeModule: "home",
        authMode: "guest",
        hasVerifiedSession: false,
        hasAuthUser: false,
        sandboxActive: false,
        env: PROD_ENV,
      })
    ).toBe(true);

    for (const hiddenCase of [
      { stage: "auth" as const, authMode: "guest", sandboxActive: false, hasVerifiedSession: false, hasAuthUser: false },
      { stage: "app" as const, authMode: "client", sandboxActive: false, hasVerifiedSession: true, hasAuthUser: true },
      { stage: "app" as const, activeModule: "super_admin_console", authMode: "super_admin", sandboxActive: false, hasVerifiedSession: true, hasAuthUser: true },
      { stage: "landing" as const, authMode: "client", sandboxActive: false, hasVerifiedSession: true, hasAuthUser: true },
      { stage: "landing" as const, authMode: "guest", sandboxActive: true, hasVerifiedSession: false, hasAuthUser: false },
    ]) {
      expect(
        shouldRenderClarityConsentUi({
          authReady: true,
          activeModule: "home",
          env: PROD_ENV,
          ...hiddenCase,
        })
      ).toBe(false);
    }
  });

});

// ============================================================================
// SA-04 / CLARITY 04-C.2 — SUPER ADMIN ANALYTICS MODULE TESTS
// ============================================================================

const CLARITY_TEST_SUPABASE_URL = "https://sa04-clarity-test.supabase.co";
const SA04_SUPER_ADMIN_UUID = "7243efe7-113d-45f2-8f2e-044799b25ff0";
const SA04_SUPER_ADMIN_EMAIL = "orthogonaleng@gmail.com";
const SA04_STAFF_ADMIN_UUID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const SA04_CLIENT_UUID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const SA04_UNCONFIRMED_SA_UUID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const SA04_SUSPENDED_SA_UUID = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const TEST_CLARITY_API_SECRET =
  "clarity_test_jwt_eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJjbGFyaXR5In0.secretSig999";

function makeClarityTestSupabaseJwt(sub: string, email: string): string {
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString(
    "base64url"
  );
  const nowSec = Math.floor(Date.now() / 1000);
  const payload = Buffer.from(
    JSON.stringify({
      sub,
      email,
      aud: "authenticated",
      iss: `${CLARITY_TEST_SUPABASE_URL}/auth/v1`,
      iat: nowSec - 10,
      exp: nowSec + 3600,
    })
  ).toString("base64url");
  return `${header}.${payload}.sa04_clarity_sig`;
}

function createClarityAuditTestEnv() {
  const auditLogs: Array<Record<string, unknown>> = [];
  let failAuditInsert = false;

  const profiles = new Map<string, Record<string, unknown>>([
    [
      SA04_SUPER_ADMIN_UUID,
      {
        id: SA04_SUPER_ADMIN_UUID,
        email: SA04_SUPER_ADMIN_EMAIL,
        name: "Primary Super Admin",
        display_name: "Primary Super Admin",
        role: "super_admin",
        status: "active",
        account_type: "enterprise",
        subscription_plan: "lifetime",
      },
    ],
    [
      SA04_STAFF_ADMIN_UUID,
      {
        id: SA04_STAFF_ADMIN_UUID,
        email: "staff@orthogonal.dz",
        name: "Staff Admin",
        display_name: "Staff Admin",
        role: "admin",
        status: "active",
        account_type: "pro",
        subscription_plan: "yearly",
      },
    ],
    [
      SA04_CLIENT_UUID,
      {
        id: SA04_CLIENT_UUID,
        email: "client@orthogonal.dz",
        name: "Client User",
        display_name: "Client User",
        role: "client",
        status: "active",
        account_type: "pro",
        subscription_plan: "monthly",
      },
    ],
    [
      SA04_UNCONFIRMED_SA_UUID,
      {
        id: SA04_UNCONFIRMED_SA_UUID,
        email: "unconfirmed-sa@orthogonal.dz",
        name: "Unconfirmed SA",
        display_name: "Unconfirmed SA",
        role: "super_admin",
        status: "active",
        account_type: "enterprise",
        subscription_plan: "lifetime",
      },
    ],
    [
      SA04_SUSPENDED_SA_UUID,
      {
        id: SA04_SUSPENDED_SA_UUID,
        email: "suspended-sa@orthogonal.dz",
        name: "Suspended SA",
        display_name: "Suspended SA",
        role: "super_admin",
        status: "suspended",
        account_type: "enterprise",
        subscription_plan: "lifetime",
      },
    ],
  ]);

  const adminClient = {
    from: (table: string) => {
      if (table === "audit_logs") {
        return {
          insert: (row: Record<string, unknown>) => {
            if (failAuditInsert) {
              return {
                select: () => ({
                  single: async () => ({
                    data: null,
                    error: { message: "audit_logs unavailable", code: "57P03" },
                  }),
                }),
              };
            }
            const inserted = {
              id: `audit-clarity-${auditLogs.length + 1}`,
              ...row,
            };
            auditLogs.push(inserted);
            return {
              select: () => ({
                single: async () => ({
                  data: { id: inserted.id },
                  error: null,
                }),
              }),
            };
          },
        };
      }
      throw new Error(`Unexpected table ${table} in Clarity test stub`);
    },
  };

  const authGateway: SupabaseServerAuthGateway = {
    verifyAccessTokenAndGetUser: async (token: string) => {
      const parts = token.split(".");
      if (parts.length !== 3) return null;
      const payload = JSON.parse(
        Buffer.from(parts[1], "base64url").toString("utf8")
      ) as { sub?: string };
      const sub = payload.sub ?? "";
      const profile = profiles.get(sub);
      if (!profile) return null;
      return {
        id: sub,
        email: String(profile.email),
        email_confirmed_at:
          sub === SA04_UNCONFIRMED_SA_UUID ? null : "2026-11-20T08:00:00.000Z",
      };
    },
    findProfileByUserId: async (userId: string) => {
      const p = profiles.get(userId);
      if (!p) return null;
      return {
        id: String(p.id),
        email: String(p.email),
        name: String(p.name),
        display_name: (p.display_name as string | null) ?? null,
        role: p.role as any,
        status: p.status as any,
        account_type: p.account_type as any,
        subscription_plan: p.subscription_plan as any,
        company: null,
        country: null,
        country_code: null,
        city: null,
        created_at: "2026-11-20T08:00:00.000Z",
        updated_at: "2026-11-20T08:00:00.000Z",
      };
    },
  };

  return {
    auditLogs,
    adminClient: adminClient as any,
    authGateway,
    setFailAuditInsert: (val: boolean) => {
      failAuditInsert = val;
    },
    reset: () => {
      auditLogs.length = 0;
      failAuditInsert = false;
    },
  };
}

describe("SA-04 / CLARITY 04-C.2 — Super Admin Analytics Module", () => {
  it("1. masque les Project IDs, valide strictement la réponse Clarity Data Export API et bloque les champs acteur/secrets", () => {
    expect(maskClarityProjectId("clarity9xyz01")).toBe("cl••••••••01");
    expect(maskClarityProjectId("abcde1")).toBe("ab••••e1");
    expect(maskClarityProjectId("abcd")).toBeNull();
    expect(maskClarityProjectId("")).toBeNull();
    expect(maskClarityProjectId("bad id!")).toBeNull();

    expect(detectClarityForbiddenActorOverride({ actorUserId: "evil" })).toBe(
      "actorUserId"
    );
    expect(detectClarityForbiddenActorOverride({ isSuperAdmin: true })).toBe(
      "isSuperAdmin"
    );
    expect(detectClarityForbiddenActorOverride({ numOfDays: 1 })).toBeNull();

    // Réponse officielle valide
    const validPayload = [
      {
        metricName: "Traffic",
        information: [
          {
            totalSessionCount: "420",
            totalBotSessionCount: "18",
            distinctUserCount: "312",
            PagesPerSessionPercentage: 2.45,
            Device: "Desktop",
          },
        ],
      },
      {
        metricName: "DeadClickCount",
        information: [
          {
            sessionsCount: "12",
            sessionsWithMetricPercentage: 2.86,
            subTotal: "15",
            Device: "Desktop",
          },
        ],
      },
    ];

    const normalized = normalizeClarityExportApiPayload(validPayload, {
      numOfDays: 1,
      dimension1: "Device",
      collectedAt: "2026-12-14T16:00:00.000Z",
    });
    expect(normalized.ok).toBe(true);
    if (normalized.ok) {
      expect(normalized.data.periodDays).toBe(1);
      expect(normalized.data.periodLabel).toBe("Last 24h (UTC)");
      expect(normalized.data.metrics).toHaveLength(2);
      expect(normalized.data.metrics[0].rows[0].dimensionValue).toBe("Desktop");
      expect(normalized.data.metrics[0].rows[0].values.totalSessionCount).toBe(420);
      expect(normalized.data.metrics[0].rows[0].values.PagesPerSessionPercentage).toBe(
        2.45
      );
    }

    // Rejette toute réponse malformée, hors limites (>1000 rows) ou contenant un secret
    expect(
      normalizeClarityExportApiPayload({ notAnArray: true }, {
        numOfDays: 1,
        collectedAt: "2026-12-14T16:00:00.000Z",
      }).ok
    ).toBe(false);

    expect(
      normalizeClarityExportApiPayload(
        [{ metricName: "Traffic", information: [{ note: TEST_CLARITY_API_SECRET }] }],
        { numOfDays: 1, collectedAt: "2026-12-14T16:00:00.000Z" }
      ).ok
    ).toBe(false);

    expect(
      normalizeClarityExportApiPayload(
        [
          {
            metricName: "Traffic",
            information: Array.from({ length: 1001 }, () => ({ totalSessionCount: 1 })),
          },
        ],
        { numOfDays: 1, collectedAt: "2026-12-14T16:00:00.000Z" }
      ).ok
    ).toBe(false);
  });

  it("2. SEC-01 refuse toute fuite de CLARITY_API_TOKEN via VITE_CLARITY_API_TOKEN", () => {
    const res = verifyProductionConfig({
      NODE_ENV: "production",
      PDI_ENV: "production",
      VITE_PDI_ENV: "production",
      APP_URL: "https://orthogonal-pdi.dz",
      ALLOWED_ORIGINS: "https://orthogonal-pdi.dz",
      CSP_FRAME_ANCESTORS: "'self' https://orthogonal-pdi.dz",
      VITE_CLARITY_API_TOKEN: TEST_CLARITY_API_SECRET,
    });
    expect(res.isSafe).toBe(false);
    expect(res.forbiddenViteSecretKeys).toContain("VITE_CLARITY_API_TOKEN");
    expect(res.errorMessage).not.toContain(TEST_CLARITY_API_SECRET);
  });

  it("3. protège les endpoints HTTP /api/admin/supabase/clarity* (401, 403 rôles, 403 actor override, audit fail-closed, zéro secret)", async () => {
    const env = createClarityAuditTestEnv();
    const upstreamFetch = vi.fn(async () => {
      return new Response(
        JSON.stringify([
          {
            metricName: "Traffic",
            information: [
              { totalSessionCount: "105", distinctUserCount: "88", Device: "Desktop" },
            ],
          },
        ]),
        {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }
      );
    });

    const clarityService = createSupabaseSuperAdminClarityService({
      adminClient: env.adminClient,
      env: {
        NODE_ENV: "production",
        PDI_ENV: "production",
        VITE_PDI_ENV: "production",
        VITE_CLARITY_PROJECT_ID: TEST_PROJECT_ID,
        CLARITY_API_TOKEN: TEST_CLARITY_API_SECRET,
      },
      fetchImpl: upstreamFetch as unknown as typeof fetch,
      now: () => new Date("2026-12-14T16:15:00.000Z"),
    });

    const server: StartedPdiServer = await startServer({
      port: 0,
      host: "127.0.0.1",
      attachFrontend: false,
      env: {
        NODE_ENV: "test",
        SUPABASE_URL: CLARITY_TEST_SUPABASE_URL,
        SUPABASE_SECRET_KEY: [
          "sb",
          "secret",
          "test",
          "only",
          "placeholder",
          "0000",
        ].join("_"),
        VITE_SUPABASE_URL: CLARITY_TEST_SUPABASE_URL,
        VITE_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test_placeholder",
      },
      dependencies: {
        supabaseAdminClient: env.adminClient,
        supabaseAuthGateway: env.authGateway,
        supabaseAdminClarityService: clarityService,
      },
    });

    const baseUrl = `http://127.0.0.1:${server.port}`;
    const superAdminJwt = makeClarityTestSupabaseJwt(
      SA04_SUPER_ADMIN_UUID,
      SA04_SUPER_ADMIN_EMAIL
    );
    const staffAdminJwt = makeClarityTestSupabaseJwt(
      SA04_STAFF_ADMIN_UUID,
      "staff@orthogonal.dz"
    );
    const clientJwt = makeClarityTestSupabaseJwt(
      SA04_CLIENT_UUID,
      "client@orthogonal.dz"
    );
    const unconfirmedSaJwt = makeClarityTestSupabaseJwt(
      SA04_UNCONFIRMED_SA_UUID,
      "unconfirmed-sa@orthogonal.dz"
    );
    const suspendedSaJwt = makeClarityTestSupabaseJwt(
      SA04_SUSPENDED_SA_UUID,
      "suspended-sa@orthogonal.dz"
    );

    try {
      // 3a. Non authentifié -> 401
      const unauthGet = await fetch(`${baseUrl}/api/admin/supabase/clarity`);
      expect(unauthGet.status).toBe(401);

      // 3b. Client, Staff Admin, Super Admin non confirmé / suspendu -> 403
      for (const token of [clientJwt, staffAdminJwt, unconfirmedSaJwt, suspendedSaJwt]) {
        const resGet = await fetch(`${baseUrl}/api/admin/supabase/clarity`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        expect(resGet.status).toBe(403);

        const resSync = await fetch(`${baseUrl}/api/admin/supabase/clarity/sync`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ numOfDays: 1 }),
        });
        expect(resSync.status).toBe(403);
      }
      expect(upstreamFetch).not.toHaveBeenCalled();

      // 3c. Super Admin légitime : GET initial ne déclenche aucun appel sortant Clarity (préservation quota)
      const saGet = await fetch(`${baseUrl}/api/admin/supabase/clarity`, {
        headers: { Authorization: `Bearer ${superAdminJwt}` },
      });
      expect(saGet.status).toBe(200);
      expect(saGet.headers.get("cache-control")).toContain("no-store");
      const saGetBody = (await saGet.json()) as Sa04ClarityStatusResponse;
      const rawGetStr = JSON.stringify(saGetBody);
      expect(rawGetStr).not.toContain(TEST_CLARITY_API_SECRET);
      expect(rawGetStr).not.toContain(TEST_PROJECT_ID);
      expect(saGetBody.config.maskedProjectId).toBe("cl••••••••01");
      expect(saGetBody.config.apiTokenConfigured).toBe(true);
      expect(saGetBody.analyticsSource.available).toBe(false);
      expect(saGetBody.analyticsSource.reasonCode).toBe("sync_not_executed");
      expect(saGetBody.insights).toBeNull();
      expect(saGetBody.lastSyncAt).toBeNull();
      expect(upstreamFetch).not.toHaveBeenCalled();

      // 3d. Rejet usurpation d'acteur (body + header) -> 403
      const overrideBodyRes = await fetch(`${baseUrl}/api/admin/supabase/clarity/verify`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${superAdminJwt}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ actorUserId: SA04_CLIENT_UUID }),
      });
      expect(overrideBodyRes.status).toBe(403);

      const overrideHeaderRes = await fetch(`${baseUrl}/api/admin/supabase/clarity/sync`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${superAdminJwt}`,
          "Content-Type": "application/json",
          "x-pdi-actor-id": SA04_CLIENT_UUID,
        },
        body: JSON.stringify({ numOfDays: 1 }),
      });
      expect(overrideHeaderRes.status).toBe(403);

      // 3e. Rejet payload invalide / secret dans payload -> 400
      const badDaysRes = await fetch(`${baseUrl}/api/admin/supabase/clarity/sync`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${superAdminJwt}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ numOfDays: 7 }),
      });
      expect(badDaysRes.status).toBe(400);

      const secretInBodyRes = await fetch(`${baseUrl}/api/admin/supabase/clarity/sync`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${superAdminJwt}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ numOfDays: 1, apiToken: TEST_CLARITY_API_SECRET }),
      });
      expect(secretInBodyRes.status).toBe(400);

      // 3f. Fail-closed si audit_logs échoue sur verify -> 503 et lastVerifiedAt reste null
      env.setFailAuditInsert(true);
      const verifyFailRes = await fetch(`${baseUrl}/api/admin/supabase/clarity/verify`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${superAdminJwt}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ reason: "Routine check" }),
      });
      expect(verifyFailRes.status).toBe(503);
      env.setFailAuditInsert(false);

      const statusAfterVerifyFail = (await (
        await fetch(`${baseUrl}/api/admin/supabase/clarity`, {
          headers: { Authorization: `Bearer ${superAdminJwt}` },
        })
      ).json()) as Sa04ClarityStatusResponse;
      expect(statusAfterVerifyFail.lastVerifiedAt).toBeNull();

      // 3g. Verify nominal -> 200 + audit enregistré
      const verifyOkRes = await fetch(`${baseUrl}/api/admin/supabase/clarity/verify`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${superAdminJwt}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ reason: "Monthly governance review" }),
      });
      expect(verifyOkRes.status).toBe(200);
      const verifyOkJson = (await verifyOkRes.json()) as {
        ok: true;
        auditRecorded: true;
        status: Sa04ClarityStatusResponse;
      };
      expect(verifyOkJson.auditRecorded).toBe(true);
      expect(verifyOkJson.status.lastVerifiedAt).toBe("2026-12-14T16:15:00.000Z");
      expect(env.auditLogs[0].event_type).toBe("clarity_config_verified");
      expect(JSON.stringify(env.auditLogs[0])).not.toContain(TEST_CLARITY_API_SECRET);

      // 3h. Fail-closed si audit_logs échoue sur sync -> 503 et aucun insight/lastSyncAt commis
      env.setFailAuditInsert(true);
      const syncAuditFailRes = await fetch(`${baseUrl}/api/admin/supabase/clarity/sync`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${superAdminJwt}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ numOfDays: 2, dimension1: "Device" }),
      });
      expect(syncAuditFailRes.status).toBe(503);
      env.setFailAuditInsert(false);

      const afterSyncAuditFail = (await (
        await fetch(`${baseUrl}/api/admin/supabase/clarity`, {
          headers: { Authorization: `Bearer ${superAdminJwt}` },
        })
      ).json()) as Sa04ClarityStatusResponse;
      expect(afterSyncAuditFail.lastSyncAt).toBeNull();
      expect(afterSyncAuditFail.insights).toBeNull();

      // 3i. Sync nominal vers Microsoft Clarity Data Export API -> 200 + audit + zéro token
      const syncOkRes = await fetch(`${baseUrl}/api/admin/supabase/clarity/sync`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${superAdminJwt}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          numOfDays: 2,
          dimension1: "Device",
          reason: "Sync 48h",
        }),
      });
      expect(syncOkRes.status).toBe(200);
      const syncOkJson = (await syncOkRes.json()) as {
        ok: true;
        auditRecorded: true;
        status: Sa04ClarityStatusResponse;
      };
      expect(syncOkJson.status.analyticsSource.available).toBe(true);
      expect(syncOkJson.status.lastSyncAt).toBe("2026-12-14T16:15:00.000Z");
      expect(syncOkJson.status.insights?.metrics[0].metricName).toBe("Traffic");
      expect(
        syncOkJson.status.insights?.metrics[0].rows[0].values.totalSessionCount
      ).toBe(105);
      expect(JSON.stringify(syncOkJson)).not.toContain(TEST_CLARITY_API_SECRET);
      expect(JSON.stringify(syncOkJson)).not.toContain(TEST_PROJECT_ID);

      // Vérifie l'appel exact envoyé à Microsoft Clarity
      expect(upstreamFetch).toHaveBeenLastCalledWith(
        `${CLARITY_DATA_EXPORT_API_ENDPOINT}?numOfDays=2&dimension1=Device`,
        expect.objectContaining({
          method: "GET",
          headers: expect.objectContaining({
            Authorization: `Bearer ${TEST_CLARITY_API_SECRET}`,
          }),
        })
      );

      // Client browser API wrapper fonctionne avec le vrai endpoint & token refresh
      const scopedFetch: typeof fetch = (input, init) => {
        const target =
          typeof input === "string" && input.startsWith("/")
            ? `${baseUrl}${input}`
            : input;
        return fetch(target, init);
      };
      const clientDeps = {
        fetchImpl: scopedFetch,
        isConfigured: () => true,
        isSandbox: () => false,
        getClient: () =>
          ({
            auth: {
              getSession: async () => ({
                data: { session: { access_token: superAdminJwt } },
                error: null,
              }),
              refreshSession: async () => ({
                data: { session: { access_token: superAdminJwt } },
                error: null,
              }),
            },
          }) as any,
      };
      const fetchedByClient = await fetchSa04ClarityStatus(clientDeps);
      expect(fetchedByClient.analyticsSource.available).toBe(true);

      const syncedByClient = await syncSa04ClarityInsights(
        { numOfDays: 1 },
        clientDeps
      );
      expect(syncedByClient.auditRecorded).toBe(true);
    } finally {
      await server.close();
    }
  });

  it("4. gère proprement les pannes et erreurs API Clarity (token absent, 401, 403, 429, 500, timeout, non-JSON, sandbox) sans fausse métrique", async () => {
    const env = createClarityAuditTestEnv();
    const superAdminSession: SupabaseVerifiedSession = {
      provider: "supabase",
      userId: SA04_SUPER_ADMIN_UUID,
      email: SA04_SUPER_ADMIN_EMAIL,
      role: "super_admin",
      status: "active",
      emailConfirmed: true,
      emailConfirmedAt: "2026-11-20T08:00:00.000Z",
      isSuperAdmin: true,
      tokenExp: Math.floor(Date.now() / 1000) + 3600,
      tokenIat: Math.floor(Date.now() / 1000) - 10,
      profile: {
        id: SA04_SUPER_ADMIN_UUID,
        email: SA04_SUPER_ADMIN_EMAIL,
        name: "Primary Super Admin",
        displayName: "Primary Super Admin",
        role: "super_admin",
        status: "active",
        accountType: "enterprise",
        subscriptionPlan: "lifetime",
        company: "Orthogonal PD&I",
        country: "Algeria",
        countryCode: "DZ",
        city: null,
        createdAt: "2026-11-20T08:00:00.000Z",
        updatedAt: "2026-11-20T08:00:00.000Z",
      },
    };

    // 4a. CLARITY_API_TOKEN absent -> indisponible explicite
    const missingTokenSvc = createSupabaseSuperAdminClarityService({
      adminClient: env.adminClient,
      env: { NODE_ENV: "production", PDI_ENV: "production", VITE_PDI_ENV: "production" },
    });
    const missingStatus = await missingTokenSvc.getStatus();
    expect(missingStatus.analyticsSource.available).toBe(false);
    expect(missingStatus.analyticsSource.reasonCode).toBe("api_token_missing");
    expect(missingStatus.insights).toBeNull();
    await expect(
      missingTokenSvc.syncInsights({ actorSession: superAdminSession, body: { numOfDays: 1 } })
    ).rejects.toMatchObject({ code: "clarity/api-token-missing", statusCode: 503 });

    // 4b. Sandbox mode -> bloqué
    const sandboxSvc = createSupabaseSuperAdminClarityService({
      adminClient: env.adminClient,
      env: {
        NODE_ENV: "development",
        PDI_ENV: "sandbox",
        VITE_PDI_ENV: "sandbox",
        CLARITY_API_TOKEN: TEST_CLARITY_API_SECRET,
      },
    });
    expect((await sandboxSvc.getStatus()).analyticsSource.reasonCode).toBe(
      "sandbox_blocked"
    );
    await expect(
      sandboxSvc.syncInsights({ actorSession: superAdminSession, body: { numOfDays: 1 } })
    ).rejects.toMatchObject({ code: "clarity/sandbox-blocked", statusCode: 403 });

    // 4c. Erreurs amont Microsoft Clarity (401, 403, 429, 500, non-JSON, réseau avec fuite de token, timeout)
    const errorCases: Array<{
      impl: typeof fetch;
      expectedCode: string;
      expectedStatus: number;
      expectedReason: string;
    }> = [
      {
        impl: async () => new Response("Unauthorized", { status: 401 }),
        expectedCode: "clarity/upstream-unauthorized",
        expectedStatus: 502,
        expectedReason: "upstream_unauthorized",
      },
      {
        impl: async () => new Response("Forbidden", { status: 403 }),
        expectedCode: "clarity/upstream-forbidden",
        expectedStatus: 502,
        expectedReason: "upstream_forbidden",
      },
      {
        impl: async () => new Response("Too Many Requests", { status: 429 }),
        expectedCode: "clarity/upstream-rate-limited",
        expectedStatus: 429,
        expectedReason: "upstream_rate_limited",
      },
      {
        impl: async () => new Response("Server Error", { status: 500 }),
        expectedCode: "clarity/upstream-error",
        expectedStatus: 502,
        expectedReason: "upstream_error",
      },
      {
        impl: async () => new Response("<html>bad gateway</html>", { status: 200 }),
        expectedCode: "clarity/invalid-response",
        expectedStatus: 502,
        expectedReason: "invalid_response",
      },
      {
        impl: async () => {
          throw new Error(
            `ECONNREFUSED Authorization: Bearer ${TEST_CLARITY_API_SECRET}`
          );
        },
        expectedCode: "clarity/network-error",
        expectedStatus: 502,
        expectedReason: "network_error",
      },
      {
        impl: async () => {
          const abortErr = new Error("Aborted");
          abortErr.name = "AbortError";
          throw abortErr;
        },
        expectedCode: "clarity/upstream-timeout",
        expectedStatus: 504,
        expectedReason: "upstream_timeout",
      },
    ];

    for (const c of errorCases) {
      const svc = createSupabaseSuperAdminClarityService({
        adminClient: env.adminClient,
        env: {
          NODE_ENV: "production",
          PDI_ENV: "production",
          VITE_PDI_ENV: "production",
          VITE_CLARITY_PROJECT_ID: TEST_PROJECT_ID,
          CLARITY_API_TOKEN: TEST_CLARITY_API_SECRET,
        },
        fetchImpl: c.impl,
      });

      let caught: unknown;
      try {
        await svc.syncInsights({
          actorSession: superAdminSession,
          body: { numOfDays: 1 },
        });
      } catch (err) {
        caught = err;
      }

      expect(caught).toBeInstanceOf(SupabaseAdminClarityError);
      const errObj = caught as SupabaseAdminClarityError;
      expect(errObj.code).toBe(c.expectedCode);
      expect(errObj.statusCode).toBe(c.expectedStatus);
      expect(errObj.message).not.toContain(TEST_CLARITY_API_SECRET);

      const status = await svc.getStatus();
      expect(status.analyticsSource.available).toBe(false);
      expect(status.analyticsSource.reasonCode).toBe(c.expectedReason);
      expect(status.insights).toBeNull();
    }
  });

  it("5. rend tous les états UI SSR Clarity (loading, forbidden, error, unavailable, loaded) et préserve l'isolation navigateur & 04-C.1", () => {
    expect(getSupabaseSuperAdminSection("clarity").availability).toBe("operational_sa04");
    expect(getSupabaseSuperAdminSection("sanity_cms").availability).toBe(
      "operational_sa04"
    );

    // Loading
    const loadingHtml = renderToStaticMarkup(
      React.createElement(Sa04ClaritySection, { locale: "en", initialLoading: true })
    );
    expect(loadingHtml).toContain('data-testid="sa04-clarity-loading"');

    // Forbidden 403
    const forbiddenHtml = renderToStaticMarkup(
      React.createElement(Sa04ClaritySection, {
        locale: "en",
        canManageContent: false,
        initialForbidden: true,
      })
    );
    expect(forbiddenHtml).toContain('data-testid="sa04-clarity-forbidden"');

    // Error
    const errorHtml = renderToStaticMarkup(
      React.createElement(Sa04ClaritySection, {
        locale: "en",
        initialError: "Clarity server unavailable (503)",
      })
    );
    expect(errorHtml).toContain('data-testid="sa04-clarity-error"');

    // Unavailable (config incomplète, aucune fausse métrique)
    const unavailableStatus: Sa04ClarityStatusResponse = {
      ok: true,
      checkedAt: "2026-12-14T16:20:00.000Z",
      lastVerifiedAt: null,
      lastSyncAt: null,
      config: {
        projectConfigured: false,
        projectIdValid: false,
        maskedProjectId: null,
        apiTokenConfigured: false,
        integrationActive: false,
        activationSummary:
          "Disabled: VITE_CLARITY_PROJECT_ID is not configured in the build/runtime environment.",
        cspScriptSrcReady: false,
        cspSummary:
          "Blocked by SEC-01 script-src: clarity.ms is excluded until non-wildcard browser verification is completed.",
        sandboxActive: false,
        consentMechanism: {
          policyVersion: CLARITY_CONSENT_POLICY_VERSION,
          mechanismVersion: CLARITY_CONSENT_MECHANISM_VERSION,
          defaultEnabled: false,
          explicitOptInRequired: true,
          revocable: true,
          landingOnly: true,
          excludesAuthenticatedSessions: true,
          excludesSensitiveZones: true,
        },
      },
      analyticsSource: {
        available: false,
        status: "unavailable",
        reasonCode: "api_token_missing",
        message:
          "Analytics data unavailable: server-side CLARITY_API_TOKEN is not configured.",
        officialEndpoint: CLARITY_DATA_EXPORT_API_ENDPOINT,
        dailyQuotaLimit: 10,
        maxWindowDays: 3,
      },
      insights: null,
    };

    const unavailableHtmlEn = renderToStaticMarkup(
      React.createElement(Sa04ClaritySection, {
        locale: "en",
        initialData: unavailableStatus,
      })
    );
    expect(unavailableHtmlEn).toContain('data-testid="sa04-clarity-unavailable"');
    expect(unavailableHtmlEn).toContain("Analytics data unavailable");
    expect(unavailableHtmlEn).toContain("No real sync executed");
    expect(unavailableHtmlEn).not.toContain('data-testid="sa04-clarity-metrics-table"');
    expect(unavailableHtmlEn).not.toContain(TEST_PROJECT_ID);

    // Loaded avec métriques réelles
    const availableStatus: Sa04ClarityStatusResponse = {
      ...unavailableStatus,
      lastVerifiedAt: "2026-12-14T16:10:00.000Z",
      lastSyncAt: "2026-12-14T16:20:00.000Z",
      config: {
        ...unavailableStatus.config,
        projectConfigured: true,
        projectIdValid: true,
        maskedProjectId: "cl••••••••01",
        apiTokenConfigured: true,
      },
      analyticsSource: {
        ...unavailableStatus.analyticsSource,
        available: true,
        status: "available",
        reasonCode: null,
        message: "Official Microsoft Clarity Data Export API metrics loaded.",
      },
      insights: {
        sourceEndpoint: CLARITY_DATA_EXPORT_API_ENDPOINT,
        periodDays: 1,
        periodLabel: "Last 24h (UTC)",
        dimension1: "Device",
        collectedAt: "2026-12-14T16:20:00.000Z",
        metrics: [
          {
            metricName: "Traffic",
            rowCount: 1,
            rows: [
              {
                dimensionValue: "Desktop",
                values: { totalSessionCount: 420, distinctUserCount: 312 },
              },
            ],
          },
        ],
      },
    };

    const availableHtmlFr = renderToStaticMarkup(
      React.createElement(Sa04ClaritySection, {
        locale: "fr",
        initialData: availableStatus,
      })
    );
    expect(availableHtmlFr).toContain('data-testid="sa04-clarity-metrics-table"');
    expect(availableHtmlFr).toContain("cl••••••••01");
    expect(availableHtmlFr).toContain("Traffic");
    expect(availableHtmlFr).toContain("420");
    expect(availableHtmlFr).not.toContain(TEST_PROJECT_ID);
    expect(availableHtmlFr).not.toContain(TEST_CLARITY_API_SECRET);

    // Panel Super Admin monte la section Clarity opérationnelle sans bannière pending, tandis que Sanity reste pending
    const overviewObj = {
      generatedAt: "2026-12-14T16:20:00.000Z",
      verifiedSuperAdmin: {
        userId: SA04_SUPER_ADMIN_UUID,
        email: SA04_SUPER_ADMIN_EMAIL,
        emailConfirmedAt: "2026-11-20T08:00:00.000Z",
      },
      capabilities: [...ALL_SUPABASE_ADMIN_CAPABILITIES],
      counts: {
        profiles: 1,
        activeProfiles: 1,
        superAdmins: 1,
        projects: 0,
        licenseKeys: 0,
        auditLogs: 0,
      },
      profiles: [],
      recentAuditLogs: [],
    };
    const panelClarityHtml = renderToStaticMarkup(
      React.createElement(PdiSupabaseSuperAdminPanelView, {
        state: { loading: false, overview: overviewObj, error: null },
        activeSection: "clarity",
        locale: "en",
        onRefresh: () => {},
      })
    );
    expect(panelClarityHtml).toContain('data-testid="sa04-clarity-loading"');
    expect(panelClarityHtml).not.toContain('data-testid="supabase-admin-section-pending"');

    // Isolation stricte : aucun import @microsoft/clarity, src/server/, secret ou contournement dans les modules Super Admin UI
    const clientFiles = [
      path.join(ROOT, "src/pdi/superadmin/sa04ClarityFoundation.ts"),
      path.join(ROOT, "src/lib/supabaseSuperAdminClarityApi.ts"),
      path.join(ROOT, "src/pdi/superadmin/Sa04ClaritySection.tsx"),
      path.join(ROOT, "src/pdi/superadmin/PdiSupabaseSuperAdminPanel.tsx"),
    ];
    for (const filePath of clientFiles) {
      const src = fs.readFileSync(filePath, "utf8");
      expect(src).not.toContain("@microsoft/clarity");
      expect(src).not.toContain("CLARITY_API_TOKEN");
      expect(src).not.toContain("SUPABASE_SECRET_KEY");
      expect(src).not.toContain("src/server/");
      expect(src).not.toContain("localStorage");
    }
  });
});

// ============================================================================
// SA-04 / LOT04 FIX-01 — RACCORDEMENT CLARITY CONSENT UI + CSP NON-WILDCARD
// ============================================================================

describe("SA-04 / LOT04 FIX-01 — Raccordement ClarityConsentBanner dans PdiUnifiedApp & CSP stricte", () => {
  beforeEach(() => {
    resetClarityGovernanceForTesting();
    setStagingSandboxTestOverride(null);
  });

  it("FIX01-1. affiche la bannière quand le consentement est requis et raccorde réellement ClarityConsentBanner via shouldRenderClarityConsentUi dans PdiUnifiedApp.tsx", () => {
    const appSource = fs.readFileSync(
      path.join(ROOT, "src/pdi/app/PdiUnifiedApp.tsx"),
      "utf8"
    );

    // Vérifie le raccordement effectif (non mort) dans PdiUnifiedApp.tsx
    expect(appSource).toContain(
      'import { ClarityConsentBanner } from "../../components/ClarityConsentBanner";'
    );
    expect(appSource).toContain(
      "const showClarityConsentUi = shouldRenderClarityConsentUi(clarityContextInput);"
    );
    expect(appSource).toContain("<ClarityConsentBanner");
    expect(appSource).toContain("consentState={clarityConsentState}");
    expect(appSource).toContain("sessionRevoked={getClarityGovernanceState().revoked}");
    expect(appSource).toContain("onAccept={handleAcceptClarityConsent}");
    expect(appSource).toContain("onReject={handleRejectClarityConsent}");
    expect(appSource).toContain("onRevoke={handleRevokeClarityConsent}");
    expect(appSource).toContain("{clarityConsentBannerNode}");

    // Vérifie l'absence de double appel syncClarityLifecycle dans handleAcceptClarityConsent
    const acceptHandlerMatch = appSource.match(
      /const handleAcceptClarityConsent = React\.useCallback\(([\s\S]*?)\}, \[\]\);/
    );
    expect(acceptHandlerMatch).not.toBeNull();
    expect(acceptHandlerMatch?.[1]).toContain('saveClarityConsentDecision("granted")');
    expect(acceptHandlerMatch?.[1]).not.toContain("syncClarityLifecycle");

    // Vérifie l'affichage effectif de la bannière en contexte landing publique non authentifiée
    const storage = createMemoryStorage();
    const unsetState = readClarityConsentState({ storage, env: PROD_ENV });
    expect(unsetState.status).toBe("unavailable");
    expect(unsetState.mechanismAvailable).toBe(true);
    expect(unsetState.explicitOptIn).toBe(false);

    expect(
      shouldRenderClarityConsentUi({
        authReady: true,
        stage: "landing",
        activeModule: "home",
        authMode: "guest",
        hasVerifiedSession: false,
        hasAuthUser: false,
        sandboxActive: false,
        pathname: "/",
        search: "",
        hash: "#landing",
        env: PROD_ENV,
      })
    ).toBe(true);

    const html = renderToStaticMarkup(
      React.createElement(ClarityConsentBanner, {
        consentState: unsetState,
        sessionRevoked: false,
        onAccept: () => {},
        onReject: () => {},
        onRevoke: () => {},
      })
    );
    expect(html).toContain('data-testid="clarity-consent-banner"');
    expect(html).toContain('data-testid="clarity-accept-button"');
    expect(html).toContain('data-testid="clarity-reject-button"');
    expect(html).toContain('data-testid="clarity-manage-preferences-button"');
  });

  it("FIX01-2. n'affiche jamais la bannière dans les contextes exclus (Super Admin, Sandbox, Ingénierie, Auth, Authentifié, routes sensibles)", () => {
    const excludedContexts = [
      // Auth non prête
      {
        authReady: false,
        stage: "landing" as const,
        activeModule: "home",
        authMode: "guest",
        hasVerifiedSession: false,
        hasAuthUser: false,
        sandboxActive: false,
      },
      // Stage Auth
      {
        authReady: true,
        stage: "auth" as const,
        activeModule: "home",
        authMode: "guest",
        hasVerifiedSession: false,
        hasAuthUser: false,
        sandboxActive: false,
      },
      // Mode Sandbox
      {
        authReady: true,
        stage: "landing" as const,
        activeModule: "home",
        authMode: "guest",
        hasVerifiedSession: false,
        hasAuthUser: false,
        sandboxActive: true,
      },
      // Super Admin
      {
        authReady: true,
        stage: "app" as const,
        activeModule: "super_admin_console",
        authMode: "super_admin",
        hasVerifiedSession: true,
        hasAuthUser: true,
        sandboxActive: false,
      },
      // Super Admin sur stage landing
      {
        authReady: true,
        stage: "landing" as const,
        activeModule: "home",
        authMode: "super_admin",
        hasVerifiedSession: true,
        hasAuthUser: true,
        sandboxActive: false,
      },
      // Session client authentifiée
      {
        authReady: true,
        stage: "landing" as const,
        activeModule: "home",
        authMode: "client",
        hasVerifiedSession: true,
        hasAuthUser: true,
        sandboxActive: false,
      },
      // Espaces d'ingénierie (ISO, P&ID, CAD, Projects, Profile)
      ...["isometric", "vision", "sketch", "cad", "json", "pdf", "projects", "profile", "subscription", "license_keys"].map(
        (mod) => ({
          authReady: true,
          stage: "app" as const,
          activeModule: mod,
          authMode: "client",
          hasVerifiedSession: true,
          hasAuthUser: true,
          sandboxActive: false,
        })
      ),
      // URLs sensibles sur landing
      ...["/admin", "/super-admin", "/reset-password", "/checkout", "/billing"].map(
        (pathname) => ({
          authReady: true,
          stage: "landing" as const,
          activeModule: "home",
          authMode: "guest",
          hasVerifiedSession: false,
          hasAuthUser: false,
          sandboxActive: false,
          pathname,
        })
      ),
    ];

    for (const ctx of excludedContexts) {
      expect(shouldRenderClarityConsentUi({ ...ctx, env: PROD_ENV })).toBe(false);
    }

    // Garde structurelle dans PdiUnifiedApp.tsx : clarityConsentBannerNode ne doit apparaître qu'une seule fois
    // (dans la branche non-authentifiée hors stage="auth", jamais dans isometric ni dans pdi-unified-root)
    const appSource = fs.readFileSync(
      path.join(ROOT, "src/pdi/app/PdiUnifiedApp.tsx"),
      "utf8"
    );
    const jsxMountCount = (appSource.match(/\{clarityConsentBannerNode\}/g) ?? []).length;
    expect(jsxMountCount).toBe(1);

    const workspaceIdx = appSource.indexOf('className={`pdi-unified-root');
    const mountIdx = appSource.indexOf("{clarityConsentBannerNode}");
    const isometricIdx = appSource.indexOf('if (activeModule === "isometric")');
    expect(mountIdx).toBeGreaterThan(-1);
    expect(mountIdx).toBeLessThan(isometricIdx);
    expect(mountIdx).toBeLessThan(workspaceIdx);
  });

  it("FIX01-3 & FIX01-7. aucune initialisation automatique sans consentement, puis initialisation unique sans double init après acceptation explicite", () => {
    const storage = createMemoryStorage();
    const { sdk } = createInstrumentedSdk();
    const { doc, win } = createFakeDomAndWindow();

    // 1. Montage initial sans consentement (unset) -> aucune initialisation
    const initialConsent = readClarityConsentState({ storage, env: PROD_ENV });
    const mountRes = syncClarityLifecycle({
      authReady: true,
      stage: "landing",
      activeModule: "home",
      authMode: "guest",
      hasVerifiedSession: false,
      hasAuthUser: false,
      sandboxActive: false,
      pathname: "/",
      search: "",
      hash: "#landing",
      env: PROD_ENV,
      consent: initialConsent,
      projectId: TEST_PROJECT_ID,
      sdk,
      doc,
      win,
    });
    expect(mountRes.action).toBe("blocked_consent_not_granted");
    expect(mountRes.initialized).toBe(false);
    expect(mountRes.consentUiVisible).toBe(true);
    expect(sdk.init).not.toHaveBeenCalled();

    // 2. Acceptation explicite -> sauvegarde + initialisation unique
    const saved = saveClarityConsentDecision("granted", {
      storage,
      env: PROD_ENV,
      now: () => new Date("2026-12-21T10:00:00.000Z"),
    });
    expect(saved.ok).toBe(true);
    expect(saved.state.status).toBe("granted");

    const acceptedRes = syncClarityLifecycle({
      authReady: true,
      stage: "landing",
      activeModule: "home",
      authMode: "guest",
      hasVerifiedSession: false,
      hasAuthUser: false,
      sandboxActive: false,
      pathname: "/",
      search: "",
      hash: "#landing",
      env: PROD_ENV,
      consent: saved.state,
      projectId: TEST_PROJECT_ID,
      sdk,
      doc,
      win,
    });
    expect(acceptedRes.action).toBe("initialized");
    expect(acceptedRes.initialized).toBe(true);
    expect(sdk.init).toHaveBeenCalledTimes(1);
    expect(sdk.init).toHaveBeenCalledWith(TEST_PROJECT_ID);

    // 3. Re-synchronisation répétée -> aucune double initialisation
    const secondSync = syncClarityLifecycle({
      authReady: true,
      stage: "landing",
      activeModule: "home",
      authMode: "guest",
      hasVerifiedSession: false,
      hasAuthUser: false,
      sandboxActive: false,
      pathname: "/",
      search: "",
      hash: "#landing",
      env: PROD_ENV,
      consent: saved.state,
      projectId: TEST_PROJECT_ID,
      sdk,
      doc,
      win,
    });
    expect(secondSync.initialized).toBe(true);
    expect(sdk.init).toHaveBeenCalledTimes(1);
  });

  it("FIX01-4 & FIX01-5. refuse le consentement sans activer Clarity et persiste chaque choix via clarityConsentStorage.ts", () => {
    const storage = createMemoryStorage();
    const { sdk } = createInstrumentedSdk();
    const { doc, win } = createFakeDomAndWindow();

    // Refus explicite
    const rejected = saveClarityConsentDecision("denied", {
      storage,
      env: PROD_ENV,
      now: () => new Date("2026-12-21T10:05:00.000Z"),
    });
    expect(rejected.ok).toBe(true);
    expect(rejected.state.status).toBe("denied");
    expect(rejected.state.explicitOptIn).toBe(false);

    // Vérifie la persistance sur la clé versionnée existante et la relecture après rechargement
    const rawStored = storage.getItem(CLARITY_CONSENT_STORAGE_KEY);
    expect(rawStored).not.toBeNull();
    const parsedResult = parseStoredClarityConsentRecord(rawStored);
    expect(parsedResult.valid).toBe(true);
    expect(parsedResult.record?.policyVersion).toBe(CLARITY_CONSENT_POLICY_VERSION);
    expect(parsedResult.record?.mechanismVersion).toBe(CLARITY_CONSENT_MECHANISM_VERSION);
    const reloadedDenied = readClarityConsentState({ storage, env: PROD_ENV });
    expect(reloadedDenied.status).toBe("denied");

    // Synchronisation après refus -> Clarity jamais activé
    const syncDenied = syncClarityLifecycle({
      authReady: true,
      stage: "landing",
      activeModule: "home",
      authMode: "guest",
      hasVerifiedSession: false,
      hasAuthUser: false,
      sandboxActive: false,
      pathname: "/",
      search: "",
      hash: "#landing",
      env: PROD_ENV,
      consent: reloadedDenied,
      projectId: TEST_PROJECT_ID,
      sdk,
      doc,
      win,
    });
    expect(syncDenied.initialized).toBe(false);
    expect(syncDenied.action).toBe("blocked_consent_not_granted");
    expect(sdk.init).not.toHaveBeenCalled();

    // Bannière initiale masquée mais bouton permanent de gestion des préférences conservé
    const deniedHtml = renderToStaticMarkup(
      React.createElement(ClarityConsentBanner, {
        consentState: reloadedDenied,
        sessionRevoked: false,
        onAccept: () => {},
        onReject: () => {},
        onRevoke: () => {},
      })
    );
    expect(deniedHtml).not.toContain('data-testid="clarity-consent-banner"');
    expect(deniedHtml).toContain('data-testid="clarity-manage-preferences-button"');

    // Persistance du choix "granted" puis "revoked"
    saveClarityConsentDecision("granted", { storage, env: PROD_ENV });
    expect(readClarityConsentState({ storage, env: PROD_ENV }).status).toBe("granted");

    saveClarityConsentDecision("revoked", { storage, env: PROD_ENV });
    expect(readClarityConsentState({ storage, env: PROD_ENV }).status).toBe("revoked");
  });

  it("FIX01-6 & FIX01-8. révoque le consentement, neutralise Clarity (DOM + window.clarity + SDK) et bloque toute ré-initialisation dans la session", () => {
    const storage = createMemoryStorage();
    const { sdk } = createInstrumentedSdk();
    const { doc, win, removeScript, isScriptPresent } = createFakeDomAndWindow();

    // 1. Acceptation et activation initiale sur landing publique
    const granted = saveClarityConsentDecision("granted", { storage, env: PROD_ENV }).state;
    const initRes = syncClarityLifecycle({
      authReady: true,
      stage: "landing",
      activeModule: "home",
      authMode: "guest",
      hasVerifiedSession: false,
      hasAuthUser: false,
      sandboxActive: false,
      pathname: "/",
      search: "",
      hash: "#landing",
      env: PROD_ENV,
      consent: granted,
      projectId: TEST_PROJECT_ID,
      sdk,
      doc,
      win,
    });
    expect(initRes.initialized).toBe(true);
    expect(sdk.init).toHaveBeenCalledTimes(1);
    expect(isScriptPresent()).toBe(true);

    // 2. Révocation (comme handleRevokeClarityConsent dans PdiUnifiedApp)
    revokeClarityConsent({ sdk, doc, win });
    const revokedSaved = saveClarityConsentDecision("revoked", {
      storage,
      env: PROD_ENV,
      now: () => new Date("2026-12-21T10:10:00.000Z"),
    });
    expect(revokedSaved.ok).toBe(true);
    expect(revokedSaved.state.status).toBe("revoked");

    // Vérifie la neutralisation complète
    expect(removeScript).toHaveBeenCalledTimes(1);
    expect(isScriptPresent()).toBe(false);
    expect(sdk.consent).toHaveBeenCalledWith(false);
    expect(sdk.consentV2).toHaveBeenCalledWith({
      ad_Storage: "denied",
      analytics_Storage: "denied",
    });
    expect(getClarityGovernanceState(TEST_PROJECT_ID).initialized).toBe(false);
    expect(getClarityGovernanceState(TEST_PROJECT_ID).revoked).toBe(true);
    expect(typeof win.clarity).toBe("function");
    expect((win.clarity as (...args: unknown[]) => unknown)("event", "should_noop")).toBeUndefined();

    // 3. Synchronisation avec état révoqué -> reste neutralisé
    const afterRevokeSync = syncClarityLifecycle({
      authReady: true,
      stage: "landing",
      activeModule: "home",
      authMode: "guest",
      hasVerifiedSession: false,
      hasAuthUser: false,
      sandboxActive: false,
      pathname: "/",
      search: "",
      hash: "#landing",
      env: PROD_ENV,
      consent: revokedSaved.state,
      projectId: TEST_PROJECT_ID,
      sdk,
      doc,
      win,
    });
    expect(afterRevokeSync.initialized).toBe(false);
    expect(afterRevokeSync.blockReason).toBe("consent_revoked");

    // 4. Même en ré-acceptant dans la même session, aucune ré-init avant rechargement
    const reGranted = saveClarityConsentDecision("granted", { storage, env: PROD_ENV }).state;
    const reInitAttempt = syncClarityLifecycle({
      authReady: true,
      stage: "landing",
      activeModule: "home",
      authMode: "guest",
      hasVerifiedSession: false,
      hasAuthUser: false,
      sandboxActive: false,
      pathname: "/",
      search: "",
      hash: "#landing",
      env: PROD_ENV,
      consent: reGranted,
      projectId: TEST_PROJECT_ID,
      sdk,
      doc,
      win,
    });
    expect(reInitAttempt.initialized).toBe(false);
    expect(reInitAttempt.blockReason).toBe("consent_revoked");
    expect(sdk.init).toHaveBeenCalledTimes(1);
  });

  it("FIX01-9. garantit la non-régression complète des exclusions clarityGovernance.ts même avec consentement accordé", () => {
    const grantedConsent: ClarityConsentDecision = {
      mechanismAvailable: true,
      status: "granted",
      explicitOptIn: true,
    };

    const blockedScenarios = [
      { label: "Super Admin console", context: { isBrowser: true, stage: "app" as const, activeModule: "super_admin_console", authMode: "super_admin", isAuthenticated: true, env: PROD_ENV } },
      { label: "Sandbox staging", context: { isBrowser: true, stage: "landing" as const, activeModule: "home", isAuthenticated: false, env: { NODE_ENV: "development", PDI_ENV: "sandbox", VITE_PDI_ENV: "sandbox" } } },
      { label: "Engineering ISO", context: { isBrowser: true, stage: "app" as const, activeModule: "isometric", isAuthenticated: true, env: PROD_ENV } },
      { label: "Engineering P&ID / Vision", context: { isBrowser: true, stage: "app" as const, activeModule: "vision", isAuthenticated: true, env: PROD_ENV } },
      { label: "Auth stage", context: { isBrowser: true, stage: "auth" as const, activeModule: "home", isAuthenticated: false, env: PROD_ENV } },
      { label: "Authenticated on landing", context: { isBrowser: true, stage: "landing" as const, activeModule: "home", isAuthenticated: true, authMode: "client", env: PROD_ENV } },
      { label: "Reset password URL", context: { isBrowser: true, stage: "landing" as const, activeModule: "home", isAuthenticated: false, pathname: "/auth/reset-password", env: PROD_ENV } },
      { label: "Billing / License URL", context: { isBrowser: true, stage: "landing" as const, activeModule: "home", isAuthenticated: false, pathname: "/billing/checkout", env: PROD_ENV } },
    ];

    for (const scenario of blockedScenarios) {
      const decision = evaluateClarityGovernancePolicy({
        projectId: TEST_PROJECT_ID,
        consent: grantedConsent,
        context: scenario.context,
      });
      expect(decision.allowed, scenario.label).toBe(false);
    }
  });

  it("FIX01-10. valide les origines CSP Clarity explicites, l'absence absolue de wildcards et la préservation intégrale SEC-01", async () => {
    const prodEnv = {
      NODE_ENV: "production",
      PDI_ENV: "production",
      VITE_PDI_ENV: "production",
      APP_URL: "https://orthogonal-pdi-studio.vercel.app",
      ALLOWED_ORIGINS: "https://orthogonal-pdi-studio.vercel.app",
      CSP_FRAME_ANCESTORS: "'self' https://orthogonal-pdi-studio.vercel.app",
    };

    const csp = buildContentSecurityPolicy(prodEnv);

    // Origines Clarity strictement explicites dans script-src
    expect(csp.scriptSrc).toBe(
      "script-src 'self' 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval' https://apis.google.com https://www.clarity.ms https://scripts.clarity.ms"
    );

    // Zéro wildcard dans script-src et dans l'intégralité de l'en-tête CSP
    expect(csp.scriptSrc).not.toContain("*");
    expect(csp.headerValue).not.toContain("*");
    expect(csp.headerValue).not.toContain("*.clarity.ms");

    // Aucun ajout supplémentaire de unsafe-inline ou unsafe-eval
    expect(csp.scriptSrc.match(/'unsafe-inline'/g)?.length).toBe(1);
    expect(csp.scriptSrc.match(/'unsafe-eval'/g)?.length).toBe(1);

    // Préservation stricte de toutes les autres directives SEC-01
    expect(csp.headerValue).toContain("default-src 'self'");
    expect(csp.headerValue).toContain("base-uri 'self'");
    expect(csp.headerValue).toContain("form-action 'self'");
    expect(csp.headerValue).toContain("style-src 'self' 'unsafe-inline' https://fonts.googleapis.com");
    expect(csp.headerValue).toContain("font-src 'self' https://fonts.gstatic.com data:");
    expect(csp.headerValue).toContain("img-src 'self' data: https: blob:");
    expect(csp.headerValue).toContain("connect-src 'self' https: wss:");
    expect(csp.headerValue).toContain("object-src 'none'");
    expect(csp.frameAncestors.isValid).toBe(true);
    expect(csp.headerValue).toContain(csp.frameAncestors.directive);
    expect(csp.frameAncestors.directive).toContain("https://orthogonal-pdi-studio.vercel.app");
    expect(csp.frameAncestors.directive).not.toContain("*");

    // Vérifie que le service Super Admin Clarity détecte automatiquement cspScriptSrcReady = true
    const env = createClarityAuditTestEnv();
    const claritySvc = createSupabaseSuperAdminClarityService({
      adminClient: env.adminClient,
      env: {
        ...prodEnv,
        VITE_CLARITY_PROJECT_ID: TEST_PROJECT_ID,
      },
    });
    const status = await claritySvc.getStatus();
    expect(status.config.cspScriptSrcReady).toBe(true);
    expect(status.config.integrationActive).toBe(true);
  });
});


