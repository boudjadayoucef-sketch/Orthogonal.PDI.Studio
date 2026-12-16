/**
 * S02-C1 — Routes HTTP d’administration des annonces Sanity.
 *
 * Toutes les routes sont protégées par l’authentification Supabase, le rôle
 * Super Admin et la capacité éditoriale. Les mutations exigent un audit
 * préalable fail-closed, puis enregistrent leur résultat.
 */

import express, { type Request, type Response } from "express";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  detectForbiddenClientAdminOverride,
  type SupabaseAuthRequest,
} from "./supabaseAuth.js";
import {
  recordSupabaseAdminAuditEvent,
  SupabaseAdminAuditError,
} from "./supabaseAdminAudit.js";
import type {
  AnnouncementDeleteConfirmation,
  AnnouncementInput,
  AnnouncementPatch,
  SanityAnnouncementService,
} from "./sanityAnnouncementService.js";

const RESOURCE_TYPE = "sanity_announcement";
const CAPABILITY = "admin.content_communications.manage" as const;

export interface SanityAnnouncementAdminRouterOptions {
  readonly service: SanityAnnouncementService;
  readonly getAdminClient: () => SupabaseClient;
  readonly authMiddleware: express.RequestHandler;
  readonly superAdminMiddleware: express.RequestHandler;
  readonly capabilityMiddleware: express.RequestHandler;
}

function sendError(res: Response, error: unknown, fallbackCode: string) {
  if (error instanceof SupabaseAdminAuditError) {
    return res.status(error.httpStatus).json({
      error: error.message,
      code: error.code,
    });
  }
  if (error instanceof TypeError) {
    return res.status(400).json({
      error: error.message,
      code: "sanity/invalid-request",
    });
  }
  const status = Number((error as { statusCode?: unknown } | null)?.statusCode);
  if (status === 404) {
    return res.status(404).json({
      error: "Announcement not found.",
      code: "sanity/announcement-not-found",
    });
  }
  if (status === 409 || status === 412) {
    return res.status(409).json({
      error: "Sanity revision conflict. Reload the announcement and retry.",
      code: "sanity/revision-conflict",
    });
  }
  return res.status(500).json({
    error: "Sanity announcement administration failed.",
    code: fallbackCode,
  });
}

function rejectActorOverride(req: Request, res: Response): boolean {
  const forbiddenHeader = detectForbiddenClientAdminOverride(req);
  const body = req.body && typeof req.body === "object" && !Array.isArray(req.body)
    ? req.body as Record<string, unknown>
    : {};
  const actorKeys = [
    "actorUserId", "actor_user_id", "actorId", "actor_id",
    "actorEmail", "actor_email", "updatedBy", "updated_by",
  ];
  const bodyOverride = actorKeys.some((key) =>
    body[key] !== undefined && body[key] !== null && String(body[key]).trim() !== ""
  );
  if (forbiddenHeader || bodyOverride) {
    res.status(403).json({
      error: "Actor identity cannot be supplied by the client.",
      code: "admin/forbidden-client-actor-override",
    });
    return true;
  }
  return false;
}

async function audit(
  adminClient: SupabaseClient,
  req: SupabaseAuthRequest,
  action: string,
  resourceId: string | null,
  outcome: "success" | "failure" | "denied",
  phase: "requested" | "completed" | "failed"
) {
  const session = req.supabaseSession;
  if (!session) {
    throw new SupabaseAdminAuditError(
      "admin/unverified-actor-session",
      403,
      "A verified Supabase Super Admin session is required."
    );
  }
  await recordSupabaseAdminAuditEvent(adminClient, {
    actorSession: session,
    action: `sanity_announcement_${action}_${phase}`,
    resourceType: RESOURCE_TYPE,
    resourceId,
    severity: outcome === "failure" ? "warning" : "info",
    outcome,
    capability: CAPABILITY,
    context: { phase, resourceType: RESOURCE_TYPE },
  });
}

function requireObjectBody(req: Request, res: Response): Record<string, unknown> | null {
  if (!req.body || typeof req.body !== "object" || Array.isArray(req.body)) {
    res.status(400).json({
      error: "A JSON object body is required.",
      code: "sanity/invalid-request",
    });
    return null;
  }
  return req.body as Record<string, unknown>;
}

