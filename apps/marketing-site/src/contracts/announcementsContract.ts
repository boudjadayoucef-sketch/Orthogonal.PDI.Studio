import { validatePublicOriginUrl } from "./navigationContract";

export type AnnouncementTag = "feature" | "maintenance" | "info";

export type AnnouncementsReadStatus =
  | "unavailable"
  | "unconfigured"
  | "empty"
  | "available"
  | "error";

export interface PublicAnnouncement {
  readonly id: string;
  readonly title: string;
  readonly slug: string;
  readonly tag: AnnouncementTag;
  readonly status: "published";
  readonly content: string;
  readonly author: string | null;
  readonly publishedAt: string | null;
}

export interface AnnouncementsReadResult {
  readonly status: AnnouncementsReadStatus;
  readonly isConfigured: boolean;
  readonly shouldRenderSection: boolean;
  readonly announcements: readonly PublicAnnouncement[];
  readonly errorCode: string | null;
}

export interface FetchAnnouncementsOptions {
  readonly apiBaseUrl?: string;
  readonly endpointEnabled?: boolean;
  readonly fetchImpl?: typeof fetch;
  readonly allowLocalhostHttp?: boolean;
}

export const PUBLIC_ANNOUNCEMENTS_PROXY_PATH = "/api/public/announcements" as const;

/**
 * Current SaaS backend readiness flag verified in LP-04 audit:
 * GET /api/public/announcements is not yet mounted in server.ts.
 */
export const ANNOUNCEMENTS_PROXY_AVAILABLE_IN_BACKEND = false as const;

const SAFE_ID_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;
const SAFE_SLUG_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const HTML_TAG_REGEX = /<[^>]*>/;
const UNSAFE_MARKUP_REGEX =
  /<\s*\/?\s*(?:script|iframe|object|embed|style)\b|javascript\s*:|vbscript\s*:|on[a-z]+\s*=/i;

export function resolveAnnouncementsEndpointUrl(
  rawApiBaseUrl?: string,
  options: { allowLocalhostHttp?: boolean } = {}
): { readonly isValid: boolean; readonly url: string | null; readonly reason: string | null } {
  if (rawApiBaseUrl === undefined || rawApiBaseUrl.trim() === "") {
    return {
      isValid: true,
      url: PUBLIC_ANNOUNCEMENTS_PROXY_PATH,
      reason: null,
    };
  }

  const originCheck = validatePublicOriginUrl(rawApiBaseUrl, options);
  if (!originCheck.isConfigured || !originCheck.origin) {
    return {
      isValid: false,
      url: null,
      reason: originCheck.reason ?? "invalid_api_base_url",
    };
  }

  return {
    isValid: true,
    url: `${originCheck.origin}${PUBLIC_ANNOUNCEMENTS_PROXY_PATH}`,
    reason: null,
  };
}

export function sanitizePublishedAnnouncement(raw: unknown): PublicAnnouncement | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return null;
  }

  const item = raw as Record<string, unknown>;
  const rawId = typeof item.id === "string" ? item.id.trim() : "";
  if (!rawId || rawId.startsWith("drafts.") || !SAFE_ID_REGEX.test(rawId)) {
    return null;
  }

  if (item.status !== "published") {
    return null;
  }

  const title = typeof item.title === "string" ? item.title.trim() : "";
  if (title.length < 3 || title.length > 180 || HTML_TAG_REGEX.test(title)) {
    return null;
  }

  const content = typeof item.content === "string" ? item.content.trim() : "";
  if (content.length < 10 || content.length > 10000 || UNSAFE_MARKUP_REGEX.test(content)) {
    return null;
  }

  const slug = typeof item.slug === "string" ? item.slug.trim() : "";
  if (slug.length < 2 || slug.length > 120 || !SAFE_SLUG_REGEX.test(slug)) {
    return null;
  }

  const tag: AnnouncementTag =
    item.tag === "feature" || item.tag === "maintenance" || item.tag === "info"
      ? item.tag
      : "info";

  const author =
    typeof item.author === "string" &&
    item.author.trim().length > 0 &&
    item.author.trim().length <= 100 &&
    !HTML_TAG_REGEX.test(item.author)
      ? item.author.trim()
      : null;

  const publishedAt =
    typeof item.publishedAt === "string" && !Number.isNaN(Date.parse(item.publishedAt))
      ? item.publishedAt
      : null;

  return {
    id: rawId,
    title,
    slug,
    tag,
    status: "published",
    content,
    author,
    publishedAt,
  };
}

