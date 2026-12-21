import express from "express";
import type {
  SanityPublicAnnouncement,
  SanityPublicAnnouncementsApiResponse,
} from "../pdi/superadmin/sa04SanityFoundation.js";
import type {
  AnnouncementSummary,
  SanityAnnouncementService,
} from "./sanityAnnouncementService.js";
import { SanityServerError } from "./sanityClient.js";

export interface SanityAnnouncementPublicRouterOptions {
  readonly service: Pick<SanityAnnouncementService, "listPublishedAnnouncements" | "resolveMediaAsset">;
}

type VerifiedPublishedAnnouncement = AnnouncementSummary & {
  readonly status: "published";
  readonly nativeState: "published";
};

function isWithinSchedule(startsAt?: string, endsAt?: string, now = Date.now()): boolean {
  if (startsAt && Date.parse(startsAt) > now) return false;
  if (endsAt && Date.parse(endsAt) <= now) return false;
  return true;
}

function isEligiblePublicAnnouncement(
  item: AnnouncementSummary,
  now: number
): item is VerifiedPublishedAnnouncement {
  return (
    item.status === "published" &&
    item.nativeState === "published" &&
    !item.id.trim().toLowerCase().startsWith("drafts.") &&
    !item.archivedAt &&
    item.distribution.audience.type === "all" &&
    isWithinSchedule(item.distribution.startsAt, item.distribution.endsAt, now)
  );
}

function priorityRank(priority: string): number {
  return priority === "urgent" ? 3 : priority === "important" ? 2 : 1;
}

/** Public, read-only marketing feed. Drafts, plan-targeted notices and client-only
 * notifications are excluded. Sanity remains the editorial source of truth.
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
      const now = Date.now();
      const eligible = rows.filter((item): item is VerifiedPublishedAnnouncement =>
        isEligiblePublicAnnouncement(item, now)
      );

      const toPublicItem = async (
        item: VerifiedPublishedAnnouncement
      ): Promise<SanityPublicAnnouncement> => {
        const images = await Promise.all(item.editorialMedia.images.map(async (media) => {
          try {
            const asset = await options.service.resolveMediaAsset(media.assetId);
            if (!asset || asset.kind !== "image") return null;
            return {
              url: asset.url,
              ...(media.alt ? { alt: media.alt } : {}),
              ...(media.caption ? { caption: media.caption } : {}),
            };
          } catch {
            // A missing optional image must not hide the announcement text.
            return null;
          }
        }));
        const verifiedStatus: "published" = item.status;
        return {
          title: item.title,
          slug: item.slug,
          tag: item.tag,
          status: verifiedStatus,
          content: item.content,
          priority: item.distribution.priority,
          images: images.filter((image): image is NonNullable<typeof image> => image !== null),
          ...(item.editorialMedia.videoUrl ? { videoUrl: item.editorialMedia.videoUrl } : {}),
          ...(item.author ? { author: item.author } : {}),
          ...(item.publishedAt ? { publishedAt: item.publishedAt } : {}),
        };
      };

      const selectChannel = async (
        channel: "featured" | "footer"
      ): Promise<SanityPublicAnnouncement[]> => {
        const selected = eligible.filter((item) => item.distribution.channels.includes(channel));
        selected.sort((a, b) =>
          priorityRank(b.distribution.priority) - priorityRank(a.distribution.priority) ||
          Date.parse(b.publishedAt ?? "") - Date.parse(a.publishedAt ?? "")
        );
        return Promise.all(selected.slice(0, 12).map(toPublicItem));
      };

      const [featured, footer] = await Promise.all([
        selectChannel("featured"),
        selectChannel("footer"),
      ]);
      const payload: SanityPublicAnnouncementsApiResponse = {
        ok: true,
        status: featured.length > 0 || footer.length > 0 ? "available" : "empty",
        isConfigured: true,
        featured,
        footer,
        // Preserve the original announcements field as a footer compatibility alias.
        announcements: footer,
      };
      return res.json(payload);
    } catch (error) {
      res.setHeader("Cache-Control", "no-store");
      if (error instanceof SanityServerError && error.code === "sanity/unconfigured") {
        const unconfiguredPayload: SanityPublicAnnouncementsApiResponse = {
          ok: true,
          status: "unconfigured",
          isConfigured: false,
          featured: [],
          footer: [],
          announcements: [],
        };
        return res.json(unconfiguredPayload);
      }
      const errorPayload: SanityPublicAnnouncementsApiResponse = {
        ok: false,
        code: "public/announcements-unavailable",
        error: "Announcements are temporarily unavailable.",
      };
      return res.status(503).json(errorPayload);
    }
  });

  return router;
}
