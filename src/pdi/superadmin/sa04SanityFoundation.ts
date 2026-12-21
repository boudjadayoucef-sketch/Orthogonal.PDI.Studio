/**
 * ============================================================================
 * ORTHOGONAL PD&I STUDIO — SA-04 LOT 04-B1 (R1)
 * Contrats partagés, types stricts et validateurs purs pour Sanity CMS :
 * - Module 100 % pur et portable (zéro DOM, zéro SDK `@sanity/client`,
 *   zéro stockage navigateur, zéro appel réseau, zéro `process.env`, zéro secret).
 * - Note d'architecture : ces contrats définissent le modèle applicatif cible
 *   proposé pour Orthogonal PD&I Studio ; le schéma réel du projet Sanity
 *   distant sera vérifié et raccordé côté serveur lors du Lot 04-B2.
 * ============================================================================
 */

export const SA04_SANITY_ANNOUNCEMENT_STATUSES = [
  "draft",
  "published",
] as const;

export type SanityAnnouncementStatus =
  (typeof SA04_SANITY_ANNOUNCEMENT_STATUSES)[number];

export const SA04_SANITY_ANNOUNCEMENT_TAGS = [
  "feature",
  "maintenance",
  "info",
] as const;

export type SanityAnnouncementTag =
  (typeof SA04_SANITY_ANNOUNCEMENT_TAGS)[number];

export const SA04_SANITY_ANNOUNCEMENT_PRIORITIES = [
  "normal",
  "important",
  "urgent",
] as const;

export type SanityAnnouncementPriority =
  (typeof SA04_SANITY_ANNOUNCEMENT_PRIORITIES)[number];

export interface SanityPublicAnnouncementImage {
  readonly url: string;
  readonly alt?: string;
  readonly caption?: string;
}

export type SanityPublicReadStatus =
  | "unconfigured"
  | "unavailable"
  | "empty"
  | "available"
  | "error";

export type SanityErrorCode =
  | "sanity/unconfigured"
  | "sanity/proxy-not-implemented"
  | "sanity/unauthorized"
  | "sanity/forbidden"
  | "sanity/rate-limited"
  | "sanity/upstream-error"
  | "sanity/network-error"
  | "sanity/invalid-response"
  | "sanity/invalid-payload"
  | "sanity/validation-error"
  | "sanity/reserved-field-forbidden"
  | "admin/forbidden-client-actor-override";

export interface SanityClassifiedError {
  readonly code: SanityErrorCode;
  readonly httpStatus: number | null;
  readonly retryable: boolean;
  readonly message: string;
}

/**
 * Contrat applicatif cible d'une annonce Sanity (lecture complète ou admin).
 */
export interface SanityAnnouncementRecord {
  readonly id: string;
  readonly title: string;
  readonly slug: string;
  readonly tag: SanityAnnouncementTag;
  readonly status: SanityAnnouncementStatus;
  readonly content: string;
  readonly author: string | null;
  readonly publishedAt: string | null;
  readonly createdAt?: string | null;
  readonly updatedAt?: string | null;
}

/**
 * Projection publique canonique (contenus publiés uniquement, aucun brouillon,
 * aucun identifiant Sanity interne ni métadonnée d'administration).
 * `slug` constitue l'identifiant public canonique.
 */
export interface SanityPublicAnnouncement {
  readonly title: string;
  readonly slug: string;
  readonly tag: SanityAnnouncementTag;
  readonly status: "published";
  readonly content: string;
  readonly priority: SanityAnnouncementPriority;
  readonly images: readonly SanityPublicAnnouncementImage[];
  readonly videoUrl?: string;
  readonly author?: string | null;
  readonly publishedAt?: string | null;
}

export interface SanityAnnouncementCreatePayload {
  readonly title: string;
  readonly slug: string;
  readonly tag: SanityAnnouncementTag;
  readonly content: string;
  readonly author?: string | null;
  readonly publishedAt?: string | null;
}

export interface SanityAnnouncementUpdatePayload {
  readonly title?: string;
  readonly slug?: string;
  readonly tag?: SanityAnnouncementTag;
  readonly content?: string;
  readonly author?: string | null;
  readonly publishedAt?: string | null;
}

