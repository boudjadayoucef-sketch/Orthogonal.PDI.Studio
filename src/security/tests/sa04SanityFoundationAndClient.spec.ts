/**
 * ============================================================================
 * ORTHOGONAL PD&I STUDIO — SA-04 LOT 04-B1 (R1)
 * Suite de tests dédiée aux fondations Sanity CMS, client public assaini,
 * séparation proxy serveur et durcissement SEC-01.
 *
 *Note : Ce fichier teste exclusivement les contrats purs, la validation des
 * entrées, le comportement client lecture seule (avec fetch injectable pour
 * simuler les statuts/erreurs du futur proxy B2) et le rejet SEC-01 des
 * secrets Sanity préfixés par `VITE_`. Aucune route B2 n'est supposée active.
 * ============================================================================
 */

import express from "express";
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  getSanityAnnouncements,
  SANITY_PUBLIC_ANNOUNCEMENTS_PROXY_PATH,
  SANITY_PUBLIC_PROXY_READY_FOR_B2,
} from "../../lib/sanity";
import { createSanityAnnouncementPublicRouter } from "../../server/sanityAnnouncementPublicRoutes";
import { createSanityAnnouncementService } from "../../server/sanityAnnouncementService";
import { SanityServerError, type SanityGateway } from "../../server/sanityClient";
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
const testServers: Array<{
  close(callback: (error?: Error) => void): void;
  closeAllConnections(): void;
}> = [];

afterEach(() => {
  for (const server of testServers.splice(0)) {
    server.closeAllConnections();
    server.close(() => undefined);
  }
});

