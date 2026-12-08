/**
 * ============================================================================
 * ORTHOGONAL PD&I STUDIO — SA-04 LOT 04-B1 (R1)
 * Client public lecture seule des annonces Sanity CMS via proxy API serveur.
 *
 * Garanties strictes :
 * - Zéro import `@sanity/client` côté navigateur ; aucun appel direct vers
 *   `*.api.sanity.io` ou `*.apicdn.sanity.io`.
 * - Zéro donnée factice, zéro référence héritée externe, zéro fallback simulé.
 * - Zéro token privé, zéro mutation, zéro journalisation sensible.
 * - Raccordement serveur cible (Lot 04-B2) : `GET /api/public/announcements`.
 *   Avant implémentation du Lot 04-B2, l'appel par défaut retourne un état
 *   explicite `unavailable` (`sanity/proxy-not-implemented`) sans simuler de
 *   réponse serveur.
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
  SanityAnnouncementStatus,
  SanityAnnouncementTag,
  SanityClassifiedError,
  SanityErrorCode,
  SanityPublicAnnouncement,
  SanityPublicAnnouncementsApiResponse,
  SanityPublicAnnouncementsReadResult,
  SanityPublicReadStatus,
} from "../pdi/superadmin/sa04SanityFoundation";

export const SANITY_PUBLIC_ANNOUNCEMENTS_PROXY_PATH =
  SA04_SANITY_PUBLIC_PROXY_PATH;

/**
 * Drapeau statique Lot 04-B1 : le proxy serveur `GET /api/public/announcements`
 * n'est pas encore implémenté (prévu en Lot 04-B2).
 */
export const SANITY_PUBLIC_PROXY_READY_FOR_B2 = false as const;

export interface GetSanityAnnouncementsOptions {
  /**
   * Implémentation fetch injectable pour les tests unitaires/contrats.
   * Si absente en Lot 04-B1, aucun appel réseau vers une route inexistante
   * n'est déclenché et un état `unavailable` explicite est retourné.
   */
  readonly fetchImpl?: typeof fetch;
  /**
   * Permet aux tests ou au raccordement B2 d'activer explicitement l'appel HTTP
   * vers `GET /api/public/announcements`.
   */
  readonly proxyEnabled?: boolean;
  readonly endpoint?: string;
}

/**
 * Lit les annonces publiques publiées via le futur proxy serveur
 * `GET /api/public/announcements`.
 *
 * Distingue strictement :
 * - `unavailable` : proxy B2 non encore raccordé ;
 * - `unconfigured` : proxy actif mais Sanity non configuré côté serveur ;
 * - `empty` : Sanity configuré, 0 annonce publiée ;
 * - `available` : >= 1 annonce publiée valide ;
 * - `error` : erreur réseau, HTTP 401/403/429/5xx ou réponse invalide (non masquée).
 */
export async function getSanityAnnouncements(
  options: GetSanityAnnouncementsOptions = {}
): Promise<SanityPublicAnnouncementsReadResult> {
  const hasInjectedFetch = typeof options.fetchImpl === "function";
  const shouldAttemptFetch =
    options.proxyEnabled === true ||
    (options.proxyEnabled !== false && hasInjectedFetch);

  if (!shouldAttemptFetch && !SANITY_PUBLIC_PROXY_READY_FOR_B2) {
    return {
      status: "unavailable",
      isConfigured: false,
      announcements: [],
      error: {
        code: "sanity/proxy-not-implemented",
        httpStatus: null,
        retryable: false,
        message:
          "Public Sanity announcements proxy GET /api/public/announcements is not yet available (pending Lot 04-B2).",
      },
    };
  }

  const fetchFn = options.fetchImpl ?? (typeof fetch === "function" ? fetch : null);
  if (!fetchFn) {
    return {
      status: "error",
      isConfigured: false,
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
      announcements: [],
      error: classifySanityHttpError(response.status, serverMsg),
    };
  }

  if (!body || body.ok !== true) {
    return {
      status: "error",
      isConfigured: false,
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
      announcements: [],
      error: null,
    };
  }

  if (!Array.isArray(body.announcements)) {
    return {
      status: "error",
      isConfigured: true,
      announcements: [],
      error: {
        code: "sanity/invalid-response",
        httpStatus: response.status,
        retryable: false,
        message: "Public announcements payload is missing an announcements array.",
      },
    };
  }

  const sanitizedAnnouncements: SanityPublicAnnouncement[] = [];
  for (const item of body.announcements) {
    const normalized = normalizePublicSanityAnnouncement(item);
    if (normalized) {
      sanitizedAnnouncements.push(normalized);
    }
  }

  if (sanitizedAnnouncements.length === 0) {
    return {
      status: "empty",
      isConfigured: true,
      announcements: [],
      error: null,
    };
  }

  return {
    status: "available",
    isConfigured: true,
    announcements: sanitizedAnnouncements,
    error: null,
  };
}
