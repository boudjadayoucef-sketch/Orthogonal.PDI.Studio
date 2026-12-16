import express from "express";
import type { SanityAnnouncementService } from "./sanityAnnouncementService.js";

export interface SanityAnnouncementPublicRouterOptions {
  readonly service: Pick<SanityAnnouncementService, "listPublishedAnnouncements">;
}

/**
 * Public, read-only feed. The service uses Sanity's published perspective;
 * no draft IDs, revisions, authoring controls, or credentials are exposed.
 */
export function createSanityAnnouncementPublicRouter(
  options: SanityAnnouncementPublicRouterOptions
): express.Router {
  const router = express.Router();

  router.get("/", async (_req, res) => {
    res.setHeader("Cache-Control", "public, max-age=60, s-maxage=60, stale-while-revalidate=300");
    res.setHeader("X-Content-Type-Options", "nosniff");
    try {
      const rows = await options.service.listPublishedAnnouncements();
      const announcements = rows
        .filter((item) => item.status === "published" && item.nativeState === "published")
        .map((item) => ({
          title: item.title,
          slug: item.slug,
          tag: item.tag,
          content: item.content,
          ...(item.author ? { author: item.author } : {}),
          ...(item.publishedAt ? { publishedAt: item.publishedAt } : {}),
        }));
      return res.json({ ok: true, announcements });
    } catch {
      return res.status(503).json({
        ok: false,
        code: "public/announcements-unavailable",
        error: "Announcements are temporarily unavailable.",
      });
    }
  });

  return router;
}