export interface SanityPublicAnnouncementsReadResult {
  readonly status: SanityPublicReadStatus;
  readonly isConfigured: boolean;
  readonly featured: readonly SanityPublicAnnouncement[];
  readonly footer: readonly SanityPublicAnnouncement[];
  readonly announcements: readonly SanityPublicAnnouncement[];
  readonly error: SanityClassifiedError | null;
}

/**
 * Contrat de réponse canonique du proxy serveur `GET /api/public/announcements`
 * (réconcilié entre le serveur B2, le client public B1 et la vitrine marketing).
 * `announcements` est préservé comme alias de compatibilité de `footer`.
 */
export type SanityPublicAnnouncementsApiResponse =
  | {
      readonly ok: true;
      readonly status: "unconfigured" | "empty" | "available";
      readonly isConfigured: boolean;
      readonly featured: readonly SanityPublicAnnouncement[];
      readonly footer: readonly SanityPublicAnnouncement[];
      readonly announcements: readonly SanityPublicAnnouncement[];
      readonly generatedAt?: string;
    }
  | {
      readonly ok: false;
      readonly status?: "unavailable" | "error";
      readonly code: SanityErrorCode | "public/announcements-unavailable";
      readonly error: string;
    };

export interface Sa04SanityValidationSuccess<T> {
  readonly ok: true;
  readonly data: T;
}

export interface Sa04SanityValidationFailure {
  readonly ok: false;
  readonly code: SanityErrorCode;
  readonly error: string;
}

export type Sa04SanityValidationResult<T> =
  | Sa04SanityValidationSuccess<T>
  | Sa04SanityValidationFailure;

export const SA04_SANITY_MIN_TITLE_LENGTH = 3 as const;
export const SA04_SANITY_MAX_TITLE_LENGTH = 180 as const;
export const SA04_SANITY_MIN_CONTENT_LENGTH = 10 as const;
export const SA04_SANITY_MAX_CONTENT_LENGTH = 10000 as const;
export const SA04_SANITY_MIN_SLUG_LENGTH = 2 as const;
export const SA04_SANITY_MAX_SLUG_LENGTH = 120 as const;
export const SA04_SANITY_MAX_AUTHOR_LENGTH = 100 as const;
export const SA04_SANITY_MAX_ID_LENGTH = 128 as const;

export const SA04_SANITY_PUBLIC_PROXY_PATH = "/api/public/announcements" as const;

export const SA04_SANITY_FORBIDDEN_ACTOR_OVERRIDE_FIELDS = [
  "actorUserId",
  "actor_user_id",
  "actorEmail",
  "actor_email",
  "actorId",
  "actor_id",
  "createdBy",
  "created_by",
  "updatedBy",
  "updated_by",
  "publishedBy",
  "published_by",
  "isSuperAdmin",
  "adminRole",
  "grantedCapabilities",
] as const;

export const SA04_SANITY_RESERVED_FIELDS = [
  "_id",
  "_type",
  "_rev",
  "_createdAt",
  "_updatedAt",
  "id",
  "status",
  "createdAt",
  "created_at",
  "updatedAt",
  "updated_at",
  "role",
  "permissions",
  "user_metadata",
  "app_metadata",
] as const;

const ALLOWED_CREATE_KEYS = new Set<string>([
  "title",
  "slug",
  "tag",
  "content",
  "author",
  "publishedAt",
]);

const ALLOWED_UPDATE_KEYS = new Set<string>([
  "title",
  "slug",
  "tag",
  "content",
  "author",
  "publishedAt",
]);

const SLUG_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const SAFE_DOCUMENT_ID_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;
const CONTROL_CHARS_REGEX = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/;
const TITLE_DISALLOWED_HTML_REGEX = /<[^>]*>/;
const UNSAFE_CONTENT_SCRIPT_REGEX =
  /<\s*\/?\s*(?:script|iframe|object|embed|style)\b|javascript\s*:|vbscript\s*:|on[a-z]+\s*=/i;

