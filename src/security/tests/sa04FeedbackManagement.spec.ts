/**
 * ============================================================================
 * ORTHOGONAL PD&I STUDIO — SA-04 LOT 03 (WORKFLOW 4.3)
 * Suite de tests exhaustive : Feedback Management (`public.feedback`)
 * ============================================================================
 *
 * Couvre les 17+ scénarios obligatoires :
 *  1. Utilisateur non authentifié -> HTTP 401
 *  2. Utilisateur client authentifié -> HTTP 403
 *  3. Admin non autorisé (`role = 'admin'`, `super_admin` non confirmé/suspendu) -> HTTP 403
 *  4. Super Admin actif confirmé (`7243efe7-113d-45f2-8f2e-044799b25ff0`) -> HTTP 200
 *  5. Base vide -> état vide réel, zéro faux feedback, zéro faux compteur
 *  6. Filtrage, recherche, tri chronologique et pagination réelle
 *  7. Détail d'un feedback inexistant -> HTTP 404 (et UUID invalide -> 400)
 *  8. Mise à jour valide de statut et/ou admin_notes (préservation des champs non modifiés)
 *  9. Rejet d'un statut invalide -> HTTP 400 (et champs immuables / transition invalide)
 * 10. Rejet d'un admin_notes dépassant la taille maximale (> 2000 car.) -> HTTP 400
 * 11. Rejet d'usurpation d'acteur (actorUserId, actorEmail, headers) -> HTTP 403
 * 12. Journalisation d'audit obligatoire dans public.audit_logs SANS message utilisateur complet
 * 13. Échec de mutation si l'audit échoue (fail-closed 503 + rollback vérifié)
 * 14. Zéro fuite de secret ou credential dans réponses, logs et bundle navigateur
 * 15. Préservation des feedbacks existants et des lots antérieurs
 * 16. Préservation de la soumission utilisateur POST /api/feedback (user_name <= 100 car.)
 * 17. Préservation du Super Admin protégé sans création de nouveau Super Admin
 * 18. Conflit de concurrence optimiste (409)
 * 19. Validation PostgreSQL/PGlite MIG-02 (contraintes, trigger guard_feedback_fields, RLS)
 * 20. États UI React SSR & séparation stricte navigateur / serveur
 */

import fs from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { startServer, type StartedPdiServer } from "../../../server.ts";
import { MIG06_MIGRATION_FILES } from "../../db/supabaseSchema.ts";
import { PdiSupabaseSuperAdminPanelView } from "../../pdi/superadmin/PdiSupabaseSuperAdminPanel.tsx";
import { Sa04FeedbackSection } from "../../pdi/superadmin/Sa04FeedbackSection.tsx";
import {
  isAllowedFeedbackStatusTransition,
  SA04_FEEDBACK_CATEGORIES,
  SA04_FEEDBACK_MAX_ADMIN_NOTES_LENGTH,
  SA04_FEEDBACK_MAX_USER_NAME_LENGTH,
  SA04_FEEDBACK_STATUSES,
} from "../../pdi/superadmin/sa04FeedbackFoundation.ts";
import {
  ALL_SUPABASE_ADMIN_CAPABILITIES,
  getSupabaseSuperAdminSection,
  SA04_OPERATIONAL_SECTION_IDS,
  SA04_PENDING_DEVELOPMENT_SECTION_IDS,
} from "../../pdi/superadmin/supabaseSuperAdminFoundation.ts";
import type { SupabaseServerAuthGateway } from "../../server/supabaseAuth.ts";
import { createSupabaseBusinessActionsService } from "../../server/supabaseRepositories.ts";
import {
  createSupabaseSuperAdminFeedbackService,
  SupabaseAdminFeedbackError,
} from "../../server/supabaseSuperAdminFeedbackService.ts";

const ROOT = process.cwd();
const TEST_SUPABASE_URL = "https://sa04-feedback-test.supabase.co";

const SUPER_ADMIN_UUID = "7243efe7-113d-45f2-8f2e-044799b25ff0";
const SUPER_ADMIN_EMAIL = "orthogonaleng@gmail.com";
const STAFF_ADMIN_UUID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const CLIENT_UUID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const CLIENT_LONG_NAME_UUID = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const UNCONFIRMED_SUPER_ADMIN_UUID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const SUSPENDED_SUPER_ADMIN_UUID = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

function makeFakeSupabaseJwt(sub: string, email: string): string {
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
  const nowSec = Math.floor(Date.now() / 1000);
  const payload = Buffer.from(
    JSON.stringify({
      sub,
      email,
      aud: "authenticated",
      iss: `${TEST_SUPABASE_URL}/auth/v1`,
      iat: nowSec - 10,
      exp: nowSec + 3600,
    })
  ).toString("base64url");
  return `${header}.${payload}.sa04_feedback_sig`;
}

interface InMemoryFeedbackRow {
  id: string;
  user_id: string;
  user_email: string;
  user_name: string | null;
  category: string;
  rating: number;
  title: string;
  message: string;
  status: string;
  admin_notes: string | null;
  created_at: string;
  updated_at: string;
}

