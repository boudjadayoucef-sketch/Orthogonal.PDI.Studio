/**
 * COM-01 — Canonical editorial and distribution contract for Sanity announcements.
 * Backward-compatible defaults are deliberately centralized here.
 */
export const ANNOUNCEMENT_CHANNELS = ["featured", "footer", "client_notification"] as const;
export type AnnouncementChannel = (typeof ANNOUNCEMENT_CHANNELS)[number];

export const ANNOUNCEMENT_PLANS = ["starter", "pro", "team"] as const;
export type AnnouncementPlan = (typeof ANNOUNCEMENT_PLANS)[number];

export type AnnouncementAudience =
  | { readonly type: "all" }
  | { readonly type: "plans"; readonly plans: readonly AnnouncementPlan[] };

export type AnnouncementPriority = "normal" | "important" | "urgent";

export interface AnnouncementMedia {
  /** Sanity asset document ID, never a client-supplied URL for uploaded assets. */
  readonly assetId: string;
  readonly kind: "image" | "document";
  readonly alt?: string;
  readonly caption?: string;
}

export interface AnnouncementDistribution {
  readonly channels: readonly AnnouncementChannel[];
  readonly startsAt?: string;
  readonly endsAt?: string;
  readonly audience: AnnouncementAudience;
  readonly priority: AnnouncementPriority;
}

export interface AnnouncementEditorialMedia {
  readonly images: readonly AnnouncementMedia[];
  /** HTTPS embed URL only; uploaded video hosting is intentionally out of scope. */
  readonly videoUrl?: string;
  readonly attachments: readonly AnnouncementMedia[];
}

export const LEGACY_ANNOUNCEMENT_DISTRIBUTION: AnnouncementDistribution = {
  channels: ["footer"],
  audience: { type: "all" },
  priority: "normal",
};

const SAFE_ASSET_ID = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,180}$/;
const ALLOWED_VIDEO_HOSTS = new Set(["www.youtube.com", "youtube.com", "youtu.be", "player.vimeo.com", "vimeo.com"]);

function invalid(message: string): never {
  throw new TypeError(message);
}

function optionalIsoDate(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value))) {
    invalid(`${field} doit être une date ISO valide.`);
  }
  return new Date(value).toISOString();
}

function validateMediaItem(value: unknown, kind: "image" | "document"): AnnouncementMedia {
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid("Média d'annonce invalide.");
  const item = value as Record<string, unknown>;
  if (typeof item.assetId !== "string" || !SAFE_ASSET_ID.test(item.assetId)) {
    invalid("Référence d'asset Sanity invalide.");
  }
  if (item.kind !== kind) invalid("Type de média incohérent.");
  const alt = typeof item.alt === "string" ? item.alt.trim().slice(0, 300) : undefined;
  const caption = typeof item.caption === "string" ? item.caption.trim().slice(0, 500) : undefined;
  return { assetId: item.assetId, kind, ...(alt ? { alt } : {}), ...(caption ? { caption } : {}) };
}

export function normalizeAnnouncementDistribution(value: unknown): AnnouncementDistribution {
  if (value === undefined || value === null) return LEGACY_ANNOUNCEMENT_DISTRIBUTION;
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid("Configuration de diffusion invalide.");
  const input = value as Record<string, unknown>;
  const rawChannels = Array.isArray(input.channels) ? input.channels : [];
  const channels = [...new Set(rawChannels)];
  if (channels.length === 0 || channels.some((channel) => !ANNOUNCEMENT_CHANNELS.includes(channel as AnnouncementChannel))) {
    invalid("Au moins un canal de diffusion valide est obligatoire.");
  }
  const startsAt = optionalIsoDate(input.startsAt, "startsAt");
  const endsAt = optionalIsoDate(input.endsAt, "endsAt");
  if (startsAt && endsAt && Date.parse(endsAt) <= Date.parse(startsAt)) {
    invalid("endsAt doit être postérieur à startsAt.");
  }
  const rawAudience = input.audience;
  let audience: AnnouncementAudience = { type: "all" };
  if (rawAudience !== undefined && rawAudience !== null) {
    if (!rawAudience || typeof rawAudience !== "object" || Array.isArray(rawAudience)) invalid("Audience invalide.");
    const candidate = rawAudience as Record<string, unknown>;
    if (candidate.type === "all") audience = { type: "all" };
    else if (candidate.type === "plans" && Array.isArray(candidate.plans)) {
      const plans = [...new Set(candidate.plans)];
      if (plans.length === 0 || plans.some((plan) => !ANNOUNCEMENT_PLANS.includes(plan as AnnouncementPlan))) {
        invalid("Au moins une formule valide est obligatoire pour le ciblage.");
      }
      audience = { type: "plans", plans: plans as AnnouncementPlan[] };
    } else invalid("Type d'audience non pris en charge.");
  }
  const priority = input.priority ?? "normal";
  if (priority !== "normal" && priority !== "important" && priority !== "urgent") invalid("Priorité invalide.");
  return {
    channels: channels as AnnouncementChannel[],
    ...(startsAt ? { startsAt } : {}),
    ...(endsAt ? { endsAt } : {}),
    audience,
    priority,
  };
}

export function normalizeAnnouncementMedia(value: unknown): AnnouncementEditorialMedia {
  if (value === undefined || value === null) return { images: [], attachments: [] };
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid("Médias d'annonce invalides.");
  const input = value as Record<string, unknown>;
  const images = Array.isArray(input.images) ? input.images.map((item) => validateMediaItem(item, "image")) : [];
  const attachments = Array.isArray(input.attachments) ? input.attachments.map((item) => validateMediaItem(item, "document")) : [];
  if (images.length > 12 || attachments.length > 8) invalid("Limite de médias dépassée.");
  let videoUrl: string | undefined;
  if (input.videoUrl !== undefined && input.videoUrl !== null && input.videoUrl !== "") {
    if (typeof input.videoUrl !== "string") invalid("URL vidéo invalide.");
    let url: URL;
    try { url = new URL(input.videoUrl); } catch { return invalid("URL vidéo invalide."); }
    if (url.protocol !== "https:" || !ALLOWED_VIDEO_HOSTS.has(url.hostname.toLowerCase())) {
      invalid("La vidéo doit provenir d'un hébergeur HTTPS autorisé.");
    }
    videoUrl = url.toString();
  }
  return { images, attachments, ...(videoUrl ? { videoUrl } : {}) };
}
