/**
 * ORTHOGONAL PD&I STUDIO — SA-04 LOT 04-B2-C.1
 * Proxy HTTP public en lecture seule pour les annonces Sanity publiées.
 *
 * - Le SDK Sanity reste exclusivement côté serveur.
 * - Seuls les documents natifs publiés ET editorialement status=published sont lus.
 * - Aucun champ système, brouillon, token ou détail interne n'est renvoyé.
 * - Les erreurs connues utilisent exclusivement le payload public assaini.
 */

import type { RequestHandler } from "express";
import {
  normalizePublicSanityAnnouncement,
  SA04_SANITY_PUBLIC_PROXY_PATH,
} from "../pdi/superadmin/sa04SanityFoundation.js";
import {
  SanityServerError,
  type SanityGateway,
} from "./sanityClient.js";

export const SANITY_PUBLIC_ANNOUNCEMENTS_QUERY = `
  *[
    _type == "announcement" &&
    status == "published"
  ] | order(publishedAt desc)[0...50] {
    "id": _id,
    title,
    "slug": slug.current,
    tag,
    status,
    content,
    author,
    publishedAt
  }
`.trim();

export function createSanityPublicAnnouncementsHandler(
  getGateway: () => SanityGateway
): RequestHandler {
  return async (_req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Vary", "Accept");

    let gateway: SanityGateway;
    try {
      gateway = getGateway();
      const config = gateway.getConfigStatus();

      if (config.status === "unconfigured") {
        return res.status(200).json({
          ok: true,
          status: "unconfigured",
          isConfigured: false,
          announcements: [],
        });
      }

      if (!config.canReadPublic) {
        return res.status(503).json({
          ok: false,
          isConfigured: false,
          error: "Sanity public content is not available because server configuration is invalid.",
          code: "sanity/misconfigured",
        });
      }

      const result: unknown = await gateway.queryPublic<unknown>(
        SANITY_PUBLIC_ANNOUNCEMENTS_QUERY
      );

      if (!Array.isArray(result)) {
        return res.status(502).json({
          ok: false,
          isConfigured: true,
          error: "Sanity returned an invalid public announcements payload.",
          code: "sanity/invalid-response",
        });
      }

      const announcements = result
        .map((item) => normalizePublicSanityAnnouncement(item))
        .filter((item) => item !== null);

      return res.status(200).json({
        ok: true,
        status: announcements.length > 0 ? "available" : "empty",
        isConfigured: true,
        announcements,
      });
    } catch (error) {
      if (error instanceof SanityServerError) {
        const payload = error.toPublicErrorPayload();
        return res.status(payload.httpStatus).json({
          ok: false,
          isConfigured: payload.code !== "sanity/unconfigured",
          error: payload.message,
          code: payload.code,
          retryable: payload.retryable,
        });
      }

      return res.status(503).json({
        ok: false,
        isConfigured: true,
        error: "Public Sanity announcements are temporarily unavailable.",
        code: "sanity/upstream-error",
        retryable: true,
      });
    }
  };
}

export const SANITY_PUBLIC_ANNOUNCEMENTS_ROUTE_PATH =
  SA04_SANITY_PUBLIC_PROXY_PATH;
