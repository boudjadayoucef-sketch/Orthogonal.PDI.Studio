import express, { type NextFunction, type Request, type Response as ExpressResponse } from "express";
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createSanityAnnouncementAdminRouter,
  type SanityAnnouncementAdminRouterOptions,
} from "../../server/sanityAnnouncementAdminRoutes.js";
import type {
  AnnouncementSummary,
  SanityAnnouncementService,
} from "../../server/sanityAnnouncementService.js";
import {
  recordSupabaseAdminAuditEvent,
  SupabaseAdminAuditError,
} from "../../server/supabaseAdminAudit.js";
import type { SupabaseAuthRequest, SupabaseVerifiedSession } from "../../server/supabaseAuth.js";

vi.mock("../../server/supabaseAdminAudit.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../server/supabaseAdminAudit.js")>();
  return {
    ...actual,
    recordSupabaseAdminAuditEvent: vi.fn(),
  };
});

const session = {
  provider: "supabase",
  userId: "11111111-1111-4111-8111-111111111111",
  email: "admin@example.test",
  emailConfirmed: true,
  emailConfirmedAt: "2026-12-01T00:00:00.000Z",
  role: "super_admin",
  status: "active",
  isSuperAdmin: true,
  tokenExp: 1_900_000_000,
  tokenIat: 1_800_000_000,
  profile: { name: "Test Admin" },
} as unknown as SupabaseVerifiedSession;

const announcement: AnnouncementSummary = {
  id: "announcement-1",
  revision: "rev-1",
  title: "Annonce de test",
  slug: "annonce-de-test",
  tag: "info",
  content: "Contenu éditorial suffisamment long pour le test HTTP.",
  status: "draft",
  nativeState: "draft",
  distribution: { channels: ["footer"], audience: { type: "all" }, priority: "normal" },
  editorialMedia: { images: [], attachments: [] },
};

const auditMock = vi.mocked(recordSupabaseAdminAuditEvent);
const openServers: Array<{ close(callback: (error?: Error) => void): void }> = [];

function createService(): SanityAnnouncementService {
  return {
    listAnnouncements: vi.fn(async () => [announcement]),
    resolveMediaAsset: vi.fn(async (assetId: string) => ({ assetId, kind: "image" as const, url: "https://cdn.sanity.io/images/test/production/image-test.jpg" })),
    listPublishedAnnouncements: vi.fn(async () => [announcement]),
    getAnnouncement: vi.fn(async (id: string) =>
      id === announcement.id ? announcement : null
    ),
    createAnnouncementDraft: vi.fn(async () => announcement),
    updateAnnouncementDraft: vi.fn(async () => announcement),
    publishAnnouncement: vi.fn(async () => ({
      transactionId: "tx-publish",
      documentIds: [announcement.id],
    })),
    unpublishAnnouncement: vi.fn(async () => ({
      transactionId: "tx-unpublish",
      documentIds: [announcement.id],
    })),
    archiveAnnouncement: vi.fn(async () => ({ ...announcement, status: "published" as const, nativeState: "published" as const, archivedAt: "2026-12-16T12:00:00.000Z" })),
    restoreAnnouncement: vi.fn(async () => ({ ...announcement, status: "published" as const, nativeState: "published" as const })),
    deleteAnnouncement: vi.fn(async () => ({
      transactionId: "tx-delete",
      documentIds: [announcement.id],
    })),
    archiveAnnouncement: vi.fn(async () => ({ ...announcement, status: "published" as const, nativeState: "published" as const, archivedAt: "2026-12-16T12:00:00.000Z" })),
    restoreAnnouncement: vi.fn(async () => ({ ...announcement, status: "published" as const, nativeState: "published" as const, archivedAt: undefined })),
  };
}

function pass(_req: Request, _res: ExpressResponse, next: NextFunction) {
  next();
}

