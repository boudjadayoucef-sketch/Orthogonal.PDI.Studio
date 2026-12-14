import { describe, expect, it } from "vitest";
import {
  formatPublicAnnouncementDate,
  resolvePublicAnnouncementsDisplayState,
} from "./PublicAnnouncementsSection";
import type { SanityPublicAnnouncementsReadResult } from "../../lib/sanity";

function result(
  status: SanityPublicAnnouncementsReadResult["status"],
  announcements: SanityPublicAnnouncementsReadResult["announcements"] = []
): SanityPublicAnnouncementsReadResult {
  return {
    status,
    isConfigured: status !== "unconfigured" && status !== "unavailable",
    announcements,
    error: status === "error" || status === "unavailable"
      ? {
          code: "sanity/upstream-error",
          httpStatus: 503,
          retryable: true,
          message: "Public announcements unavailable.",
        }
      : null,
  };
}

describe("S02-C4 — public announcements presentation", () => {
  it("distinguishes unconfigured, empty, available and error states", () => {
    expect(resolvePublicAnnouncementsDisplayState(result("unconfigured"))).toBe("unconfigured");
    expect(resolvePublicAnnouncementsDisplayState(result("empty"))).toBe("empty");
    expect(resolvePublicAnnouncementsDisplayState(result("error"))).toBe("error");
    expect(resolvePublicAnnouncementsDisplayState(result("unavailable"))).toBe("error");
    expect(
      resolvePublicAnnouncementsDisplayState(
        result("available", [
          {
            id: "announcement-01",
            title: "Nouvelle version",
            slug: "nouvelle-version",
            tag: "feature",
            status: "published",
            content: "Une évolution publique du produit.",
            author: null,
            publishedAt: "2026-12-14T08:00:00.000Z",
          },
        ])
      )
    ).toBe("available");
  });

  it("formats valid publication dates and safely ignores absent or invalid dates", () => {
    expect(formatPublicAnnouncementDate("2026-12-14T08:00:00.000Z")).toContain("2026");
    expect(formatPublicAnnouncementDate(null)).toBe("");
    expect(formatPublicAnnouncementDate("not-a-date")).toBe("");
  });
});