function createFeedbackTestEnv() {
  const feedbackRows: InMemoryFeedbackRow[] = [];
  const auditLogs: Array<Record<string, unknown>> = [];
  const profiles = new Map<string, Record<string, unknown>>([
    [
      SUPER_ADMIN_UUID,
      {
        id: SUPER_ADMIN_UUID,
        email: SUPER_ADMIN_EMAIL,
        name: "Primary Super Admin",
        display_name: "Primary Super Admin",
        role: "super_admin",
        status: "active",
        account_type: "enterprise",
        subscription_plan: "lifetime",
        company: "Orthogonal PD&I",
        country: "Algeria",
        country_code: "DZ",
      },
    ],
    [
      STAFF_ADMIN_UUID,
      {
        id: STAFF_ADMIN_UUID,
        email: "staff@orthogonal.dz",
        name: "Staff Admin",
        display_name: "Staff Admin",
        role: "admin",
        status: "active",
        account_type: "pro",
        subscription_plan: "yearly",
        company: "Orthogonal",
        country: "Algeria",
        country_code: "DZ",
      },
    ],
    [
      CLIENT_UUID,
      {
        id: CLIENT_UUID,
        email: "engineer@client.dz",
        name: "Amina Benali",
        display_name: "Amina Benali",
        role: "client",
        status: "active",
        account_type: "pro",
        subscription_plan: "yearly",
        company: "Sonatrach Engineering",
        country: "Algeria",
        country_code: "DZ",
      },
    ],
    [
      CLIENT_LONG_NAME_UUID,
      {
        id: CLIENT_LONG_NAME_UUID,
        email: "longname@client.fr",
        name: "N".repeat(120),
        display_name: "Long Name User",
        role: "client",
        status: "active",
        account_type: "basic",
        subscription_plan: "monthly",
        company: "Paris Piping",
        country: "France",
        country_code: "FR",
      },
    ],
    [
      UNCONFIRMED_SUPER_ADMIN_UUID,
      {
        id: UNCONFIRMED_SUPER_ADMIN_UUID,
        email: "unconfirmed@orthogonal.dz",
        name: "Unconfirmed SA",
        display_name: null,
        role: "super_admin",
        status: "active",
        account_type: "enterprise",
        subscription_plan: "lifetime",
        company: null,
        country: "Algeria",
        country_code: "DZ",
      },
    ],
    [
      SUSPENDED_SUPER_ADMIN_UUID,
      {
        id: SUSPENDED_SUPER_ADMIN_UUID,
        email: "suspended@orthogonal.dz",
        name: "Suspended SA",
        display_name: null,
        role: "super_admin",
        status: "suspended",
        account_type: "enterprise",
        subscription_plan: "lifetime",
        company: null,
        country: "Algeria",
        country_code: "DZ",
      },
    ],
  ]);

  let failAuditInsert = false;
  let onAuditInsertHook:
    | ((payload: Record<string, unknown>) => void | Promise<void>)
    | null = null;
  let onBeforeFeedbackUpdateHook:
    | ((ctx: {
        callIndex: number;
        patch: Record<string, unknown>;
      }) => { message: string; code?: string } | null | void)
    | null = null;
  let feedbackUpdateCallCount = 0;
  let seqCounter = 0;

  const reset = () => {
    feedbackRows.length = 0;
    auditLogs.length = 0;
    failAuditInsert = false;
    onAuditInsertHook = null;
    onBeforeFeedbackUpdateHook = null;
    feedbackUpdateCallCount = 0;
    seqCounter = 0;
  };

  const seedFeedback = (
    overrides: Partial<InMemoryFeedbackRow> = {}
  ): InMemoryFeedbackRow => {
    seqCounter += 1;
    const id =
      overrides.id ??
      `00000000-0000-4000-8000-${String(seqCounter).padStart(12, "0")}`;
    const ts =
      overrides.created_at ??
      new Date(Date.UTC(2026, 11, 1, 10, seqCounter, 0)).toISOString();
    const row: InMemoryFeedbackRow = {
      id,
      user_id: overrides.user_id ?? CLIENT_UUID,
      user_email: overrides.user_email ?? "engineer@client.dz",
      user_name: overrides.user_name ?? "Amina Benali",
      category: overrides.category ?? "feature_request",
      rating: overrides.rating ?? 5,
      title: overrides.title ?? `Feedback title #${seqCounter}`,
      message:
        overrides.message ??
        `Confidential engineering details #${seqCounter} about project pipe stress.`,
      status: overrides.status ?? "new",
      admin_notes: overrides.admin_notes ?? null,
      created_at: ts,
      updated_at: overrides.updated_at ?? ts,
    };
    feedbackRows.push(row);
    return { ...row };
  };

  const applyOrExpr = (row: InMemoryFeedbackRow, orExpr: string): boolean => {
    const matches = Array.from(orExpr.matchAll(/([a-z_]+)\.ilike\.%([^%,]+)%/gi));
    if (matches.length === 0) return true;
    return matches.some(([, col, rawTerm]) => {
      const term = rawTerm.toLowerCase();
      const val = String((row as unknown as Record<string, unknown>)[col] ?? "").toLowerCase();
      return val.includes(term);
    });
  };

  const adminClient = {
    from: (table: string) => {
      if (table === "feedback") {
        return {
          select: (_cols: string, opts?: { count?: string }) => {
            const filters: Array<(row: InMemoryFeedbackRow) => boolean> = [];
            let orderAsc = false;
            let rangeFrom = 0;
            let rangeTo: number | null = null;
            let limitCount: number | null = null;

            const execute = () => {
              let filtered = feedbackRows.filter((r) => filters.every((fn) => fn(r)));
              filtered = [...filtered].sort((a, b) => {
                const cmp = a.created_at.localeCompare(b.created_at);
                return orderAsc ? cmp : -cmp;
              });
              const totalCount = filtered.length;
              if (rangeTo !== null) {
                filtered = filtered.slice(rangeFrom, rangeTo + 1);
              } else if (limitCount !== null) {
                filtered = filtered.slice(0, limitCount);
              }
              return {
                data: filtered.map((r) => ({ ...r })),
                count: opts?.count === "exact" ? totalCount : undefined,
                error: null,
              };
            };

            const builder: any = {
              eq: (col: string, val: unknown) => {
                filters.push((r) => (r as unknown as Record<string, unknown>)[col] === val);
                return builder;
              },
              or: (expr: string) => {
                filters.push((r) => applyOrExpr(r, expr));
                return builder;
              },
              order: (_col: string, o?: { ascending?: boolean }) => {
                orderAsc = Boolean(o?.ascending);
                return builder;
              },
              range: (from: number, to: number) => {
                rangeFrom = from;
                rangeTo = to;
                return builder;
              },
              limit: (n: number) => {
                limitCount = n;
                return builder;
              },
              maybeSingle: async () => {
                const res = execute();
                return { data: res.data[0] ?? null, error: null };
              },
              then: (resolve: (v: any) => void) =>
                Promise.resolve(execute()).then(resolve),
            };
            return builder;
          },

          insert: (payload: Record<string, unknown>) => {
            const userName =
              typeof payload.user_name === "string" ? payload.user_name : null;
            if (userName !== null && userName.length > 100) {
              return {
                select: () => ({
                  single: async () => ({
                    data: null,
                    error: {
                      message:
                        'new row for relation "feedback" violates check constraint "feedback_user_name_check"',
                      code: "23514",
                    },
                  }),
                }),
              };
            }
            seqCounter += 1;
            const nowIso = new Date().toISOString();
            const inserted: InMemoryFeedbackRow = {
              id: `00000000-0000-4000-8000-${String(seqCounter).padStart(12, "0")}`,
              user_id: String(payload.user_id),
              user_email: String(payload.user_email),
              user_name: userName,
              category: String(payload.category),
              rating: Number(payload.rating),
              title: String(payload.title),
              message: String(payload.message),
              status: String(payload.status ?? "new"),
              admin_notes:
                typeof payload.admin_notes === "string" ? payload.admin_notes : null,
              created_at: nowIso,
              updated_at: nowIso,
            };
            feedbackRows.push(inserted);
            return {
              select: () => ({
                single: async () => ({ data: { ...inserted }, error: null }),
              }),
            };
          },

          update: (patch: Record<string, unknown>) => {
            const filters: Array<(row: InMemoryFeedbackRow) => boolean> = [];
            let returnRows = false;

            const executeUpdate = () => {
              const matched = feedbackRows.filter((r) => filters.every((fn) => fn(r)));
              feedbackUpdateCallCount += 1;
              if (onBeforeFeedbackUpdateHook) {
                const injectedErr = onBeforeFeedbackUpdateHook({
                  callIndex: feedbackUpdateCallCount,
                  patch,
                });
                if (injectedErr) {
                  return { data: null, error: injectedErr };
                }
              }
              if (matched.length === 0) {
                return { data: returnRows ? [] : null, error: null };
              }
              for (const row of matched) {
                if (typeof patch.admin_notes === "string" && patch.admin_notes.length > 2000) {
                  return {
                    data: null,
                    error: {
                      message:
                        'new row for relation "feedback" violates check constraint "feedback_admin_notes_check"',
                      code: "23514",
                    },
                  };
                }
                if (
                  typeof patch.status === "string" &&
                  !["new", "reviewed", "in_progress", "resolved"].includes(patch.status)
                ) {
                  return {
                    data: null,
                    error: {
                      message:
                        'new row for relation "feedback" violates check constraint "feedback_status_check"',
                      code: "23514",
                    },
                  };
                }
                if (Object.prototype.hasOwnProperty.call(patch, "status")) {
                  row.status = String(patch.status);
                }
                if (Object.prototype.hasOwnProperty.call(patch, "admin_notes")) {
                  row.admin_notes =
                    typeof patch.admin_notes === "string" ? patch.admin_notes : null;
                }
                if (Object.prototype.hasOwnProperty.call(patch, "updated_at")) {
                  row.updated_at = String(patch.updated_at);
                }
              }
              return {
                data: returnRows ? matched.map((r) => ({ ...r })) : null,
                error: null,
              };
            };

            const builder: any = {
              eq: (col: string, val: unknown) => {
                filters.push((r) => (r as unknown as Record<string, unknown>)[col] === val);
                return builder;
              },
              is: (col: string, val: unknown) => {
                filters.push((r) => {
                  const actual = (r as unknown as Record<string, unknown>)[col];
                  return val === null ? actual === null || actual === undefined : actual === val;
                });
                return builder;
              },
              select: () => {
                returnRows = true;
                return builder;
              },
              then: (resolve: (v: any) => void) =>
                Promise.resolve(executeUpdate()).then(resolve),
            };
            return builder;
          },
        };
      }

      if (table === "audit_logs") {
        return {
          insert: (payload: Record<string, unknown>) => ({
            select: () => ({
              single: async () => {
                if (onAuditInsertHook) {
                  await onAuditInsertHook(payload);
                }
                if (failAuditInsert) {
                  return {
                    data: null,
                    error: { message: "audit_logs write blocked", code: "42501" },
                  };
                }
                const row = {
                  id: `audit-fb-${auditLogs.length + 1}`,
                  ...structuredClone(payload),
                  created_at: new Date().toISOString(),
                };
                auditLogs.push(row);
                return { data: row, error: null };
              },
            }),
          }),
        };
      }

      if (table === "profiles") {
        return {
          select: () => ({
            in: async (_col: string, ids: string[]) => ({
              data: ids
                .map((id) => profiles.get(id))
                .filter((p): p is Record<string, unknown> => Boolean(p))
                .map((p) => ({ ...p })),
              error: null,
            }),
          }),
        };
      }

      throw new Error(`Unexpected table in feedback test: ${table}`);
    },
  };

  const authGateway: SupabaseServerAuthGateway = {
    verifyAccessTokenAndGetUser: async (token: string) => {
      const parts = token.split(".");
      if (parts.length !== 3) return null;
      const payload = JSON.parse(
        Buffer.from(parts[1], "base64url").toString("utf8")
      ) as { sub?: string; email?: string };
      const sub = payload.sub ?? "";
      const profile = profiles.get(sub);
      if (!profile) return null;
      return {
        id: sub,
        email: String(profile.email),
        email_confirmed_at:
          sub === UNCONFIRMED_SUPER_ADMIN_UUID ? null : "2026-11-20T08:00:00.000Z",
      };
    },
    findProfileByUserId: async (userId: string) => {
      const p = profiles.get(userId);
      if (!p) return null;
      return {
        id: String(p.id),
        email: String(p.email),
        name: String(p.name),
        display_name: (p.display_name as string | null) ?? null,
        role: p.role as any,
        status: p.status as any,
        account_type: p.account_type as any,
        subscription_plan: p.subscription_plan as any,
        company: (p.company as string | null) ?? null,
        country: (p.country as string | null) ?? null,
        country_code: (p.country_code as string | null) ?? null,
        city: null,
        created_at: "2026-11-20T08:00:00.000Z",
        updated_at: "2026-11-20T08:00:00.000Z",
      };
    },
  };

  return {
    feedbackRows,
    auditLogs,
    profiles,
    adminClient: adminClient as any,
    authGateway,
    seedFeedback,
    reset,
    setFailAuditInsert: (val: boolean) => {
      failAuditInsert = val;
    },
    setOnAuditInsert: (
      hook: ((payload: Record<string, unknown>) => void | Promise<void>) | null
    ) => {
      onAuditInsertHook = hook;
    },
    setOnBeforeFeedbackUpdate: (
      hook:
        | ((ctx: {
            callIndex: number;
            patch: Record<string, unknown>;
          }) => { message: string; code?: string } | null | void)
        | null
    ) => {
      onBeforeFeedbackUpdateHook = hook;
    },
  };
}

