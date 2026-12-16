import express from "express";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createSanityAnnouncementPublicRouter } from "../../server/sanityAnnouncementPublicRoutes.js";
import type { AnnouncementSummary } from "../../server/sanityAnnouncementService.js";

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

async function request(
  app: express.Express,
  path = "/api/public/announcements"
): Promise<{ response: globalThis.Response; body: Record<string, unknown> }> {
  const server = app.listen(0);
  servers.push(server);
  await new Promise<void>((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Test server did not bind a TCP port.");
  const response = await fetch(`http://127.0.0.1:${address.port}${path}`);
  return { response, body: await response.json() as Record<string, unknown> };
}

function createApp(
  listPublishedAnnouncements: () => Promise<AnnouncementSummary[]> = vi.fn(async () => [published]),
  now: () => Date = () => new Date("2026-12-16T12:00:00.000Z")
) {
  const app = express();
  app.use("/api/public/announcements", createSanityAnnouncementPublicRouter({
    service: { listPublishedAnnouncements },
    now,
  }));
  return { app, listPublishedAnnouncements };
}

afterEach(() => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    server.close(() => undefined);
  }
});

describe("COM-03 — distribution publique des annonces marketing", () => {
  it("préserve le canal footer par défaut et n'expose aucun identifiant interne", async () => {
    const { app, listPublishedAnnouncements } = createApp();
    const result = await request(app);
    expect(result.response.status).toBe(200);
    expect(result.response.headers.get("cache-control")).toContain("s-maxage=60");
    expect(result.body).toMatchObject({
      ok: true,
      channel: "footer",
      featured: [],
      footer: [{
        title: published.title,
        slug: published.slug,
        tag: "info",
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
    expect(item).toHaveProperty("priority", "normal");
    expect(item).toHaveProperty("images", []);
    expect(result.body.announcements).toEqual(result.body.footer);
    expect(item).not.toHaveProperty("distribution");
    expect(listPublishedAnnouncements).toHaveBeenCalledOnce();
  });

  it("retourne uniquement les annonces du canal marketing demandé", async () => {
    const rows: AnnouncementSummary[] = [
      { ...published, distribution: { ...published.distribution, channels: ["featured", "footer"] } },
      { ...published, id: "client-only", slug: "client-only", distribution: { ...published.distribution, channels: ["client_notification"] } },
    ];
    const { app } = createApp(async () => rows);
    const result = await request(app, "/api/public/announcements?channel=featured");
    expect(result.body).toMatchObject({
      ok: true,
      channel: "featured",
      announcements: [{ slug: published.slug }],
    });
  });

  it("exclut les annonces avant leur date de début et à partir de leur date de fin", async () => {
    const rows: AnnouncementSummary[] = [
      { ...published, slug: "future", distribution: { ...published.distribution, startsAt: "2026-12-16T13:00:00.000Z" } },
      { ...published, slug: "expired", distribution: { ...published.distribution, endsAt: "2026-12-16T12:00:00.000Z" } },
      { ...published, slug: "active", distribution: { ...published.distribution, startsAt: "2026-12-16T11:00:00.000Z", endsAt: "2026-12-16T13:00:00.000Z" } },
    ];
    const { app } = createApp(async () => rows);
    const result = await request(app);
    expect(result.body.announcements).toEqual([
      expect.objectContaining({ slug: "active" }),
    ]);
  });

  it("rejette tout canal inconnu sans interroger Sanity", async () => {
    const { app, listPublishedAnnouncements } = createApp();
    const result = await request(app, "/api/public/announcements?channel=client_notification");
    expect(result.response.status).toBe(400);
    expect(result.body).toMatchObject({ ok: false, code: "public/invalid-announcement-channel" });
    expect(listPublishedAnnouncements).not.toHaveBeenCalled();
  });

  it("retire toute entrée qui n'est pas explicitement publiée", async () => {
    const { app } = createApp(vi.fn(async (): Promise<AnnouncementSummary[]> => [
      published,
      { ...published, status: "draft" },
      { ...published, nativeState: "draft" },
    ]));
    const result = await request(app);
    expect(result.body.footer).toEqual([
      expect.objectContaining({ slug: published.slug }),
    ]);
  });

  it("sépare featured/footer et exclut les annonces hors période, ciblées par plan ou réservées au SaaS", async () => {
    const now = Date.now();
    const featured = {
      ...published,
      id: "featured-announcement",
      slug: "featured-announcement",
      distribution: { channels: ["featured" as const], audience: { type: "all" as const }, priority: "urgent" as const },
    };
    const future = {
      ...published,
      id: "future-announcement",
      slug: "future-announcement",
      distribution: { channels: ["featured" as const], startsAt: new Date(now + 86_400_000).toISOString(), audience: { type: "all" as const }, priority: "normal" as const },
    };
    const expired = {
      ...published,
      id: "expired-announcement",
      slug: "expired-announcement",
      distribution: { channels: ["footer" as const], endsAt: new Date(now - 86_400_000).toISOString(), audience: { type: "all" as const }, priority: "normal" as const },
    };
    const planTargeted = {
      ...published,
      id: "plan-announcement",
      slug: "plan-announcement",
      distribution: { channels: ["featured" as const], audience: { type: "plans" as const, plans: ["pro" as const] }, priority: "normal" as const },
    };
    const clientOnly = {
      ...published,
      id: "client-announcement",
      slug: "client-announcement",
      distribution: { channels: ["client_notification" as const], audience: { type: "all" as const }, priority: "normal" as const },
    };
    const { app } = createApp(vi.fn(async () => [published, featured, future, expired, planTargeted, clientOnly]));
    const result = await request(app);
    expect((result.body.featured as Array<Record<string, unknown>>).map((item) => item.slug)).toEqual(["featured-announcement"]);
    expect((result.body.footer as Array<Record<string, unknown>>).map((item) => item.slug)).toEqual([published.slug]);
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
    const app = express();
    app.use("/api/public/announcements", createSanityAnnouncementPublicRouter({
      service: {
        listPublishedAnnouncements: vi.fn(async () => [withImage]),
        resolveMediaAsset,
      },
    }));
    const result = await request(app);
    expect(result.body.footer).toEqual([
      expect.objectContaining({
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
    const { app } = createApp(vi.fn(async () => {
      throw new Error("private token must not be exposed");
    }));
    const result = await request(app);
    expect(result.response.status).toBe(503);
    expect(result.body).toEqual({
      ok: false,
      code: "public/announcements-unavailable",
      error: "Announcements are temporarily unavailable.",
    });
    expect(JSON.stringify(result.body)).not.toContain("private token");
  });

  it("n'expose aucune route d'écriture", async () => {
    const { app, listPublishedAnnouncements } = createApp();
    const server = app.listen(0);
    servers.push(server);
    await new Promise<void>((resolve, reject) => {
      server.once("listening", resolve);
      server.once("error", reject);
    });
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Test server did not bind a TCP port.");
    const response = await fetch(`http://127.0.0.1:${address.port}/api/public/announcements`, {
      method: "POST",
    });
    await response.text();
    expect(response.status).toBe(404);
    expect(listPublishedAnnouncements).not.toHaveBeenCalled();
  });
});
