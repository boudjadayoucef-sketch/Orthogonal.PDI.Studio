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