const SB_SECRET_PREFIX = ["sb", "_secret_"].join("");
const SECRET_VALUE_PATTERNS: readonly RegExp[] = [
  new RegExp(`${SB_SECRET_PREFIX}[0-9a-zA-Z_-]{8,}`, "i"),
  /\bsbp_[0-9a-zA-Z]{16,}\b/i,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}\b/,
  /\bBearer\s+[A-Za-z0-9._~+/-]{10,}=*/i,
  /\bsk_(?:live|test)_[0-9a-zA-Z_-]{8,}\b/i,
  /\bsk_[A-Za-z0-9_-]{20,}\b/,
  /-----BEGIN\s+[A-Z0-9\s]*PRIVATE KEY-----/i,
];

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype
  );
}

function containsSensitiveSecretPattern(value: string): boolean {
  return SECRET_VALUE_PATTERNS.some((pattern) => pattern.test(value));
}

export function isValidSanityAnnouncementStatus(
  value: unknown
): value is SanityAnnouncementStatus {
  return (
    typeof value === "string" &&
    (SA04_SANITY_ANNOUNCEMENT_STATUSES as readonly string[]).includes(value)
  );
}

export function isValidSanityAnnouncementTag(
  value: unknown
): value is SanityAnnouncementTag {
  return (
    typeof value === "string" &&
    (SA04_SANITY_ANNOUNCEMENT_TAGS as readonly string[]).includes(value)
  );
}

export function validateSanityDocumentId(
  rawId: unknown
): Sa04SanityValidationResult<string> {
  if (typeof rawId !== "string") {
    return {
      ok: false,
      code: "sanity/validation-error",
      error: "Announcement document id must be a string.",
    };
  }
  const trimmed = rawId.trim();
  if (!trimmed || trimmed.length > SA04_SANITY_MAX_ID_LENGTH) {
    return {
      ok: false,
      code: "sanity/validation-error",
      error: "Announcement document id is empty or exceeds maximum length.",
    };
  }
  if (
    trimmed.startsWith("drafts.") ||
    trimmed.includes("..") ||
    !SAFE_DOCUMENT_ID_REGEX.test(trimmed)
  ) {
    return {
      ok: false,
      code: "sanity/validation-error",
      error: "Announcement document id contains invalid characters or reserved prefix.",
    };
  }
  return { ok: true, data: trimmed };
}

export function validateSanityAnnouncementTitle(
  rawTitle: unknown
): Sa04SanityValidationResult<string> {
  if (typeof rawTitle !== "string") {
    return {
      ok: false,
      code: "sanity/validation-error",
      error: "Announcement title must be a string.",
    };
  }
  const trimmed = rawTitle.trim();
  if (
    trimmed.length < SA04_SANITY_MIN_TITLE_LENGTH ||
    trimmed.length > SA04_SANITY_MAX_TITLE_LENGTH
  ) {
    return {
      ok: false,
      code: "sanity/validation-error",
      error: `Announcement title must be between ${SA04_SANITY_MIN_TITLE_LENGTH} and ${SA04_SANITY_MAX_TITLE_LENGTH} characters.`,
    };
  }
  if (
    CONTROL_CHARS_REGEX.test(trimmed) ||
    TITLE_DISALLOWED_HTML_REGEX.test(trimmed) ||
    UNSAFE_CONTENT_SCRIPT_REGEX.test(trimmed)
  ) {
    return {
      ok: false,
      code: "sanity/validation-error",
      error: "Announcement title contains forbidden HTML or control characters.",
    };
  }
  if (containsSensitiveSecretPattern(trimmed)) {
    return {
      ok: false,
      code: "sanity/validation-error",
      error: "Announcement title cannot contain credentials or tokens.",
    };
  }
  return { ok: true, data: trimmed };
}

