/**
 * ============================================================================
 * ORTHOGONAL PD&I STUDIO — SA-04 LOT 04 (FIX-02)
 * Client public lecture seule des annonces Sanity CMS via proxy API serveur.
 *
 * Garanties strictes :
 * - Zéro import `@sanity/client` côté navigateur ; aucun appel direct vers
 *   `*.api.sanity.io` ou `*.apicdn.sanity.io`.
 * - Zéro donnée factice, zéro référence héritée externe, zéro fallback simulé.
 * - Zéro token privé, zéro mutation, zéro journalisation sensible.
 * - Raccordé au proxy serveur canonique `GET /api/public/announcements`.
 * ============================================================================
 */

import {
  classifySanityHttpError,
  normalizePublicSanityAnnouncement,
  SA04_SANITY_PUBLIC_PROXY_PATH,
  type SanityPublicAnnouncement,
  type SanityPublicAnnouncementsReadResult,
} from "../pdi/superadmin/sa04SanityFoundation";

export type {
  SanityAnnouncementPriority,
  SanityAnnouncementStatus,
  SanityAnnouncementTag,
  SanityClassifiedError,
  SanityErrorCode,
  SanityPublicAnnouncement,
  SanityPublicAnnouncementImage,
  SanityPublicAnnouncementsApiResponse,
  SanityPublicAnnouncementsReadResult,
  SanityPublicReadStatus,
} from "../pdi/superadmin/sa04SanityFoundation";

export const SANITY_PUBLIC_ANNOUNCEMENTS_PROXY_PATH =
  SA04_SANITY_PUBLIC_PROXY_PATH;

/**
 * Drapeau de disponibilité du proxy public `GET /api/public/announcements`.
 * Activé après réconciliation complète du contrat serveur/client (SA-04 Lot 04 FIX-02),
 * validation du montage serveur dans `server.ts`, et couverture contractuelle stricte.
 */
export const SANITY_PUBLIC_PROXY_READY_FOR_B2 = true as const;

export interface GetSanityAnnouncementsOptions {
  /**
   * Implémentation fetch injectable pour les tests unitaires/contrats.
   */
  readonly fetchImpl?: typeof fetch;
  /**
   * Permet de désactiver explicitement l'appel proxy (`false`) pour forcer un
   * fallback contrôlé `unavailable` sans requête réseau ni données factices.
   */
  readonly proxyEnabled?: boolean;
  readonly endpoint?: string;
}

function sanitizePublicAnnouncementList(
  items: readonly unknown[]
): SanityPublicAnnouncement[] {
  const sanitized: SanityPublicAnnouncement[] = [];
  for (const item of items) {
    const normalized = normalizePublicSanityAnnouncement(item);
    if (normalized) {
      sanitized.push(normalized);
    }
  }
  return sanitized;
}

/**
 * Lit les annonces publiques publiées via le proxy serveur canonique
 * `GET /api/public/announcements`.
 *
 * Distingue strictement :
 * - `unavailable` : proxy explicitement désactivé (`proxyEnabled: false`) ;
 * - `unconfigured` : proxy actif mais Sanity non configuré côté serveur ;
 * - `empty` : Sanity configuré, 0 annonce publiée valide ;
 * - `available` : >= 1 annonce publiée valide dans `featured`, `footer` ou `announcements` ;
 * - `error` : erreur réseau, HTTP 401/403/429/5xx ou réponse invalide (non masquée).
 */
export async function getSanityAnnouncements(
  options: GetSanityAnnouncementsOptions = {}
): Promise<SanityPublicAnnouncementsReadResult> {
  const shouldAttemptFetch =
    options.proxyEnabled === false
      ? false
      : options.proxyEnabled === true ||
        SANITY_PUBLIC_PROXY_READY_FOR_B2 ||
        typeof options.fetchImpl === "function";

  if (!shouldAttemptFetch) {
    return {
      status: "unavailable",
      isConfigured: false,
      featured: [],
      footer: [],
      announcements: [],
      error: {
        code: "sanity/proxy-not-implemented",
        httpStatus: null,
        retryable: false,
        message:
          "Public Sanity announcements proxy GET /api/public/announcements is disabled by client options.",
      },
    };
  }

  const fetchFn = options.fetchImpl ?? (typeof fetch === "function" ? fetch : null);
  if (!fetchFn) {
    return {
      status: "error",
      isConfigured: false,
      featured: [],
      footer: [],
      announcements: [],
      error: {
        code: "sanity/network-error",
        httpStatus: null,
        retryable: true,
        message: "No fetch implementation available to query public announcements proxy.",
      },
    };
  }

  const endpoint = options.endpoint ?? SANITY_PUBLIC_ANNOUNCEMENTS_PROXY_PATH;

  let response: Response;
  try {
    response = await fetchFn(endpoint, {
      method: "GET",
      headers: {
        Accept: "application/json",
      },
      cache: "no-store",
    });
  } catch {
    return {
      status: "error",
      isConfigured: true,
      featured: [],
      footer: [],
      announcements: [],
      error: {
        code: "sanity/network-error",
        httpStatus: null,
        retryable: true,
        message: "Network error while contacting public Sanity announcements proxy.",
      },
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

  if (!response.ok) {
    const serverMsg =
      body && typeof body.error === "string" ? body.error : undefined;
    return {
      status: "error",
      isConfigured: response.status !== 503,
      featured: [],
      footer: [],
      announcements: [],
      error: classifySanityHttpError(response.status, serverMsg),
    };
  }

  if (!body || body.ok !== true) {
    return {
      status: "error",
      isConfigured: false,
      featured: [],
      footer: [],
      announcements: [],
      error: {
        code: "sanity/invalid-response",
        httpStatus: response.status,
        retryable: false,
        message: "Invalid response payload received from public announcements proxy.",
      },
    };
  }

  if (body.isConfigured === false || body.status === "unconfigured") {
    return {
      status: "unconfigured",
      isConfigured: false,
      featured: [],
      footer: [],
      announcements: [],
      error: null,
    };
  }

  const hasFeatured = body.featured !== undefined;
  const hasFooter = body.footer !== undefined;
  const hasAnnouncements = body.announcements !== undefined;

  if (
    (hasFeatured && !Array.isArray(body.featured)) ||
    (hasFooter && !Array.isArray(body.footer)) ||
    (hasAnnouncements && !Array.isArray(body.announcements)) ||
    (!hasFeatured && !hasFooter && !hasAnnouncements)
  ) {
    return {
      status: "error",
      isConfigured: true,
      featured: [],
      footer: [],
      announcements: [],
      error: {
        code: "sanity/invalid-response",
        httpStatus: response.status,
        retryable: false,
        message: "Public announcements payload has invalid or missing channel arrays.",
      },
    };
  }

  const rawFeatured = Array.isArray(body.featured) ? body.featured : [];
  const rawFooter = Array.isArray(body.footer)
    ? body.footer
    : Array.isArray(body.announcements)
      ? body.announcements
      : [];
  const rawAnnouncements = Array.isArray(body.announcements)
    ? body.announcements
    : rawFooter;

  const featured = sanitizePublicAnnouncementList(rawFeatured);
  const footer = sanitizePublicAnnouncementList(rawFooter);
  const announcements = sanitizePublicAnnouncementList(rawAnnouncements);

  if (featured.length === 0 && footer.length === 0 && announcements.length === 0) {
    return {
      status: "empty",
      isConfigured: true,
      featured: [],
      footer: [],
      announcements: [],
      error: null,
    };
  }

  return {
    status: "available",
    isConfigured: true,
    featured,
    footer,
    announcements,
    error: null,
  };
}
