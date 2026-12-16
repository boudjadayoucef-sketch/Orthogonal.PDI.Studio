import fs from "node:fs";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { App } from "../App";
import {
  ANALYTICS_SDK_EMBEDDED_IN_LP04,
  ANNOUNCEMENTS_PROXY_AVAILABLE_IN_BACKEND,
  CLARITY_CONSENT_MECHANISM_VERSION,
  CLARITY_CONSENT_POLICY_VERSION,
  CLARITY_CONSENT_STORAGE_KEY,
  PUBLIC_ANNOUNCEMENTS_PROXY_PATH,
  buildConsentStateFromStorage,
  buildSaasDestinationUrl,
  evaluateMarketingAnalyticsPolicy,
  fetchPublicAnnouncements,
  isAllowedPostAuthReturnUrl,
  parseStoredConsentRecord,
  resolveAnnouncementsEndpointUrl,
  resolveMarketingNavigationContract,
  sanitizePublishedAnnouncement,
  validatePublicOriginUrl,
} from "../contracts";

const MODULE_ROOT = path.resolve(__dirname, "../..");
const SRC_ROOT = path.join(MODULE_ROOT, "src");

function listSourceFiles(dirPath: string): string[] {
  if (!fs.existsSync(dirPath)) return [];
  const entries = fs.readdirSync(dirPath, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      files.push(...listSourceFiles(full));
    } else if (/\.(ts|tsx|css)$/.test(entry.name)) {
      files.push(full);
    }
  }
  return files;
}

