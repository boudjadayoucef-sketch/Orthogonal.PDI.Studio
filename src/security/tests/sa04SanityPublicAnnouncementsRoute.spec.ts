import type { Request, Response } from "express";
import { describe, expect, it, vi } from "vitest";
import {
  createSanityPublicAnnouncementsHandler,
  SANITY_PUBLIC_ANNOUNCEMENTS_QUERY,
} from "../../server/sanityPublicAnnouncementsRoute";
import type { SanityGateway } from "../../server/sanityClient";

function createResponseHarness() {
  const state: {
    statusCode: number;
    headers: Record<string, string>;
    body: unknown;
  } = { statusCode: 200, headers: {}, body: null };

  const response = {
    setHeader(name: string, value: string) {
      state.headers[name] = value;
      return response;
    },
    status(code: number) {
      state.statusCode = code;
      return response;
    },
    json(body: unknown) {
      state.body = body;
      return response;
    },
  };

  return { state, response: response as unknown as Response };
}

function createGateway(
  config: Record<string, unknown>,
  queryResult: unknown = []
): SanityGateway {
  return {
    getConfigStatus: vi.fn(() => config),
    queryPublic: vi.fn(async () => queryResult),
  } as unknown as SanityGateway;
}

async function invoke(gateway: SanityGateway) {
  const harness = createResponseHarness();
  const handler = createSanityPublicAnnouncementsHandler(() => gateway);
  await handler({} as Request, harness.response, vi.fn());
  return harness.state;
}

describe("SA-04 Lot 04-B2-C.1 — proxy public annonces Sanity", () => {
  it("interroge uniquement les annonces de type announcement avec statut éditorial published, triées et limitées", () => {
    expect(SANITY_PUBLIC_ANNOUNCEMENTS_QUERY).toContain('_type == "announcement"');
    expect(SANITY_PUBLIC_ANNOUNCEMENTS_QUERY).toContain('status == "published"');
    expect(SANITY_PUBLIC_ANNOUNCEMENTS_QUERY).toContain("order(publishedAt desc)");
    expect(SANITY_PUBLIC_ANNOUNCEMENTS_QUERY).toContain("[0...50]");
  });

  it("retourne un état unconfigured sans appeler Sanity", async () => {
    const gateway = createGateway({ status: "unconfigured", canReadPublic: false });
    const result = await invoke(gateway);

    expect(result.statusCode).toBe(200);
    expect(result.body).toMatchObject({
      ok: true,
      status: "unconfigured",
      isConfigured: false,
      announcements: [],
    });
    expect(gateway.queryPublic).not.toHaveBeenCalled();
    expect(result.headers["Cache-Control"]).toBe("no-store");
  });

  it("retourne uniquement la projection publique normalisée et rejette les brouillons/champs invalides", async () => {
    const gateway = createGateway(
      { status: "token_missing", canReadPublic: true },
      [
        {
          _id: "announcement-01",
          title: "Nouvelle version du moteur",
          slug: "nouvelle-version-moteur",
          tag: "feature",
          status: "published",
          content: "Le moteur de routage reçoit une amélioration importante.",
          author: "Équipe PD&I",
          publishedAt: "2026-12-10T10:00:00Z",
          _rev: "internal-revision",
          secret: "must-not-leak",
        },
        {
          _id: "announcement-draft",
          title: "Annonce brouillon",
          slug: "annonce-brouillon",
          tag: "info",
          status: "draft",
          content: "Ce contenu ne doit jamais être public.",
        },
        {
          _id: "drafts.announcement-02",
          title: "Brouillon Sanity",
          slug: "brouillon-sanity",
          tag: "info",
          status: "published",
          content: "Un document draft natif doit être rejeté.",
        },
      ]
    );
    const result = await invoke(gateway);

    expect(result.statusCode).toBe(200);
    expect(result.body).toMatchObject({
      ok: true,
      status: "available",
      isConfigured: true,
      announcements: [
        {
          id: "announcement-01",
          title: "Nouvelle version du moteur",
          slug: "nouvelle-version-moteur",
          status: "published",
        },
      ],
    });
    expect(JSON.stringify(result.body)).not.toContain("internal-revision");
    expect(JSON.stringify(result.body)).not.toContain("must-not-leak");
    expect(gateway.queryPublic).toHaveBeenCalledOnce();
    expect(gateway.queryPublic).toHaveBeenCalledWith(
      SANITY_PUBLIC_ANNOUNCEMENTS_QUERY
    );
  });

  it("refuse la lecture si la configuration est invalide", async () => {
    const gateway = createGateway({ status: "misconfigured", canReadPublic: false });
    const result = await invoke(gateway);

    expect(result.statusCode).toBe(503);
    expect(result.body).toMatchObject({
      ok: false,
      isConfigured: false,
      code: "sanity/misconfigured",
    });
    expect(gateway.queryPublic).not.toHaveBeenCalled();
  });

  it("renvoie empty si aucune annonce publiée valide n'existe", async () => {
    const gateway = createGateway(
      { status: "configured", canReadPublic: true },
      []
    );
    const result = await invoke(gateway);

    expect(result.statusCode).toBe(200);
    expect(result.body).toMatchObject({
      ok: true,
      status: "empty",
      isConfigured: true,
      announcements: [],
    });
  });

  it("masque les erreurs inattendues sans exposer leur message interne", async () => {
    const gateway = {
      getConfigStatus: () => ({ status: "configured", canReadPublic: true }),
      queryPublic: vi.fn(async () => {
        throw new Error("private internal details");
      }),
    } as unknown as SanityGateway;
    const result = await invoke(gateway);

    expect(result.statusCode).toBe(503);
    expect(JSON.stringify(result.body)).not.toContain("private internal details");
    expect(result.body).toMatchObject({
      ok: false,
      code: "sanity/upstream-error",
      retryable: true,
    });
  });
});