describe("SA-04 Lot 03 — Feedback Management (HTTP, Sécurité, Audit, PGlite RLS & UI)", () => {
  const env = createFeedbackTestEnv();
  let server: StartedPdiServer;
  let baseUrl: string;

  const superAdminJwt = makeFakeSupabaseJwt(SUPER_ADMIN_UUID, SUPER_ADMIN_EMAIL);
  const staffAdminJwt = makeFakeSupabaseJwt(STAFF_ADMIN_UUID, "staff@orthogonal.dz");
  const clientJwt = makeFakeSupabaseJwt(CLIENT_UUID, "engineer@client.dz");
  const longNameClientJwt = makeFakeSupabaseJwt(CLIENT_LONG_NAME_UUID, "longname@client.fr");
  const unconfirmedSaJwt = makeFakeSupabaseJwt(
    UNCONFIRMED_SUPER_ADMIN_UUID,
    "unconfirmed@orthogonal.dz"
  );
  const suspendedSaJwt = makeFakeSupabaseJwt(
    SUSPENDED_SUPER_ADMIN_UUID,
    "suspended@orthogonal.dz"
  );

  beforeAll(async () => {
    server = await startServer({
      port: 0,
      host: "127.0.0.1",
      attachFrontend: false,
      env: {
        NODE_ENV: "test",
        SUPABASE_URL: TEST_SUPABASE_URL,
        SUPABASE_SECRET_KEY: [
          "sb",
          "_secret",
          "_test_only_placeholder_value_0000",
        ].join(""),
        VITE_SUPABASE_URL: TEST_SUPABASE_URL,
        VITE_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test_placeholder",
      },
      dependencies: {
        supabaseAdminClient: env.adminClient,
        supabaseAuthGateway: env.authGateway,
      },
    });
    baseUrl = `http://${server.host}:${server.port}`;
  });

  afterAll(async () => {
    await server.close();
  });

  beforeEach(() => {
    env.reset();
  });

  // =========================================================================
  // SCÉNARIOS 1 à 4 : AUTHENTIFICATION & AUTORISATION STRICTE
  // =========================================================================
  it("1-4. rejette anonyme (401), client (403), admin/super_admin non confirmé ou suspendu (403) et autorise super_admin actif (200)", async () => {
    const fb = env.seedFeedback();

    // 1. Anonyme -> 401
    const anonList = await fetch(`${baseUrl}/api/admin/supabase/feedback`);
    expect(anonList.status).toBe(401);
    const anonPatch = await fetch(`${baseUrl}/api/admin/supabase/feedback/${fb.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: "reviewed" }),
    });
    expect(anonPatch.status).toBe(401);

    // 2. Client authentifié -> 403
    const clientList = await fetch(`${baseUrl}/api/admin/supabase/feedback`, {
      headers: { Authorization: `Bearer ${clientJwt}` },
    });
    expect(clientList.status).toBe(403);
    const clientPatch = await fetch(`${baseUrl}/api/admin/supabase/feedback/${fb.id}`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${clientJwt}`,
      },
      body: JSON.stringify({ status: "reviewed" }),
    });
    expect(clientPatch.status).toBe(403);

    // 3. Admin staff (non super_admin), super_admin non confirmé, super_admin suspendu -> 403
    for (const badToken of [staffAdminJwt, unconfirmedSaJwt, suspendedSaJwt]) {
      const rGet = await fetch(`${baseUrl}/api/admin/supabase/feedback`, {
        headers: { Authorization: `Bearer ${badToken}` },
      });
      expect(rGet.status).toBe(403);
      const rDetail = await fetch(`${baseUrl}/api/admin/supabase/feedback/${fb.id}`, {
        headers: { Authorization: `Bearer ${badToken}` },
      });
      expect(rDetail.status).toBe(403);
      const rPatch = await fetch(`${baseUrl}/api/admin/supabase/feedback/${fb.id}`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${badToken}`,
        },
        body: JSON.stringify({ status: "reviewed" }),
      });
      expect(rPatch.status).toBe(403);
    }

    // 4. Super Admin actif confirmé -> 200
    const okList = await fetch(`${baseUrl}/api/admin/supabase/feedback`, {
      headers: { Authorization: `Bearer ${superAdminJwt}` },
    });
    expect(okList.status).toBe(200);
    const body = (await okList.json()) as any;
    expect(body.ok).toBe(true);
    expect(body.items).toHaveLength(1);
    expect(body.items[0].id).toBe(fb.id);
  });

  // =========================================================================
  // SCÉNARIO 5 : LISTE VIDE RÉELLE SANS DONNÉES FICTIVES
  // =========================================================================
  it("5. retourne un état vide réel lorsque public.feedback ne contient aucune ligne (zéro faux feedback, zéro faux compteur)", async () => {
    const res = await fetch(`${baseUrl}/api/admin/supabase/feedback`, {
      headers: { Authorization: `Bearer ${superAdminJwt}` },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.ok).toBe(true);
    expect(body.hasData).toBe(false);
    expect(body.items).toEqual([]);
    expect(body.total).toBe(0);
    expect(body.totalPages).toBe(1);
    expect(body.aggregations).toBeNull();
  });

  // =========================================================================
  // SCÉNARIO 6 : FILTRAGE, TRI & PAGINATION
  // =========================================================================
  it("6. filtre par catégorie, statut, note et recherche texte, trie chronologiquement et pagine exactement", async () => {
    env.seedFeedback({
      category: "bug_report",
      rating: 2,
      status: "new",
      title: "Valve alignment glitch",
      message: "DN100 elbow offset",
      created_at: "2026-12-01T10:00:00.000Z",
    });
    env.seedFeedback({
      category: "feature_request",
      rating: 5,
      status: "reviewed",
      title: "Add DXF layer export",
      message: "Need AutoCAD layers",
      created_at: "2026-12-02T10:00:00.000Z",
    });
    env.seedFeedback({
      category: "bug_report",
      rating: 1,
      status: "in_progress",
      title: "Crash on large isometric",
      message: "Over 200 nodes",
      created_at: "2026-12-03T10:00:00.000Z",
    });
    env.seedFeedback({
      category: "satisfaction",
      rating: 5,
      status: "resolved",
      title: "Great calculation engine",
      message: "Fast pressure drop check",
      created_at: "2026-12-04T10:00:00.000Z",
    });

    // Filtre category=bug_report + tri asc
    const bugRes = await fetch(
      `${baseUrl}/api/admin/supabase/feedback?category=bug_report&sortDir=asc`,
      { headers: { Authorization: `Bearer ${superAdminJwt}` } }
    );
    expect(bugRes.status).toBe(200);
    const bugBody = (await bugRes.json()) as any;
    expect(bugBody.total).toBe(2);
    expect(bugBody.items.map((i: any) => i.title)).toEqual([
      "Valve alignment glitch",
      "Crash on large isometric",
    ]);

    // Filtre status=reviewed & rating=5
    const revRes = await fetch(
      `${baseUrl}/api/admin/supabase/feedback?status=reviewed&rating=5`,
      { headers: { Authorization: `Bearer ${superAdminJwt}` } }
    );
    const revBody = (await revRes.json()) as any;
    expect(revBody.total).toBe(1);
    expect(revBody.items[0].title).toBe("Add DXF layer export");

    // Recherche texte
    const searchRes = await fetch(
      `${baseUrl}/api/admin/supabase/feedback?search=DXF`,
      { headers: { Authorization: `Bearer ${superAdminJwt}` } }
    );
    const searchBody = (await searchRes.json()) as any;
    expect(searchBody.total).toBe(1);
    expect(searchBody.items[0].title).toBe("Add DXF layer export");

    // Pagination page=2&pageSize=2 (tri desc)
    const page2Res = await fetch(
      `${baseUrl}/api/admin/supabase/feedback?page=2&pageSize=2&sortDir=desc`,
      { headers: { Authorization: `Bearer ${superAdminJwt}` } }
    );
    const page2Body = (await page2Res.json()) as any;
    expect(page2Body.total).toBe(4);
    expect(page2Body.totalPages).toBe(2);
    expect(page2Body.page).toBe(2);
    expect(page2Body.items).toHaveLength(2);
    expect(page2Body.items[0].title).toBe("Add DXF layer export");
    expect(page2Body.items[1].title).toBe("Valve alignment glitch");

    // Filtres invalides rejetés 400
    const badFilter = await fetch(
      `${baseUrl}/api/admin/supabase/feedback?status=invalid_state`,
      { headers: { Authorization: `Bearer ${superAdminJwt}` } }
    );
    expect(badFilter.status).toBe(400);
  });

  // =========================================================================
  // SCÉNARIO 7 : DÉTAIL D'UN FEEDBACK INEXISTANT -> 404
  // =========================================================================
  it("7. retourne 404 pour un feedback inexistant et 400 pour un UUID malformé", async () => {
    const missingId = "99999999-9999-4999-8999-999999999999";
    const notFoundRes = await fetch(
      `${baseUrl}/api/admin/supabase/feedback/${missingId}`,
      { headers: { Authorization: `Bearer ${superAdminJwt}` } }
    );
    expect(notFoundRes.status).toBe(404);

    const invalidRes = await fetch(
      `${baseUrl}/api/admin/supabase/feedback/not-a-uuid`,
      { headers: { Authorization: `Bearer ${superAdminJwt}` } }
    );
    expect(invalidRes.status).toBe(400);
  });

  // =========================================================================
  // SCÉNARIOS 8, 9, 10, 11, 12, 13, 18 : MUTATIONS, VALIDATION, AUDIT & ROLLBACK
  // =========================================================================
  it("8. met à jour le statut et/ou admin_notes tout en préservant strictement les champs non modifiés et immuables", async () => {
    const fb = env.seedFeedback({
      title: "Export BOM enhancement",
      message: "Original sensitive customer body",
      status: "new",
      admin_notes: "Initial triage note",
      rating: 4,
      category: "feature_request",
    });

    // A) Mise à jour uniquement du statut -> préserve admin_notes existant
    const patchStatusRes = await fetch(
      `${baseUrl}/api/admin/supabase/feedback/${fb.id}`,
      {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${superAdminJwt}`,
        },
        body: JSON.stringify({ status: "reviewed" }),
      }
    );
    expect(patchStatusRes.status).toBe(200);
    const afterStatus = (await patchStatusRes.json()) as any;
    expect(afterStatus.feedback.status).toBe("reviewed");
    expect(afterStatus.feedback.adminNotes).toBe("Initial triage note");
    expect(afterStatus.feedback.title).toBe("Export BOM enhancement");
    expect(afterStatus.feedback.message).toBe("Original sensitive customer body");
    expect(afterStatus.feedback.rating).toBe(4);

    // B) Mise à jour uniquement d'adminNotes -> préserve le statut 'reviewed'
    const patchNotesRes = await fetch(
      `${baseUrl}/api/admin/supabase/feedback/${fb.id}`,
      {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${superAdminJwt}`,
        },
        body: JSON.stringify({ adminNotes: "Assigned to CAD core milestone" }),
      }
    );
    expect(patchNotesRes.status).toBe(200);
    const afterNotes = (await patchNotesRes.json()) as any;
    expect(afterNotes.feedback.status).toBe("reviewed");
    expect(afterNotes.feedback.adminNotes).toBe("Assigned to CAD core milestone");
    expect(afterNotes.feedback.message).toBe("Original sensitive customer body");
  });

  it("9-11. rejette statut invalide (400), champs immuables (400), admin_notes > 2000 car. (400) et usurpation d'acteur (403)", async () => {
    const fb = env.seedFeedback();

    // 9a. Statut invalide -> 400
    const badStatus = await fetch(
      `${baseUrl}/api/admin/supabase/feedback/${fb.id}`,
      {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${superAdminJwt}`,
        },
        body: JSON.stringify({ status: "closed_deleted" }),
      }
    );
    expect(badStatus.status).toBe(400);

    // 9b. Tentative de modification d'un champ immuable (message/title/rating) -> 400
    const immutableAttempt = await fetch(
      `${baseUrl}/api/admin/supabase/feedback/${fb.id}`,
      {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${superAdminJwt}`,
        },
        body: JSON.stringify({ status: "reviewed", message: "Tampered body" }),
      }
    );
    expect(immutableAttempt.status).toBe(400);

    // 10. admin_notes dépassant 2000 caractères -> 400
    const tooLongNotes = await fetch(
      `${baseUrl}/api/admin/supabase/feedback/${fb.id}`,
      {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${superAdminJwt}`,
        },
        body: JSON.stringify({
          adminNotes: "x".repeat(SA04_FEEDBACK_MAX_ADMIN_NOTES_LENGTH + 1),
        }),
      }
    );
    expect(tooLongNotes.status).toBe(400);

    // 11. Usurpation d'acteur via body ou header -> 403
    const spoofBody = await fetch(
      `${baseUrl}/api/admin/supabase/feedback/${fb.id}`,
      {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${superAdminJwt}`,
        },
        body: JSON.stringify({
          status: "reviewed",
          actorUserId: CLIENT_UUID,
        }),
      }
    );
    expect(spoofBody.status).toBe(403);

    const spoofHeader = await fetch(
      `${baseUrl}/api/admin/supabase/feedback/${fb.id}`,
      {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${superAdminJwt}`,
          "x-pdi-actor-id": CLIENT_UUID,
        },
        body: JSON.stringify({ status: "reviewed" }),
      }
    );
    expect(spoofHeader.status).toBe(403);

    // 11b. Contenu ressemblant à un secret dans adminNotes -> 400 (construit à l'exécution)
    const syntheticSecretInNotes = [
      "sb",
      "_secret",
      "_synthetic_credential_check_0001",
    ].join("");
    const secretInNotesRes = await fetch(
      `${baseUrl}/api/admin/supabase/feedback/${fb.id}`,
      {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${superAdminJwt}`,
        },
        body: JSON.stringify({
          status: "reviewed",
          adminNotes: `Leak attempt ${syntheticSecretInNotes}`,
        }),
      }
    );
    expect(secretInNotesRes.status).toBe(400);
    const secretErrBody = (await secretInNotesRes.json()) as any;
    expect(secretErrBody.code).toBe("feedback/forbidden-sensitive-content");

    expect(env.auditLogs).toHaveLength(0);
  });

  it("12-13. journalise l'audit sans exposer le message utilisateur complet, et échoue (fail-closed + rollback) si l'audit échoue", async () => {
    const sensitiveText = "SECRET_CLIENT_PROJECT_DETAILS_DN450_UNIT7";
    const fb = env.seedFeedback({
      status: "new",
      admin_notes: null,
      message: sensitiveText,
    });

    // 12. Audit nominal réussi sans fuite du message complet
    const okRes = await fetch(`${baseUrl}/api/admin/supabase/feedback/${fb.id}`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${superAdminJwt}`,
      },
      body: JSON.stringify({
        status: "in_progress",
        adminNotes: "Escalated to piping solver team",
        reason: "Sprint triage",
      }),
    });
    expect(okRes.status).toBe(200);
    expect(env.auditLogs).toHaveLength(1);

    const auditEntry = env.auditLogs[0];
    expect(auditEntry.actor_user_id).toBe(SUPER_ADMIN_UUID);
    expect(auditEntry.target_user_id).toBe(CLIENT_UUID);
    expect(auditEntry.resource_type).toBe("feedback");
    expect(auditEntry.resource_id).toBe(fb.id);
    const serializedAudit = JSON.stringify(auditEntry);
    expect(serializedAudit).not.toContain(sensitiveText);
    expect((auditEntry.metadata as any).previousStatus).toBe("new");
    expect((auditEntry.metadata as any).nextStatus).toBe("in_progress");
    expect((auditEntry.metadata as any).adminNotesUpdated).toBe(true);

    // 13. Échec d'écriture dans audit_logs -> 503 + rollback restauré
    env.setFailAuditInsert(true);
    const failRes = await fetch(`${baseUrl}/api/admin/supabase/feedback/${fb.id}`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${superAdminJwt}`,
      },
      body: JSON.stringify({
        status: "resolved",
        adminNotes: "Should be rolled back",
      }),
    });
    expect(failRes.status).toBe(503);

    // Vérifier que public.feedback est revenu exactement à l'état antérieur
    const currentRow = env.feedbackRows.find((r) => r.id === fb.id)!;
    expect(currentRow.status).toBe("in_progress");
    expect(currentRow.admin_notes).toBe("Escalated to piping solver team");
  });

  it("18. détecte un conflit de concurrence optimiste (409) si expectedUpdatedAt est obsolète", async () => {
    const fb = env.seedFeedback({
      status: "new",
      updated_at: "2026-12-01T10:00:00.000Z",
    });

    const staleRes = await fetch(`${baseUrl}/api/admin/supabase/feedback/${fb.id}`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${superAdminJwt}`,
      },
      body: JSON.stringify({
        status: "reviewed",
        expectedUpdatedAt: "2025-01-01T00:00:00.000Z",
      }),
    });
    expect(staleRes.status).toBe(409);
    expect(env.feedbackRows[0].status).toBe("new");
  });

  // =========================================================================
  // SCÉNARIOS 14 à 17 : NON-RÉGRESSION SOUMISSION, SUPER ADMIN & ZÉRO SECRET
  // =========================================================================
  it("14-17. préserve la soumission POST /api/feedback (user_name <= 100 car.), les feedbacks existants, le Super Admin protégé et zéro fuite de secret", async () => {
    const existing = env.seedFeedback({ title: "Legacy existing row" });

    // 16. Soumission utilisateur avec profil ayant un nom de 120 caractères -> tronqué à 100 car. sans violation SQL CHECK
    const submitRes = await fetch(`${baseUrl}/api/feedback`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${longNameClientJwt}`,
      },
      body: JSON.stringify({
        category: "bug_report",
        rating: 4,
        title: "Long name submission check",
        message: "Should succeed within 100 char user_name SQL check.",
      }),
    });
    expect(submitRes.status).toBe(201);
    const submitBody = (await submitRes.json()) as any;
    expect(submitBody.ok).toBe(true);
    expect(submitBody.feedback.user_name.length).toBeLessThanOrEqual(
      SA04_FEEDBACK_MAX_USER_NAME_LENGTH
    );
    expect(submitBody.feedback.status).toBe("new");

    // Direct repository check: userName > 100 chars is strictly truncated <= 100
    const repo = createSupabaseBusinessActionsService(env.adminClient);
    const directSaved = (await repo.submitFeedback({
      userId: CLIENT_UUID,
      userEmail: "engineer@client.dz",
      userName: "A".repeat(150),
      category: "general_feedback",
      rating: 5,
      title: "Direct repo check",
      message: "Message OK",
    })) as Record<string, unknown>;
    expect(String(directSaved.user_name).length).toBe(100);

    // 15. Feedback existant strictement préservé
    expect(env.feedbackRows.some((r) => r.id === existing.id)).toBe(true);

    // 17. Super Admin protégé strictement inchangé, aucun autre Super Admin actif
    const superAdmin = env.profiles.get(SUPER_ADMIN_UUID)!;
    expect(superAdmin.email).toBe(SUPER_ADMIN_EMAIL);
    expect(superAdmin.role).toBe("super_admin");
    expect(superAdmin.status).toBe("active");

    // 14. Aucune fuite de secret dans les réponses API
    const adminListRes = await fetch(`${baseUrl}/api/admin/supabase/feedback`, {
      headers: { Authorization: `Bearer ${superAdminJwt}` },
    });
    const rawListText = await adminListRes.text();
    const secretPrefix = ["sb", "_secret_"].join("");
    expect(rawListText).not.toContain(secretPrefix);
    expect(rawListText).not.toContain("service_role");
  });

  // =========================================================================
  // SCÉNARIO 19 : VALIDATION POSTGRESQL / PGLITE (SCHÉMA, TRIGGER & RLS)
  // =========================================================================
  it("19. valide les contraintes SQL, le trigger guard_feedback_fields et les politiques RLS de public.feedback sous PGlite", async () => {
    const db = new PGlite();
    await db.exec(`
      DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN NOINHERIT; END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN NOINHERIT; END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN NOINHERIT BYPASSRLS; END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticator') THEN CREATE ROLE authenticator NOLOGIN NOINHERIT; END IF;
      END $$;
      CREATE SCHEMA IF NOT EXISTS auth;
      GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role, authenticator;
      GRANT USAGE ON SCHEMA auth TO authenticated, service_role;
      CREATE TABLE IF NOT EXISTS auth.users (
        id uuid PRIMARY KEY,
        email text UNIQUE NOT NULL,
        email_confirmed_at timestamptz,
        raw_user_meta_data jsonb NOT NULL DEFAULT '{}'::jsonb,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE OR REPLACE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$
        SELECT COALESCE(NULLIF(current_setting('request.jwt.claims', true), ''), '{}')::jsonb;
      $$;
      CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
        SELECT NULLIF(auth.jwt() ->> 'sub', '')::uuid;
      $$;
      CREATE OR REPLACE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$
        SELECT COALESCE(NULLIF(auth.jwt() ->> 'role', ''), current_user::text);
      $$;
      GRANT EXECUTE ON FUNCTION auth.jwt() TO anon, authenticated, service_role, authenticator;
      GRANT EXECUTE ON FUNCTION auth.uid() TO anon, authenticated, service_role, authenticator;
      GRANT EXECUTE ON FUNCTION auth.role() TO anon, authenticated, service_role, authenticator;
    `);

    const mig02Core = fs.readFileSync(
      path.join(ROOT, MIG06_MIGRATION_FILES[0]),
      "utf8"
    );
    const mig02Rls = fs.readFileSync(
      path.join(ROOT, MIG06_MIGRATION_FILES[1]),
      "utf8"
    );
    await db.exec(mig02Core);
    await db.exec(mig02Rls);

    await db.query(
      `INSERT INTO auth.users (id, email, email_confirmed_at)
       VALUES
         ($1, $2, now()),
         ($3, 'client@test.dz', now()),
         ($4, 'admin@test.dz', now())`,
      [SUPER_ADMIN_UUID, SUPER_ADMIN_EMAIL, CLIENT_UUID, STAFF_ADMIN_UUID]
    );

    await db.query(
      `INSERT INTO public.profiles (id, email, name, role, status)
       VALUES
         ($1, $2, 'Super Admin', 'super_admin', 'active'),
         ($3, 'client@test.dz', 'Client User', 'client', 'active'),
         ($4, 'admin@test.dz', 'Staff Admin', 'admin', 'active')`,
      [SUPER_ADMIN_UUID, SUPER_ADMIN_EMAIL, CLIENT_UUID, STAFF_ADMIN_UUID]
    );

    // Insertion valide (user_name <= 100)
    const inserted = await db.query<{ id: string }>(
      `INSERT INTO public.feedback (user_id, user_email, user_name, category, rating, title, message)
       VALUES ($1, 'client@test.dz', $2, 'bug_report', 4, 'Valve issue', 'Pipe elbow overlap')
       RETURNING id`,
      [CLIENT_UUID, "U".repeat(100)]
    );
    const feedbackId = inserted.rows[0].id;

    // user_name > 100 rejeté par SQL CHECK
    await expect(
      db.query(
        `INSERT INTO public.feedback (user_id, user_email, user_name, category, rating, title, message)
         VALUES ($1, 'client@test.dz', $2, 'bug_report', 4, 'Too long name', 'Msg')`,
        [CLIENT_UUID, "U".repeat(101)]
      )
    ).rejects.toThrow();

    // admin_notes > 2000 rejeté par SQL CHECK
    await expect(
      db.query(
        `UPDATE public.feedback SET admin_notes = $1 WHERE id = $2`,
        ["N".repeat(2001), feedbackId]
      )
    ).rejects.toThrow();

    // Client ne peut PAS modifier le statut d'un feedback (RLS)
    await db.transaction(async (tx) => {
      await tx.exec(`SET LOCAL ROLE authenticated;`);
      await tx.query(`SELECT set_config('request.jwt.claims', $1, true)`, [
        JSON.stringify({ sub: CLIENT_UUID, role: "authenticated" }),
      ]);
      const clientUpd = await tx.query(
        `UPDATE public.feedback SET status = 'resolved' WHERE id = $1 RETURNING id`,
        [feedbackId]
      );
      expect(clientUpd.rows).toHaveLength(0);
    });

    // Super Admin authentifié peut mettre à jour status + admin_notes, mais PAS message (trigger guard_feedback_fields)
    await db.transaction(async (tx) => {
      await tx.exec(`SET LOCAL ROLE authenticated;`);
      await tx.query(`SELECT set_config('request.jwt.claims', $1, true)`, [
        JSON.stringify({ sub: SUPER_ADMIN_UUID, role: "authenticated" }),
      ]);
      const saOk = await tx.query<{ status: string; admin_notes: string }>(
        `UPDATE public.feedback SET status = 'reviewed', admin_notes = 'Verified in PGlite' WHERE id = $1 RETURNING status, admin_notes`,
        [feedbackId]
      );
      expect(saOk.rows[0]).toEqual({
        status: "reviewed",
        admin_notes: "Verified in PGlite",
      });
    });

    await expect(
      db.transaction(async (tx) => {
        await tx.exec(`SET LOCAL ROLE authenticated;`);
        await tx.query(`SELECT set_config('request.jwt.claims', $1, true)`, [
          JSON.stringify({ sub: SUPER_ADMIN_UUID, role: "authenticated" }),
        ]);
        await tx.query(`UPDATE public.feedback SET message = 'Altered' WHERE id = $1`, [
          feedbackId,
        ]);
      })
    ).rejects.toThrow(/only status and admin_notes may be updated/i);

    await db.close();
  }, 30_000);

  // =========================================================================
  // SCÉNARIO 20 : ÉTATS UI REACT SSR, NAVIGATION & ISOLATION NAVIGATEUR
  // =========================================================================
  it("20. vérifie les contrats UI, états SSR (loading, empty, loaded, detail, forbidden, error), Sanity/Clarity inchangés et isolation navigateur", () => {
    expect(SA04_FEEDBACK_CATEGORIES).toEqual([
      "feature_request",
      "bug_report",
      "general_feedback",
      "satisfaction",
    ]);
    expect(SA04_FEEDBACK_STATUSES).toEqual([
      "new",
      "reviewed",
      "in_progress",
      "resolved",
    ]);
    expect(isAllowedFeedbackStatusTransition("new", "reviewed")).toBe(true);
    expect(isAllowedFeedbackStatusTransition("new", "new")).toBe(false);
    expect(isAllowedFeedbackStatusTransition("resolved", "new")).toBe(false);

    expect(SA04_OPERATIONAL_SECTION_IDS).toContain("feedback");
    expect(getSupabaseSuperAdminSection("feedback").availability).toBe("operational_sa04");
    expect(SA04_PENDING_DEVELOPMENT_SECTION_IDS).toEqual([]);
    expect(getSupabaseSuperAdminSection("sanity_cms").availability).toBe("operational_sa04");
    expect(getSupabaseSuperAdminSection("clarity").availability).toBe("operational_sa04");

    // UI SSR states
    const loadingHtml = renderToStaticMarkup(
      React.createElement(Sa04FeedbackSection, {
        locale: "en",
        initialLoading: true,
      })
    );
    expect(loadingHtml).toContain('data-testid="sa04-feedback-loading"');

    const emptyHtml = renderToStaticMarkup(
      React.createElement(Sa04FeedbackSection, {
        locale: "fr",
        initialData: {
          ok: true,
          hasData: false,
          items: [],
          total: 0,
          page: 1,
          pageSize: 20,
          totalPages: 1,
          aggregations: null,
        },
      })
    );
    expect(emptyHtml).toContain('data-testid="sa04-feedback-empty"');

    const loadedHtml = renderToStaticMarkup(
      React.createElement(Sa04FeedbackSection, {
        locale: "en",
        initialData: {
          ok: true,
          hasData: true,
          total: 1,
          page: 1,
          pageSize: 20,
          totalPages: 1,
          aggregations: {
            totalFeedback: 1,
            averageRating: 5,
            isSampled: false,
            byStatus: { new: 1, reviewed: 0, in_progress: 0, resolved: 0 },
            byCategory: {
              feature_request: 1,
              bug_report: 0,
              general_feedback: 0,
              satisfaction: 0,
            },
          },
          items: [
            {
              id: "11111111-1111-4111-8111-111111111111",
              userId: CLIENT_UUID,
              userEmail: "engineer@client.dz",
              userName: "Amina Benali",
              userRole: "client",
              userProfileStatus: "active",
              category: "feature_request",
              rating: 5,
              title: "Valve catalog",
              message: "Add API 600 gate valves",
              status: "new",
              adminNotes: null,
              createdAt: "2026-12-07T09:00:00.000Z",
              updatedAt: "2026-12-07T09:00:00.000Z",
              versionToken: "2026-12-07T09:00:00.000Z:new",
              allowedNextStatuses: ["reviewed", "in_progress", "resolved"],
            },
          ],
        },
      })
    );
    expect(loadedHtml).toContain('data-testid="sa04-feedback-loaded"');
    expect(loadedHtml).toContain("Valve catalog");

    const forbiddenHtml = renderToStaticMarkup(
      React.createElement(Sa04FeedbackSection, {
        locale: "en",
        canManageContent: false,
        initialForbidden: true,
      })
    );
    expect(forbiddenHtml).toContain('data-testid="sa04-feedback-forbidden"');

    const errorHtml = renderToStaticMarkup(
      React.createElement(Sa04FeedbackSection, {
        locale: "en",
        initialError: "Database unavailable (503)",
      })
    );
    expect(errorHtml).toContain('data-testid="sa04-feedback-error"');

    // Panel renders Feedback operational section without pending banner, while Sanity remains pending
    const overviewObj = {
      generatedAt: "2026-12-07T10:00:00.000Z",
      verifiedSuperAdmin: {
        userId: SUPER_ADMIN_UUID,
        email: SUPER_ADMIN_EMAIL,
        emailConfirmedAt: "2026-11-20T08:00:00.000Z",
      },
      capabilities: [...ALL_SUPABASE_ADMIN_CAPABILITIES],
      counts: {
        profiles: 1,
        activeProfiles: 1,
        superAdmins: 1,
        projects: 0,
        licenseKeys: 0,
        auditLogs: 0,
      },
      profiles: [],
      recentAuditLogs: [],
    };
    const panelFeedbackHtml = renderToStaticMarkup(
      React.createElement(PdiSupabaseSuperAdminPanelView, {
        state: { loading: false, overview: overviewObj, error: null },
        activeSection: "feedback",
        locale: "en",
        onRefresh: () => {},
      })
    );
    expect(panelFeedbackHtml).toContain('data-testid="supabase-admin-section-feedback"');
    expect(panelFeedbackHtml).not.toContain('data-testid="supabase-admin-section-pending"');

    const panelSanityHtml = renderToStaticMarkup(
      React.createElement(PdiSupabaseSuperAdminPanelView, {
        state: { loading: false, overview: overviewObj, error: null },
        activeSection: "sanity_cms",
        locale: "en",
        onRefresh: () => {},
      })
    );
    expect(panelSanityHtml).toContain('data-testid="supabase-admin-section-sanity_cms"');
    expect(panelSanityHtml).not.toContain('data-testid="supabase-admin-section-pending"');

    // Browser isolation checks
    const browserFiles = [
      path.join(ROOT, "src/pdi/superadmin/sa04FeedbackFoundation.ts"),
      path.join(ROOT, "src/lib/supabaseSuperAdminFeedbackApi.ts"),
      path.join(ROOT, "src/pdi/superadmin/Sa04FeedbackSection.tsx"),
    ];
    const forbiddenSecretRef = ["sb", "_secret_"].join("");
    const forbiddenAdminClientRef = ["supabase", "Admin"].join("");

    for (const filePath of browserFiles) {
      const src = fs.readFileSync(filePath, "utf8");
      expect(src).not.toContain(forbiddenSecretRef);
      expect(src).not.toContain(forbiddenAdminClientRef);
      expect(src).not.toContain("localStorage");
      expect(src).not.toContain("src/server/");
      expect(src).not.toContain("@vercel");
    }
  });

  // =========================================================================
  // SA-04 LOT 03 FIX-01 : SÉCURISATION DU ROLLBACK CONTRE LA CONCURRENCE
  // =========================================================================
  it("FIX-01 Test A — rollback normal (avec admin_notes renseigné puis null) restaure l'état exact sans concurrence", async () => {
    // Sous-cas A1 : mutation avec admin_notes non null -> rollback exact
    const fb1 = env.seedFeedback({
      status: "new",
      admin_notes: null,
      updated_at: "2026-12-01T10:00:00.000Z",
    });

    env.setFailAuditInsert(true);
    const res1 = await fetch(`${baseUrl}/api/admin/supabase/feedback/${fb1.id}`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${superAdminJwt}`,
        Connection: "close",
      },
      body: JSON.stringify({
        status: "reviewed",
        adminNotes: "Triage temporaire devant être annulé",
      }),
    });
    expect(res1.status).toBe(503);
    const body1 = (await res1.json()) as { error: string; code: string };
    expect(body1.code).toBe("admin/audit-write-failed");

    const row1 = env.feedbackRows.find((r) => r.id === fb1.id)!;
    expect(row1.status).toBe("new");
    expect(row1.admin_notes).toBeNull();
    expect(row1.updated_at).toBe("2026-12-01T10:00:00.000Z");

    // Sous-cas A2 : mutation écrivant admin_notes = null (exerce la condition SQL IS NULL) -> rollback exact
    const fb2 = env.seedFeedback({
      status: "reviewed",
      admin_notes: "Note antérieure à préserver",
      updated_at: "2026-12-01T11:00:00.000Z",
    });

    const res2 = await fetch(`${baseUrl}/api/admin/supabase/feedback/${fb2.id}`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${superAdminJwt}`,
        Connection: "close",
      },
      body: JSON.stringify({
        status: "in_progress",
        adminNotes: null,
      }),
    });
    expect(res2.status).toBe(503);
    const body2 = (await res2.json()) as { error: string; code: string };
    expect(body2.code).toBe("admin/audit-write-failed");

    const row2 = env.feedbackRows.find((r) => r.id === fb2.id)!;
    expect(row2.status).toBe("reviewed");
    expect(row2.admin_notes).toBe("Note antérieure à préserver");
  });

  it("FIX-01 Test B — concurrence pendant l'échec d'audit : n'écrase jamais la mutation concurrente et classe le conflit sans fuite sensible", async () => {
    const sensitiveUserMessage =
      "CONFIDENTIAL-PIPE-PRESSURE-8842-NEVER-LOG-OR-ECHO";
    const fb = env.seedFeedback({
      status: "new",
      admin_notes: null,
      message: sensitiveUserMessage,
      updated_at: "2026-12-01T10:00:00.000Z",
    });

    const concurrentUpdatedAt = "2026-12-20T12:34:56.789Z";
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    try {
      env.setFailAuditInsert(true);
      env.setOnAuditInsert(() => {
        // Simule une mutation concurrente B intervenue après l'écriture A
        // mais avant la compensation rollback suite à l'échec d'audit de A.
        const target = env.feedbackRows.find((r) => r.id === fb.id)!;
        target.status = "in_progress";
        target.admin_notes = "Concurrent triage B — must survive";
        target.updated_at = concurrentUpdatedAt;
      });

      const res = await fetch(`${baseUrl}/api/admin/supabase/feedback/${fb.id}`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${superAdminJwt}`,
          Connection: "close",
        },
        body: JSON.stringify({
          status: "reviewed",
          adminNotes: "Triage A — audit will fail",
        }),
      });

      expect(res.status).toBe(503);
      const body = (await res.json()) as { error: string; code: string };
      expect(body.code).toBe("admin/rollback-conflict");
      expect(body.code).not.toBe("admin/audit-write-failed");

      // La mutation concurrente B est strictement intacte
      const currentRow = env.feedbackRows.find((r) => r.id === fb.id)!;
      expect(currentRow.status).toBe("in_progress");
      expect(currentRow.admin_notes).toBe("Concurrent triage B — must survive");
      expect(currentRow.updated_at).toBe(concurrentUpdatedAt);

      // Aucune fuite de contenu sensible dans la réponse HTTP ni dans les diagnostics serveur
      const serializedBody = JSON.stringify(body);
      expect(serializedBody).not.toContain(sensitiveUserMessage);
      expect(serializedBody).not.toContain("Concurrent triage B");
      expect(serializedBody).not.toContain("Triage A");
      expect(serializedBody).not.toContain("sb_secret_");

      expect(errorSpy).toHaveBeenCalled();
      const serializedLogs = JSON.stringify(errorSpy.mock.calls);
      expect(serializedLogs).toContain("rollback_conflict");
      expect(serializedLogs).toContain("concurrent_mutation");
      expect(serializedLogs).not.toContain(sensitiveUserMessage);
      expect(serializedLogs).not.toContain("Concurrent triage B");
      expect(serializedLogs).not.toContain("Triage A");
      expect(serializedLogs).not.toContain("sb_secret_");

      // Sous-cas B2 : concurrence modifiant uniquement admin_notes (même status)
      const fbNotesOnly = env.seedFeedback({
        status: "new",
        admin_notes: "Initial note",
        updated_at: "2026-12-01T12:00:00.000Z",
      });
      env.setOnAuditInsert(() => {
        const target = env.feedbackRows.find((r) => r.id === fbNotesOnly.id)!;
        // Statut identique ("reviewed") mais admin_notes modifié concurremment
        target.admin_notes = "Concurrent note override";
      });

      const resNotesOnly = await fetch(
        `${baseUrl}/api/admin/supabase/feedback/${fbNotesOnly.id}`,
        {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${superAdminJwt}`,
            Connection: "close",
          },
          body: JSON.stringify({
            status: "reviewed",
            adminNotes: "Note A before audit failure",
          }),
        }
      );
      expect(resNotesOnly.status).toBe(503);
      const bodyNotesOnly = (await resNotesOnly.json()) as {
        error: string;
        code: string;
      };
      expect(bodyNotesOnly.code).toBe("admin/rollback-conflict");
      const currentNotesRow = env.feedbackRows.find(
        (r) => r.id === fbNotesOnly.id
      )!;
      expect(currentNotesRow.status).toBe("reviewed");
      expect(currentNotesRow.admin_notes).toBe("Concurrent note override");
    } finally {
      errorSpy.mockRestore();
    }
  });

  it("FIX-01 Test C — rollback sans ligne correspondante (ligne absente) et erreur DB rollback ne déclarent jamais un rollback réussi", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    try {
      // Sous-cas C1 : 0 ligne correspondante car la ligne a disparu avant le rollback
      const fbDeleted = env.seedFeedback({
        status: "new",
        admin_notes: null,
        updated_at: "2026-12-01T13:00:00.000Z",
      });

      env.setFailAuditInsert(true);
      env.setOnAuditInsert(() => {
        const idx = env.feedbackRows.findIndex((r) => r.id === fbDeleted.id);
        if (idx >= 0) {
          env.feedbackRows.splice(idx, 1);
        }
      });

      const service = createSupabaseSuperAdminFeedbackService(env.adminClient);
      const actorSession = {
        provider: "supabase" as const,
        userId: SUPER_ADMIN_UUID,
        email: SUPER_ADMIN_EMAIL,
        emailConfirmed: true,
        emailConfirmedAt: "2026-11-20T08:00:00.000Z",
        role: "super_admin" as const,
        status: "active" as const,
        isSuperAdmin: true,
        tokenExp: Math.floor(Date.now() / 1000) + 3600,
        tokenIat: Math.floor(Date.now() / 1000),
        profile: {
          id: SUPER_ADMIN_UUID,
          email: SUPER_ADMIN_EMAIL,
          name: "Orthogonal Super Admin",
          displayName: "Super Admin",
          role: "super_admin" as const,
          status: "active" as const,
          accountType: "enterprise" as const,
          subscriptionPlan: "lifetime" as const,
          company: "Orthogonal Engineering",
          country: "Algeria",
          countryCode: "DZ",
          city: null,
          createdAt: "2026-11-20T08:00:00.000Z",
          updatedAt: "2026-11-20T08:00:00.000Z",
        },
      };

      let caughtMissing: unknown = null;
      try {
        await service.updateFeedback({
          actorSession,
          feedbackId: fbDeleted.id,
          body: {
            status: "reviewed",
            adminNotes: "Will vanish before rollback",
          },
        });
      } catch (err) {
        caughtMissing = err;
      }

      expect(caughtMissing).toBeInstanceOf(SupabaseAdminFeedbackError);
      const missingErr = caughtMissing as SupabaseAdminFeedbackError;
      expect(missingErr.code).toBe("admin/rollback-conflict");
      expect(missingErr.code).not.toBe("admin/audit-write-failed");
      expect(missingErr.statusCode).toBe(503);
      expect(missingErr.diagnostic?.outcome).toBe("rollback_conflict");
      expect(missingErr.diagnostic?.conflictCause).toBe("row_not_found");
      expect(missingErr.diagnostic?.feedbackId).toBe(fbDeleted.id);
      expect(env.feedbackRows.find((r) => r.id === fbDeleted.id)).toBeUndefined();

      // Sous-cas C2 : erreur technique base de données lors de la requête de rollback -> admin/rollback-failed
      env.setOnAuditInsert(null);
      const fbDbErr = env.seedFeedback({
        status: "new",
        admin_notes: null,
        updated_at: "2026-12-01T14:00:00.000Z",
      });
      let updateCounter = 0;
      env.setOnBeforeFeedbackUpdate(() => {
        updateCounter += 1;
        // 1er UPDATE = mutation initiale réussie ; 2e UPDATE = rollback échoue côté DB
        if (updateCounter === 2) {
          return { message: "connection reset during rollback", code: "08006" };
        }
        return null;
      });

      let caughtDbErr: unknown = null;
      try {
        await service.updateFeedback({
          actorSession,
          feedbackId: fbDbErr.id,
          body: {
            status: "reviewed",
            adminNotes: "Rollback DB failure test",
          },
        });
      } catch (err) {
        caughtDbErr = err;
      }

      expect(caughtDbErr).toBeInstanceOf(SupabaseAdminFeedbackError);
      const dbErr = caughtDbErr as SupabaseAdminFeedbackError;
      expect(dbErr.code).toBe("admin/rollback-failed");
      expect(dbErr.statusCode).toBe(503);
      expect(dbErr.diagnostic?.outcome).toBe("rollback_db_error");
    } finally {
      errorSpy.mockRestore();
    }
  });

  it("FIX-01 Test D — vérification PostgreSQL/PGlite du rollback conditionnel atomique sous trigger trg_feedback_set_updated_at", async () => {
    const db = new PGlite();
    await db.exec(`
      DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN NOINHERIT; END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN NOINHERIT; END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN NOINHERIT BYPASSRLS; END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticator') THEN CREATE ROLE authenticator NOLOGIN NOINHERIT; END IF;
      END $$;
      CREATE SCHEMA IF NOT EXISTS auth;
      GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role, authenticator;
      GRANT USAGE ON SCHEMA auth TO authenticated, service_role;
      CREATE TABLE IF NOT EXISTS auth.users (
        id uuid PRIMARY KEY,
        email text UNIQUE NOT NULL,
        email_confirmed_at timestamptz,
        raw_user_meta_data jsonb NOT NULL DEFAULT '{}'::jsonb,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE OR REPLACE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$
        SELECT COALESCE(NULLIF(current_setting('request.jwt.claims', true), ''), '{}')::jsonb;
      $$;
      CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
        SELECT NULLIF(auth.jwt() ->> 'sub', '')::uuid;
      $$;
      CREATE OR REPLACE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$
        SELECT COALESCE(NULLIF(auth.jwt() ->> 'role', ''), current_user::text);
      $$;
      GRANT EXECUTE ON FUNCTION auth.jwt() TO anon, authenticated, service_role, authenticator;
      GRANT EXECUTE ON FUNCTION auth.uid() TO anon, authenticated, service_role, authenticator;
      GRANT EXECUTE ON FUNCTION auth.role() TO anon, authenticated, service_role, authenticator;
    `);

    const mig02Core = fs.readFileSync(
      path.join(ROOT, MIG06_MIGRATION_FILES[0]),
      "utf8"
    );
    const mig02Rls = fs.readFileSync(
      path.join(ROOT, MIG06_MIGRATION_FILES[1]),
      "utf8"
    );
    await db.exec(mig02Core);
    await db.exec(mig02Rls);

    await db.exec(`
      INSERT INTO auth.users (id, email, email_confirmed_at)
      VALUES ('${CLIENT_UUID}', 'engineer@client.dz', now());
      INSERT INTO public.profiles (id, email, name, role, status)
      VALUES ('${CLIENT_UUID}', 'engineer@client.dz', 'Amina Benali', 'client', 'active');
    `);

    const inserted = await db.query<{
      id: string;
      status: string;
      admin_notes: string | null;
      updated_at: string;
    }>(
      `INSERT INTO public.feedback (user_id, user_email, user_name, category, rating, title, message, status)
       VALUES ($1, 'engineer@client.dz', 'Amina Benali', 'bug_report', 4, 'Atomic rollback guard test', 'Detail', 'new')
       RETURNING id, status, admin_notes, updated_at::text AS updated_at`,
      [CLIENT_UUID]
    );
    const initial = inserted.rows[0];

    // 1. Mutation A réussit ; trigger trg_feedback_set_updated_at calcule updated_at autoritatif
    const mutA = await db.query<{
      id: string;
      status: string;
      admin_notes: string | null;
      updated_at: string;
    }>(
      `UPDATE public.feedback
       SET status = 'reviewed', admin_notes = 'Write A'
       WHERE id = $1 AND status = $2
       RETURNING id, status, admin_notes, updated_at::text AS updated_at`,
      [initial.id, initial.status]
    );
    expect(mutA.rows).toHaveLength(1);
    const writtenA = mutA.rows[0];

    // 2. Mutation concurrente B intervient avant le rollback de A
    const mutB = await db.query<{
      id: string;
      status: string;
      admin_notes: string | null;
      updated_at: string;
    }>(
      `UPDATE public.feedback
       SET status = 'in_progress', admin_notes = 'Concurrent B'
       WHERE id = $1
       RETURNING id, status, admin_notes, updated_at::text AS updated_at`,
      [initial.id]
    );
    expect(mutB.rows).toHaveLength(1);

    // 3. Rollback conditionnel de A avec version exacte écrite par A -> 0 ligne modifiée, B intact
    const rbConflict = await db.query(
      `UPDATE public.feedback
       SET status = $1, admin_notes = $2
       WHERE id = $3 AND status = $4 AND admin_notes = $5 AND updated_at = $6::timestamptz
       RETURNING id, status, admin_notes, updated_at::text AS updated_at`,
      [
        initial.status,
        initial.admin_notes,
        initial.id,
        writtenA.status,
        writtenA.admin_notes,
        writtenA.updated_at,
      ]
    );
    expect(rbConflict.rows).toHaveLength(0);

    const afterConflict = await db.query<{
      status: string;
      admin_notes: string | null;
    }>(`SELECT status, admin_notes FROM public.feedback WHERE id = $1`, [
      initial.id,
    ]);
    expect(afterConflict.rows[0].status).toBe("in_progress");
    expect(afterConflict.rows[0].admin_notes).toBe("Concurrent B");

    // 4. Rollback conditionnel sans concurrence (sur version exacte de B) -> 1 ligne restaurée
    const rbSuccess = await db.query<{
      id: string;
      status: string;
      admin_notes: string | null;
    }>(
      `UPDATE public.feedback
       SET status = $1, admin_notes = $2
       WHERE id = $3 AND status = $4 AND admin_notes = $5 AND updated_at = $6::timestamptz
       RETURNING id, status, admin_notes`,
      [
        writtenA.status,
        writtenA.admin_notes,
        initial.id,
        mutB.rows[0].status,
        mutB.rows[0].admin_notes,
        mutB.rows[0].updated_at,
      ]
    );
    expect(rbSuccess.rows).toHaveLength(1);
    expect(rbSuccess.rows[0].status).toBe("reviewed");
    expect(rbSuccess.rows[0].admin_notes).toBe("Write A");

    await db.close();
  });
});