export async function fetchPublicAnnouncements(
  options: FetchAnnouncementsOptions = {}
): Promise<AnnouncementsReadResult> {
  const endpointAllowed =
    options.endpointEnabled === true || ANNOUNCEMENTS_PROXY_AVAILABLE_IN_BACKEND;

  if (!endpointAllowed) {
    return {
      status: "unavailable",
      isConfigured: false,
      shouldRenderSection: false,
      announcements: [],
      errorCode: "announcements/proxy-not-available",
    };
  }

  const resolvedEndpoint = resolveAnnouncementsEndpointUrl(options.apiBaseUrl, {
    allowLocalhostHttp: options.allowLocalhostHttp,
  });
  if (!resolvedEndpoint.isValid || !resolvedEndpoint.url) {
    return {
      status: "unconfigured",
      isConfigured: false,
      shouldRenderSection: false,
      announcements: [],
      errorCode: `announcements/${resolvedEndpoint.reason ?? "invalid-base-url"}`,
    };
  }

  const fetchFn = options.fetchImpl ?? (typeof fetch === "function" ? fetch : null);
  if (!fetchFn) {
    return {
      status: "error",
      isConfigured: false,
      shouldRenderSection: false,
      announcements: [],
      errorCode: "announcements/fetch-unavailable",
    };
  }

  let response: Response;
  try {
    response = await fetchFn(resolvedEndpoint.url, {
      method: "GET",
      headers: { Accept: "application/json" },
      cache: "no-store",
    });
  } catch {
    return {
      status: "error",
      isConfigured: true,
      shouldRenderSection: false,
      announcements: [],
      errorCode: "announcements/network-error",
    };
  }

  if (response.status === 404 || response.status === 501) {
    return {
      status: "unavailable",
      isConfigured: false,
      shouldRenderSection: false,
      announcements: [],
      errorCode: "announcements/proxy-not-found",
    };
  }

  let body: Record<string, unknown> | null = null;
  try {
    const parsed: unknown = await response.json();
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      body = parsed as Record<string, unknown>;
    }
  } catch {
    body = null;
  }

  if (!response.ok || !body || body.ok !== true) {
    return {
      status: "error",
      isConfigured: response.status !== 503,
      shouldRenderSection: false,
      announcements: [],
      errorCode:
        body && typeof body.code === "string"
          ? body.code
          : `announcements/http-${response.status}`,
    };
  }

  if (body.isConfigured === false || body.status === "unconfigured") {
    return {
      status: "unconfigured",
      isConfigured: false,
      shouldRenderSection: false,
      announcements: [],
      errorCode: null,
    };
  }

  if (!Array.isArray(body.announcements)) {
    return {
      status: "error",
      isConfigured: true,
      shouldRenderSection: false,
      announcements: [],
      errorCode: "announcements/invalid-payload",
    };
  }

  const sanitized: PublicAnnouncement[] = [];
  for (const rawItem of body.announcements) {
    const clean = sanitizePublishedAnnouncement(rawItem);
    if (clean) {
      sanitized.push(clean);
    }
  }

  if (sanitized.length === 0) {
    return {
      status: "empty",
      isConfigured: true,
      shouldRenderSection: false,
      announcements: [],
      errorCode: null,
    };
  }

  return {
    status: "available",
    isConfigured: true,
    shouldRenderSection: true,
    announcements: sanitized,
    errorCode: null,
  };
}
