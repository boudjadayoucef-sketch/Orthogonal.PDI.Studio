import express from "express";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getSanityAnnouncements } from "../../lib/sanity.js";
import { createSanityAnnouncementPublicRouter } from "../../server/sanityAnnouncementPublicRoutes.js";
import type { AnnouncementSummary } from "../../server/sanityAnnouncementService.js";
import { SanityServerError } from "../../server/sanityClient.js";

const published: AnnouncementSummary = {
  id: "announcement-1",
  revision: "internal-revision",
  title: "Test de connexion Sanity",
  slug: "test-connexion-sanity",
  tag: "info",
  content: "Annonce temporaire destinée à vérifier la connexion entre le Super Admin et Sanity.",
  status: "published",
  author: "Orthogonal PD&I Studio",
  publishedAt: "2026-12-16T08:00:00.000Z",
  nativeState: "published",
  draftRevision: "internal-draft-revision",
  publishedRevision: "internal-published-revision",
  distribution: {
    channels: ["footer"],
    audience: { type: "all" },
    priority: "normal",
  },
  editorialMedia: { images: [], attachments: [] },
};

const servers: Array<{ close(callback: (error?: Error) => void): void; closeAllConnections(): void }> = [];

async function startServer(app: express.Express): Promise<string> {
  const server = app.listen(0);
  servers.push(server);
  await new Promise<void>((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Test server did not bind a TCP port.");
  return `http://127.0.0.1:${address.port}`;
}

async function request(
  app: express.Express,
  path = "/api/public/announcements"
): Promise<{ response: globalThis.Response; body: Record<string, unknown> }> {
  const baseUrl = await startServer(app);
  const response = await fetch(`${baseUrl}${path}`);
  return { response, body: await response.json() as Record<string, unknown> };
}

function createApp(
  listPublishedAnnouncements: () => Promise<AnnouncementSummary[]> = vi.fn(async () => [published]),
  resolveMediaAsset: (assetId: string) => Promise<{
    readonly assetId: string;
    readonly kind: "image" | "document";
    readonly url: string;
    readonly mimeType?: string;
    readonly filename?: string;
  } | null> = vi.fn(async () => null)
) {
  const app = express();
  app.use("/api/public/announcements", createSanityAnnouncementPublicRouter({
    service: { listPublishedAnnouncements, resolveMediaAsset },
  }));
  return { app, listPublishedAnnouncements, resolveMediaAsset };
}

afterEach(() => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    server.close(() => undefined);
  }
});