describe("LP-04 — Contrats d'intégration, isolation et préparation du staging", () => {
  it("1. isole totalement apps/marketing-site du cœur SaaS, de Supabase, de Sanity direct, de Clarity et de tout secret", () => {
    const pkg = JSON.parse(
      fs.readFileSync(path.join(MODULE_ROOT, "package.json"), "utf8")
    ) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };

    const allDeps = {
      ...(pkg.dependencies ?? {}),
      ...(pkg.devDependencies ?? {}),
    };
    expect(allDeps["@supabase/supabase-js"]).toBeUndefined();
    expect(allDeps["@sanity/client"]).toBeUndefined();
    expect(allDeps["@microsoft/clarity"]).toBeUndefined();
    expect(allDeps.firebase).toBeUndefined();

    const nonSpecFiles = listSourceFiles(SRC_ROOT).filter(
      (file) => !file.endsWith(".spec.ts")
    );
    const forbiddenPatterns = [
      /src\/pdi\//,
      /src\/server\//,
      /src\/security\//,
      /src\/lib\//,
      /@supabase\/supabase-js/,
      /@sanity\/client/,
      /@microsoft\/clarity/,
      /api\.sanity\.io/i,
      /apicdn\.sanity\.io/i,
      /SANITY_API_TOKEN/,
      /SANITY_WRITE_TOKEN/,
      /SANITY_WEBHOOK_SECRET/,
      /SUPABASE_SERVICE_ROLE_KEY/,
      /SUPABASE_SECRET_KEY/,
      /sb_secret_/,
      /HomePdi/,
      /PdiUnifiedApp/,
      /PdiAuthPage/,
    ];

    for (const file of nonSpecFiles) {
      const content = fs.readFileSync(file, "utf8");
      for (const pattern of forbiddenPatterns) {
        expect(content).not.toMatch(pattern);
      }
    }

    const envExample = fs.readFileSync(
      path.join(MODULE_ROOT, ".env.example"),
      "utf8"
    );
    expect(envExample).toContain("VITE_MARKETING_PUBLIC_URL=");
    expect(envExample).toContain(
      "VITE_SAAS_APP_URL=https://orthogonal-pdi-studio.vercel.app"
    );
    expect(envExample).toContain("VITE_SAAS_HANDOFF_ENABLED=true");
    expect(envExample).toContain("VITE_PUBLIC_API_BASE_URL=");
    expect(envExample).toContain("VITE_PUBLIC_ANNOUNCEMENTS_ENABLED=false");
    expect(envExample).toContain("VITE_CLARITY_CONSENT_ENABLED=false");
    expect(envExample).toContain("VITE_CLARITY_PROJECT_ID=");
    expect(envExample).not.toMatch(/TOKEN|SECRET|SERVICE_ROLE|PASSWORD/i);
  });

  it("2. gère de manière sûre les placeholders, URLs invalides et le handoff SaaS vérifié LP-07", () => {
    // Par défaut sans override, la destination vérifiée LP-07 pointe vers /#auth
    const verifiedDefault = resolveMarketingNavigationContract();
    expect(verifiedDefault.integrationPhase).toBe("LP-07_SAAS_HANDOFF");
    expect(verifiedDefault.liveHandoffEnabled).toBe(true);
    expect(verifiedDefault.destinations.saasSignIn.status).toBe("ready");
    expect(verifiedDefault.destinations.saasSignIn.href).toBe(
      "https://orthogonal-pdi-studio.vercel.app/#auth"
    );

    // Un environnement explicitement désactivé ou placeholder reste fail-closed (href: null)
    const disabledContract = resolveMarketingNavigationContract({
      VITE_SAAS_APP_URL: "https://app-staging.orthogonalpdi.invalid",
      VITE_SAAS_HANDOFF_ENABLED: "false",
    });
    expect(disabledContract.integrationPhase).toBe("LP-07_SAAS_HANDOFF");
    expect(disabledContract.liveHandoffEnabled).toBe(false);
    expect(disabledContract.saasAppOrigin.isPlaceholder).toBe(true);
    expect(disabledContract.destinations.saasSignIn.status).toBe("placeholder_unwired");
    expect(disabledContract.destinations.saasSignIn.href).toBeNull();
    expect(disabledContract.destinations.saasSignUp.href).toBeNull();
    expect(disabledContract.destinations.saasResetPassword.href).toBeNull();

    // Validation stricte des origines (rejet HTTP non local, javascript:, credentials, malformed)
    expect(validatePublicOriginUrl("javascript:alert(1)").isConfigured).toBe(false);
    expect(validatePublicOriginUrl("http://app.custom-domain.com").isConfigured).toBe(false);
    expect(validatePublicOriginUrl("https://user:pass@app.custom-domain.com").isConfigured).toBe(false);
    expect(validatePublicOriginUrl("https://app.orthogonalpdi.com").isPlaceholder).toBe(true);
    expect(validatePublicOriginUrl("http://localhost:3000", { allowLocalhostHttp: true }).isConfigured).toBe(true);
    expect(validatePublicOriginUrl("http://localhost:3000", { allowLocalhostHttp: false }).isConfigured).toBe(false);

    // Résolution prête quand handoff activé avec domaine validé non placeholder (sans returnTo ni ?plan=)
    const readyContract = resolveMarketingNavigationContract({
      VITE_MARKETING_PUBLIC_URL: "https://staging-vitrine.client-domain.com",
      VITE_SAAS_APP_URL: "https://staging-app.client-domain.com",
      VITE_SAAS_HANDOFF_ENABLED: "true",
    });
    expect(readyContract.liveHandoffEnabled).toBe(true);
    expect(readyContract.destinations.saasSignIn.status).toBe("ready");
    expect(readyContract.destinations.saasSignIn.href).toBe(
      "https://staging-app.client-domain.com/#auth"
    );
    expect(readyContract.destinations.saasResetPassword.href).toBe(
      "https://staging-app.client-domain.com/auth/reset-password"
    );

    expect(
      buildSaasDestinationUrl("https://staging-app.client-domain.com", "landing")
    ).toBe("https://staging-app.client-domain.com/#landing");

    // Protection anti open-redirect sur les retours vers la vitrine
    expect(
      isAllowedPostAuthReturnUrl("https://staging-vitrine.client-domain.com/pricing", [
        "https://staging-vitrine.client-domain.com",
      ])
    ).toBe(true);
    expect(
      isAllowedPostAuthReturnUrl("https://evil.attacker.com", [
        "https://staging-vitrine.client-domain.com",
      ])
    ).toBe(false);

    // Vérifie que la modale d'avis dans App expose l'état non raccordé proprement quand désactivé
    const modalHtml = renderToStaticMarkup(
      React.createElement(App, {
        initialNoticeTopic: "saas-unconfigured",
        navigationEnv: { VITE_SAAS_HANDOFF_ENABLED: "false" },
      })
    );
    expect(modalHtml).toContain('data-integration-phase="LP-07_SAAS_HANDOFF"');
    expect(modalHtml).toContain('data-integration-status="placeholder_unwired"');
    expect(modalHtml).not.toMatch(/href="#"/);
  });

  it("3. gère proprement l'absence de /api/public/announcements en fail-closed sans fausse annonce", async () => {
    expect(ANNOUNCEMENTS_PROXY_AVAILABLE_IN_BACKEND).toBe(false);
    expect(PUBLIC_ANNOUNCEMENTS_PROXY_PATH).toBe("/api/public/announcements");

    const fetchSpy = vi.fn();
    const defaultResult = await fetchPublicAnnouncements({
      fetchImpl: fetchSpy as unknown as typeof fetch,
    });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(defaultResult.status).toBe("unavailable");
    expect(defaultResult.shouldRenderSection).toBe(false);
    expect(defaultResult.announcements).toEqual([]);
    expect(defaultResult.errorCode).toBe("announcements/proxy-not-available");

    // URL API invalide -> unconfigured sans appel réseau
    const badBase = await fetchPublicAnnouncements({
      endpointEnabled: true,
      apiBaseUrl: "http://insecure.invalid",
      fetchImpl: fetchSpy as unknown as typeof fetch,
    });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(badBase.status).toBe("unconfigured");
    expect(badBase.shouldRenderSection).toBe(false);

    expect(resolveAnnouncementsEndpointUrl("")).toEqual({
      isValid: true,
      url: "/api/public/announcements",
      reason: null,
    });

    // Réponse 404 -> unavailable
    const res404 = await fetchPublicAnnouncements({
      endpointEnabled: true,
      fetchImpl: async () => new Response(null, { status: 404 }),
    });
    expect(res404.status).toBe("unavailable");
    expect(res404.shouldRenderSection).toBe(false);

    // Réponse disponible -> filtre strictement drafts.* et scripts HTML
    const resAvailable = await fetchPublicAnnouncements({
      endpointEnabled: true,
      apiBaseUrl: "https://staging-app.client-domain.com",
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            ok: true,
            status: "available",
            isConfigured: true,
            announcements: [
              {
                id: "drafts.secret-1",
                title: "Draft internal",
                slug: "draft-internal",
                tag: "info",
                status: "draft",
                content: "Do not expose draft contents.",
                author: null,
                publishedAt: null,
              },
              {
                id: "ann-xss",
                title: "Bad <script>alert(1)</script>",
                slug: "bad-xss",
                tag: "info",
                status: "published",
                content: "<script>alert(1)</script> malicious body",
                author: null,
                publishedAt: null,
              },
              {
                id: "ann-pub-01",
                title: "ASME B31.12 Engine Maintenance Notice",
                slug: "asme-b31-12-notice",
                tag: "feature",
                status: "published",
                content: "Public staging release readiness scheduled for verification.",
                author: "Orthogonal Engineering",
                publishedAt: "2026-12-14T10:00:00.000Z",
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        ),
    });
    expect(resAvailable.status).toBe("available");
    expect(resAvailable.shouldRenderSection).toBe(true);
    expect(resAvailable.announcements).toHaveLength(1);
    expect(resAvailable.announcements[0].id).toBe("ann-pub-01");

    expect(sanitizePublishedAnnouncement({ id: "drafts.x", status: "published" })).toBeNull();
  });

  it("4. garantit un contrat Clarity fail-closed, sans SDK embarqué, sans PII et bloqué hors vitrine publique", () => {
    expect(ANALYTICS_SDK_EMBEDDED_IN_LP04).toBe(false);
    expect(CLARITY_CONSENT_STORAGE_KEY).toBe("pdi.privacy.clarity_consent.v1");

    // Bloque même si tout est granted tant que SDK absent en LP-04
    const grantedConsent = {
      status: "granted" as const,
      mechanismAvailable: true,
      explicitOptIn: true,
      record: {
        policyVersion: CLARITY_CONSENT_POLICY_VERSION,
        mechanismVersion: CLARITY_CONSENT_MECHANISM_VERSION,
        decision: "granted" as const,
        timestamp: "2026-12-14T12:00:00.000Z",
      },
    };
    expect(
      evaluateMarketingAnalyticsPolicy({
        consentFeatureEnabled: true,
        projectId: "abc12345",
        consent: grantedConsent,
      })
    ).toEqual({
      allowed: false,
      blockReason: "sdk_not_embedded_in_lp04",
    });

    // Avec simulation future sdkEmbedded=true : refuse authentifié, sandbox, routes sensibles, révocation, défaut
    expect(
      evaluateMarketingAnalyticsPolicy({
        sdkEmbedded: true,
        consentFeatureEnabled: false,
        projectId: "abc12345",
        consent: grantedConsent,
      }).blockReason
    ).toBe("feature_flag_disabled");

    expect(
      evaluateMarketingAnalyticsPolicy({
        sdkEmbedded: true,
        consentFeatureEnabled: true,
        isAuthenticated: true,
        projectId: "abc12345",
        consent: grantedConsent,
      }).blockReason
    ).toBe("authenticated_session_forbidden");

    expect(
      evaluateMarketingAnalyticsPolicy({
        sdkEmbedded: true,
        consentFeatureEnabled: true,
        isSandbox: true,
        projectId: "abc12345",
        consent: grantedConsent,
      }).blockReason
    ).toBe("sandbox_mode");

    for (const sensitiveHash of ["#auth", "#admin", "#payment", "#isometric"]) {
      expect(
        evaluateMarketingAnalyticsPolicy({
          sdkEmbedded: true,
          consentFeatureEnabled: true,
          hash: sensitiveHash,
          projectId: "abc12345",
          consent: grantedConsent,
        }).blockReason
      ).toBe("sensitive_route_forbidden");
    }

    // Rejet strict d'enregistrement contenant des données personnelles (PII)
    const piiInjected = JSON.stringify({
      ...grantedConsent.record,
      email: "engineer@company.com",
    });
    expect(parseStoredConsentRecord(piiInjected)).toBeNull();

    // Stockage vide / révoqué -> fail-closed
    const emptyState = buildConsentStateFromStorage({ getItem: () => null });
    expect(emptyState.status).toBe("unavailable");
    expect(emptyState.explicitOptIn).toBe(false);

    const revokedState = buildConsentStateFromStorage({
      getItem: () =>
        JSON.stringify({
          policyVersion: CLARITY_CONSENT_POLICY_VERSION,
          mechanismVersion: CLARITY_CONSENT_MECHANISM_VERSION,
          decision: "revoked",
          timestamp: "2026-12-14T12:05:00.000Z",
        }),
    });
    expect(revokedState.status).toBe("revoked");
    expect(
      evaluateMarketingAnalyticsPolicy({
        sdkEmbedded: true,
        consentFeatureEnabled: true,
        projectId: "abc12345",
        consent: revokedState,
      }).blockReason
    ).toBe("consent_revoked");
  });

  it("5. préserve l'isolation CSS, la cohérence EN/FR et la documentation contractuelle LP-04", () => {
    const enHtml = renderToStaticMarkup(React.createElement(App, { initialLanguage: "en" }));
    const frHtml = renderToStaticMarkup(React.createElement(App, { initialLanguage: "fr" }));
    expect(enHtml).toContain('data-lang="en"');
    expect(frHtml).toContain('data-lang="fr"');
    expect(enHtml).toContain('class="oe-marketing-root"');
    expect(frHtml).toContain('class="oe-marketing-root"');

    const contractDoc = fs.readFileSync(
      path.join(MODULE_ROOT, "docs/INTEGRATION_CONTRACT.md"),
      "utf8"
    );
    expect(contractDoc).toContain("LP-04");
    expect(contractDoc).toContain("GET /api/public/announcements");
    expect(contractDoc).toContain("ALLOWED_ORIGINS");
    expect(contractDoc).toContain("pdi.privacy.clarity_consent.v1");
  });
});
