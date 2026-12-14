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
 *   Le client utilise exclusivement le proxy HTTP local monté côté serveur.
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

/** Le proxy serveur GET /api/public/announcements est implémenté en B2-2C.1. */
export const SANITY_PUBLIC_PROXY_READY_FOR_B2 = true as const;

export const SANITY_PUBLIC_ANNOUNCEMENTS_TIMEOUT_MS = 10_000 as const;

export interface GetSanityAnnouncementsOptions {
  /**
   * Implémentation fetch injectable pour les tests unitaires/contrats.
   * Si absente, utilise fetch natif pour appeler le proxy local same-origin.
   */
  readonly fetchImpl?: typeof fetch;
  /** Délai maximal d'attente du proxy ; valeur invalide = délai par défaut. */
  readonly timeoutMs?: number;
  /**
   * Permet aux tests ou au raccordement B2 d'activer explicitement l'appel HTTP
   * vers `GET /api/public/announcements`.
   */
  readonly proxyEnabled?: boolean;
  readonly endpoint?: string;
}

/**
 * Lit les annonces publiques publiées via le proxy serveur
 * `GET /api/public/announcements` (same-origin, sans accès direct à Sanity).
 *
 * Distingue strictement :
 * - `unavailable` : réservé à une configuration où le proxy n'est pas activé ;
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
          "Public Sanity announcements proxy GET /api/public/announcements is not yet available (proxy server not enabled).",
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

  const requestedTimeout = options.timeoutMs;
  const timeoutMs =
    typeof requestedTimeout === "number" &&
    Number.isFinite(requestedTimeout) &&
    requestedTimeout > 0
      ? Math.min(requestedTimeout, 60_000)
      : SANITY_PUBLIC_ANNOUNCEMENTS_TIMEOUT_MS;
  const controller = new AbortController();
  let timedOut = false;
  const timeoutId = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  let response: Response;
  try {
    response = await fetchFn(endpoint, {
      method: "GET",
      headers: {
        Accept: "application/json",
      },
      cache: "no-store",
      signal: controller.signal,
    });
  } catch {
    clearTimeout(timeoutId);
    return {
      status: "error",
      isConfigured: true,
      announcements: [],
      error: {
        code: "sanity/network-error",
        httpStatus: null,
        retryable: true,
        message: timedOut
          ? "Request timed out while contacting public Sanity announcements proxy."
          : "Network error while contacting public Sanity announcements proxy.",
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
  } finally {
    clearTimeout(timeoutId);
  }

  if (timedOut) {
    return {
      status: "error",
      isConfigured: true,
      announcements: [],
      error: {
        code: "sanity/network-error",
        httpStatus: null,
        retryable: true,
        message: "Request timed out while contacting public Sanity announcements proxy.",
      },
    };
  }

  const invalidResponse = () => ({
    status: "error" as const,
    isConfigured: true,
    announcements: [],
    error: {
      code: "sanity/invalid-response" as const,
      httpStatus: response.status,
      retryable: false,
      message: "Invalid response payload received from public announcements proxy.",
    },
  });

  if (!response.ok) {
    // Le proxy renvoie toujours une enveloppe d'erreur publique assainie.
    // Une réponse HTTP non conforme n'est jamais interprétée comme une erreur métier.
    const validErrorEnvelope =
      body !== null &&
      body.ok === false &&
      typeof body.isConfigured === "boolean" &&
      typeof body.code === "string" &&
      /^sanity\/[a-z-]{1,64}$/.test(body.code) &&
      typeof body.error === "string" &&
      body.error.trim().length > 0 &&
      body.error.length <= 240 &&
      (body.retryable === undefined || typeof body.retryable === "boolean");

    if (!validErrorEnvelope) {
      return invalidResponse();
    }

    return {
      status: "error",
      isConfigured: body.isConfigured as boolean,
      announcements: [],
      error: classifySanityHttpError(response.status, body.error as string),
    };
  }

  const validGeneratedAt = (value: unknown): boolean =>
    typeof value === "string" &&
    value.length <= 64 &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value) &&
    !Number.isNaN(Date.parse(value));

  if (
    !body ||
    body.ok !== true ||
    !["unconfigured", "empty", "available"].includes(String(body.status)) ||
    typeof body.isConfigured !== "boolean" ||
    !Array.isArray(body.announcements) ||
    (Object.prototype.hasOwnProperty.call(body, "generatedAt") &&
      !validGeneratedAt(body.generatedAt))
  ) {
    return invalidResponse();
  }

  const declaredStatus = body.status as "unconfigured" | "empty" | "available";
  const rawAnnouncements = body.announcements;

  if (
    (declaredStatus === "unconfigured" &&
      (body.isConfigured !== false || rawAnnouncements.length !== 0)) ||
    (declaredStatus === "empty" &&
      (body.isConfigured !== true || rawAnnouncements.length !== 0)) ||
    (declaredStatus === "available" &&
      (body.isConfigured !== true || rawAnnouncements.length === 0))
  ) {
    return invalidResponse();
  }

  if (declaredStatus === "unconfigured") {
    return {
      status: "unconfigured",
      isConfigured: false,
      announcements: [],
      error: null,
    };
  }

  const sanitizedAnnouncements: SanityPublicAnnouncement[] = [];
  for (const item of rawAnnouncements) {
    const normalized = normalizePublicSanityAnnouncement(item);
    if (normalized) {
      sanitizedAnnouncements.push(normalized);
    }
  }

  if (
    (declaredStatus === "empty" && sanitizedAnnouncements.length !== 0) ||
    (declaredStatus === "available" && sanitizedAnnouncements.length === 0)
  ) {
    return invalidResponse();
  }

  return {
    status: declaredStatus,
    isConfigured: true,
    announcements: sanitizedAnnouncements,
    error: null,
  };
}