export function validateSanityAnnouncementContent(
  rawContent: unknown
): Sa04SanityValidationResult<string> {
  if (typeof rawContent !== "string") {
    return {
      ok: false,
      code: "sanity/validation-error",
      error: "Announcement content must be a string.",
    };
  }
  const trimmed = rawContent.trim();
  if (
    trimmed.length < SA04_SANITY_MIN_CONTENT_LENGTH ||
    trimmed.length > SA04_SANITY_MAX_CONTENT_LENGTH
  ) {
    return {
      ok: false,
      code: "sanity/validation-error",
      error: `Announcement content must be between ${SA04_SANITY_MIN_CONTENT_LENGTH} and ${SA04_SANITY_MAX_CONTENT_LENGTH} characters.`,
    };
  }
  if (
    CONTROL_CHARS_REGEX.test(trimmed) ||
    UNSAFE_CONTENT_SCRIPT_REGEX.test(trimmed)
  ) {
    return {
      ok: false,
      code: "sanity/validation-error",
      error: "Announcement content contains unsafe script or control characters.",
    };
  }
  if (containsSensitiveSecretPattern(trimmed)) {
    return {
      ok: false,
      code: "sanity/validation-error",
      error: "Announcement content cannot contain credentials or tokens.",
    };
  }
  return { ok: true, data: trimmed };
}

export function validateSanityAnnouncementSlug(
  rawSlug: unknown
): Sa04SanityValidationResult<string> {
  if (typeof rawSlug !== "string") {
    return {
      ok: false,
      code: "sanity/validation-error",
      error: "Announcement slug must be a string.",
    };
  }
  const trimmed = rawSlug.trim().toLowerCase();
  if (
    trimmed.length < SA04_SANITY_MIN_SLUG_LENGTH ||
    trimmed.length > SA04_SANITY_MAX_SLUG_LENGTH ||
    !SLUG_REGEX.test(trimmed)
  ) {
    return {
      ok: false,
      code: "sanity/validation-error",
      error: "Announcement slug must be lowercase kebab-case (2..120 chars).",
    };
  }
  return { ok: true, data: trimmed };
}

export function validateSanityAnnouncementAuthor(
  rawAuthor: unknown
): Sa04SanityValidationResult<string | null> {
  if (rawAuthor === undefined || rawAuthor === null) {
    return { ok: true, data: null };
  }
  if (typeof rawAuthor !== "string") {
    return {
      ok: false,
      code: "sanity/validation-error",
      error: "Announcement author must be a string or null.",
    };
  }
  const trimmed = rawAuthor.trim();
  if (!trimmed) {
    return { ok: true, data: null };
  }
  if (
    trimmed.length > SA04_SANITY_MAX_AUTHOR_LENGTH ||
    CONTROL_CHARS_REGEX.test(trimmed) ||
    TITLE_DISALLOWED_HTML_REGEX.test(trimmed) ||
    containsSensitiveSecretPattern(trimmed)
  ) {
    return {
      ok: false,
      code: "sanity/validation-error",
      error: "Announcement author is invalid or exceeds maximum length.",
    };
  }
  return { ok: true, data: trimmed };
}

export function validateSanityIsoDate(
  rawDate: unknown,
  fieldName = "publishedAt"
): Sa04SanityValidationResult<string | null> {
  if (rawDate === undefined || rawDate === null) {
    return { ok: true, data: null };
  }
  if (typeof rawDate !== "string") {
    return {
      ok: false,
      code: "sanity/validation-error",
      error: `${fieldName} must be an ISO-8601 date string or null.`,
    };
  }
  const trimmed = rawDate.trim();
  if (!trimmed) {
    return { ok: true, data: null };
  }
  if (
    !/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2}))?$/.test(
      trimmed
    )
  ) {
    return {
      ok: false,
      code: "sanity/validation-error",
      error: `${fieldName} must follow ISO-8601 format.`,
    };
  }
  const parsed = Date.parse(trimmed);
  if (Number.isNaN(parsed)) {
    return {
      ok: false,
      code: "sanity/validation-error",
      error: `${fieldName} is not a valid calendar date.`,
    };
  }
  return { ok: true, data: new Date(parsed).toISOString() };
}

export function detectSanityForbiddenActorOverride(
  payload: unknown
): string | null {
  if (!isPlainRecord(payload)) {
    return null;
  }
  for (const key of SA04_SANITY_FORBIDDEN_ACTOR_OVERRIDE_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(payload, key)) {
      const val = payload[key];
      if (val !== undefined && val !== null && String(val).trim().length > 0) {
        return key;
      }
      return key;
    }
  }
  return null;
}