export function createSanityAnnouncementAdminRouter(
  options: SanityAnnouncementAdminRouterOptions
): express.Router {
  const router = express.Router();
  const { service } = options;

  router.use(
    options.authMiddleware,
    options.superAdminMiddleware,
    options.capabilityMiddleware
  );

  router.get("/", async (_req, res) => {
    res.setHeader("Cache-Control", "no-store");
    try {
      return res.json({ ok: true, announcements: await service.listAnnouncements() });
    } catch (error) {
      return sendError(res, error, "sanity/announcement-list-failed");
    }
  });

  router.get("/assets/:assetId", async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    try {
      const asset = await service.resolveMediaAsset(String(req.params.assetId ?? ""));
      if (!asset) {
        return res.status(404).json({
          error: "Sanity media asset not found.",
          code: "sanity/media-asset-not-found",
        });
      }
      return res.json({ ok: true, asset });
    } catch (error) {
      return sendError(res, error, "sanity/media-asset-read-failed");
    }
  });

  router.get("/:id", async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    try {
      const announcement = await service.getAnnouncement(String(req.params.id ?? ""));
      if (!announcement) {
        return res.status(404).json({
          error: "Announcement not found.",
          code: "sanity/announcement-not-found",
        });
      }
      return res.json({ ok: true, announcement });
    } catch (error) {
      return sendError(res, error, "sanity/announcement-read-failed");
    }
  });

  router.post("/", async (req: SupabaseAuthRequest, res) => {
    res.setHeader("Cache-Control", "no-store");
    if (rejectActorOverride(req, res)) return;
    const body = requireObjectBody(req, res);
    if (!body) return;
    try {
      await audit(options.getAdminClient(), req, "create", null, "success", "requested");
      const announcement = await service.createAnnouncementDraft(body as unknown as AnnouncementInput);
      await audit(options.getAdminClient(), req, "create", announcement.id, "success", "completed");
      return res.status(201).json({ ok: true, announcement });
    } catch (error) {
      try {
        await audit(options.getAdminClient(), req, "create", null, "failure", "failed");
      } catch (auditError) {
        return sendError(res, auditError, "admin/audit-write-failed");
      }
      return sendError(res, error, "sanity/announcement-create-failed");
    }
  });

  router.patch("/:id", async (req: SupabaseAuthRequest, res) => {
    res.setHeader("Cache-Control", "no-store");
    if (rejectActorOverride(req, res)) return;
    const body = requireObjectBody(req, res);
    if (!body) return;
    try {
      const revision = typeof body.ifRevisionId === "string" ? body.ifRevisionId : "";
      const patch = { ...body };
      delete patch.ifRevisionId;
      await audit(options.getAdminClient(), req, "update", String(req.params.id), "success", "requested");
      const announcement = await service.updateAnnouncementDraft(
        String(req.params.id),
        patch as AnnouncementPatch,
        revision
      );
      await audit(options.getAdminClient(), req, "update", announcement.id, "success", "completed");
      return res.json({ ok: true, announcement });
    } catch (error) {
      try {
        await audit(options.getAdminClient(), req, "update", String(req.params.id), "failure", "failed");
      } catch (auditError) {
        return sendError(res, auditError, "admin/audit-write-failed");
      }
      return sendError(res, error, "sanity/announcement-update-failed");
    }
  });

  router.post("/:id/publish", async (req: SupabaseAuthRequest, res) => {
    res.setHeader("Cache-Control", "no-store");
    if (rejectActorOverride(req, res)) return;
    const body = requireObjectBody(req, res);
    if (!body) return;
    try {
      await audit(options.getAdminClient(), req, "publish", String(req.params.id), "success", "requested");
      const result = await service.publishAnnouncement(
        String(req.params.id),
        typeof body.ifDraftRevisionId === "string" ? body.ifDraftRevisionId : "",
        typeof body.ifPublishedRevisionId === "string" ? body.ifPublishedRevisionId : undefined
      );
      await audit(options.getAdminClient(), req, "publish", String(req.params.id), "success", "completed");
      return res.json({ ok: true, result });
    } catch (error) {
      try {
        await audit(options.getAdminClient(), req, "publish", String(req.params.id), "failure", "failed");
      } catch (auditError) {
        return sendError(res, auditError, "admin/audit-write-failed");
      }
      return sendError(res, error, "sanity/announcement-publish-failed");
    }
  });

  router.post("/:id/unpublish", async (req: SupabaseAuthRequest, res) => {
    res.setHeader("Cache-Control", "no-store");
    if (rejectActorOverride(req, res)) return;
    const body = requireObjectBody(req, res);
    if (!body) return;
    try {
      await audit(options.getAdminClient(), req, "unpublish", String(req.params.id), "success", "requested");
      const result = await service.unpublishAnnouncement(
        String(req.params.id),
        typeof body.ifPublishedRevisionId === "string" ? body.ifPublishedRevisionId : ""
      );
      await audit(options.getAdminClient(), req, "unpublish", String(req.params.id), "success", "completed");
      return res.json({ ok: true, result });
    } catch (error) {
      try {
        await audit(options.getAdminClient(), req, "unpublish", String(req.params.id), "failure", "failed");
      } catch (auditError) {
        return sendError(res, auditError, "admin/audit-write-failed");
      }
      return sendError(res, error, "sanity/announcement-unpublish-failed");
    }
  });

  router.post("/:id/archive", async (req: SupabaseAuthRequest, res) => {
    res.setHeader("Cache-Control", "no-store");
    if (rejectActorOverride(req, res)) return;
    const body = requireObjectBody(req, res);
    if (!body) return;
    try {
      const revision = typeof body.ifPublishedRevisionId === "string" ? body.ifPublishedRevisionId : "";
      await audit(options.getAdminClient(), req, "archive", String(req.params.id), "success", "requested");
      const announcement = await service.archiveAnnouncement(String(req.params.id), revision);
      await audit(options.getAdminClient(), req, "archive", String(req.params.id), "success", "completed");
      return res.json({ ok: true, announcement });
    } catch (error) {
      try { await audit(options.getAdminClient(), req, "archive", String(req.params.id), "failure", "failed"); }
      catch (auditError) { return sendError(res, auditError, "admin/audit-write-failed"); }
      return sendError(res, error, "sanity/announcement-archive-failed");
    }
  });

  router.post("/:id/restore", async (req: SupabaseAuthRequest, res) => {
    res.setHeader("Cache-Control", "no-store");
    if (rejectActorOverride(req, res)) return;
    const body = requireObjectBody(req, res);
    if (!body) return;
    try {
      const revision = typeof body.ifPublishedRevisionId === "string" ? body.ifPublishedRevisionId : "";
      await audit(options.getAdminClient(), req, "restore", String(req.params.id), "success", "requested");
      const announcement = await service.restoreAnnouncement(String(req.params.id), revision);
      await audit(options.getAdminClient(), req, "restore", String(req.params.id), "success", "completed");
      return res.json({ ok: true, announcement });
    } catch (error) {
      try { await audit(options.getAdminClient(), req, "restore", String(req.params.id), "failure", "failed"); }
      catch (auditError) { return sendError(res, auditError, "admin/audit-write-failed"); }
      return sendError(res, error, "sanity/announcement-restore-failed");
    }
  });

  router.delete("/:id", async (req: SupabaseAuthRequest, res) => {
    res.setHeader("Cache-Control", "no-store");
    if (rejectActorOverride(req, res)) return;
    const body = requireObjectBody(req, res);
    if (!body) return;
    try {
      if (body.confirmed !== true) {
        return res.status(400).json({
          error: "Explicit deletion confirmation is required.",
          code: "sanity/deletion-confirmation-required",
        });
      }
      const confirmation: AnnouncementDeleteConfirmation = {
        confirmed: true,
        ...(typeof body.ifDraftRevisionId === "string"
          ? { ifDraftRevisionId: body.ifDraftRevisionId }
          : {}),
        ...(typeof body.ifPublishedRevisionId === "string"
          ? { ifPublishedRevisionId: body.ifPublishedRevisionId }
          : {}),
      };
      await audit(options.getAdminClient(), req, "delete", String(req.params.id), "success", "requested");
      const result = await service.deleteAnnouncement(String(req.params.id), confirmation);
      await audit(options.getAdminClient(), req, "delete", String(req.params.id), "success", "completed");
      return res.json({ ok: true, result });
    } catch (error) {
      try {
        await audit(options.getAdminClient(), req, "delete", String(req.params.id), "failure", "failed");
      } catch (auditError) {
        return sendError(res, auditError, "admin/audit-write-failed");
      }
      return sendError(res, error, "sanity/announcement-delete-failed");
    }
  });

  return router;
}
