import express, { type Request, type Response, type NextFunction } from "express";
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createClientAnnouncementRouter } from "../../server/clientAnnouncementRoutes.js";
import type { AnnouncementSummary } from "../../server/sanityAnnouncementService.js";
import type { SupabaseAuthRequest } from "../../server/supabaseAuth.js";

const userId = "11111111-1111-4111-8111-111111111111";
const session = {
  provider: "supabase", userId, email: "client@example.test", emailConfirmed: true,
  emailConfirmedAt: "2026-12-01T00:00:00.000Z", role: "client", status: "active",
  isSuperAdmin: false, tokenExp: 1_900_000_000, tokenIat: 1_800_000_000,
  profile: { id: userId, accountType: "pro" },
} as unknown as NonNullable<SupabaseAuthRequest["supabaseSession"]>;

const base: AnnouncementSummary = {
  id: "client-notice-1", revision: "rev-1", title: "Maintenance planifiée",
  slug: "maintenance-planifiee", tag: "maintenance",
  content: "Une maintenance planifiée aura lieu prochainement.",
  status: "published", nativeState: "published", publishedAt: new Date().toISOString(),
  distribution: { channels: ["client_notification"], audience: { type: "all" }, priority: "important" },
  editorialMedia: { images: [], attachments: [] },
};
const servers: Array<{ closeAllConnections(): void; close(callback: () => void): void }> = [];

function createSupabaseMock(receipts: Array<{ announcement_id: string; read_at: string | null }> = []) {
  const upsert = vi.fn(async () => ({ data: null, error: null }));
  const select = vi.fn(() => ({
    eq: vi.fn(() => ({
      in: vi.fn(async () => ({ data: receipts, error: null })),
    })),
  }));
  const from = vi.fn(() => ({ select, upsert }));
  return { client: { from } as unknown as SupabaseClient, from, select, upsert };
}

function createApp(items: AnnouncementSummary[] = [base], receipts: Array<{ announcement_id: string; read_at: string | null }> = []) {
  const db = createSupabaseMock(receipts);
  const app = express();
  const auth = (req: Request, _res: Response, next: NextFunction) => {
    (req as SupabaseAuthRequest).supabaseSession = session;
    next();
  };
  app.use("/api/client/notifications", createClientAnnouncementRouter({
    service: { listPublishedAnnouncements: vi.fn(async () => items) },
    getAdminClient: () => db.client,
    authMiddleware: auth,
  }));
  return { app, db };
}

async function request(app: express.Express, path = "/", init: RequestInit = {}) {
  const server = app.listen(0);
  servers.push(server);
  await new Promise<void>((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Test server did not bind a TCP port.");
  const response = await fetch(`http://127.0.0.1:${address.port}/api/client/notifications${path}`, init);
  return { response, body: await response.json() as Record<string, unknown> };
}

afterEach(() => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    server.close(() => undefined);
  }
});

describe("COM-04 — notifications SaaS sécurisées", () => {
  it("retourne les annonces du canal SaaS et l'état lu/non lu du seul utilisateur", async () => {
    const { app, db } = createApp([base], [{ announcement_id: base.id, read_at: "2026-12-16T08:00:00.000Z" }]);
    const { response, body } = await request(app);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(body).toMatchObject({
      ok: true, unreadCount: 0,
      notifications: [{ id: base.id, readAt: "2026-12-16T08:00:00.000Z", priority: "important" }],
    });
    expect(db.from).toHaveBeenCalledWith("announcement_notification_receipts");
    expect(db.select).toHaveBeenCalledWith("announcement_id, read_at");
  });

  it("filtre les annonces ciblées selon le compte et exclut les autres canaux", async () => {
    const proOnly = { ...base, id: "pro-only", distribution: { ...base.distribution, audience: { type: "plans" as const, plans: ["pro" as const] } } };
    const starterOnly = { ...base, id: "starter-only", distribution: { ...base.distribution, audience: { type: "plans" as const, plans: ["starter" as const] } } };
    const footer = { ...base, id: "footer-only", distribution: { ...base.distribution, channels: ["footer" as const] } };
    const { app } = createApp([proOnly, starterOnly, footer]);
    const { body } = await request(app);
    expect((body.notifications as Array<{ id: string }>).map((item) => item.id)).toEqual(["pro-only"]);
  });

  it("exclut les annonces archivées des notifications et des reçus utilisateur", async () => {
    const archived = { ...base, id: "archived-client-notice", archivedAt: "2026-12-15T10:00:00.000Z" };
    const { app, db } = createApp([base, archived]);
    const { response, body } = await request(app);
    expect(response.status).toBe(200);
    expect((body.notifications as Array<{ id: string }>).map((item) => item.id)).toEqual([base.id]);
    const archivedRead = await request(app, "/archived-client-notice/read", { method: "POST" });
    expect(archivedRead.response.status).toBe(404);
    expect(db.upsert).not.toHaveBeenCalled();
  });

  it("marque une notification éligible comme lue pour l'utilisateur authentifié", async () => {
    const { app, db } = createApp();
    const { response, body } = await request(app, `/${base.id}/read`, { method: "POST" });
    expect(response.status).toBe(200);
    expect(body).toMatchObject({ ok: true, announcementId: base.id });
    expect(db.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ user_id: userId, announcement_id: base.id, read_at: expect.any(String) }),
      { onConflict: "user_id,announcement_id" },
    );
  });

  it("refuse un identifiant invalide et ne crée pas de reçu pour une annonce non éligible", async () => {
    const { app, db } = createApp();
    const invalid = await request(app, "/bad%2Fid/read", { method: "POST" });
    expect(invalid.response.status).toBe(400);
    const missing = await request(app, "/not-a-notification/read", { method: "POST" });
    expect(missing.response.status).toBe(404);
    expect(db.upsert).not.toHaveBeenCalled();
  });

  it("marque toutes les annonces éligibles comme lues", async () => {
    const second = { ...base, id: "client-notice-2", slug: "second-notice" };
    const { app, db } = createApp([base, second]);
    const { response, body } = await request(app, "/read-all", { method: "POST" });
    expect(response.status).toBe(200);
    expect(body).toMatchObject({ ok: true, updatedCount: 2 });
    expect(db.upsert).toHaveBeenCalledWith(
      expect.arrayContaining([
        expect.objectContaining({ user_id: userId, announcement_id: base.id }),
        expect.objectContaining({ user_id: userId, announcement_id: second.id }),
      ]),
      { onConflict: "user_id,announcement_id" },
    );
  });
});