export function detectSanityReservedFields(payload: unknown): string | null {
  if (!isPlainRecord(payload)) {
    return null;
  }
  for (const key of SA04_SANITY_RESERVED_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(payload, key)) {
      return key;
    }
  }
  return null;
}

function validateCommonGuardChecks(
  rawPayload: unknown
): Sa04SanityValidationResult<Record<string, unknown>> {
  if (!isPlainRecord(rawPayload)) {
    return {
      ok: false,
      code: "sanity/invalid-payload",
      error: "Request body must be a plain JSON object.",
    };
  }

  const actorOverrideKey = detectSanityForbiddenActorOverride(rawPayload);
  if (actorOverrideKey) {
    return {
      ok: false,
      code: "admin/forbidden-client-actor-override",
      error: `Forbidden: Client-supplied actor or privilege field '${actorOverrideKey}' is rejected.`,
    };
  }

  const reservedKey = detectSanityReservedFields(rawPayload);
  if (reservedKey) {
    return {
      ok: false,
      code: "sanity/reserved-field-forbidden",
      error: `Forbidden: Reserved system field '${reservedKey}' cannot be supplied by client.`,
    };
  }

  return { ok: true, data: rawPayload };
}

function isValidationFailure<T>(
  result: Sa04SanityValidationResult<T>
): result is Sa04SanityValidationFailure {
  return result.ok === false;
}

export function validateCreateSanityAnnouncementPayload(
  rawPayload: unknown
): Sa04SanityValidationResult<SanityAnnouncementCreatePayload> {
  const guard = validateCommonGuardChecks(rawPayload);
  if (isValidationFailure(guard)) return guard;
  const body = guard.data;

  for (const key of Object.keys(body)) {
    if (!ALLOWED_CREATE_KEYS.has(key)) {
      return {
        ok: false,
        code: "sanity/invalid-payload",
        error: `Unsupported property '${key}' in announcement create payload.`,
      };
    }
  }

  const titleCheck = validateSanityAnnouncementTitle(body.title);
  if (isValidationFailure(titleCheck)) return titleCheck;

  const slugCheck = validateSanityAnnouncementSlug(body.slug);
  if (isValidationFailure(slugCheck)) return slugCheck;

  if (!isValidSanityAnnouncementTag(body.tag)) {
    return {
      ok: false,
      code: "sanity/validation-error",
      error: `Announcement tag must be one of: ${SA04_SANITY_ANNOUNCEMENT_TAGS.join(", ")}.`,
    };
  }

  const contentCheck = validateSanityAnnouncementContent(body.content);
  if (isValidationFailure(contentCheck)) return contentCheck;

  const authorCheck = validateSanityAnnouncementAuthor(body.author);
  if (isValidationFailure(authorCheck)) return authorCheck;

  const publishedAtCheck = validateSanityIsoDate(body.publishedAt, "publishedAt");
  if (isValidationFailure(publishedAtCheck)) return publishedAtCheck;

  return {
    ok: true,
    data: {
      title: titleCheck.data,
      slug: slugCheck.data,
      tag: body.tag,
      content: contentCheck.data,
      author: authorCheck.data,
      publishedAt: publishedAtCheck.data,
    },
  };
}

