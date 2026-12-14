/**
 * ============================================================================
 * ORTHOGONAL PD&I STUDIO — SA-04 LOT 04-B1 (R1)
 * Suite de tests dédiée aux fondations Sanity CMS, client public assaini,
 * séparation proxy serveur et durcissement SEC-01.
 *
 *Note : Ce fichier teste exclusivement les contrats purs, la validation des
 * entrées, le comportement client lecture seule (avec fetch injectable pour
 * simuler les statuts/erreurs du futur proxy B2) et le rejet SEC-01 des
 * secrets Sanity préfixés par `VITE_`. La route publique B2-2C.1 est active ; le client doit utiliser le proxy same-origin.
 * ============================================================================
 */

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  getSanityAnnouncements,
  SANITY_PUBLIC_ANNOUNCEMENTS_PROXY_PATH,
  SANITY_PUBLIC_PROXY_READY_FOR_B2,
} from "../../lib/sanity";
import {
  classifySanityHttpError,
  isValidSanityAnnouncementStatus,
  isValidSanityAnnouncementTag,
  normalizePublicSanityAnnouncement,
  SA04_SANITY_ANNOUNCEMENT_STATUSES,
  SA04_SANITY_ANNOUNCEMENT_TAGS,
  SA04_SANITY_FORBIDDEN_ACTOR_OVERRIDE_FIELDS,
  SA04_SANITY_RESERVED_FIELDS,
  validateCreateSanityAnnouncementPayload,
  validateSanityAnnouncementAuthor,
  validateSanityAnnouncementContent,
  validateSanityAnnouncementSlug,
  validateSanityAnnouncementTitle,
  validateSanityDocumentId,
  validateSanityIsoDate,
  validateUpdateSanityAnnouncementPayload,
} from "../../pdi/superadmin/sa04SanityFoundation";
import {
  getSupabaseSuperAdminSection,
  SA04_PENDING_DEVELOPMENT_SECTION_IDS,
} from "../../pdi/superadmin/supabaseSuperAdminFoundation";
import { verifyProductionConfig } from "../sec01SecurityService";

const ROOT = process.cwd();

function makeJsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("SA-04 Lot 04-B1 — Sanity CMS Fondations, Client Public & Durcissement SEC-01", () => {
  // =========================================================================
  // 1. CONTRATS ET VALIDATION PURE (sa04SanityFoundation.ts)
  // =========================================================================
  describe("1. Contrats purs et validation stricte des entrées", () => {
    it("valide les statuts, tags autorisés, slugs, auteurs, dates ISO et identifiants", () => {
      expect(SA04_SANITY_ANNOUNCEMENT_STATUSES).toEqual(["draft", "published"]);
      expect(SA04_SANITY_ANNOUNCEMENT_TAGS).toEqual([
        "feature",
        "maintenance",
        "info",
      ]);

      expect(isValidSanityAnnouncementStatus("draft")).toBe(true);
      expect(isValidSanityAnnouncementStatus("published")).toBe(true);
      expect(isValidSanityAnnouncementStatus("archived")).toBe(false);

      for (const tag of ["feature", "maintenance", "info"]) {
        expect(isValidSanityAnnouncementTag(tag)).toBe(true);
      }
      for (const badTag of ["urgent", "promo", "", null, 42]) {
        expect(isValidSanityAnnouncementTag(badTag)).toBe(false);
      }

      expect(validateSanityAnnouncementSlug("release-v4-8d").ok).toBe(true);
      expect(validateSanityAnnouncementSlug("Invalid Slug!").ok).toBe(false);
      expect(validateSanityAnnouncementSlug("a").ok).toBe(false);

      expect(validateSanityAnnouncementAuthor("Équipe PD&I").ok).toBe(true);
      expect(validateSanityAnnouncementAuthor(null).ok).toBe(true);
      expect(validateSanityAnnouncementAuthor("<b>Admin</b>").ok).toBe(false);
      expect(validateSanityAnnouncementAuthor("a".repeat(101)).ok).toBe(false);

      expect(validateSanityIsoDate("2026-12-08T10:00:00.000Z").ok).toBe(true);
      expect(validateSanityIsoDate(null).ok).toBe(true);
      expect(validateSanityIsoDate("not-a-date").ok).toBe(false);

      expect(validateSanityDocumentId("ann-2026-01").ok).toBe(true);
      expect(validateSanityDocumentId("drafts.ann-2026-01").ok).toBe(false);
      expect(validateSanityDocumentId("../etc/passwd").ok).toBe(false);
      expect(validateSanityDocumentId("").ok).toBe(false);
    });

    it("valide ou rejette les titres et contenus selon longueur, HTML/XSS et fuite de secrets", () => {
      expect(
        validateSanityAnnouncementTitle("Nouvelle version du module isométrique")
      ).toEqual({
        ok: true,
        data: "Nouvelle version du module isométrique",
      });

      for (const badTitle of [
        "",
        "ab",
        "T".repeat(181),
        "<script>alert(1)</script>",
        "Titre <b>HTML</b>",
        "Titre\u0000controle",
        ["Token ", "sk", "_live_", "1234567890abcdef1234"].join(""),
        123,
      ]) {
        expect(validateSanityAnnouncementTitle(badTitle).ok).toBe(false);
      }

      expect(
        validateSanityAnnouncementContent(
          "Déploiement de la prise en charge ASME B31.8 et export DXF amélioré."
        ).ok
      ).toBe(true);

      for (const badContent of [
        "court",
        "C".repeat(10001),
        "<script>fetch('/steal')</script>",
        "Cliquez ici javascript:alert(1) pour continuer",
        "Contenu avec onload=evil() injecté",
        "Clé exposée Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxIn0.sig",
        null,
      ]) {
        expect(validateSanityAnnouncementContent(badContent).ok).toBe(false);
      }
    });

    it("valide les payloads de création/modification et rejette tags/champs inconnus", () => {
      const validCreate = validateCreateSanityAnnouncementPayload({
        title: "Maintenance planifiée",
        slug: "maintenance-planifiee",
        tag: "maintenance",
        content: "Intervention technique planifiée dimanche entre 02h00 et 03h00 UTC.",
        author: "Équipe Infrastructure",
        publishedAt: "2026-12-10T02:00:00Z",
      });
      expect(validCreate.ok).toBe(true);

      const invalidTagCreate = validateCreateSanityAnnouncementPayload({
        title: "Annonce tag invalide",
        slug: "annonce-tag-invalide",
        tag: "marketing",
        content: "Contenu suffisamment long pour passer le contrôle de taille.",
      });
      expect(invalidTagCreate.ok).toBe(false);

      const unknownFieldCreate = validateCreateSanityAnnouncementPayload({
        title: "Annonce champ inconnu",
        slug: "annonce-champ-inconnu",
        tag: "info",
        content: "Contenu suffisamment long pour passer le contrôle de taille.",
        extraField: "unexpected",
      });
      expect(unknownFieldCreate.ok).toBe(false);

      const emptyUpdate = validateUpdateSanityAnnouncementPayload({});
      expect(emptyUpdate.ok).toBe(false);

      const validUpdate = validateUpdateSanityAnnouncementPayload({
        title: "Titre mis à jour",
        tag: "feature",
      });
      expect(validUpdate).toEqual({
        ok: true,
        data: {
          title: "Titre mis à jour",
          tag: "feature",
        },
      });
    });

    it("refuse systématiquement les champs réservés et toute tentative d'override acteur", () => {
      for (const reservedField of SA04_SANITY_RESERVED_FIELDS) {
        const resCreate = validateCreateSanityAnnouncementPayload({
          title: "Annonce valide",
          slug: "annonce-valide",
          tag: "info",
          content: "Contenu suffisamment long pour tester les champs réservés.",
          [reservedField]: "injected",
        });
        expect(resCreate).toMatchObject({
          ok: false,
          code: "sanity/reserved-field-forbidden",
        });

        const resUpdate = validateUpdateSanityAnnouncementPayload({
          title: "Annonce valide",
          [reservedField]: "injected",
        });
        expect(resUpdate).toMatchObject({
          ok: false,
          code: "sanity/reserved-field-forbidden",
        });
      }

      for (const actorField of SA04_SANITY_FORBIDDEN_ACTOR_OVERRIDE_FIELDS) {
        const resCreate = validateCreateSanityAnnouncementPayload({
          title: "Annonce valide",
          slug: "annonce-valide",
          tag: "info",
          content: "Contenu suffisamment long pour tester l'override acteur.",
          [actorField]: "forged-actor",
        });
        expect(resCreate).toMatchObject({
          ok: false,
          code: "admin/forbidden-client-actor-override",
        });

        const resUpdate = validateUpdateSanityAnnouncementPayload({
          title: "Annonce valide",
          [actorField]: "forged-actor",
        });
        expect(resUpdate).toMatchObject({
          ok: false,
          code: "admin/forbidden-client-actor-override",
        });
      }
    });
  });

  // =========================================================================
  // 2. CLIENT PUBLIC LECTURE SEULE (src/lib/sanity.ts)
  // =========================================================================
  describe("2. Client public proxy-only (sans fallback fictif, sans masquage d'erreur)", () => {
    it("appelle par défaut le proxy same-origin activé et ne contacte jamais Sanity directement", async () => {
      expect(SANITY_PUBLIC_ANNOUNCEMENTS_PROXY_PATH).toBe("/api/public/announcements");
      expect(SANITY_PUBLIC_PROXY_READY_FOR_B2).toBe(true);

      const fetchMock = vi.fn(async () =>
        makeJsonResponse(200, {
          ok: true,
          status: "empty",
          isConfigured: true,
          announcements: [],
        })
      );
      vi.stubGlobal("fetch", fetchMock);
      try {
        const res = await getSanityAnnouncements();
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(fetchMock).toHaveBeenCalledWith(
          "/api/public/announcements",
          expect.objectContaining({
            method: "GET",
            cache: "no-store",
            headers: { Accept: "application/json" },
          })
        );
        expect(res.status).toBe("empty");
        expect(res.isConfigured).toBe(true);
        expect(res.announcements).toEqual([]);
      } finally {
        vi.unstubAllGlobals();
      }
    });

    it("distingue 'unconfigured' et 'empty' sans retourner aucune annonce fictive", async () => {
      const fetchUnconfigured = vi.fn(async () =>
        makeJsonResponse(200, {
          ok: true,
          status: "unconfigured",
          isConfigured: false,
          announcements: [],
        })
      );

      const resUnconf = await getSanityAnnouncements({
        fetchImpl: fetchUnconfigured as unknown as typeof fetch,
      });
      expect(fetchUnconfigured).toHaveBeenCalledWith(
        "/api/public/announcements",
        expect.objectContaining({ method: "GET", cache: "no-store" })
      );
      expect(resUnconf).toEqual({
        status: "unconfigured",
        isConfigured: false,
        announcements: [],
        error: null,
      });

      const fetchEmpty = vi.fn(async () =>
        makeJsonResponse(200, {
          ok: true,
          status: "empty",
          isConfigured: true,
          announcements: [],
        })
      );

      const resEmpty = await getSanityAnnouncements({
        fetchImpl: fetchEmpty as unknown as typeof fetch,
      });
      expect(resEmpty).toEqual({
        status: "empty",
        isConfigured: true,
        announcements: [],
        error: null,
      });
    });

    it("retourne les annonces publiées valides et filtre strictement tout brouillon", async () => {
      const fetchAvailable = vi.fn(async () =>
        makeJsonResponse(200, {
          ok: true,
          status: "available",
          isConfigured: true,
          announcements: [
            {
              id: "ann-1",
              title: "Sortie moteur PD&I v4.8d",
              slug: "sortie-moteur-v4-8d",
              tag: "feature",
              status: "published",
              content: "Améliorations majeures du moteur isométrique et exports DXF.",
              author: "Équipe PD&I",
              publishedAt: "2026-12-08T08:00:00.000Z",
            },
            {
              id: "drafts.ann-secret",
              title: "Brouillon non publié",
              slug: "brouillon-non-publie",
              tag: "info",
              status: "draft",
              content: "Contenu brouillon qui ne doit jamais apparaître publiquement.",
            },
            {
              id: "ann-draft-status",
              title: "Autre brouillon",
              slug: "autre-brouillon",
              tag: "info",
              status: "draft",
              content: "Contenu brouillon marqué draft qui doit être filtré.",
            },
          ],
        })
      );

      const res = await getSanityAnnouncements({
        fetchImpl: fetchAvailable as unknown as typeof fetch,
      });
      expect(res.status).toBe("available");
      expect(res.isConfigured).toBe(true);
      expect(res.error).toBeNull();
      expect(res.announcements).toHaveLength(1);
      expect(res.announcements[0].id).toBe("ann-1");
      expect(res.announcements[0].status).toBe("published");

      expect(
        normalizePublicSanityAnnouncement({
          id: "drafts.x",
          title: "Brouillon",
          slug: "brouillon",
          status: "published",
          content: "Texte suffisamment long pour le test.",
        })
      ).toBeNull();
    });

    it("interrompt une requête proxy qui dépasse le délai maximal et retourne une erreur réseau réessayable", async () => {
      let capturedSignal: AbortSignal | undefined;
      const fetchTimeout = vi.fn(
        (_input: RequestInfo | URL, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            capturedSignal = init?.signal as AbortSignal | undefined;
            capturedSignal?.addEventListener(
              "abort",
              () => reject(new DOMException("The operation was aborted.", "AbortError")),
              { once: true }
            );
          })
      );

      const result = await getSanityAnnouncements({
        fetchImpl: fetchTimeout as unknown as typeof fetch,
        timeoutMs: 5,
      });

      expect(fetchTimeout).toHaveBeenCalledTimes(1);
      expect(capturedSignal?.aborted).toBe(true);
      expect(result).toMatchObject({
        status: "error",
        isConfigured: true,
        announcements: [],
        error: {
          code: "sanity/network-error",
          httpStatus: null,
          retryable: true,
          message: "Request timed out while contacting public Sanity announcements proxy.",
        },
      });
    });

    it("applique aussi le délai maximal à la lecture du corps JSON de la réponse", async () => {
      let capturedSignal: AbortSignal | undefined;
      const fetchWithHangingBody = vi.fn(
        (_input: RequestInfo | URL, init?: RequestInit) => {
          capturedSignal = init?.signal as AbortSignal | undefined;
          return Promise.resolve({
            ok: true,
            status: 200,
            json: () =>
              new Promise<unknown>((_resolve, reject) => {
                capturedSignal?.addEventListener(
                  "abort",
                  () => reject(new DOMException("The operation was aborted.", "AbortError")),
                  { once: true }
                );
              }),
          } as Response);
        }
      );

      const result = await getSanityAnnouncements({
        fetchImpl: fetchWithHangingBody as unknown as typeof fetch,
        timeoutMs: 5,
      });

      expect(capturedSignal?.aborted).toBe(true);
      expect(result.error?.message).toBe(
        "Request timed out while contacting public Sanity announcements proxy."
      );
      expect(result.error?.retryable).toBe(true);
    });

    it("valide strictement les enveloppes JSON de succès et la cohérence de leurs états", async () => {
      const validCases = [
        { status: "unconfigured", isConfigured: false, announcements: [] },
        { status: "empty", isConfigured: true, announcements: [] },
        {
          status: "available",
          isConfigured: true,
          announcements: [{
            id: "ann-contract",
            title: "Annonce de contrat valide",
            slug: "annonce-contrat-valide",
            tag: "info",
            status: "published",
            content: "Contenu suffisamment long pour valider le contrat JSON public.",
          }],
          generatedAt: "2026-12-14T08:00:00.000Z",
        },
      ];

      for (const payload of validCases) {
        const result = await getSanityAnnouncements({
          fetchImpl: vi.fn(async () => makeJsonResponse(200, { ok: true, ...payload })) as unknown as typeof fetch,
        });
        expect(result.status).toBe(payload.status);
      }

      const invalidPayloads: unknown[] = [
        null,
        [],
        { ok: true, status: "unknown", isConfigured: true, announcements: [] },
        { ok: true, status: "empty", isConfigured: false, announcements: [] },
        { ok: true, status: "unconfigured", isConfigured: true, announcements: [] },
        { ok: true, status: "available", isConfigured: true, announcements: [] },
        { ok: true, status: "empty", isConfigured: true, announcements: [{}] },
        { ok: true, status: "empty", isConfigured: true, announcements: [], generatedAt: "not-a-date" },
        { ok: true, status: "empty", isConfigured: true, announcements: [], generatedAt: 123 },
        { ok: true, status: "empty", announcements: [] },
      ];

      for (const payload of invalidPayloads) {
        const result = await getSanityAnnouncements({
          fetchImpl: vi.fn(async () => makeJsonResponse(200, payload)) as unknown as typeof fetch,
        });
        expect(result).toMatchObject({
          status: "error",
          error: { code: "sanity/invalid-response", retryable: false },
        });
      }
    });

    it("rejette les enveloppes d'erreur HTTP malformées sans exposer leur contenu", async () => {
      const invalidErrorPayloads = [
        { ok: false, isConfigured: true, code: "unknown/code", error: "Erreur" },
        { ok: false, isConfigured: true, code: "sanity/upstream-error", error: "" },
        { ok: false, isConfigured: true, code: "sanity/upstream-error", error: "x".repeat(241) },
        { ok: false, isConfigured: true, code: "sanity/upstream-error", error: "Erreur", retryable: "yes" },
        { ok: false, code: "sanity/upstream-error", error: "Erreur" },
      ];

      for (const payload of invalidErrorPayloads) {
        const result = await getSanityAnnouncements({
          fetchImpl: vi.fn(async () => makeJsonResponse(503, payload)) as unknown as typeof fetch,
        });
        expect(result.error?.code).toBe("sanity/invalid-response");
        expect(result.error?.message).toBe(
          "Invalid response payload received from public announcements proxy."
        );
      }
    });

    it("ne masque jamais les erreurs réseau ni HTTP 401, 403, 429 et 5xx", async () => {
      const fetchNetworkFail = vi.fn(async () => {
        throw new TypeError("Failed to fetch");
      });
      const netRes = await getSanityAnnouncements({
        fetchImpl: fetchNetworkFail as unknown as typeof fetch,
      });
      expect(netRes.status).toBe("error");
      expect(netRes.announcements).toEqual([]);
      expect(netRes.error?.code).toBe("sanity/network-error");
      expect(netRes.error?.retryable).toBe(true);

      const httpCases: Array<{
        httpStatus: number;
        expectedCode: string;
        expectedRetryable: boolean;
        expectedConfigured?: boolean;
      }> = [
        { httpStatus: 401, expectedCode: "sanity/unauthorized", expectedRetryable: false },
        { httpStatus: 403, expectedCode: "sanity/forbidden", expectedRetryable: false },
        { httpStatus: 429, expectedCode: "sanity/rate-limited", expectedRetryable: true },
        { httpStatus: 500, expectedCode: "sanity/upstream-error", expectedRetryable: true, expectedConfigured: true },
        { httpStatus: 502, expectedCode: "sanity/upstream-error", expectedRetryable: true, expectedConfigured: true },
        { httpStatus: 503, expectedCode: "sanity/upstream-error", expectedRetryable: true, expectedConfigured: true },
        { httpStatus: 503, expectedCode: "sanity/upstream-error", expectedRetryable: true, expectedConfigured: false },
      ];

      for (const tc of httpCases) {
        const fetchMock = vi.fn(async () =>
          makeJsonResponse(tc.httpStatus, {
            ok: false,
            isConfigured: tc.expectedConfigured ?? true,
            code: tc.expectedConfigured === false ? "sanity/misconfigured" : "sanity/upstream-error",
            error: `Upstream error ${tc.httpStatus}`,
            retryable: tc.expectedRetryable,
          })
        );
        const res = await getSanityAnnouncements({
          fetchImpl: fetchMock as unknown as typeof fetch,
        });
        expect(res.status).toBe("error");
        expect(res.announcements).toEqual([]);
        expect(res.error?.code).toBe(tc.expectedCode);
        expect(res.error?.httpStatus).toBe(tc.httpStatus);
        expect(res.error?.retryable).toBe(tc.expectedRetryable);
        expect(res.isConfigured).toBe(tc.expectedConfigured ?? true);
      }

      // Vérifie également qu'un message contenant un secret n'est pas propagé par classifySanityHttpError
      const classifiedLeak = classifySanityHttpError(
        401,
        "Auth failed with Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxIn0.sig"
      );
      expect(classifiedLeak.message).not.toContain("eyJhbGci");
    });

    it("garantit zéro fallback demo, zéro Firestore, zéro @sanity/client et zéro token privé côté navigateur", () => {
      const sanityClientSrc = fs.readFileSync(
        path.join(ROOT, "src/lib/sanity.ts"),
        "utf8"
      );
      const foundationSrc = fs.readFileSync(
        path.join(ROOT, "src/pdi/superadmin/sa04SanityFoundation.ts"),
        "utf8"
      );

      for (const src of [sanityClientSrc, foundationSrc]) {
        const codeWithoutComments = src
          .replace(/\/\*[\s\S]*?\*\//g, "")
          .replace(/\/\/.*$/gm, "");
        expect(src).not.toMatch(/demo-1|demo-2/i);
        expect(src).not.toMatch(/firestore/i);
        expect(codeWithoutComments).not.toContain("@sanity/client");
        expect(src).not.toMatch(
          /(?:from|import|require)\s*(?:\(\s*)?["']@sanity\/client["']/
        );
        expect(codeWithoutComments).not.toContain("api.sanity.io");
        expect(codeWithoutComments).not.toContain("apicdn.sanity.io");
        expect(codeWithoutComments).not.toContain("VITE_SANITY_");
        expect(codeWithoutComments).not.toContain("SANITY_API_TOKEN");
        expect(codeWithoutComments).not.toContain("SANITY_WRITE_TOKEN");
        expect(codeWithoutComments).not.toContain("process.env");
        expect(codeWithoutComments).not.toMatch(
          /\bconsole\.(?:log|warn|info|error)\s*\(/
        );
      }
    });
  });

  // =========================================================================
  // 3. DURCISSEMENT SEC-01, .ENV.EXAMPLE & PÉRIMÈTRE B1
  // =========================================================================
  describe("3. Durcissement SEC-01, .env.example et périmètre Lot 04-B1", () => {
    it("rejette tout secret Sanity préfixé par VITE_ dans verifyProductionConfig sans exposer sa valeur", () => {
      const secretKeys = [
        "VITE_SANITY_API_TOKEN",
        "VITE_SANITY_WRITE_TOKEN",
        "VITE_SANITY_AUTH_TOKEN",
        "VITE_SANITY_WEBHOOK_SECRET",
      ] as const;

      for (const viteKey of secretKeys) {
        const fakeSecret = `sanity_fake_value_${viteKey.toLowerCase()}`;
        const res = verifyProductionConfig({
          NODE_ENV: "production",
          PDI_ENV: "production",
          VITE_PDI_ENV: "production",
          [viteKey]: fakeSecret,
        });
        expect(res.isSafe).toBe(false);
        expect(res.forbiddenViteSecretKeys).toContain(viteKey);
        expect(res.errorMessage).not.toContain(fakeSecret);
      }

      // Les variables serveur Sanity sans préfixe VITE_ ne doivent pas déclencher de faux positif
      const validServerEnv = verifyProductionConfig({
        NODE_ENV: "production",
        PDI_ENV: "production",
        VITE_PDI_ENV: "production",
        SANITY_PROJECT_ID: "proj123",
        SANITY_DATASET: "production",
        SANITY_API_TOKEN: "server_only_token_placeholder",
      });
      expect(validServerEnv.isSafe).toBe(true);
      expect(validServerEnv.forbiddenViteSecretKeys).toEqual([]);
    });

    it("documente les variables serveur Sanity dans .env.example sans valeur réelle ni secret VITE_", () => {
      const envExample = fs.readFileSync(path.join(ROOT, ".env.example"), "utf8");
      expect(envExample).toContain("SANITY_PROJECT_ID=");
      expect(envExample).toContain("SANITY_DATASET=");
      expect(envExample).toContain("SANITY_API_VERSION=");
      expect(envExample).toContain("SANITY_API_TOKEN=");
      expect(envExample).toContain("SANITY_WEBHOOK_SECRET=");
      expect(envExample).not.toMatch(/VITE_SANITY_.*=/);
      expect(envExample).not.toMatch(/SANITY_API_TOKEN=.+/);
      expect(envExample).not.toMatch(/SANITY_WEBHOOK_SECRET=.+/);
    });

    it("conserve sanity_cms en 'pending_development' durant le Lot 04-B1", () => {
      expect(SA04_PENDING_DEVELOPMENT_SECTION_IDS).toContain("sanity_cms");
      expect(getSupabaseSuperAdminSection("sanity_cms").availability).toBe(
        "pending_development"
      );
    });
  });
});
