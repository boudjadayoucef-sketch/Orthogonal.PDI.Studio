import express from "express";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createSanityAnnouncementPublicRouter } from "../../server/sanityAnnouncementPublicRoutes.js";
import type { AnnouncementSummary } from "../../server/sanityAnnouncementService.js";

const published = {
  id: "announcement-1",
  revision: "internal-revision",
  title: "Test de connexion Sanity",
  slug: "test-connexion-sanity",
  tag: "info" as const,
  content: "Annonce temporaire destinée à vérifier la connexion entre le Super Admin et Sanity.",
  status: "published" as const,
  author: "Orthogonal PD&I Studio",
  publishedAt: "2026-12-16T08:00:00.000Z",
  nativeState: "published" as const,
  draftRevision: "internal-draft-revision",
  publishedRevision: "internal-published-revision",
  distribution: { channels: ["footer" as const], audience: { type: "all" as const }, priority: "normal" as const },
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
  listPublishedAnnouncements: () => Promise<AnnouncementSummary[]> = vi.fn(async () => [published])
) {
  const app = express();
  app.use("/api/public/announcements", createSanityAnnouncementPublicRouter({
    service: { listPublishedAnnouncements },
  }));
  return { app, listPublishedAnnouncements };
}

afterEach(() => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    server.close(() => undefined);
  }
});

describe("S02-C4 — API publique des annonces Sanity", () => {
  it("expose uniquement les champs éditoriaux publiés sans identifiants internes", async () => {
    const { app, listPublishedAnnouncements } = createApp();
    const result = await request(app);
    expect(result.response.status).toBe(200);
    expect(result.response.headers.get("cache-control")).toContain("s-maxage=60");
    expect(result.body).toMatchObject({
      ok: true,
      announcements: [{
        title: published.title,
        slug: published.slug,
        tag: "info",
        content: published.content,
        author: published.author,
        publishedAt: published.publishedAt,
      }],
    });
    const item = (result.body.announcements as Array<Record<string, unknown>>)[0];
    expect(item).not.toHaveProperty("id");
    expect(item).not.toHaveProperty("revision");
    expect(item).not.toHaveProperty("draftRevision");
    expect(item).not.toHaveProperty("publishedRevision");
    expect(listPublishedAnnouncements).toHaveBeenCalledOnce();
  });

  it("retire toute entrée qui n'est pas explicitement publiée", async () => {
    const { app } = createApp(vi.fn(async (): Promise<AnnouncementSummary[]> => [
      published,
      { ...published, status: "draft" },
      { ...published, nativeState: "draft" },
    ]));
    const result = await request(app);
    expect(result.body.announcements).toEqual([
      expect.objectContaining({ slug: published.slug }),
    ]);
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