export function validateUpdateSanityAnnouncementPayload(
  rawPayload: unknown
): Sa04SanityValidationResult<SanityAnnouncementUpdatePayload> {
  const guard = validateCommonGuardChecks(rawPayload);
  if (isValidationFailure(guard)) return guard;
  const body = guard.data;

  const keys = Object.keys(body);
  if (keys.length === 0) {
    return {
      ok: false,
      code: "sanity/invalid-payload",
      error: "Announcement update payload must provide at least one mutable field.",
    };
  }

  for (const key of keys) {
    if (!ALLOWED_UPDATE_KEYS.has(key)) {
      return {
        ok: false,
        code: "sanity/invalid-payload",
        error: `Unsupported property '${key}' in announcement update payload.`,
      };
    }
  }

  let title: string | undefined;
  if (Object.prototype.hasOwnProperty.call(body, "title")) {
    const check = validateSanityAnnouncementTitle(body.title);
    if (isValidationFailure(check)) return check;
    title = check.data;
  }

  let slug: string | undefined;
  if (Object.prototype.hasOwnProperty.call(body, "slug")) {
    const check = validateSanityAnnouncementSlug(body.slug);
    if (isValidationFailure(check)) return check;
    slug = check.data;
  }

  let tag: SanityAnnouncementTag | undefined;
  if (Object.prototype.hasOwnProperty.call(body, "tag")) {
    if (!isValidSanityAnnouncementTag(body.tag)) {
      return {
        ok: false,
        code: "sanity/validation-error",
        error: `Announcement tag must be one of: ${SA04_SANITY_ANNOUNCEMENT_TAGS.join(", ")}.`,
      };
    }
    tag = body.tag;
  }

  let content: string | undefined;
  if (Object.prototype.hasOwnProperty.call(body, "content")) {
    const check = validateSanityAnnouncementContent(body.content);
    if (isValidationFailure(check)) return check;
    content = check.data;
  }

  let author: string | null | undefined;
  if (Object.prototype.hasOwnProperty.call(body, "author")) {
    const check = validateSanityAnnouncementAuthor(body.author);
    if (isValidationFailure(check)) return check;
    author = check.data;
  }

  let publishedAt: string | null | undefined;
  if (Object.prototype.hasOwnProperty.call(body, "publishedAt")) {
    const check = validateSanityIsoDate(body.publishedAt, "publishedAt");
    if (isValidationFailure(check)) return check;
    publishedAt = check.data;
  }

  return {
    ok: true,
    data: {
      ...(title !== undefined ? { title } : {}),
      ...(slug !== undefined ? { slug } : {}),
      ...(tag !== undefined ? { tag } : {}),
      ...(content !== undefined ? { content } : {}),
      ...(author !== undefined ? { author } : {}),
      ...(publishedAt !== undefined ? { publishedAt } : {}),
    },
  };
}

/**
 * Classifie sans fuite de secret les erreurs HTTP retournées par le proxy ou Sanity.
 */
export function classifySanityHttpError(
  httpStatus: number,
  safeServerMessage?: string | null
): SanityClassifiedError {
  const sanitized =
    typeof safeServerMessage === "string" &&
    safeServerMessage.trim().length > 0 &&
    !containsSensitiveSecretPattern(safeServerMessage)
      ? safeServerMessage.trim().slice(0, 240)
      : null;

  if (httpStatus === 401) {
    return {
      code: "sanity/unauthorized",
      httpStatus: 401,
      retryable: false,
      message:
        sanitized ?? "Sanity CMS authentication rejected by upstream server (HTTP 401).",
    };
  }

  if (httpStatus === 403) {
    return {
      code: "sanity/forbidden",
      httpStatus: 403,
      retryable: false,
      message:
        sanitized ?? "Sanity CMS access forbidden by upstream policy (HTTP 403).",
    };
  }

  if (httpStatus === 429) {
    return {
      code: "sanity/rate-limited",
      httpStatus: 429,
      retryable: true,
      message:
        sanitized ?? "Sanity CMS rate limit exceeded (HTTP 429). Please retry later.",
    };
  }

  return {
    code: "sanity/upstream-error",
    httpStatus,
    retryable: httpStatus >= 500,
    message:
      sanitized ?? `Sanity CMS request failed with HTTP status ${httpStatus}.`,
  };
}

export function isValidSanityAnnouncementPriority(
  value: unknown
): value is SanityAnnouncementPriority {
  return (
    typeof value === "string" &&
    (SA04_SANITY_ANNOUNCEMENT_PRIORITIES as readonly string[]).includes(value)
  );
}

function isSafePublicHttpsUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (
    trimmed.length === 0 ||
    trimmed.length > 2048 ||
    CONTROL_CHARS_REGEX.test(trimmed) ||
    containsSensitiveSecretPattern(trimmed)
  ) {
    return false;
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:";
  } catch {
    return false;
  }
}

