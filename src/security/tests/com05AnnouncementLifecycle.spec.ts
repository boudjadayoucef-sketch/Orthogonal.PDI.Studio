import { describe, expect, it } from "vitest";
import { getAnnouncementLifecycleStatus } from "../../lib/sanityAnnouncementLifecycle";
import type { SanityAnnouncement } from "../../lib/sanityAnnouncementAdminApi";

const now = Date.parse("2026-12-16T12:00:00.000Z");
const base = {
  status: "published",
  nativeState: "published",
  distribution: { channels: ["featured"], audience: { type: "all" }, priority: "normal" },
} as unknown as Pick<SanityAnnouncement, "status" | "nativeState" | "draftRevision" | "publishedRevision" | "archivedAt" | "distribution">;

describe("COM-05 — announcement lifecycle", () => {
  it("classifies draft and a draft revision awaiting publication", () => {
    expect(getAnnouncementLifecycleStatus({ ...base, status: "draft", nativeState: "draft" }, now)).toBe("draft");
    expect(getAnnouncementLifecycleStatus({ ...base, nativeState: "draft", publishedRevision: "published-rev" }, now)).toBe("pending");
  });

  it("classifies a future start as scheduled and the exact end boundary as expired", () => {
    expect(getAnnouncementLifecycleStatus({
      ...base, distribution: { ...base.distribution, startsAt: "2026-12-16T12:00:00.001Z" },
    }, now)).toBe("scheduled");
    expect(getAnnouncementLifecycleStatus({
      ...base, distribution: { ...base.distribution, endsAt: "2026-12-16T12:00:00.000Z" },
    }, now)).toBe("expired");
  });

  it("treats exact start as active and an archived item as archived", () => {
    expect(getAnnouncementLifecycleStatus({
      ...base, distribution: { ...base.distribution, startsAt: "2026-12-16T12:00:00.000Z" },
    }, now)).toBe("active");
    expect(getAnnouncementLifecycleStatus({ ...base, archivedAt: "2026-12-16T11:00:00.000Z" }, now)).toBe("archived");
  });

  it("keeps a published item active when no distribution window is set", () => {
    expect(getAnnouncementLifecycleStatus(base, now)).toBe("active");
  });
});
