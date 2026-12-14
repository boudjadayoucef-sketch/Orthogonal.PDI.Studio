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
import HomePdi from "../../pdi/home/HomePdi";
import { setStagingSandboxTestOverride } from "../../lib/stagingSandbox";
import { buildContentSecurityPolicy } from "../sec01SecurityService";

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
  it("11. conserve strictement la politique CSP SEC-01 sans élargissement ni domaine Clarity ajouté par défaut", () => {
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
    expect(prodCsp.scriptSrc).not.toContain("clarity.ms");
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

  it("D2. protège les zones personnelles sur HomePdi (data-clarity-mask, aucune fuite d'email) et vérifie la propreté des nouveaux modules", () => {
    const loggedInEmail = "sensitive.engineer@orthogonal-pdi.dz";
    const homeHtml = renderToStaticMarkup(
      React.createElement(HomePdi, {
        isLoggedIn: true,
        userEmail: loggedInEmail,
      })
    );
    expect(homeHtml).toContain('data-clarity-mask="true"');
    expect(homeHtml).not.toContain(loggedInEmail);

    const consentStorageSrc = fs.readFileSync(
      path.join(ROOT, "src/lib/clarityConsentStorage.ts"),
      "utf8"
    );
    const lifecycleSrc = fs.readFileSync(
      path.join(ROOT, "src/lib/clarityLifecycle.ts"),
      "utf8"
    );
    const bannerSrc = fs.readFileSync(
      path.join(ROOT, "src/components/ClarityConsentBanner.tsx"),
      "utf8"
    );
    const unifiedAppSrc = fs.readFileSync(
      path.join(ROOT, "src/pdi/app/PdiUnifiedApp.tsx"),
      "utf8"
    );

    for (const src of [consentStorageSrc, lifecycleSrc, bannerSrc]) {
      expect(src).not.toContain("CLARITY_API_TOKEN");
      expect(src).not.toContain("SUPABASE_SECRET_KEY");
      expect(src).not.toContain("service_role");
      expect(src).not.toContain("../server/");
      expect(src).not.toMatch(/\bconsole\.(?:log|info|warn|error)\s*\(/);
    }

    expect(unifiedAppSrc).toContain(
      "userEmail={isLandingAuthenticated ? pdiUserProfile.email : undefined}"
    );
    expect(unifiedAppSrc).toContain("syncClarityLifecycle");
    expect(unifiedAppSrc).toContain("neutralizeClarityOnLogoutOrExit");
  });
});
