import express from "express";
import type { AnnouncementChannel } from "./sanityAnnouncementContract.js";
import type { SanityAnnouncementService } from "./sanityAnnouncementService.js";

export interface SanityAnnouncementPublicRouterOptions {
  readonly service: Pick<SanityAnnouncementService, "listPublishedAnnouncements">;
  /** Injectable clock keeps publication-window behavior deterministic in tests. */
  readonly now?: () => Date;
}

const MARKETING_CHANNELS = ["featured", "footer"] as const;
type MarketingChannel = (typeof MARKETING_CHANNELS)[number];

function parseMarketingChannel(value: unknown): MarketingChannel | null {
  if (value === undefined) return "footer";
  return typeof value === "string" && MARKETING_CHANNELS.includes(value as MarketingChannel)
    ? value as MarketingChannel
    : null;
}

function isWithinPublicationWindow(
  distribution: { readonly startsAt?: string; readonly endsAt?: string },
  now: number
): boolean {
  const startsAt = distribution.startsAt ? Date.parse(distribution.startsAt) : Number.NEGATIVE_INFINITY;
  const endsAt = distribution.endsAt ? Date.parse(distribution.endsAt) : Number.POSITIVE_INFINITY;
  return startsAt <= now && now < endsAt;
}

/**
 * Public, read-only marketing feed. SaaS-only client_notification announcements
 * are never returned by this endpoint. Draft IDs, revisions and credentials
 * remain server-side.
 */
export function createSanityAnnouncementPublicRouter(
  options: SanityAnnouncementPublicRouterOptions
): express.Router {
  const router = express.Router();

  router.get("/", async (req, res) => {
    res.setHeader("Cache-Control", "public, max-age=60, s-maxage=60, stale-while-revalidate=300");
    res.setHeader("X-Content-Type-Options", "nosniff");

    const channel = parseMarketingChannel(req.query.channel);
    if (!channel) {
      return res.status(400).json({
        ok: false,
        code: "public/invalid-announcement-channel",
        error: "A valid marketing announcement channel is required.",
      });
    }

    try {
      const now = (options.now?.() ?? new Date()).getTime();
      const rows = await options.service.listPublishedAnnouncements();
      const announcements = rows
        .filter((item) =>
          item.status === "published" &&
          item.nativeState === "published" &&
          item.distribution.channels.includes(channel as AnnouncementChannel) &&
          isWithinPublicationWindow(item.distribution, now)
        )
        .map((item) => ({
          title: item.title,
          slug: item.slug,
          tag: item.tag,
          content: item.content,
          ...(item.author ? { author: item.author } : {}),
          ...(item.publishedAt ? { publishedAt: item.publishedAt } : {}),
        }));
      return res.json({ ok: true, channel, announcements });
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