function normalizeOptionalPublicText(
  value: unknown,
  maxLength: number
): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (
    trimmed.length === 0 ||
    trimmed.length > maxLength ||
    CONTROL_CHARS_REGEX.test(trimmed) ||
    TITLE_DISALLOWED_HTML_REGEX.test(trimmed) ||
    containsSensitiveSecretPattern(trimmed)
  ) {
    return undefined;
  }
  return trimmed;
}

function normalizePublicAnnouncementImages(
  rawImages: unknown
): readonly SanityPublicAnnouncementImage[] | null {
  if (rawImages === undefined) {
    return [];
  }
  if (!Array.isArray(rawImages)) {
    return null;
  }
  const normalized: SanityPublicAnnouncementImage[] = [];
  for (const entry of rawImages) {
    if (!isPlainRecord(entry) || !isSafePublicHttpsUrl(entry.url)) {
      continue;
    }
    const alt = normalizeOptionalPublicText(entry.alt, 200);
    const caption = normalizeOptionalPublicText(entry.caption, 300);
    normalized.push({
      url: entry.url.trim(),
      ...(alt ? { alt } : {}),
      ...(caption ? { caption } : {}),
    });
  }
  return normalized;
}

/**
 * Valide et normalise une annonce publique reçue du proxy `/api/public/announcements`.
 *
 * Garanties strictes :
 * - Requiert explicitement `status === "published"` (ne fabrique jamais ce statut).
 * - Rejette tout brouillon (`drafts.*`, `status !== "published"`, `nativeState !== "published"`,
 *   annonce archivée) ou champ invalide.
 * - N'exige ni n'expose aucun identifiant interne (`id`, `_id`, révisions, `distribution`) :
 *   `slug` est l'identifiant public canonique.
 */
export function normalizePublicSanityAnnouncement(
  raw: unknown
): SanityPublicAnnouncement | null {
  if (!isPlainRecord(raw)) {
    return null;
  }

  // Défense en profondeur : rejeter toute fuite potentielle de brouillon ou d'archive
  for (const candidateId of [raw.id, raw._id]) {
    if (
      typeof candidateId === "string" &&
      candidateId.trim().toLowerCase().startsWith("drafts.")
    ) {
      return null;
    }
  }
  if (raw.nativeState !== undefined && raw.nativeState !== "published") {
    return null;
  }
  if (
    raw.archivedAt !== undefined &&
    raw.archivedAt !== null &&
    raw.archivedAt !== ""
  ) {
    return null;
  }

  // Statut de publication strictement vérifié (jamais inventé si absent ou inconnu)
  if (raw.status !== "published") {
    return null;
  }

  const titleCheck = validateSanityAnnouncementTitle(raw.title);
  if (!titleCheck.ok) {
    return null;
  }

  const contentCheck = validateSanityAnnouncementContent(raw.content);
  if (!contentCheck.ok) {
    return null;
  }

  const slugCheck = validateSanityAnnouncementSlug(raw.slug);
  if (!slugCheck.ok) {
    return null;
  }

  if (!isValidSanityAnnouncementTag(raw.tag)) {
    return null;
  }

  let priority: SanityAnnouncementPriority = "normal";
  if (raw.priority !== undefined) {
    if (!isValidSanityAnnouncementPriority(raw.priority)) {
      return null;
    }
    priority = raw.priority;
  }

  const images = normalizePublicAnnouncementImages(raw.images);
  if (images === null) {
    return null;
  }

  let videoUrl: string | undefined;
  if (raw.videoUrl !== undefined && raw.videoUrl !== null && raw.videoUrl !== "") {
    if (!isSafePublicHttpsUrl(raw.videoUrl)) {
      return null;
    }
    videoUrl = raw.videoUrl.trim();
  }

  const authorCheck = validateSanityAnnouncementAuthor(raw.author);
  if (!authorCheck.ok) {
    return null;
  }

  const dateCheck = validateSanityIsoDate(raw.publishedAt, "publishedAt");
  if (!dateCheck.ok) {
    return null;
  }

  return {
    title: titleCheck.data,
    slug: slugCheck.data,
    tag: raw.tag,
    status: "published",
    content: contentCheck.data,
    priority,
    images,
    ...(videoUrl ? { videoUrl } : {}),
    author: authorCheck.data,
    publishedAt: dateCheck.data,
  };
}