async function startPublicRouterServer(app: express.Express): Promise<string> {
  const server = app.listen(0);
  testServers.push(server);
  await new Promise<void>((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Test server did not bind a TCP port.");
  }
  return `http://127.0.0.1:${address.port}`;
}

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
  // 2. CLIENT PUBLIC LECTURE SEULE & RÉCONCILIATION B1/B2 (src/lib/sanity.ts)
  // =========================================================================
  describe("2. Client public proxy-only (contrat B1/B2 réconcilié, sans fallback fictif, sans masquage d'erreur)", () => {
    it("active SANITY_PUBLIC_PROXY_READY_FOR_B2 et préserve le fallback contrôlé 'unavailable' si proxyEnabled=false", async () => {
      expect(SANITY_PUBLIC_ANNOUNCEMENTS_PROXY_PATH).toBe("/api/public/announcements");
      expect(SANITY_PUBLIC_PROXY_READY_FOR_B2).toBe(true);

      const fetchSpy = vi.fn();
      const res = await getSanityAnnouncements({
        proxyEnabled: false,
        fetchImpl: fetchSpy as unknown as typeof fetch,
      });
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(res).toEqual({
        status: "unavailable",
        isConfigured: false,
        featured: [],
        footer: [],
        announcements: [],
        error: {
          code: "sanity/proxy-not-implemented",
          httpStatus: null,
          retryable: false,
          message:
            "Public Sanity announcements proxy GET /api/public/announcements is disabled by client options.",
        },
      });
    });

    it("distingue 'unconfigured' et 'empty' sans retourner aucune annonce fictive", async () => {
      const fetchUnconfigured = vi.fn(async () =>
        makeJsonResponse(200, {
          ok: true,
          status: "unconfigured",
          isConfigured: false,
          featured: [],
          footer: [],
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
        featured: [],
        footer: [],
        announcements: [],
        error: null,
      });

      const fetchEmpty = vi.fn(async () =>
        makeJsonResponse(200, {
          ok: true,
          status: "empty",
          isConfigured: true,
          featured: [],
          footer: [],
          announcements: [],
        })
      );

      const resEmpty = await getSanityAnnouncements({
        fetchImpl: fetchEmpty as unknown as typeof fetch,
      });
      expect(resEmpty).toEqual({
        status: "empty",
        isConfigured: true,
        featured: [],
        footer: [],
        announcements: [],
        error: null,
      });
    });

    it("retourne featured/footer/announcements publiés valides, rejette brouillons et n'invente jamais status='published'", async () => {
      const fetchAvailable = vi.fn(async () =>
        makeJsonResponse(200, {
          ok: true,
          status: "available",
          isConfigured: true,
          featured: [
            {
              title: "Sortie moteur PD&I v4.8d",
              slug: "sortie-moteur-v4-8d",
              tag: "feature",
              status: "published",
              content: "Améliorations majeures du moteur isométrique et exports DXF.",
              priority: "urgent",
              images: [
                {
                  url: "https://cdn.sanity.io/images/proj/production/hero.png",
                  alt: "Aperçu moteur",
                },
              ],
              author: "Équipe PD&I",
              publishedAt: "2026-12-08T08:00:00.000Z",
            },
          ],
          footer: [
            {
              title: "Annonce pied de page valide",
              slug: "annonce-pied-de-page-valide",
              tag: "info",
              status: "published",
              content: "Information vérifiée et publiée pour la vitrine marketing.",
              priority: "normal",
              images: [],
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
              title: "Statut inconnu absent",
              slug: "statut-inconnu-absent",
              tag: "info",
              content: "Annonce sans champ status explicite qui ne doit jamais être promue published.",
            },
          ],
          announcements: [
            {
              title: "Annonce pied de page valide",
              slug: "annonce-pied-de-page-valide",
              tag: "info",
              status: "published",
              content: "Information vérifiée et publiée pour la vitrine marketing.",
              priority: "normal",
              images: [],
              author: "Équipe PD&I",
              publishedAt: "2026-12-08T08:00:00.000Z",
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
      expect(res.featured).toHaveLength(1);
      expect(res.featured[0]).toEqual({
        title: "Sortie moteur PD&I v4.8d",
        slug: "sortie-moteur-v4-8d",
        tag: "feature",
        status: "published",
        content: "Améliorations majeures du moteur isométrique et exports DXF.",
        priority: "urgent",
        images: [
          {
            url: "https://cdn.sanity.io/images/proj/production/hero.png",
            alt: "Aperçu moteur",
          },
        ],
        author: "Équipe PD&I",
        publishedAt: "2026-12-08T08:00:00.000Z",
      });
      expect(res.featured[0]).not.toHaveProperty("id");
      expect(res.footer).toHaveLength(1);
      expect(res.footer[0].slug).toBe("annonce-pied-de-page-valide");
      expect(res.footer[0].status).toBe("published");
      expect(res.announcements).toEqual(res.footer);

      // Rejet strict des brouillons et statuts absents/inconnus dans normalizePublicSanityAnnouncement
      expect(
        normalizePublicSanityAnnouncement({
          id: "drafts.x",
          title: "Brouillon",
          slug: "brouillon",
          tag: "info",
          status: "published",
          content: "Texte suffisamment long pour le test.",
        })
      ).toBeNull();

      expect(
        normalizePublicSanityAnnouncement({
          title: "Sans statut explicite",
          slug: "sans-statut-explicite",
          tag: "info",
          content: "Texte suffisamment long mais sans statut de publication vérifié.",
        })
      ).toBeNull();

      expect(
        normalizePublicSanityAnnouncement({
          title: "Native state draft",
          slug: "native-state-draft",
          tag: "info",
          status: "published",
          nativeState: "draft",
          content: "Texte suffisamment long mais état natif brouillon.",
        })
      ).toBeNull();
    });

    it("valide la compatibilité réelle de bout en bout entre sanityAnnouncementService, /api/public/announcements et getSanityAnnouncements()", async () => {
      const gateway: Pick<SanityGateway, "queryPublic" | "queryAdmin"> = {
        queryPublic: vi.fn(async () => [
          {
            _id: "ann-featured-1",
            _type: "announcement",
            _rev: "rev-pub-1",
            title: "Nouvelle vue isométrique 3D",
            slug: { _type: "slug", current: "nouvelle-vue-isometrique-3d" },
            tag: "feature",
            status: "published",
            content: "La vue isométrique haute précision est disponible pour tous les utilisateurs.",
            author: "Équipe PD&I",
            publishedAt: "2026-12-16T09:00:00.000Z",
            distribution: {
              channels: ["featured"],
              audience: { type: "all" },
              priority: "urgent",
            },
            editorialMedia: { images: [], attachments: [] },
          },
          {
            _id: "ann-footer-1",
            _type: "announcement",
            _rev: "rev-pub-2",
            title: "Maintenance préventive terminée",
            slug: { _type: "slug", current: "maintenance-preventive-terminee" },
            tag: "maintenance",
            status: "published",
            content: "Toutes les opérations planifiées sur le serveur sont terminées sans incident.",
            author: "Infrastructure",
            publishedAt: "2026-12-15T09:00:00.000Z",
            distribution: {
              channels: ["footer"],
              audience: { type: "all" },
              priority: "normal",
            },
            editorialMedia: { images: [], attachments: [] },
          },
          {
            _id: "drafts.ann-secret-draft",
            _type: "announcement",
            _rev: "rev-draft-9",
            title: "Brouillon confidentiel interne",
            slug: { _type: "slug", current: "brouillon-confidentiel-interne" },
            tag: "info",
            status: "published",
            content: "Ne doit jamais être exposé sur le flux public même si status vaut published.",
            distribution: {
              channels: ["featured", "footer"],
              audience: { type: "all" },
              priority: "urgent",
            },
            editorialMedia: { images: [], attachments: [] },
          },
        ]) as SanityGateway["queryPublic"],
        queryAdmin: vi.fn(async () => null) as SanityGateway["queryAdmin"],
      };

      const service = createSanityAnnouncementService(gateway as unknown as SanityGateway);
      const app = express();
      app.use("/api/public/announcements", createSanityAnnouncementPublicRouter({ service }));
      const baseUrl = await startPublicRouterServer(app);

      const res = await getSanityAnnouncements({
        endpoint: `${baseUrl}/api/public/announcements`,
      });

      expect(res.status).toBe("available");
      expect(res.isConfigured).toBe(true);
      expect(res.error).toBeNull();
      expect(res.featured.map((item) => item.slug)).toEqual(["nouvelle-vue-isometrique-3d"]);
      expect(res.footer.map((item) => item.slug)).toEqual(["maintenance-preventive-terminee"]);
      expect(res.announcements).toEqual(res.footer);
      expect(JSON.stringify(res)).not.toContain("drafts.ann-secret-draft");
      expect(JSON.stringify(res)).not.toContain("rev-pub-1");

      // Vérifie également le scénario réel unconfigured (SanityServerError sanity/unconfigured)
      const unconfGateway: Pick<SanityGateway, "queryPublic" | "queryAdmin"> = {
        queryPublic: vi.fn(async () => {
          throw new SanityServerError({
            code: "sanity/unconfigured",
            httpStatus: 503,
            retryable: false,
            message: "Sanity CMS is not configured on the server.",
          });
        }) as SanityGateway["queryPublic"],
        queryAdmin: vi.fn(async () => null) as SanityGateway["queryAdmin"],
      };
      const unconfApp = express();
      unconfApp.use(
        "/api/public/announcements",
        createSanityAnnouncementPublicRouter({
          service: createSanityAnnouncementService(unconfGateway as unknown as SanityGateway),
        })
      );
      const unconfBaseUrl = await startPublicRouterServer(unconfApp);
      const unconfRes = await getSanityAnnouncements({
        endpoint: `${unconfBaseUrl}/api/public/announcements`,
      });
      expect(unconfRes).toEqual({
        status: "unconfigured",
        isConfigured: false,
        featured: [],
        footer: [],
        announcements: [],
        error: null,
      });

      // Vérifie le scénario réel 503 (indisponibilité Sanity sans fuite de secret)
      const failGateway: Pick<SanityGateway, "queryPublic" | "queryAdmin"> = {
        queryPublic: vi.fn(async () => {
          throw new Error("Bearer secret_sanity_token_must_never_leak");
        }) as SanityGateway["queryPublic"],
        queryAdmin: vi.fn(async () => null) as SanityGateway["queryAdmin"],
      };
      const failApp = express();
      failApp.use(
        "/api/public/announcements",
        createSanityAnnouncementPublicRouter({
          service: createSanityAnnouncementService(failGateway as unknown as SanityGateway),
        })
      );
      const failBaseUrl = await startPublicRouterServer(failApp);
      const failRes = await getSanityAnnouncements({
        endpoint: `${failBaseUrl}/api/public/announcements`,
      });
      expect(failRes.status).toBe("error");
      expect(failRes.isConfigured).toBe(false);
      expect(failRes.featured).toEqual([]);
      expect(failRes.footer).toEqual([]);
      expect(failRes.announcements).toEqual([]);
      expect(failRes.error?.httpStatus).toBe(503);
      expect(failRes.error?.message).not.toContain("secret_sanity_token");
    });

    it("ne masque jamais les erreurs réseau, réponses invalides ni HTTP 401, 403, 429 et 5xx", async () => {
      const fetchNetworkFail = vi.fn(async () => {
        throw new TypeError("Failed to fetch");
      });
      const netRes = await getSanityAnnouncements({
        fetchImpl: fetchNetworkFail as unknown as typeof fetch,
      });
      expect(netRes.status).toBe("error");
      expect(netRes.featured).toEqual([]);
      expect(netRes.footer).toEqual([]);
      expect(netRes.announcements).toEqual([]);
      expect(netRes.error?.code).toBe("sanity/network-error");
      expect(netRes.error?.retryable).toBe(true);

      const fetchMalformed = vi.fn(async () =>
        makeJsonResponse(200, { ok: true, status: "available", isConfigured: true })
      );
      const malformedRes = await getSanityAnnouncements({
        fetchImpl: fetchMalformed as unknown as typeof fetch,
      });
      expect(malformedRes.status).toBe("error");
      expect(malformedRes.error?.code).toBe("sanity/invalid-response");

      const httpCases: Array<{
        httpStatus: number;
        expectedCode: string;
        expectedRetryable: boolean;
      }> = [
        { httpStatus: 401, expectedCode: "sanity/unauthorized", expectedRetryable: false },
        { httpStatus: 403, expectedCode: "sanity/forbidden", expectedRetryable: false },
        { httpStatus: 429, expectedCode: "sanity/rate-limited", expectedRetryable: true },
        { httpStatus: 500, expectedCode: "sanity/upstream-error", expectedRetryable: true },
        { httpStatus: 502, expectedCode: "sanity/upstream-error", expectedRetryable: true },
        { httpStatus: 503, expectedCode: "sanity/upstream-error", expectedRetryable: true },
      ];

      for (const tc of httpCases) {
        const fetchMock = vi.fn(async () =>
          makeJsonResponse(tc.httpStatus, {
            ok: false,
            error: `Upstream error ${tc.httpStatus}`,
          })
        );
        const res = await getSanityAnnouncements({
          fetchImpl: fetchMock as unknown as typeof fetch,
        });
        expect(res.status).toBe("error");
        expect(res.featured).toEqual([]);
        expect(res.footer).toEqual([]);
        expect(res.announcements).toEqual([]);
        expect(res.error?.code).toBe(tc.expectedCode);
        expect(res.error?.httpStatus).toBe(tc.httpStatus);
        expect(res.error?.retryable).toBe(tc.expectedRetryable);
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

    it("déclare sanity_cms opérationnel après intégration du module SA-02", () => {
      expect(SA04_PENDING_DEVELOPMENT_SECTION_IDS).not.toContain("sanity_cms");
      expect(getSupabaseSuperAdminSection("sanity_cms").availability).toBe(
        "operational_sa04"
      );
    });
  });
});