function createApp(
  overrides: Partial<SanityAnnouncementAdminRouterOptions> = {},
  middleware: {
    auth?: express.RequestHandler;
    superAdmin?: express.RequestHandler;
    capability?: express.RequestHandler;
  } = {}
) {
  const service = overrides.service ?? createService();
  const getAdminClient = overrides.getAdminClient ?? vi.fn(() => ({} as SupabaseClient));
  const app = express();
  app.use(express.json());
  app.use(
    "/api/admin/sanity/announcements",
    createSanityAnnouncementAdminRouter({
      service,
      getAdminClient,
      authMiddleware: middleware.auth ?? ((req, _res, next) => {
        (req as SupabaseAuthRequest).supabaseSession = session;
        next();
      }),
      superAdminMiddleware: middleware.superAdmin ?? pass,
      capabilityMiddleware: middleware.capability ?? pass,
    })
  );
  return { app, service, getAdminClient };
}

async function request(
  app: express.Express,
  path: string,
  init: RequestInit = {}
): Promise<{ response: globalThis.Response; body: Record<string, unknown> }> {
  const server = app.listen(0);
  openServers.push(server);
  await new Promise<void>((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Test server did not bind a TCP port.");
  const headers = new Headers(init.headers);
  if (init.body && !headers.has("content-type")) {
    headers.set("content-type", "application/json");
  }
  const response = await fetch(`http://127.0.0.1:${address.port}${path}`, {
    ...init,
    headers,
  });
  const body = await response.json() as Record<string, unknown>;
  return { response, body };
}

afterEach(() => {
  vi.clearAllMocks();
  for (const server of openServers.splice(0)) {
    server.close(() => undefined);
  }
});

describe("S02-C2 — routes HTTP d’administration des annonces Sanity", () => {
  it("résout les aperçus médias via une route authentifiée et sans cache", async () => {
    const { app, service } = createApp();
    const result = await request(app, "/api/admin/sanity/announcements/assets/image-test-123-jpg");
    expect(result.response.status).toBe(200);
    expect(result.response.headers.get("cache-control")).toBe("no-store");
    expect(result.body).toMatchObject({
      ok: true,
      asset: { assetId: "image-test-123-jpg", kind: "image", url: "https://cdn.sanity.io/images/test/production/image-test.jpg" },
    });
    expect(service.resolveMediaAsset).toHaveBeenCalledWith("image-test-123-jpg");
  });


  it("protège toutes les routes par authentification, Super Admin et capacité", async () => {
    const auth = vi.fn((_req: Request, res: ExpressResponse) =>
      res.status(401).json({ code: "auth/missing-token" })
    );
    const authDenied = createApp({}, { auth });
    const denied = await request(authDenied.app, "/api/admin/sanity/announcements");
    expect(denied.response.status).toBe(401);
    expect(auth).toHaveBeenCalledOnce();

    const superAdmin = vi.fn((_req: Request, res: ExpressResponse) =>
      res.status(403).json({ code: "auth/super-admin-required" })
    );
    const roleDenied = createApp({}, { superAdmin });
    const roleResult = await request(roleDenied.app, "/api/admin/sanity/announcements");
    expect(roleResult.response.status).toBe(403);
    expect(superAdmin).toHaveBeenCalledOnce();

    const capability = vi.fn((_req: Request, res: ExpressResponse) =>
      res.status(403).json({ code: "admin/capability-denied" })
    );
    const capabilityDenied = createApp({}, { capability });
    const capabilityResult = await request(capabilityDenied.app, "/api/admin/sanity/announcements");
    expect(capabilityResult.response.status).toBe(403);
    expect(capability).toHaveBeenCalledOnce();
  });

  it("liste les annonces et impose Cache-Control no-store", async () => {
    const { app, service } = createApp();
    const { response, body } = await request(app, "/api/admin/sanity/announcements");
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(body).toMatchObject({ ok: true, announcements: [announcement] });
    expect(service.listAnnouncements).toHaveBeenCalledOnce();
  });

  it("retourne une annonce ou 404 si elle est absente", async () => {
    const { app, service } = createApp();
    const found = await request(app, "/api/admin/sanity/announcements/announcement-1");
    expect(found.response.status).toBe(200);
    expect(found.body).toMatchObject({ ok: true, announcement });

    const missing = await request(app, "/api/admin/sanity/announcements/missing-1");
    expect(missing.response.status).toBe(404);
    expect(missing.body.code).toBe("sanity/announcement-not-found");
    expect(service.getAnnouncement).toHaveBeenCalledWith("missing-1");
  });

  it("crée un brouillon et audite l’acteur issu de la session vérifiée", async () => {
    const { app, service, getAdminClient } = createApp();
    const result = await request(app, "/api/admin/sanity/announcements", {
      method: "POST",
      body: JSON.stringify({
        title: announcement.title,
        slug: announcement.slug,
        tag: announcement.tag,
        content: announcement.content,
      }),
    });
    expect(result.response.status).toBe(201);
    expect(result.body).toMatchObject({ ok: true, announcement });
    expect(service.createAnnouncementDraft).toHaveBeenCalledOnce();
    expect(getAdminClient).toHaveBeenCalled();
    expect(auditMock).toHaveBeenNthCalledWith(
      1,
      expect.anything(),
      expect.objectContaining({
        actorSession: session,
        action: "sanity_announcement_create_requested",
        resourceType: "sanity_announcement",
        capability: "admin.content_communications.manage",
        outcome: "success",
      })
    );
    expect(auditMock).toHaveBeenNthCalledWith(
      2,
      expect.anything(),
      expect.objectContaining({
        actorSession: session,
        action: "sanity_announcement_create_completed",
        resourceType: "sanity_announcement",
        resourceId: announcement.id,
        outcome: "success",
      })
    );
  });

  it("refuse toute identité d’acteur fournie par le client", async () => {
    const { app, service } = createApp();
    const headerOverride = await request(app, "/api/admin/sanity/announcements", {
      method: "POST",
      headers: { "x-pdi-actor-id": session.userId },
      body: JSON.stringify({ title: announcement.title }),
    });
    expect(headerOverride.response.status).toBe(403);
    expect(headerOverride.body.code).toBe("admin/forbidden-client-actor-override");

    const bodyOverride = await request(app, "/api/admin/sanity/announcements", {
      method: "POST",
      body: JSON.stringify({
        title: announcement.title,
        actorUserId: "22222222-2222-4222-8222-222222222222",
      }),
    });
    expect(bodyOverride.response.status).toBe(403);
    expect(service.createAnnouncementDraft).not.toHaveBeenCalled();
    expect(auditMock).not.toHaveBeenCalled();
  });

  it("transmet la révision attendue lors de la modification", async () => {
    const { app, service } = createApp();
    const result = await request(app, "/api/admin/sanity/announcements/announcement-1", {
      method: "PATCH",
      body: JSON.stringify({
        ifRevisionId: "rev-expected",
        title: "Titre modifié",
      }),
    });
    expect(result.response.status).toBe(200);
    expect(service.updateAnnouncementDraft).toHaveBeenCalledWith(
      "announcement-1",
      { title: "Titre modifié" },
      "rev-expected"
    );
  });

  it("refuse un patch sans révision et ne masque pas les conflits", async () => {
    const { app, service } = createApp();
    vi.mocked(service.updateAnnouncementDraft).mockRejectedValueOnce(
      new TypeError("Une révision Sanity valide est obligatoire.")
    );
    const missingRevision = await request(app, "/api/admin/sanity/announcements/announcement-1", {
      method: "PATCH",
      body: JSON.stringify({ title: "Titre modifié" }),
    });
    expect(missingRevision.response.status).toBe(400);

    vi.mocked(service.updateAnnouncementDraft).mockRejectedValueOnce(
      Object.assign(new Error("revision conflict"), { statusCode: 409 })
    );
    const conflict = await request(app, "/api/admin/sanity/announcements/announcement-1", {
      method: "PATCH",
      body: JSON.stringify({ ifRevisionId: "stale-rev", title: "Titre modifié" }),
    });
    expect(conflict.response.status).toBe(409);
    expect(conflict.body.code).toBe("sanity/revision-conflict");
  });

  it("publie et dépublie avec les identifiants de révision requis", async () => {
    const { app, service } = createApp();
    const published = await request(app, "/api/admin/sanity/announcements/announcement-1/publish", {
      method: "POST",
      body: JSON.stringify({
        ifDraftRevisionId: "rev-draft",
        ifPublishedRevisionId: "rev-published",
      }),
    });
    expect(published.response.status).toBe(200);
    expect(service.publishAnnouncement).toHaveBeenCalledWith(
      "announcement-1",
      "rev-draft",
      "rev-published"
    );

    const unpublished = await request(app, "/api/admin/sanity/announcements/announcement-1/unpublish", {
      method: "POST",
      body: JSON.stringify({ ifPublishedRevisionId: "rev-published" }),
    });
    expect(unpublished.response.status).toBe(200);
    expect(service.unpublishAnnouncement).toHaveBeenCalledWith(
      "announcement-1",
      "rev-published"
    );
  });

  it("archive et restaure avec révision attendue et audit fail-closed", async () => {
    const { app, service } = createApp();
    const archived = await request(app, "/api/admin/sanity/announcements/announcement-1/archive", {
      method: "POST",
      body: JSON.stringify({ ifPublishedRevisionId: "rev-published" }),
    });
    expect(archived.response.status).toBe(200);
    expect(service.archiveAnnouncement).toHaveBeenCalledWith("announcement-1", "rev-published");
    expect(auditMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ action: "sanity_announcement_archive_requested", resourceId: "announcement-1" })
    );

    const restored = await request(app, "/api/admin/sanity/announcements/announcement-1/restore", {
      method: "POST",
      body: JSON.stringify({ ifPublishedRevisionId: "rev-restored" }),
    });
    expect(restored.response.status).toBe(200);
    expect(service.restoreAnnouncement).toHaveBeenCalledWith("announcement-1", "rev-restored");
  });

  it("bloque l'archivage si l'audit préalable échoue", async () => {
    const { app, service } = createApp();
    auditMock.mockRejectedValueOnce(
      new SupabaseAdminAuditError("admin/audit-write-failed", 503, "Audit write failed.")
    );
    const result = await request(app, "/api/admin/sanity/announcements/announcement-1/archive", {
      method: "POST",
      body: JSON.stringify({ ifPublishedRevisionId: "rev-published" }),
    });
    expect(result.response.status).toBe(503);
    expect(service.archiveAnnouncement).not.toHaveBeenCalled();
  });

  it("archive et restaure avec révision publiée, audit et réponses sans cache", async () => {
    const { app, service } = createApp();
    const archived = await request(app, "/api/admin/sanity/announcements/announcement-1/archive", {
      method: "POST",
      body: JSON.stringify({ ifPublishedRevisionId: "rev-published" }),
    });
    expect(archived.response.status).toBe(200);
    expect(archived.response.headers.get("cache-control")).toBe("no-store");
    expect(archived.body).toMatchObject({ ok: true, announcement: { archivedAt: "2026-12-16T12:00:00.000Z" } });
    expect(service.archiveAnnouncement).toHaveBeenCalledWith("announcement-1", "rev-published");

    const restored = await request(app, "/api/admin/sanity/announcements/announcement-1/restore", {
      method: "POST",
      body: JSON.stringify({ ifPublishedRevisionId: "rev-archived" }),
    });
    expect(restored.response.status).toBe(200);
    expect(restored.body).toMatchObject({ ok: true, announcement: { status: "published" } });
    expect(service.restoreAnnouncement).toHaveBeenCalledWith("announcement-1", "rev-archived");
    expect(auditMock).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      action: "sanity_announcement_archive_requested",
      resourceId: "announcement-1",
      outcome: "success",
      context: expect.objectContaining({ phase: "requested" }),
    }));
    expect(auditMock).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      action: "sanity_announcement_restore_requested",
      resourceId: "announcement-1",
      outcome: "success",
      context: expect.objectContaining({ phase: "requested" }),
    }));
  });

  it("exige la confirmation littérale avant suppression", async () => {
    const { app, service } = createApp();
    const refused = await request(app, "/api/admin/sanity/announcements/announcement-1", {
      method: "DELETE",
      body: JSON.stringify({ confirmed: "true" }),
    });
    expect(refused.response.status).toBe(400);
    expect(refused.body.code).toBe("sanity/deletion-confirmation-required");
    expect(service.deleteAnnouncement).not.toHaveBeenCalled();

    const deleted = await request(app, "/api/admin/sanity/announcements/announcement-1", {
      method: "DELETE",
      body: JSON.stringify({
        confirmed: true,
        ifDraftRevisionId: "rev-draft",
        ifPublishedRevisionId: "rev-published",
      }),
    });
    expect(deleted.response.status).toBe(200);
    expect(service.deleteAnnouncement).toHaveBeenCalledWith("announcement-1", {
      confirmed: true,
      ifDraftRevisionId: "rev-draft",
      ifPublishedRevisionId: "rev-published",
    });
  });

  it("bloque toute mutation si l’audit préalable échoue (fail-closed)", async () => {
    const { app, service } = createApp();
    auditMock.mockRejectedValueOnce(
      new SupabaseAdminAuditError(
        "admin/audit-write-failed",
        503,
        "Audit write failed."
      )
    );
    const result = await request(app, "/api/admin/sanity/announcements", {
      method: "POST",
      body: JSON.stringify({
        title: announcement.title,
        slug: announcement.slug,
        tag: announcement.tag,
        content: announcement.content,
      }),
    });
    expect(result.response.status).toBe(503);
    expect(result.body.code).toBe("admin/audit-write-failed");
    expect(service.createAnnouncementDraft).not.toHaveBeenCalled();
  });

  it("journalise les échecs de mutation et retourne une erreur sans détails sensibles", async () => {
    const { app, service } = createApp();
    vi.mocked(service.createAnnouncementDraft).mockRejectedValueOnce(
      new Error("Sanity private endpoint credential must never be exposed")
    );
    const result = await request(app, "/api/admin/sanity/announcements", {
      method: "POST",
      body: JSON.stringify({
        title: announcement.title,
        slug: announcement.slug,
        tag: announcement.tag,
        content: announcement.content,
      }),
    });
    expect(result.response.status).toBe(500);
    expect(result.body.error).toBe("Sanity announcement administration failed.");
    expect(JSON.stringify(result.body)).not.toContain("credential");
    expect(auditMock).toHaveBeenNthCalledWith(
      2,
      expect.anything(),
      expect.objectContaining({
        actorSession: session,
        action: "sanity_announcement_create_failed",
        resourceType: "sanity_announcement",
        outcome: "failure",
        severity: "warning",
      })
    );
  });

  it("retourne 503 si l’audit de clôture échoue après une mutation", async () => {
    const { app, service } = createApp();
    auditMock
      .mockResolvedValueOnce({} as never)
      .mockRejectedValueOnce(
        new SupabaseAdminAuditError(
          "admin/audit-write-failed",
          503,
          "Audit write failed."
        )
      );
    const result = await request(app, "/api/admin/sanity/announcements", {
      method: "POST",
      body: JSON.stringify({
        title: announcement.title,
        slug: announcement.slug,
        tag: announcement.tag,
        content: announcement.content,
      }),
    });
    expect(service.createAnnouncementDraft).toHaveBeenCalledOnce();
    expect(result.response.status).toBe(503);
    expect(result.body.code).toBe("admin/audit-write-failed");
  });
});
