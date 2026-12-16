import express, { type Response } from "express";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { SupabaseAuthRequest } from "./supabaseAuth.js";
import type { AnnouncementSummary, SanityAnnouncementService } from "./sanityAnnouncementService.js";

const PLAN_BY_ACCOUNT_TYPE: Record<string, "starter" | "pro" | "team" | null> = {
  basic: "starter",
  pro: "pro",
  team: "team",
  enterprise: null,
};

export interface ClientAnnouncementRouterOptions {
  readonly service: Pick<SanityAnnouncementService, "listPublishedAnnouncements">;
  readonly getAdminClient: () => SupabaseClient;
  readonly authMiddleware: express.RequestHandler;
}

function withinSchedule(item: AnnouncementSummary, now: number): boolean {
  const { startsAt, endsAt } = item.distribution;
  return (!startsAt || Date.parse(startsAt) <= now) && (!endsAt || Date.parse(endsAt) > now);
}

function eligibleForAccount(item: AnnouncementSummary, accountType: string): boolean {
  if (!item.distribution.channels.includes("client_notification")) return false;
  if (item.status !== "published" || item.nativeState !== "published" || item.archivedAt) return false;
  const audience = item.distribution.audience;
  if (audience.type === "all") return true;
  const plan = PLAN_BY_ACCOUNT_TYPE[accountType] ?? null;
  return plan !== null && audience.plans.includes(plan);
}

function sendFailure(res: Response) {
  return res.status(503).json({
    ok: false,
    code: "notifications/unavailable",
    error: "Notifications are temporarily unavailable.",
  });
}

export function createClientAnnouncementRouter(options: ClientAnnouncementRouterOptions): express.Router {
  const router = express.Router();
  router.use(options.authMiddleware);

  router.get("/", async (req: SupabaseAuthRequest, res) => {
    res.setHeader("Cache-Control", "no-store");
    const session = req.supabaseSession;
    if (!session || session.status !== "active") {
      return res.status(401).json({ ok: false, code: "auth/active-session-required", error: "An active Supabase session is required." });
    }
    try {
      const now = Date.now();
      const announcements = (await options.service.listPublishedAnnouncements())
        .filter((item) => eligibleForAccount(item, session.profile.accountType) && withinSchedule(item, now))
        .sort((a, b) => {
          const rank = (p: string) => p === "urgent" ? 3 : p === "important" ? 2 : 1;
          return rank(b.distribution.priority) - rank(a.distribution.priority) ||
            Date.parse(b.publishedAt ?? "") - Date.parse(a.publishedAt ?? "");
        })
        .slice(0, 50);
      const ids = announcements.map((item) => item.id);
      const { data, error } = ids.length
        ? await options.getAdminClient().from("announcement_notification_receipts")
            .select("announcement_id, read_at").eq("user_id", session.userId).in("announcement_id", ids)
        : { data: [], error: null };
      if (error) return sendFailure(res);
      const receipts = new Map((data ?? []).map((row: { announcement_id: string; read_at: string | null }) => [row.announcement_id, row.read_at]));
      const items = announcements.map((item) => ({
        id: item.id,
        slug: item.slug,
        title: item.title,
        content: item.content,
        tag: item.tag,
        priority: item.distribution.priority,
        author: item.author ?? null,
        publishedAt: item.publishedAt ?? null,
        readAt: receipts.get(item.id) ?? null,
      }));
      return res.json({ ok: true, notifications: items, unreadCount: items.filter((item) => !item.readAt).length });
    } catch {
      return sendFailure(res);
    }
  });

  router.post("/:announcementId/read", async (req: SupabaseAuthRequest, res) => {
    res.setHeader("Cache-Control", "no-store");
    const session = req.supabaseSession;
    const announcementId = String(req.params.announcementId ?? "");
    if (!session || session.status !== "active") {
      return res.status(401).json({ ok: false, code: "auth/active-session-required", error: "An active Supabase session is required." });
    }
    if (!/^[a-zA-Z0-9_][a-zA-Z0-9._-]{0,127}$/.test(announcementId) || announcementId.includes("..")) {
      return res.status(400).json({ ok: false, code: "notifications/invalid-id", error: "Invalid notification identifier." });
    }
    try {
      const now = Date.now();
      const item = (await options.service.listPublishedAnnouncements()).find((candidate) =>
        candidate.id === announcementId &&
        eligibleForAccount(candidate, session.profile.accountType) &&
        withinSchedule(candidate, now)
      );
      if (!item) return res.status(404).json({ ok: false, code: "notifications/not-found", error: "Notification not found." });
      const { error } = await options.getAdminClient().from("announcement_notification_receipts").upsert({
        user_id: session.userId,
        announcement_id: item.id,
        announcement_slug: item.slug,
        read_at: new Date(now).toISOString(),
      }, { onConflict: "user_id,announcement_id" });
      if (error) return sendFailure(res);
      return res.json({ ok: true, announcementId: item.id, readAt: new Date(now).toISOString() });
    } catch {
      return sendFailure(res);
    }
  });

  router.post("/read-all", async (req: SupabaseAuthRequest, res) => {
    res.setHeader("Cache-Control", "no-store");
    const session = req.supabaseSession;
    if (!session || session.status !== "active") {
      return res.status(401).json({ ok: false, code: "auth/active-session-required", error: "An active Supabase session is required." });
    }
    try {
      const now = Date.now();
      const items = (await options.service.listPublishedAnnouncements()).filter((item) =>
        eligibleForAccount(item, session.profile.accountType) && withinSchedule(item, now)
      ).slice(0, 50);
      if (items.length) {
        const timestamp = new Date(now).toISOString();
        const { error } = await options.getAdminClient().from("announcement_notification_receipts").upsert(
          items.map((item) => ({
            user_id: session.userId,
            announcement_id: item.id,
            announcement_slug: item.slug,
            read_at: timestamp,
          })),
          { onConflict: "user_id,announcement_id" }
        );
        if (error) return sendFailure(res);
      }
      return res.json({ ok: true, updatedCount: items.length, readAt: new Date(now).toISOString() });
    } catch {
      return sendFailure(res);
    }
  });

  return router;
}
