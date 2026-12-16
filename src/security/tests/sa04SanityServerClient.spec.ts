/**
 * ============================================================================
 * ORTHOGONAL PD&I STUDIO — SA-04 LOT 04-B2-1 (R1)
 * Suite de tests unitaires et sécurité pour la configuration serveur Sanity,
 * la passerelle paresseuse `@sanity/client` et l'assainissement des secrets.
 *
 * Garanties :
 * - 100 % déterministe, zéro appel réseau réel vers Sanity ou Supabase.
 * - Aucune donnée secrète réelle dans le fichier de test.
 * ============================================================================
 */

import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  classifySanityServerError,
  createSanityGateway,
  createSanitySafeLogMetadata,
  inspectSanityServerConfig,
  redactSanitySecrets,
  SANITY_MAX_ERROR_MESSAGE_LENGTH,
  SanityServerError,
  validateSanityServerConfig,
  type SanitySdkClientFactory,
  type SanitySdkClientLike,
} from "../../server/sanityClient";

const ROOT = process.cwd();

function buildSyntheticSanityToken(suffix = "9f8e7d6c5b4a3210fedcba9876"): string {
  return ["sk", "Sanity", "Token", suffix].join("");
}

function buildSyntheticWebhookSecret(suffix = "whsec_test_9988776655"): string {
  return ["sanity", "webhook", suffix].join("_");
}

function buildBaseEnv(
  overrides: Record<string, string | undefined> = {}
): Record<string, string | undefined> {
  return {
    NODE_ENV: "production",
    SANITY_PROJECT_ID: "orthog01",
    SANITY_DATASET: "production",
    SANITY_API_VERSION: "2026-12-01",
    SANITY_API_TOKEN: buildSyntheticSanityToken(),
    ...overrides,
  };
}

function createMockSdkClient(
  overrides: Partial<SanitySdkClientLike> = {}
): SanitySdkClientLike {
  const txBuilder = {
    createOrReplace: vi.fn(() => txBuilder),
    createIfNotExists: vi.fn(() => txBuilder),
    delete: vi.fn(() => txBuilder),
    patch: vi.fn(() => txBuilder),
    commit: vi.fn(async () => ({
      transactionId: "tx-mock-001",
      results: [{ id: "ann-01" }],
    })),
  };

  const patchBuilder = {
    ifRevisionId: vi.fn(() => patchBuilder),
    set: vi.fn(() => patchBuilder),
    setIfMissing: vi.fn(() => patchBuilder),
    unset: vi.fn(() => patchBuilder),
    commit: vi.fn(async () => ({ _id: "drafts.ann-01", _rev: "rev-2" })),
  };

  return {
    fetch: vi.fn(async () => [] as unknown) as SanitySdkClientLike["fetch"],
    getDocument: vi.fn(async () => undefined) as SanitySdkClientLike["getDocument"],
    create: vi.fn(async (doc) => ({ _id: "drafts.created", ...doc })) as SanitySdkClientLike["create"],
    patch: vi.fn(() => patchBuilder),
    transaction: vi.fn(() => txBuilder),
    delete: vi.fn(async () => ({ transactionId: "tx-del-001", results: [{ id: "ann-01" }] })),
    ...overrides,
  };
}

