import { describe, expect, it } from "vitest";
import {
  LEGACY_ANNOUNCEMENT_DISTRIBUTION,
  normalizeAnnouncementDistribution,
  normalizeAnnouncementMedia,
} from "../../server/sanityAnnouncementContract.js";

describe("COM-01 — announcement editorial contract", () => {
  it("keeps legacy documents visible in the existing footer feed", () => {
    expect(normalizeAnnouncementDistribution(undefined)).toEqual(LEGACY_ANNOUNCEMENT_DISTRIBUTION);
  });

  it("normalizes selected channels, audience and schedule dates", () => {
    expect(normalizeAnnouncementDistribution({
      channels: ["featured", "client_notification", "featured"],
      startsAt: "2026-12-16T10:00:00Z",
      endsAt: "2026-12-20T10:00:00Z",
      audience: { type: "plans", plans: ["pro", "team", "pro"] },
      priority: "important",
    })).toEqual({
      channels: ["featured", "client_notification"],
      startsAt: "2026-12-16T10:00:00.000Z",
      endsAt: "2026-12-20T10:00:00.000Z",
      audience: { type: "plans", plans: ["pro", "team"] },
      priority: "important",
    });
  });

  it("rejects empty or unknown channels, invalid plans and inverted dates", () => {
    expect(() => normalizeAnnouncementDistribution({ channels: [] })).toThrow();
    expect(() => normalizeAnnouncementDistribution({ channels: ["unknown"] })).toThrow();
    expect(() => normalizeAnnouncementDistribution({ channels: ["featured"], audience: { type: "plans", plans: [] } })).toThrow();
    expect(() => normalizeAnnouncementDistribution({
      channels: ["footer"], startsAt: "2026-12-20T00:00:00Z", endsAt: "2026-12-19T00:00:00Z",
    })).toThrow();
  });

  it("accepts only bounded Sanity asset references and safe video embeds", () => {
    expect(normalizeAnnouncementMedia({
      images: [{ assetId: "image-abc-123", kind: "image", alt: "Studio" }],
      attachments: [{ assetId: "file-pdf-123", kind: "document" }],
      videoUrl: "https://www.youtube.com/watch?v=abc123",
    })).toMatchObject({ images: [{ assetId: "image-abc-123" }], attachments: [{ assetId: "file-pdf-123" }] });
    expect(() => normalizeAnnouncementMedia({ videoUrl: "javascript:alert(1)" })).toThrow();
    expect(() => normalizeAnnouncementMedia({ videoUrl: "https://evil.example/video" })).toThrow();
    expect(() => normalizeAnnouncementMedia({ images: [{ assetId: "../secret", kind: "image" }] })).toThrow();
  });

  it("enforces media count limits", () => {
    expect(() => normalizeAnnouncementMedia({
      images: Array.from({ length: 13 }, (_, index) => ({ assetId: `image-${index}`, kind: "image" })),
    })).toThrow();
  });
});
