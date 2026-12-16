import type { SanityAnnouncement } from "./sanityAnnouncementAdminApi";

export type AnnouncementLifecycleStatus =
  | "draft"
  | "pending"
  | "scheduled"
  | "active"
  | "expired"
  | "archived";

/** Pure, clock-injected lifecycle classification for deterministic tests. */
export function getAnnouncementLifecycleStatus(
  item: Pick<SanityAnnouncement, "status" | "nativeState" | "draftRevision" | "publishedRevision" | "archivedAt" | "distribution">,
  now: number = Date.now(),
): AnnouncementLifecycleStatus {
  if (item.archivedAt) return "archived";
  if (item.nativeState === "draft") {
    return item.publishedRevision ? "pending" : "draft";
  }
  if (item.status !== "published") return "draft";

  const startsAt = item.distribution.startsAt ? Date.parse(item.distribution.startsAt) : null;
  const endsAt = item.distribution.endsAt ? Date.parse(item.distribution.endsAt) : null;
  if (startsAt !== null && Number.isFinite(startsAt) && startsAt > now) return "scheduled";
  if (endsAt !== null && Number.isFinite(endsAt) && endsAt <= now) return "expired";
  return "active";
}