describe("COM-03 — distribution publique des annonces marketing", () => {
  it("préserve le canal footer par défaut, le contrat canonique et n'expose aucun identifiant interne", async () => {
    const { app, listPublishedAnnouncements } = createApp();
    const result = await request(app);
    expect(result.response.status).toBe(200);
    expect(result.response.headers.get("cache-control")).toContain("s-maxage=60");
    expect(result.body).toMatchObject({
      ok: true,
      status: "available",
      isConfigured: true,
      featured: [],
      footer: [{
        title: published.title,
        slug: published.slug,
        tag: "info",
        status: "published",
        content: published.content,
        author: published.author,
        publishedAt: published.publishedAt,
      }],
    });
    const item = (result.body.footer as Array<Record<string, unknown>>)[0];
    expect(item).not.toHaveProperty("id");
    expect(item).not.toHaveProperty("revision");
    expect(item).not.toHaveProperty("draftRevision");
    expect(item).not.toHaveProperty("publishedRevision");
    expect(item).not.toHaveProperty("distribution");
    expect(item).not.toHaveProperty("nativeState");
    expect(item).not.toHaveProperty("archivedAt");
    expect(item).toHaveProperty("status", "published");
    expect(item).toHaveProperty("priority", "normal");
    expect(item).toHaveProperty("images", []);
    expect(result.body.announcements).toEqual(result.body.footer);
    expect(listPublishedAnnouncements).toHaveBeenCalledOnce();
  });

  it("sépare featured/footer et respecte l'ordre de priorité éditoriale", async () => {
    const featured = {
      ...published,
      id: "featured-announcement",
      slug: "featured-announcement",
      distribution: {
        channels: ["featured", "footer"] as const,
        audience: { type: "all" as const },
        priority: "urgent" as const,
      },
    };
    const normal = {
      ...published,
      id: "normal-featured",
      slug: "normal-featured",
      distribution: {
        channels: ["featured"] as const,
        audience: { type: "all" as const },
        priority: "normal" as const,
      },
    };
    const { app } = createApp(async () => [normal, featured]);
    const result = await request(app);
    expect(result.body.status).toBe("available");
    expect(result.body.isConfigured).toBe(true);
    expect((result.body.featured as Array<Record<string, unknown>>).map((item) => item.slug))
      .toEqual(["featured-announcement", "normal-featured"]);
    expect((result.body.footer as Array<Record<string, unknown>>).map((item) => item.slug))
      .toEqual(["featured-announcement"]);
  });

  it("exclut les annonces hors période, ciblées par plan ou réservées au SaaS", async () => {
    const future = {
      ...published,
      slug: "future",
      distribution: {
        channels: ["featured"] as const,
        startsAt: new Date(Date.now() + 86_400_000).toISOString(),
        audience: { type: "all" as const },
        priority: "normal" as const,
      },
    };
    const expired = {
      ...published,
      slug: "expired",
      distribution: {
        channels: ["footer"] as const,
        endsAt: new Date(Date.now() - 86_400_000).toISOString(),
        audience: { type: "all" as const },
        priority: "normal" as const,
      },
    };
    const planTargeted = {
      ...published,
      slug: "plan-targeted",
      distribution: {
        channels: ["featured"] as const,
        audience: { type: "plans" as const, plans: ["pro"] as const },
        priority: "normal" as const,
      },
    };
    const clientOnly = {
      ...published,
      slug: "client-only",
      distribution: {
        channels: ["client_notification"] as const,
        audience: { type: "all" as const },
        priority: "normal" as const,
      },
    };
    const { app } = createApp(async () => [published, future, expired, planTargeted, clientOnly]);
    const result = await request(app);
    expect((result.body.featured as unknown[])).toHaveLength(0);
    expect((result.body.footer as Array<Record<string, unknown>>).map((item) => item.slug))
      .toEqual([published.slug]);
  });

  it("exclut les annonces archivées du flux Marketing public", async () => {
    const archived = { ...published, id: "archived-announcement", archivedAt: "2026-12-15T10:00:00.000Z" };
    const { app } = createApp(async () => [published, archived]);
    const result = await request(app);
    expect((result.body.footer as Array<Record<string, unknown>>).map((item) => item.slug))
      .toEqual([published.slug]);
    expect(JSON.stringify(result.body)).not.toContain("archived-announcement");
  });

  it("retire toute entrée qui n'est pas explicitement publiée ou porte un identifiant drafts.*", async () => {
    const { app } = createApp(async () => [
      published,
      { ...published, slug: "draft-status", status: "draft" },
      { ...published, slug: "draft-native", nativeState: "draft" },
      { ...published, id: "drafts.leaked-id", slug: "draft-prefix-id" },
    ]);
    const result = await request(app);
    expect(result.body.footer).toEqual([
      expect.objectContaining({ slug: published.slug, status: "published" }),
    ]);
    expect(JSON.stringify(result.body)).not.toContain("drafts.leaked-id");
    expect(JSON.stringify(result.body)).not.toContain("draft-status");
    expect(JSON.stringify(result.body)).not.toContain("draft-native");
  });

  it("retourne un état 'empty' propre lorsqu'aucune annonce publiée n'est disponible", async () => {
    const { app } = createApp(async () => []);
    const result = await request(app);
    expect(result.response.status).toBe(200);
    expect(result.body).toEqual({
      ok: true,
      status: "empty",
      isConfigured: true,
      featured: [],
      footer: [],
      announcements: [],
    });
  });

  it("retourne un état 'unconfigured' contrôlé sans fuite de secret si Sanity n'est pas configuré", async () => {
    const { app } = createApp(async () => {
      throw new SanityServerError({
        code: "sanity/unconfigured",
        httpStatus: 503,
        retryable: false,
        message: "SANITY_PROJECT_ID and SANITY_DATASET are not configured.",
      });
    });
    const result = await request(app);
    expect(result.response.status).toBe(200);
    expect(result.response.headers.get("cache-control")).toBe("no-store");
    expect(result.body).toEqual({
      ok: true,
      status: "unconfigured",
      isConfigured: false,
      featured: [],
      footer: [],
      announcements: [],
    });
    expect(JSON.stringify(result.body)).not.toContain("SANITY_PROJECT_ID");
  });

  it("résout les assets image Sanity autorisés et conserve les textes alternatifs", async () => {
    const withImage = {
      ...published,
      editorialMedia: {
        images: [{ assetId: "image-asset-1", kind: "image" as const, alt: "Vue du studio", caption: "Aperçu" }],
        attachments: [],
      },
    };
    const resolveMediaAsset = vi.fn(async () => ({
      assetId: "image-asset-1",
      kind: "image" as const,
      url: "https://cdn.sanity.io/images/project/production/image-asset-1.png",
    }));
    const { app } = createApp(async () => [withImage], resolveMediaAsset);
    const result = await request(app);
    expect(result.body.footer).toEqual([
      expect.objectContaining({
        status: "published",
        images: [{
          url: "https://cdn.sanity.io/images/project/production/image-asset-1.png",
          alt: "Vue du studio",
          caption: "Aperçu",
        }],
      }),
    ]);
    expect(resolveMediaAsset).toHaveBeenCalledWith("image-asset-1");
  });

  it("retourne une erreur publique générique sans détail interne si Sanity est indisponible", async () => {
    const { app } = createApp(async () => {
      throw new Error("private token must not be exposed");
    });
    const result = await request(app);
    expect(result.response.status).toBe(503);
    expect(result.response.headers.get("cache-control")).toBe("no-store");
    expect(result.body).toEqual({
      ok: false,
      code: "public/announcements-unavailable",
      error: "Announcements are temporarily unavailable.",
    });
    expect(JSON.stringify(result.body)).not.toContain("private token");
  });

  it("est 100 % compatible de bout en bout avec le client public src/lib/sanity.ts", async () => {
    const featuredOnly: AnnouncementSummary = {
      ...published,
      id: "featured-only-1",
      slug: "annonce-a-la-une",
      title: "Mise à jour majeure à la Une",
      tag: "feature",
      distribution: {
        channels: ["featured"],
        audience: { type: "all" },
        priority: "urgent",
      },
    };

    const { app } = createApp(async () => [featuredOnly, published]);
    const baseUrl = await startServer(app);
    const clientRes = await getSanityAnnouncements({
      endpoint: `${baseUrl}/api/public/announcements`,
    });

    expect(clientRes.status).toBe("available");
    expect(clientRes.isConfigured).toBe(true);
    expect(clientRes.error).toBeNull();
    expect(clientRes.featured).toHaveLength(1);
    expect(clientRes.featured[0]).toMatchObject({
      slug: "annonce-a-la-une",
      tag: "feature",
      status: "published",
      priority: "urgent",
    });
    expect(clientRes.featured[0]).not.toHaveProperty("id");
    expect(clientRes.footer).toHaveLength(1);
    expect(clientRes.footer[0]).toMatchObject({
      slug: published.slug,
      tag: "info",
      status: "published",
      priority: "normal",
    });
    expect(clientRes.announcements).toEqual(clientRes.footer);
  });

  it("n'expose aucune route d'écriture", async () => {
    const { app, listPublishedAnnouncements } = createApp();
    const baseUrl = await startServer(app);
    const response = await fetch(`${baseUrl}/api/public/announcements`, {
      method: "POST",
    });
    await response.text();
    expect(response.status).toBe(404);
    expect(listPublishedAnnouncements).not.toHaveBeenCalled();
  });
});