describe("SA-04 Lot 04-B2-1 — Sanity Server Config, Lazy Gateway & Secret Sanitizer", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  // =========================================================================
  // 1, 2 & 3. CONFIGURATION ABSENTE, INVALIDE, TOKEN ABSENT
  // =========================================================================
  describe("Validation stricte de la configuration serveur", () => {
    it("1. distingue explicitement 'unconfigured' lorsque aucune variable Sanity n'est définie", () => {
      const inspection = inspectSanityServerConfig({});
      expect(inspection.status).toBe("unconfigured");
      expect(inspection.reasonCode).toBe("UNCONFIGURED");
      expect(inspection.isConfigured).toBe(false);
      expect(inspection.canReadPublic).toBe(false);
      expect(inspection.canWriteAdmin).toBe(false);
      expect(inspection.hasToken).toBe(false);
      expect(inspection.hasWebhookSecret).toBe(false);

      expect(() => validateSanityServerConfig({})).toThrowError(SanityServerError);
      try {
        validateSanityServerConfig({});
      } catch (err) {
        expect(err).toBeInstanceOf(SanityServerError);
        const sErr = err as SanityServerError;
        expect(sErr.code).toBe("sanity/unconfigured");
        expect(sErr.httpStatus).toBe(503);
      }
    });

    it("2. rejette toute configuration partielle ou invalide en 'misconfigured' sans fallback silencieux", () => {
      const invalidCases: Array<{
        name: string;
        env: Record<string, string | undefined>;
        expectedReason: string;
      }> = [
        {
          name: "projectId manquant",
          env: buildBaseEnv({ SANITY_PROJECT_ID: "" }),
          expectedReason: "MISSING_PROJECT_ID",
        },
        {
          name: "projectId invalide (majuscules/caractères interdits)",
          env: buildBaseEnv({ SANITY_PROJECT_ID: "INVALID PROJECT!" }),
          expectedReason: "INVALID_PROJECT_ID",
        },
        {
          name: "dataset manquant",
          env: buildBaseEnv({ SANITY_DATASET: undefined }),
          expectedReason: "MISSING_DATASET",
        },
        {
          name: "dataset invalide",
          env: buildBaseEnv({ SANITY_DATASET: "Prod/Bad" }),
          expectedReason: "INVALID_DATASET",
        },
        {
          name: "apiVersion manquante (zéro défaut silencieux)",
          env: buildBaseEnv({ SANITY_API_VERSION: "" }),
          expectedReason: "MISSING_API_VERSION",
        },
        {
          name: "apiVersion non ISO YYYY-MM-DD",
          env: buildBaseEnv({ SANITY_API_VERSION: "v2025-02-19" }),
          expectedReason: "INVALID_API_VERSION",
        },
        {
          name: "apiVersion calendrier invalide (30 février)",
          env: buildBaseEnv({ SANITY_API_VERSION: "2026-02-30" }),
          expectedReason: "INVALID_API_VERSION",
        },
        {
          name: "apiToken invalide (trop court)",
          env: buildBaseEnv({ SANITY_API_TOKEN: "short" }),
          expectedReason: "INVALID_API_TOKEN",
        },
        {
          name: "apiToken invalide (espaces/contrôle)",
          env: buildBaseEnv({ SANITY_API_TOKEN: "token with spaces 1234567890" }),
          expectedReason: "INVALID_API_TOKEN",
        },
        {
          name: "webhookSecret invalide si fourni",
          env: buildBaseEnv({ SANITY_WEBHOOK_SECRET: "abc" }),
          expectedReason: "INVALID_WEBHOOK_SECRET",
        },
      ];

      for (const tc of invalidCases) {
        const res = inspectSanityServerConfig(tc.env);
        expect(res.status, tc.name).toBe("misconfigured");
        expect(res.reasonCode, tc.name).toBe(tc.expectedReason);
        expect(res.isConfigured, tc.name).toBe(false);

        expect(() => validateSanityServerConfig(tc.env), tc.name).toThrowError(
          SanityServerError
        );
        try {
          validateSanityServerConfig(tc.env);
        } catch (err) {
          expect((err as SanityServerError).code).toBe("sanity/misconfigured");
        }
      }
    });

    it("3. distingue 'token_missing' (lecture publique possible, écriture/admin bloquée) et n'exige pas SANITY_WEBHOOK_SECRET", () => {
      const envWithoutToken = buildBaseEnv({
        SANITY_API_TOKEN: undefined,
        SANITY_WEBHOOK_SECRET: undefined,
      });

      const inspection = inspectSanityServerConfig(envWithoutToken);
      expect(inspection.status).toBe("token_missing");
      expect(inspection.reasonCode).toBe("TOKEN_MISSING");
      expect(inspection.isConfigured).toBe(true);
      expect(inspection.canReadPublic).toBe(true);
      expect(inspection.canWriteAdmin).toBe(false);
      expect(inspection.hasToken).toBe(false);
      expect(inspection.hasWebhookSecret).toBe(false);

      // Lecture publique OK côté config
      const publicConfig = validateSanityServerConfig(envWithoutToken, {
        requireToken: false,
      });
      expect(publicConfig.apiToken).toBeNull();

      // Opération protégée rejetée avec sanity/token-missing
      try {
        validateSanityServerConfig(envWithoutToken, { requireToken: true });
        expect.unreachable("Should throw sanity/token-missing");
      } catch (err) {
        expect(err).toBeInstanceOf(SanityServerError);
        expect((err as SanityServerError).code).toBe("sanity/token-missing");
        expect((err as SanityServerError).httpStatus).toBe(503);
      }

      // Configuration complète valide sans SANITY_WEBHOOK_SECRET
      const fullNoWebhook = inspectSanityServerConfig(
        buildBaseEnv({ SANITY_WEBHOOK_SECRET: undefined })
      );
      expect(fullNoWebhook.status).toBe("configured");
      expect(fullNoWebhook.hasWebhookSecret).toBe(false);
      expect(fullNoWebhook.canWriteAdmin).toBe(true);
    });
  });

  // =========================================================================
  // 4 & 5. REJET VITE_SANITY_* ET CONTEXTE NAVIGATEUR
  // =========================================================================
  describe("Protection stricte du contexte serveur", () => {
    it("4. rejette toute variable sensible VITE_SANITY_* sans jamais exposer sa valeur", () => {
      const forbiddenKeys = [
        "VITE_SANITY_API_TOKEN",
        "VITE_SANITY_WRITE_TOKEN",
        "VITE_SANITY_AUTH_TOKEN",
        "VITE_SANITY_WEBHOOK_SECRET",
        "VITE_SANITY_ADMIN_KEY",
      ];

      for (const key of forbiddenKeys) {
        const secretValue = buildSyntheticSanityToken(`_leak_${key}`);
        const env = buildBaseEnv({ [key]: secretValue });
        const inspection = inspectSanityServerConfig(env);
        expect(inspection.status).toBe("misconfigured");
        expect(inspection.reasonCode).toBe("FORBIDDEN_VITE_SECRET");
        expect(inspection.message).not.toContain(secretValue);

        try {
          validateSanityServerConfig(env);
          expect.unreachable("Should reject VITE_SANITY_* secret");
        } catch (err) {
          const sErr = err as SanityServerError;
          expect(sErr.code).toBe("sanity/misconfigured");
          expect(sErr.message).not.toContain(secretValue);
          expect(sErr.safeMessage).not.toContain(secretValue);
        }
      }

      // Même sous un nom VITE_* générique contenant une forme de token Sanity
      const sneakySecret = buildSyntheticSanityToken("SneakyViteLeak998877");
      const sneakyEnv = buildBaseEnv({ VITE_PUBLIC_SOMETHING: sneakySecret });
      const sneakyInspection = inspectSanityServerConfig(sneakyEnv);
      expect(sneakyInspection.status).toBe("misconfigured");
      expect(sneakyInspection.reasonCode).toBe("FORBIDDEN_VITE_SECRET");
      expect(sneakyInspection.message).not.toContain(sneakySecret);
    });

    it("5. refuse immédiatement toute exécution si un contexte navigateur est détecté", () => {
      const env = buildBaseEnv();

      expect(() =>
        inspectSanityServerConfig(env, { isBrowserRuntime: true })
      ).toThrowError(SanityServerError);

      try {
        validateSanityServerConfig(env, { isBrowserRuntime: true });
        expect.unreachable("Should reject browser runtime override");
      } catch (err) {
        const sErr = err as SanityServerError;
        expect(sErr.code).toBe("sanity/browser-context-forbidden");
        expect(sErr.httpStatus).toBe(403);
      }

      // Simulation globale de window / document
      vi.stubGlobal("window", {});
      expect(() => inspectSanityServerConfig(env)).toThrowError(
        SanityServerError
      );
      vi.unstubAllGlobals();

      vi.stubGlobal("document", {});
      expect(() =>
        createSanityGateway({ env }).getConfigStatus()
      ).toThrowError(SanityServerError);
    });
  });

  // =========================================================================
  // 6, 7 & 8. INITIALISATION PARESSEUSE, ZÉRO RÉSEAU IMPORT, INJECTION
  // =========================================================================
  describe("Initialisation paresseuse, zéro appel à l'import et passerelle injectable", () => {
    it("6 & 7. n'effectue aucun appel réseau à l'import ni à createSanityGateway() et initialise @sanity/client paresseusement avec useCdn: false pour l'admin", async () => {
      const fetchSpy = vi.fn(async () => {
        throw new Error("Network access should never happen during import or gateway creation");
      });
      vi.stubGlobal("fetch", fetchSpy);

      // Ré-import dynamique pour vérifier l'absence totale d'effet réseau à l'import
      const mod = await import("../../server/sanityClient");
      expect(fetchSpy).not.toHaveBeenCalled();

      const mockClient = createMockSdkClient({
        fetch: vi.fn(async () => [{ _id: "ann-1" }]) as SanitySdkClientLike["fetch"],
      });
      const capturedConfigs: Array<Record<string, unknown>> = [];
      const clientFactory: SanitySdkClientFactory = vi.fn((cfg) => {
        capturedConfigs.push(cfg as unknown as Record<string, unknown>);
        return mockClient;
      });

      const gw = mod.createSanityGateway({
        env: buildBaseEnv(),
        clientFactory,
      });

      // Zéro appel clientFactory lors de createSanityGateway() ou getConfigStatus()
      expect(clientFactory).not.toHaveBeenCalled();
      const status = gw.getConfigStatus();
      expect(status.status).toBe("configured");
      expect(clientFactory).not.toHaveBeenCalled();
      expect(fetchSpy).not.toHaveBeenCalled();

      // Premier appel admin -> initialisation paresseuse avec useCdn: false
      const adminRows = await gw.queryAdmin<Array<{ _id: string }>>(
        "*[_type == $t]",
        { t: "announcement" }
      );
      expect(adminRows).toEqual([{ _id: "ann-1" }]);
      expect(clientFactory).toHaveBeenCalledTimes(1);
      expect(capturedConfigs[0]).toMatchObject({
        projectId: "orthog01",
        dataset: "production",
        apiVersion: "2026-12-01",
        useCdn: false,
        perspective: "raw",
      });

      // Deuxième appel admin -> réutilise le client mis en cache
      await gw.queryAdmin("*[_type == $t]", { t: "announcement" });
      expect(clientFactory).toHaveBeenCalledTimes(1);
    });

    it("8. supporte l'injection d'une passerelle factice pour lecture publique, admin, création, patch, publication, dépublication et suppression", async () => {
      const publicClient = createMockSdkClient({
        fetch: vi.fn(async () => [{ _id: "pub-1" }]) as SanitySdkClientLike["fetch"],
      });
      const adminClient = createMockSdkClient({
        fetch: vi.fn(async () => [{ _id: "drafts.pub-1" }]) as SanitySdkClientLike["fetch"],
        getDocument: vi.fn(async () => ({ _id: "drafts.pub-1", _rev: "r1" })) as SanitySdkClientLike["getDocument"],
      });

      const gwPublicOnly = createSanityGateway({
        env: buildBaseEnv({ SANITY_API_TOKEN: undefined }),
        publicClient,
        adminClient,
      });

      const pubItems = await gwPublicOnly.queryPublic<Array<{ _id: string }>>(
        "*[0...5]"
      );
      expect(pubItems).toEqual([{ _id: "pub-1" }]);
      await expect(gwPublicOnly.queryAdmin("*")).rejects.toMatchObject({
        code: "sanity/token-missing",
        httpStatus: 503,
      });
      await expect(
        gwPublicOnly.createDocument({ _type: "genericDoc", title: "Test" })
      ).rejects.toMatchObject({
        code: "sanity/token-missing",
        httpStatus: 503,
      });

      const gwFull = createSanityGateway({
        env: buildBaseEnv(),
        publicClient,
        adminClient,
      });

      const doc = await gwFull.getDocumentById("drafts.pub-1");
      expect(doc).toEqual({ _id: "drafts.pub-1", _rev: "r1" });

      const created = await gwFull.createDocument({
        _id: "drafts.new-1",
        _type: "genericDoc",
      });
      expect(created).toMatchObject({ _id: "drafts.new-1" });

      const patched = await gwFull.patchDocument(
        "drafts.pub-1",
        { set: { marker: "updated" }, unset: ["obsolete"] },
        { ifRevisionId: "r1" }
      );
      expect(patched).toMatchObject({ _id: "drafts.ann-01" });

      const published = await gwFull.publishDocument({
        draftId: "drafts.pub-1",
        publishedId: "pub-1",
        document: { _type: "genericDoc", marker: "published" },
        ifDraftRevisionId: "r1",
      });
      expect(published.transactionId).toBe("tx-mock-001");

      const unpublished = await gwFull.unpublishDocument({
        draftId: "drafts.pub-1",
        publishedId: "pub-1",
        document: { _type: "genericDoc", marker: "draft" },
        ifPublishedRevisionId: "r2",
      });
      expect(unpublished.transactionId).toBe("tx-mock-001");

      const deleted = await gwFull.deleteDocuments({
        documentIds: ["pub-1", "drafts.pub-1"],
      });
      expect(deleted.transactionId).toBe("tx-mock-001");
    });
  });

  // =========================================================================
  // 9, 10, 11, 12 & 13. TIMEOUT, RÉSEAU, HTTP CODES & ANTI-FUITE SECRETS
  // =========================================================================
  describe("Gestion des erreurs, timeouts et assainissement strict des secrets", () => {
    it("9. déclenche sanity/timeout (504) lorsque la requête dépasse le timeout contrôlé", async () => {
      const slowClient = createMockSdkClient({
        fetch: vi.fn(
          () =>
            new Promise((resolve) => {
              setTimeout(() => resolve([]), 2000);
            })
        ) as SanitySdkClientLike["fetch"],
      });

      const gw = createSanityGateway({
        env: buildBaseEnv(),
        publicClient: slowClient,
        timeoutMs: 250,
      });

      await expect(
        gw.queryPublic("*[0...1]", {}, { timeoutMs: 250 })
      ).rejects.toMatchObject({
        code: "sanity/timeout",
        httpStatus: 504,
        retryable: true,
      });

      const abortErr = Object.assign(new Error("Request aborted"), {
        name: "AbortError",
      });
      expect(classifySanityServerError(abortErr)).toMatchObject({
        code: "sanity/timeout",
        httpStatus: 504,
        retryable: true,
      });
    });

    it("10. classifie proprement les erreurs réseau en sanity/network-error (503, retryable)", async () => {
      const networkErr = Object.assign(
        new Error("connect ECONNREFUSED 127.0.0.1:443"),
        { code: "ECONNREFUSED" }
      );
      const failingClient = createMockSdkClient({
        fetch: vi.fn(async () => {
          throw networkErr;
        }) as SanitySdkClientLike["fetch"],
      });

      const gw = createSanityGateway({
        env: buildBaseEnv(),
        publicClient: failingClient,
      });

      await expect(gw.queryPublic("*")).rejects.toMatchObject({
        code: "sanity/network-error",
        httpStatus: 503,
        retryable: true,
      });

      expect(
        classifySanityServerError(new TypeError("fetch failed"))
      ).toMatchObject({
        code: "sanity/network-error",
        httpStatus: 503,
        retryable: true,
      });
    });

    it("11 & 12. classifie HTTP 401, 403, 404, 409, 429 et 5xx sans jamais exposer le token ou la réponse brute SDK", async () => {
      const exactToken = buildSyntheticSanityToken("ExactSecret9876543210");
      const exactOpaqueToken = "opaque_server_token_without_sk_prefix_123456";
      const exactWebhookSecret = buildSyntheticWebhookSecret("ExactWh9988");

      const cases: Array<{
        status: number;
        expectedCode: string;
        expectedHttpStatus: number;
        expectedRetryable: boolean;
      }> = [
        {
          status: 401,
          expectedCode: "sanity/unauthorized",
          expectedHttpStatus: 401,
          expectedRetryable: false,
        },
        {
          status: 403,
          expectedCode: "sanity/forbidden",
          expectedHttpStatus: 403,
          expectedRetryable: false,
        },
        {
          status: 404,
          expectedCode: "sanity/not-found",
          expectedHttpStatus: 404,
          expectedRetryable: false,
        },
        {
          status: 409,
          expectedCode: "sanity/conflict",
          expectedHttpStatus: 409,
          expectedRetryable: false,
        },
        {
          status: 429,
          expectedCode: "sanity/rate-limited",
          expectedHttpStatus: 429,
          expectedRetryable: true,
        },
        {
          status: 500,
          expectedCode: "sanity/upstream-error",
          expectedHttpStatus: 502,
          expectedRetryable: true,
        },
        {
          status: 502,
          expectedCode: "sanity/upstream-error",
          expectedHttpStatus: 502,
          expectedRetryable: true,
        },
        {
          status: 503,
          expectedCode: "sanity/upstream-error",
          expectedHttpStatus: 502,
          expectedRetryable: true,
        },
      ];

      for (const tc of cases) {
        const rawSdkError = {
          statusCode: tc.status,
          message: `HTTP ${tc.status} Authorization: Bearer ${exactToken} / ${exactOpaqueToken} / ${exactWebhookSecret}`,
          response: {
            statusCode: tc.status,
            headers: { authorization: `Bearer ${exactToken}` },
            body: {
              error: `Raw upstream body leak ${exactToken}`,
            },
          },
        };

        const adminClient = createMockSdkClient({
          fetch: vi.fn(async () => {
            throw rawSdkError;
          }) as SanitySdkClientLike["fetch"],
        });

        const gw = createSanityGateway({
          env: buildBaseEnv({
            SANITY_API_TOKEN: exactOpaqueToken,
            SANITY_WEBHOOK_SECRET: exactWebhookSecret,
          }),
          adminClient,
        });

        try {
          await gw.queryAdmin("*");
          expect.unreachable(`HTTP ${tc.status} should reject`);
        } catch (err) {
          expect(err).toBeInstanceOf(SanityServerError);
          const sErr = err as SanityServerError;
          expect(sErr.code).toBe(tc.expectedCode);
          expect(sErr.httpStatus).toBe(tc.expectedHttpStatus);
          expect(sErr.retryable).toBe(tc.expectedRetryable);

          const serialized = JSON.stringify({
            message: sErr.message,
            publicPayload: sErr.toPublicErrorPayload(),
            logMeta: sErr.toSafeLogMetadata(),
          });

          expect(serialized).not.toContain(exactToken);
          expect(serialized).not.toContain(exactOpaqueToken);
          expect(serialized).not.toContain(exactWebhookSecret);
          expect(serialized).not.toContain("Raw upstream body leak");
          expect(sErr.safeMessage.length).toBeLessThanOrEqual(
            SANITY_MAX_ERROR_MESSAGE_LENGTH
          );
        }
      }
    });

    it("12 & 13. masque les tokens Sanity sans sk_live_, les valeurs exactes et les headers dans redactSanitySecrets et createSanitySafeLogMetadata", () => {
      const sanityStyleNoUnderscore = "sk9a8b7c6d5e4f3a2b1c0d9e8f7a6b";
      const customOpaque = "custom_non_sk_sanity_secret_00112233";
      const webhookSecret = buildSyntheticWebhookSecret("LogLeakCheck");

      const rawText = [
        `Authorization: Bearer ${sanityStyleNoUnderscore}`,
        `"Authorization": "Bearer ${customOpaque}"`,
        `apiToken=${customOpaque}`,
        `webhookSecret=${webhookSecret}`,
        `token=${sanityStyleNoUnderscore}`,
      ].join(" | ");

      const redacted = redactSanitySecrets(rawText, [
        customOpaque,
        webhookSecret,
      ]);

      expect(redacted).not.toContain(sanityStyleNoUnderscore);
      expect(redacted).not.toContain(customOpaque);
      expect(redacted).not.toContain(webhookSecret);
      expect(redacted).toContain("[REDACTED_");

      // Vérifie également la détection sans passer knownSecrets pour les tokens `sk...` sans `sk_live_`
      const redactedAuto = redactSanitySecrets(
        `Error using ${sanityStyleNoUnderscore} in header Authorization: Bearer xyz123`
      );
      expect(redactedAuto).not.toContain(sanityStyleNoUnderscore);
      expect(redactedAuto).not.toContain("xyz123");

      // Vérifie le nettoyage récursif des métadonnées de log
      const logMeta = createSanitySafeLogMetadata(
        {
          operation: "queryAdmin",
          statusCode: 500,
          token: customOpaque,
          webhookSecret,
          headers: {
            Authorization: `Bearer ${sanityStyleNoUnderscore}`,
          },
          responseBody: {
            raw: `Upstream huge body with ${customOpaque}`,
          },
          nested: {
            detail: `Request failed with ${sanityStyleNoUnderscore} and ${webhookSecret}`,
          },
        },
        [customOpaque, webhookSecret]
      );

      const serializedMeta = JSON.stringify(logMeta);
      expect(serializedMeta).not.toContain(sanityStyleNoUnderscore);
      expect(serializedMeta).not.toContain(customOpaque);
      expect(serializedMeta).not.toContain(webhookSecret);
      expect(logMeta.token).toBe("[REDACTED_SANITY_SECRET]");
      expect(logMeta.webhookSecret).toBe("[REDACTED_SANITY_SECRET]");
      expect(logMeta.headers).toBe("[REDACTED_SANITY_SECRET]");
      expect(logMeta.responseBody).toBe("[REDACTED_SANITY_SECRET]");
      expect(logMeta.operation).toBe("queryAdmin");
      expect(logMeta.statusCode).toBe(500);
    });
  });

  // =========================================================================
  // 14. ROUTES SANITY CONTRÔLÉES ET ISOLATION NAVIGATEUR
  // =========================================================================
  describe("Routes Sanity contrôlées et isolation navigateur", () => {
    it("monte les routes publiques et administratives explicites sans ancienne route Supabase", () => {
      const serverSrc = fs.readFileSync(path.join(ROOT, "server.ts"), "utf8");
      expect(serverSrc).toContain("/api/public/announcements");
      expect(serverSrc).toContain("createSanityAnnouncementPublicRouter");
      expect(serverSrc).toContain("/api/admin/sanity/announcements");
      expect(serverSrc).toContain("createSanityAnnouncementAdminRouter");
      expect(serverSrc).not.toContain("/api/admin/supabase/sanity");

      const sanityClientSrc = fs.readFileSync(
        path.join(ROOT, "src/server/sanityClient.ts"),
        "utf8"
      );
      expect(sanityClientSrc).not.toContain("console.log(");
    });
  });
});
