// @vitest-environment node
/**
 * MIG-06-P0-FIX — Suite de tests de vérification de bout en bout des 6 lots critiques (P0-01 à P0-06)
 *
 * Couvre :
 * - LOT P0-01 : Zéro document interne (.md, prompts, audits, captures) dans `public/` ou `dist/`.
 * - LOT P0-02 : Cycle Inscription -> Confirmation Email -> Activation de licence, rejet avant confirmation,
 *               rollback `auth.admin.deleteUser` si `profiles.upsert` échoue, erreur HTTP explicite sur clé invalide.
 * - LOT P0-03 : Protection anti-IDOR sur `/api/files` (list, upload, signed-url, delete) et permissions `project_members`
 *               (`owner`, `editor`, `viewer`, tiers non membre, projet inexistant, injection `ownerId`).
 * - LOT P0-04 : Diagrammes interactifs privés par défaut (`is_shared: false`), partage explicite contrôlé par projet
 *               côté serveur (`POST /api/diagrams/:id/share`) et durcissement SQL RLS / trigger PGlite.
 * - LOT P0-05 : Suppression totale des données bancaires brutes (PAN, CVV, expiration, titulaire, RIP) dans `PdiAuthPage.tsx`.
 * - LOT P0-06 : Bundle Vercel `api/_vercelHandler.cjs` reconstruit, 0 référence à `firebase-admin` / `@google-cloud/firestore`,
 *               toutes les routes MIG-06 + P0 fonctionnelles sous `VERCEL=1`.
 * - NON-RÉGRESSION SUPER ADMIN : UUID `7243efe7-113d-45f2-8f2e-044799b25ff0`, `orthogonaleng@gmail.com`, `super_admin`, `active`.
 */

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { PGlite } from "@electric-sql/pglite";
import { beforeAll, afterAll, describe, expect, it } from "vitest";
import { startServer } from "../../../server";
import PdiAuthPage from "../../pdi/auth/PdiAuthPage";
import { MIG06_MIGRATION_FILES } from "../../db/supabaseSchema";
import { PROTECTED_PRIMARY_SUPER_ADMIN_UUID } from "../../server/supabaseRepositories";

const ROOT_DIR = path.resolve(__dirname, "../../..");

const SUPER_ADMIN_UUID = "7243efe7-113d-45f2-8f2e-044799b25ff0";
const SUPER_ADMIN_EMAIL = "orthogonaleng@gmail.com";

const USER_A_UUID = "11111111-2222-4333-8444-555555555555";
const USER_A_EMAIL = "user-a@orthogonal.dz";

const USER_B_UUID = "22222222-3333-4444-8555-666666666666";
const USER_B_EMAIL = "user-b@orthogonal.dz";

const USER_VIEWER_UUID = "33333333-4444-4555-8666-777777777777";
const USER_VIEWER_EMAIL = "viewer@orthogonal.dz";

const USER_EDITOR_UUID = "44444444-5555-4666-8777-888888888888";
const USER_EDITOR_EMAIL = "editor@orthogonal.dz";

const PENDING_UNCONFIRMED_UUID = "55555555-6666-4777-8888-999999999999";
const PENDING_UNCONFIRMED_EMAIL = "pending-unconfirmed@orthogonal.dz";

const PENDING_CONFIRMED_UUID = "66666666-7777-4888-8999-aaaaaaaaaaaa";
const PENDING_CONFIRMED_EMAIL = "pending-confirmed@orthogonal.dz";

const PROJECT_A_UUID = "aaaaaaaa-1111-4222-8333-444444444444";
const PROJECT_B_UUID = "bbbbbbbb-2222-4333-8444-555555555555";
const NON_EXISTENT_PROJECT_UUID = "cccccccc-3333-4444-8555-666666666666";

const TEST_SUPABASE_URL = "https://p0fix-verified.supabase.co";

function encodeBase64Url(input: string): string {
  return Buffer.from(input, "utf8")
    .toString("base64")
    .replace(/=/g, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
}

function buildTestSupabaseJwt(claims: Record<string, unknown>): string {
  const header = encodeBase64Url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payload = encodeBase64Url(JSON.stringify(claims));
  const signature = encodeBase64Url("p0-fix-test-signature");
  return `${header}.${payload}.${signature}`;
}

function listFilesRecursively(dirPath: string): string[] {
  if (!fs.existsSync(dirPath)) return [];
  const entries = fs.readdirSync(dirPath, { withFileTypes: true });
  const results: string[] = [];
  for (const entry of entries) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      results.push(...listFilesRecursively(full));
    } else {
      results.push(full);
    }
  }
  return results;
}

describe("MIG-06-P0-FIX — Vérification complète des 6 lots critiques (P0-01 à P0-06)", () => {
  // =========================================================================
  // LOT P0-01 : SUPPRESSION DES DOCUMENTS INTERNES EXPOSÉS PUBLIQUEMENT
  // =========================================================================
  describe("LOT P0-01 — Absence totale de documents internes dans public/ et dist/", () => {
    it("confirme que public/assets/aistudio n'existe plus et qu'aucun fichier .md/audit/prompt/capture interne n'est présent dans public/", () => {
      const publicAistudioDir = path.join(ROOT_DIR, "public/assets/aistudio");
      expect(fs.existsSync(publicAistudioDir)).toBe(false);

      const publicFiles = listFilesRecursively(path.join(ROOT_DIR, "public"));
      const relativePublicFiles = publicFiles.map((f) => path.relative(ROOT_DIR, f));

      for (const rel of relativePublicFiles) {
        expect(rel.endsWith(".md")).toBe(false);
        expect(rel).not.toMatch(/aistudio|AUTH-ADMIN|SEC-01|gemini-code|Screenshot_|rapport-audit/i);
      }

      // Vérifie que l'archive privée hors de public/ contient bien les documents déplacés
      const privateArchiveDir = path.join(ROOT_DIR, "docs/internal/aistudio_archive");
      expect(fs.existsSync(privateArchiveDir)).toBe(true);

      // Si dist/ est présent, vérifie qu'aucun document interne n'y a été copié
      const distDir = path.join(ROOT_DIR, "dist");
      if (fs.existsSync(distDir)) {
        expect(fs.existsSync(path.join(distDir, "assets/aistudio"))).toBe(false);
        const distFiles = listFilesRecursively(distDir).map((f) => path.relative(distDir, f));
        for (const rel of distFiles) {
          expect(rel.endsWith(".md")).toBe(false);
          expect(rel).not.toMatch(/aistudio|AUTH-ADMIN|SEC-01|gemini-code|Screenshot_|rapport-audit/i);
        }
      }
    });
  });

  // =========================================================================
  // LOT P0-06 : RECONSTRUCTION DU BUNDLE VERCEL (api/_vercelHandler.cjs)
  // =========================================================================
  describe("LOT P0-06 — Bundle Vercel api/_vercelHandler.cjs 100 % Supabase aligné sur le code actuel", () => {
    it("vérifie que api/_vercelHandler.cjs ne contient aucune dépendance exécutable firebase-admin / @google-cloud/firestore et expose toutes les routes MIG-06 + P0", () => {
      const vercelBundlePath = path.join(ROOT_DIR, "api/_vercelHandler.cjs");
      expect(fs.existsSync(vercelBundlePath)).toBe(true);

      const bundleContent = fs.readFileSync(vercelBundlePath, "utf8");
      const stats = fs.statSync(vercelBundlePath);

      // Le bundle reconstruit 100 % Supabase (avec @supabase/supabase-js embarqué) pèse ~1.2 Mo (contre 4.15 Mo avec l'ancien SDK Firebase/Firestore)
      expect(stats.size).toBeLessThan(1_600_000);

      // Zéro référence exécutable à firebase-admin ou @google-cloud/firestore
      expect(bundleContent).not.toContain('require("firebase-admin")');
      expect(bundleContent).not.toContain("@google-cloud/firestore");

      // Présence effective de toutes les routes MIG-06 + correctifs P0-02 / P0-03 / P0-04
      expect(bundleContent).toContain("/api/auth/supabase/session");
      expect(bundleContent).toContain("/api/admin/supabase/overview");
      expect(bundleContent).toContain("/api/auth/supabase/register");
      expect(bundleContent).toContain("/api/licenses/activate");
      expect(bundleContent).toContain("/api/files");
      expect(bundleContent).toContain("/api/files/:id/signed-url");
      expect(bundleContent).toContain("/api/diagrams/:id/share");
      expect(bundleContent).toContain("/api/payments/orders");
      expect(bundleContent).toContain("/api/webhooks/paddle");
      expect(bundleContent).toContain("/api/webhooks/slickpay");
      expect(bundleContent).toContain("storage/forbidden-project-access");
      expect(bundleContent).toContain("storage/forbidden-owner-override");
      expect(bundleContent).toContain("diagram/project-required-for-share");
    });
  });

  // =========================================================================
  // LOT P0-05 : SUPPRESSION DES DONNÉES BANCAIRES BRUTES DU FORMULAIRE
  // =========================================================================
  describe("LOT P0-05 — Absence totale de collecte de données bancaires brutes (PAN, CVV, expiration, RIP)", () => {
    it("vérifie par analyse statique et rendu SSR de PdiAuthPage.tsx qu'aucun état ni champ PAN/CVV/expiration/RIP n'existe", () => {
      const authPageSource = fs.readFileSync(
        path.join(ROOT_DIR, "src/pdi/auth/PdiAuthPage.tsx"),
        "utf8"
      );

      // Aucun state React bancaire brut ne doit subsister
      expect(authPageSource).not.toMatch(/\bcardNumber\b/);
      expect(authPageSource).not.toMatch(/\bsetCardNumber\b/);
      expect(authPageSource).not.toMatch(/\bcardExpiry\b/);
      expect(authPageSource).not.toMatch(/\bsetCardExpiry\b/);
      expect(authPageSource).not.toMatch(/\bcardCvv\b/);
      expect(authPageSource).not.toMatch(/\bsetCardCvv\b/);
      expect(authPageSource).not.toMatch(/\bcardHolder\b/);
      expect(authPageSource).not.toMatch(/\bsetCardHolder\b/);
      expect(authPageSource).not.toMatch(/\bbaridiMobRip\b/);
      expect(authPageSource).not.toMatch(/\bsetBaridiMobRip\b/);
      expect(authPageSource).not.toMatch(/\bbaridiMobPhone\b/);
      expect(authPageSource).not.toMatch(/\bsetBaridiMobPhone\b/);

      // Rendu réel de l'onglet Inscription (register)
      const registerHtml = renderToStaticMarkup(
        React.createElement(PdiAuthPage, {
          initialTab: "register",
          supabaseConfiguredOverride: true,
          onSuccess: () => {},
          onBackToLanding: () => {},
        })
      );

      expect(registerHtml).toContain('data-testid="pdi-pci-hosted-payment-notice"');
      expect(registerHtml).toContain('data-testid="pdi-hosted-payment-unavailable"');
      expect(registerHtml).not.toMatch(/6280 XXXX XXXX XXXX/i);
      expect(registerHtml).not.toMatch(/4000 1234 5678 9010/i);
      expect(registerHtml).not.toMatch(/0079999900/i);
      expect(registerHtml).not.toMatch(/CVV \(3 chiffres\)/i);
    });
  });

  // =========================================================================
  // LOT P0-02, P0-03, P0-04 + SUPER ADMIN : TESTS SERVEUR EXPRESS & SUPABASE
  // =========================================================================
  describe("LOT P0-02, P0-03, P0-04 & Super Admin — Vérification serveur HTTP et isolation multi-utilisateurs", () => {
    const nowEpoch = Math.floor(Date.now() / 1000);

    const makeJwt = (sub: string, email: string) =>
      buildTestSupabaseJwt({
        sub,
        email,
        aud: "authenticated",
        role: "authenticated",
        iss: `${TEST_SUPABASE_URL}/auth/v1`,
        exp: nowEpoch + 3600,
        iat: nowEpoch - 30,
      });

    const superAdminJwt = makeJwt(SUPER_ADMIN_UUID, SUPER_ADMIN_EMAIL);
    const userAJwt = makeJwt(USER_A_UUID, USER_A_EMAIL);
    const userBJwt = makeJwt(USER_B_UUID, USER_B_EMAIL);
    const viewerJwt = makeJwt(USER_VIEWER_UUID, USER_VIEWER_EMAIL);
    const editorJwt = makeJwt(USER_EDITOR_UUID, USER_EDITOR_EMAIL);
    const pendingUnconfirmedJwt = makeJwt(PENDING_UNCONFIRMED_UUID, PENDING_UNCONFIRMED_EMAIL);
    const pendingConfirmedJwt = makeJwt(PENDING_CONFIRMED_UUID, PENDING_CONFIRMED_EMAIL);

    // Base en mémoire simulant fidèlement Supabase Auth + Postgres + Storage
    const authUsers = new Map<string, any>();
    const profilesTable = new Map<string, any>();
    const projectsTable = new Map<string, any>();
    const projectMembersTable: Array<{ project_id: string; user_id: string; member_role: string }> = [];
    const projectFilesTable = new Map<string, any>();
    const diagramsTable = new Map<string, any>();
    const deletedAuthUserIds: string[] = [];
    const dispatchedConfirmationEmails: string[] = [];
    let simulateProfileUpsertFailure = false;

    const resetInMemoryState = () => {
      authUsers.clear();
      profilesTable.clear();
      projectsTable.clear();
      projectMembersTable.length = 0;
      projectFilesTable.clear();
      diagramsTable.clear();
      deletedAuthUserIds.length = 0;
      dispatchedConfirmationEmails.length = 0;
      simulateProfileUpsertFailure = false;

      // 1. Super Admin immuable
      authUsers.set(SUPER_ADMIN_UUID, {
        id: SUPER_ADMIN_UUID,
        email: SUPER_ADMIN_EMAIL,
        email_confirmed_at: "2026-11-23T00:00:00.000Z",
      });
      profilesTable.set(SUPER_ADMIN_UUID, {
        id: SUPER_ADMIN_UUID,
        email: SUPER_ADMIN_EMAIL,
        name: "Orthogonal Super Admin",
        role: "super_admin",
        status: "active",
        account_type: "enterprise",
        subscription_plan: "lifetime",
      });

      // 2. User A (Propriétaire de PROJECT_A_UUID)
      authUsers.set(USER_A_UUID, {
        id: USER_A_UUID,
        email: USER_A_EMAIL,
        email_confirmed_at: "2026-11-24T00:00:00.000Z",
      });
      profilesTable.set(USER_A_UUID, {
        id: USER_A_UUID,
        email: USER_A_EMAIL,
        name: "User A",
        role: "client",
        status: "active",
        account_type: "pro",
        subscription_plan: "monthly",
      });

      // 3. User B (Propriétaire de PROJECT_B_UUID, non-membre de PROJECT_A_UUID)
      authUsers.set(USER_B_UUID, {
        id: USER_B_UUID,
        email: USER_B_EMAIL,
        email_confirmed_at: "2026-11-24T00:00:00.000Z",
      });
      profilesTable.set(USER_B_UUID, {
        id: USER_B_UUID,
        email: USER_B_EMAIL,
        name: "User B",
        role: "client",
        status: "active",
        account_type: "pro",
        subscription_plan: "monthly",
      });

      // 4. Viewer sur PROJECT_A_UUID
      authUsers.set(USER_VIEWER_UUID, {
        id: USER_VIEWER_UUID,
        email: USER_VIEWER_EMAIL,
        email_confirmed_at: "2026-11-24T00:00:00.000Z",
      });
      profilesTable.set(USER_VIEWER_UUID, {
        id: USER_VIEWER_UUID,
        email: USER_VIEWER_EMAIL,
        name: "Viewer User",
        role: "client",
        status: "active",
        account_type: "basic",
        subscription_plan: "monthly",
      });

      // 5. Editor sur PROJECT_A_UUID
      authUsers.set(USER_EDITOR_UUID, {
        id: USER_EDITOR_UUID,
        email: USER_EDITOR_EMAIL,
        email_confirmed_at: "2026-11-24T00:00:00.000Z",
      });
      profilesTable.set(USER_EDITOR_UUID, {
        id: USER_EDITOR_UUID,
        email: USER_EDITOR_EMAIL,
        name: "Editor User",
        role: "client",
        status: "active",
        account_type: "pro",
        subscription_plan: "monthly",
      });

      // 6. Compte pending_activation NON confirmé
      authUsers.set(PENDING_UNCONFIRMED_UUID, {
        id: PENDING_UNCONFIRMED_UUID,
        email: PENDING_UNCONFIRMED_EMAIL,
        email_confirmed_at: null,
      });
      profilesTable.set(PENDING_UNCONFIRMED_UUID, {
        id: PENDING_UNCONFIRMED_UUID,
        email: PENDING_UNCONFIRMED_EMAIL,
        name: "Pending Unconfirmed",
        role: "client",
        status: "pending_activation",
        account_type: "pro",
        subscription_plan: "trial",
      });

      // 7. Compte pending_activation AVEC email confirmé
      authUsers.set(PENDING_CONFIRMED_UUID, {
        id: PENDING_CONFIRMED_UUID,
        email: PENDING_CONFIRMED_EMAIL,
        email_confirmed_at: "2026-11-28T06:00:00.000Z",
      });
      profilesTable.set(PENDING_CONFIRMED_UUID, {
        id: PENDING_CONFIRMED_UUID,
        email: PENDING_CONFIRMED_EMAIL,
        name: "Pending Confirmed",
        role: "client",
        status: "pending_activation",
        account_type: "pro",
        subscription_plan: "trial",
      });

      // Projets
      projectsTable.set(PROJECT_A_UUID, {
        id: PROJECT_A_UUID,
        owner_id: USER_A_UUID,
        name: "Projet Piping Alpha",
      });
      projectsTable.set(PROJECT_B_UUID, {
        id: PROJECT_B_UUID,
        owner_id: USER_B_UUID,
        name: "Projet Piping Beta",
      });

      // Membres de PROJECT_A_UUID
      projectMembersTable.push(
        { project_id: PROJECT_A_UUID, user_id: USER_A_UUID, member_role: "owner" },
        { project_id: PROJECT_A_UUID, user_id: USER_VIEWER_UUID, member_role: "viewer" },
        { project_id: PROJECT_A_UUID, user_id: USER_EDITOR_UUID, member_role: "editor" }
      );
      projectMembersTable.push({
        project_id: PROJECT_B_UUID,
        user_id: USER_B_UUID,
        member_role: "owner",
      });

      // Diagramme appartenant à User A
      diagramsTable.set("DIAG_A_01", {
        id: "DIAG_A_01",
        owner_id: USER_A_UUID,
        project_id: null,
        title: "Schéma Isométrique A",
        category: "piping",
        is_shared: false,
      });
    };

    const gateway = {
      verifyAccessTokenAndGetUser: async (token: string) => {
        const parts = token.split(".");
        if (parts.length !== 3) return null;
        const claims = JSON.parse(Buffer.from(parts[1], "base64").toString("utf8"));
        return authUsers.get(claims.sub) ?? null;
      },
      findProfileByUserId: async (userId: string) => {
        return profilesTable.get(userId) ?? null;
      },
      getSuperAdminOverview: async (session: any) => ({
        generatedAt: new Date().toISOString(),
        verifiedSuperAdmin: {
          userId: session.userId,
          email: session.email,
          emailConfirmedAt: session.emailConfirmedAt ?? "",
        },
        counts: {
          profiles: profilesTable.size,
          activeProfiles: 5,
          superAdmins: 1,
          projects: projectsTable.size,
          licenseKeys: 1,
          auditLogs: 0,
        },
        profiles: [],
        recentAuditLogs: [],
        legacyFirestoreModulesPendingMigration: [],
      }),
    };

    const mockSupabaseAdmin = {
      auth: {
        resend: async (params: { type: "signup"; email: string }) => {
          dispatchedConfirmationEmails.push(params.email);
          return { data: {}, error: null };
        },
        admin: {
          createUser: async (params: { email: string; password: string; email_confirm: boolean }) => {
            const id = crypto.randomUUID();
            authUsers.set(id, {
              id,
              email: params.email,
              email_confirmed_at: params.email_confirm ? new Date().toISOString() : null,
            });
            return { data: { user: { id, email: params.email } }, error: null };
          },
          deleteUser: async (id: string) => {
            deletedAuthUserIds.push(id);
            authUsers.delete(id);
            return { data: {}, error: null };
          },
        },
      },
      rpc: async (fnName: string, args: Record<string, any>) => {
        if (fnName === "activate_license_key_atomic") {
          const code = String(args.p_license_code ?? "").trim().toUpperCase();
          if (code === "PDI-VALID-PRO-2026") {
            const existing = profilesTable.get(args.p_user_id) || {
              id: args.p_user_id,
              email: args.p_user_email,
              name: "Activated User",
              role: "client",
            };
            const updated = {
              ...existing,
              status: "active",
              account_type: "pro",
              subscription_plan: "yearly",
            };
            profilesTable.set(args.p_user_id, updated);
            return {
              data: {
                ok: true,
                statusCode: 200,
                profile: updated,
                licenseKey: { code, plan: "pro", status: "active" },
              },
              error: null,
            };
          }
          return {
            data: {
              ok: false,
              statusCode: 404,
              code: "license/not-found",
              error: "Clé de licence introuvable.",
            },
            error: null,
          };
        }
        return { data: null, error: new Error(`Unknown RPC ${fnName}`) };
      },
      from: (table: string) => {
        if (table === "profiles") {
          return {
            upsert: (row: any) => ({
              select: () => ({
                single: async () => {
                  if (simulateProfileUpsertFailure) {
                    return { data: null, error: new Error("Simulated profiles.upsert DB failure") };
                  }
                  profilesTable.set(row.id, { ...row });
                  return { data: { ...row }, error: null };
                },
              }),
            }),
            delete: () => ({
              eq: async (_col: string, id: string) => {
                profilesTable.delete(id);
                return { data: null, error: null };
              },
            }),
            update: (patch: any) => ({
              eq: (_col: string, id: string) => ({
                select: () => ({
                  maybeSingle: async () => {
                    const existing = profilesTable.get(id);
                    if (!existing) return { data: null, error: null };
                    const next = { ...existing, ...patch };
                    profilesTable.set(id, next);
                    return { data: next, error: null };
                  },
                }),
              }),
            }),
          };
        }
        if (table === "projects") {
          return {
            select: () => ({
              eq: (_col: string, id: string) => ({
                maybeSingle: async () => ({
                  data: projectsTable.get(id) ?? null,
                  error: null,
                }),
              }),
            }),
          };
        }
        if (table === "project_members") {
          return {
            select: () => ({
              eq: (_col1: string, projectId: string) => ({
                eq: (_col2: string, userId: string) => ({
                  maybeSingle: async () => {
                    const found = projectMembersTable.find(
                      (m) => m.project_id === projectId && m.user_id === userId
                    );
                    return { data: found ?? null, error: null };
                  },
                }),
              }),
            }),
          };
        }
        if (table === "project_files") {
          return {
            select: () => ({
              eq: (col: string, val: string) => ({
                maybeSingle: async () => {
                  if (col === "id") {
                    return { data: projectFilesTable.get(val) ?? null, error: null };
                  }
                  return { data: null, error: null };
                },
                order: () => ({
                  limit: async () => {
                    const rows = [...projectFilesTable.values()].filter((r) => r[col] === val);
                    return { data: rows, error: null };
                  },
                }),
              }),
            }),
            insert: (row: any) => ({
              select: () => ({
                single: async () => {
                  const rec = { id: crypto.randomUUID(), ...row };
                  projectFilesTable.set(rec.id, rec);
                  return { data: rec, error: null };
                },
              }),
            }),
            delete: () => ({
              eq: async (_col: string, id: string) => {
                projectFilesTable.delete(id);
                return { data: null, error: null };
              },
            }),
          };
        }
        if (table === "interactive_diagrams") {
          return {
            select: () => ({
              eq: (_col: string, id: string) => ({
                maybeSingle: async () => ({
                  data: diagramsTable.get(id) ?? null,
                  error: null,
                }),
              }),
            }),
            update: (patch: any) => ({
              eq: (_col: string, id: string) => ({
                select: () => ({
                  single: async () => {
                    const existing = diagramsTable.get(id);
                    if (!existing) return { data: null, error: new Error("Not found") };
                    const updated = { ...existing, ...patch };
                    diagramsTable.set(id, updated);
                    return { data: updated, error: null };
                  },
                }),
              }),
            }),
          };
        }
        return {
          insert: async () => ({ data: null, error: null }),
        };
      },
      storage: {
        from: () => ({
          upload: async () => ({ data: { path: "ok" }, error: null }),
          remove: async () => ({ data: [], error: null }),
          createSignedUrl: async (storagePath: string, expiresIn: number) => ({
            data: {
              signedUrl: `https://p0fix-verified.supabase.co/storage/v1/object/sign/pdi-project-files/${storagePath}?token=signed_${expiresIn}`,
            },
            error: null,
          }),
        }),
      },
    } as any;

    it("LOT P0-02 : valide le cycle complet Inscription -> Confirmation Email -> Activation de Licence, le rollback d'utilisateur Auth orphelin et le rejet explicite d'une clé invalide", async () => {
      resetInMemoryState();
      const started = await startServer({
        host: "127.0.0.1",
        port: 0,
        attachFrontend: false,
        env: {
          NODE_ENV: "development",
          PDI_ENV: "development",
          VITE_PDI_ENV: "development",
          SUPABASE_URL: TEST_SUPABASE_URL,
          SUPABASE_SECRET_KEY: "sb_secret_p0_test_key",
        },
        dependencies: {
          supabaseAuthGateway: gateway as any,
          supabaseAdminClient: mockSupabaseAdmin,
        },
      });

      const base = `http://127.0.0.1:${started.port}`;
      try {
        // 1. Inscription standard sans clé -> crée le compte en pending_activation et déclenche l'email de confirmation
        const regRes = await fetch(`${base}/api/auth/supabase/register`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            email: "new-engineer@orthogonal.dz",
            password: "StrongPassword2026!",
            name: "Ingénieur Nouveau",
            countryCode: "DZ",
            requestedPlan: "pro",
          }),
        });
        expect(regRes.status).toBe(201);
        const regBody = await regRes.json();
        expect(regBody.ok).toBe(true);
        expect(regBody.profile.status).toBe("pending_activation");
        expect(regBody.profile.role).toBe("client");
        expect(regBody.emailConfirmationRequired).toBe(true);
        expect(regBody.confirmationEmailDispatched).toBe(true);
        expect(dispatchedConfirmationEmails).toContain("new-engineer@orthogonal.dz");

        // 2. Échec d'insertion profil lors de l'inscription -> rollback atomique de l'utilisateur Auth créé (0 compte orphelin)
        simulateProfileUpsertFailure = true;
        const authCountBeforeFail = authUsers.size;
        const failedProfileReg = await fetch(`${base}/api/auth/supabase/register`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            email: "orphan-test@orthogonal.dz",
            password: "StrongPassword2026!",
            name: "Orphan Test",
          }),
        });
        expect(failedProfileReg.status).toBe(500);
        const failedProfileBody = await failedProfileReg.json();
        expect(failedProfileBody.code).toBe("server/profile-creation-failed");
        expect(deletedAuthUserIds.length).toBe(1);
        expect(authUsers.size).toBe(authCountBeforeFail);
        simulateProfileUpsertFailure = false;

        // 3. Inscription avec clé d'activation invalide -> erreur HTTP explicite (404 license/not-found), JAMAIS un faux HTTP 201, et rollback de l'utilisateur Auth
        const authCountBeforeBadKey = authUsers.size;
        const badKeyReg = await fetch(`${base}/api/auth/supabase/register`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            email: "badkey-user@orthogonal.dz",
            password: "StrongPassword2026!",
            name: "Bad Key User",
            activationKey: "PDI-INVALID-KEY-9999",
          }),
        });
        expect(badKeyReg.status).toBe(404);
        const badKeyBody = await badKeyReg.json();
        expect(badKeyBody.code).toBe("license/not-found");
        expect(authUsers.size).toBe(authCountBeforeBadKey);

        // 4. Tentative d'accès workspace (/api/auth/supabase/session et /api/files) avant activation -> 403 auth/pending-activation
        const sessionBeforeAct = await fetch(`${base}/api/auth/supabase/session`, {
          headers: { Authorization: `Bearer ${pendingConfirmedJwt}` },
        });
        expect(sessionBeforeAct.status).toBe(403);
        const sessionBeforeBody = await sessionBeforeAct.json();
        expect(sessionBeforeBody.code).toBe("auth/pending-activation");

        const filesBeforeAct = await fetch(`${base}/api/files`, {
          headers: { Authorization: `Bearer ${pendingConfirmedJwt}` },
        });
        expect(filesBeforeAct.status).toBe(403);

        // 5. Tentative d'activation de licence (/api/licenses/activate) SANS email confirmé -> 403 auth/unverified-email
        const unconfirmedActRes = await fetch(`${base}/api/licenses/activate`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${pendingUnconfirmedJwt}`,
          },
          body: JSON.stringify({ licenseCode: "PDI-VALID-PRO-2026" }),
        });
        expect(unconfirmedActRes.status).toBe(403);
        const unconfirmedActBody = await unconfirmedActRes.json();
        expect(unconfirmedActBody.code).toBe("auth/unverified-email");

        // 6. Activation de licence (/api/licenses/activate) AVEC email confirmé et compte en pending_activation -> 200 OK et passage en active
        const confirmedActRes = await fetch(`${base}/api/licenses/activate`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${pendingConfirmedJwt}`,
          },
          body: JSON.stringify({ licenseCode: "PDI-VALID-PRO-2026" }),
        });
        expect(confirmedActRes.status).toBe(200);
        const confirmedActBody = await confirmedActRes.json();
        expect(confirmedActBody.ok).toBe(true);
        expect(confirmedActBody.profile.status).toBe("active");
        expect(confirmedActBody.profile.account_type).toBe("pro");

        // 7. Accès normalisé après activation : /api/auth/supabase/session retourne maintenant 200 OK
        const sessionAfterAct = await fetch(`${base}/api/auth/supabase/session`, {
          headers: { Authorization: `Bearer ${pendingConfirmedJwt}` },
        });
        expect(sessionAfterAct.status).toBe(200);
        const sessionAfterBody = await sessionAfterAct.json();
        expect(sessionAfterBody.ok).toBe(true);
        expect(sessionAfterBody.session.status).toBe("active");
      } finally {
        await started.close();
      }
    });

    it("LOT P0-03 : bloque toute tentative d'IDOR sur /api/files (upload, list, signed-url, delete) et applique les rôles project_members (owner, editor, viewer)", async () => {
      resetInMemoryState();
      const started = await startServer({
        host: "127.0.0.1",
        port: 0,
        attachFrontend: false,
        env: {
          NODE_ENV: "development",
          PDI_ENV: "development",
          VITE_PDI_ENV: "development",
          SUPABASE_URL: TEST_SUPABASE_URL,
          SUPABASE_SECRET_KEY: "sb_secret_p0_test_key",
        },
        dependencies: {
          supabaseAuthGateway: gateway as any,
          supabaseAdminClient: mockSupabaseAdmin,
        },
      });

      const base = `http://127.0.0.1:${started.port}`;
      try {
        // 1. User A (owner) téléverse un fichier sur son propre projet PROJECT_A_UUID -> 201 Created
        const ownerUploadRes = await fetch(`${base}/api/files`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${userAJwt}`,
          },
          body: JSON.stringify({
            projectId: PROJECT_A_UUID,
            fileName: "piping-spec-a.json",
            mimeType: "application/json",
            contentBase64: Buffer.from('{"line":"10-P-100"}').toString("base64"),
          }),
        });
        expect(ownerUploadRes.status).toBe(201);
        const ownerUploadBody = await ownerUploadRes.json();
        const fileAId = ownerUploadBody.file.id;
        expect(ownerUploadBody.file.owner_id).toBe(USER_A_UUID);
        expect(ownerUploadBody.file.project_id).toBe(PROJECT_A_UUID);

        // 2. User B (tiers non membre) tente d'uploader un fichier sur le projet de User A (PROJECT_A_UUID) -> 403 Forbidden
        const idorUploadRes = await fetch(`${base}/api/files`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${userBJwt}`,
          },
          body: JSON.stringify({
            projectId: PROJECT_A_UUID,
            fileName: "malicious.json",
            mimeType: "application/json",
            contentBase64: Buffer.from("{}").toString("base64"),
          }),
        });
        expect(idorUploadRes.status).toBe(403);
        const idorUploadBody = await idorUploadRes.json();
        expect(idorUploadBody.code).toBe("storage/forbidden-project-access");

        // 3. Upload sur un projectId inexistant -> 403 Forbidden avec le MÊME code et message générique (0 fuite d'existence)
        const nonExistentUploadRes = await fetch(`${base}/api/files`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${userBJwt}`,
          },
          body: JSON.stringify({
            projectId: NON_EXISTENT_PROJECT_UUID,
            fileName: "probe.json",
            mimeType: "application/json",
            contentBase64: Buffer.from("{}").toString("base64"),
          }),
        });
        expect(nonExistentUploadRes.status).toBe(403);
        const nonExistentBody = await nonExistentUploadRes.json();
        expect(nonExistentBody.code).toBe("storage/forbidden-project-access");
        expect(nonExistentBody.error).toBe(idorUploadBody.error);

        // 4. Tentative d'injection de ownerId dans le body -> 403 storage/forbidden-owner-override
        const ownerOverrideRes = await fetch(`${base}/api/files`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${userBJwt}`,
          },
          body: JSON.stringify({
            projectId: PROJECT_B_UUID,
            ownerId: USER_A_UUID,
            fileName: "spoofed.json",
            mimeType: "application/json",
            contentBase64: Buffer.from("{}").toString("base64"),
          }),
        });
        expect(ownerOverrideRes.status).toBe(403);
        const ownerOverrideBody = await ownerOverrideRes.json();
        expect(ownerOverrideBody.code).toBe("storage/forbidden-owner-override");

        // 5. Viewer de PROJECT_A_UUID tente d'uploader un fichier -> 403 Forbidden
        const viewerUploadRes = await fetch(`${base}/api/files`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${viewerJwt}`,
          },
          body: JSON.stringify({
            projectId: PROJECT_A_UUID,
            fileName: "viewer-attempt.json",
            mimeType: "application/json",
            contentBase64: Buffer.from("{}").toString("base64"),
          }),
        });
        expect(viewerUploadRes.status).toBe(403);

        // 6. Editor de PROJECT_A_UUID téléverse un fichier sur PROJECT_A_UUID -> 201 Created
        const editorUploadRes = await fetch(`${base}/api/files`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${editorJwt}`,
          },
          body: JSON.stringify({
            projectId: PROJECT_A_UUID,
            fileName: "editor-contrib.json",
            mimeType: "application/json",
            contentBase64: Buffer.from('{"editor":true}').toString("base64"),
          }),
        });
        expect(editorUploadRes.status).toBe(201);

        // 7. Viewer de PROJECT_A_UUID peut lister et télécharger (URL signée) les fichiers de PROJECT_A_UUID -> 200 OK
        const viewerListRes = await fetch(
          `${base}/api/files?projectId=${encodeURIComponent(PROJECT_A_UUID)}`,
          {
            headers: { Authorization: `Bearer ${viewerJwt}` },
          }
        );
        expect(viewerListRes.status).toBe(200);
        const viewerListBody = await viewerListRes.json();
        expect(viewerListBody.files.length).toBe(2);

        const viewerSignedRes = await fetch(
          `${base}/api/files/${encodeURIComponent(fileAId)}/signed-url`,
          {
            headers: { Authorization: `Bearer ${viewerJwt}` },
          }
        );
        expect(viewerSignedRes.status).toBe(200);
        const viewerSignedBody = await viewerSignedRes.json();
        expect(viewerSignedBody.signedUrl).toContain("token=signed_300");

        // 8. Viewer de PROJECT_A_UUID tente de supprimer un fichier de PROJECT_A_UUID -> 403 Forbidden
        const viewerDeleteRes = await fetch(
          `${base}/api/files/${encodeURIComponent(fileAId)}`,
          {
            method: "DELETE",
            headers: { Authorization: `Bearer ${viewerJwt}` },
          }
        );
        expect(viewerDeleteRes.status).toBe(403);

        // 9. User B (tiers non membre) tente de lister, télécharger ou supprimer les fichiers de PROJECT_A_UUID -> 403 Forbidden
        const userBListARes = await fetch(
          `${base}/api/files?projectId=${encodeURIComponent(PROJECT_A_UUID)}`,
          {
            headers: { Authorization: `Bearer ${userBJwt}` },
          }
        );
        expect(userBListARes.status).toBe(403);

        const userBSignedARes = await fetch(
          `${base}/api/files/${encodeURIComponent(fileAId)}/signed-url`,
          {
            headers: { Authorization: `Bearer ${userBJwt}` },
          }
        );
        expect(userBSignedARes.status).toBe(403);

        const userBDeleteARes = await fetch(
          `${base}/api/files/${encodeURIComponent(fileAId)}`,
          {
            method: "DELETE",
            headers: { Authorization: `Bearer ${userBJwt}` },
          }
        );
        expect(userBDeleteARes.status).toBe(403);

        // 10. User A (owner) supprime son fichier -> 200 OK
        const ownerDeleteRes = await fetch(
          `${base}/api/files/${encodeURIComponent(fileAId)}`,
          {
            method: "DELETE",
            headers: { Authorization: `Bearer ${userAJwt}` },
          }
        );
        expect(ownerDeleteRes.status).toBe(200);
      } finally {
        await started.close();
      }
    });

    it("MIG-06-P0-FIX-02 : exécute le rollback de l'objet Supabase Storage si l'enregistrement dans public.project_files échoue", async () => {
      resetInMemoryState();
      const uploadedPaths: string[] = [];
      const removedPaths: string[] = [];

      const rollbackSupabaseAdmin = {
        ...mockSupabaseAdmin,
        from: (table: string) => {
          if (table === "project_files") {
            return {
              ...mockSupabaseAdmin.from("project_files"),
              insert: (_row: any) => ({
                select: () => ({
                  single: async () => ({
                    data: null,
                    error: new Error(
                      'new row for relation "project_files" violates check constraint "project_files_file_kind_check"'
                    ),
                  }),
                }),
              }),
            };
          }
          return mockSupabaseAdmin.from(table);
        },
        storage: {
          from: () => ({
            upload: async (storagePath: string) => {
              uploadedPaths.push(storagePath);
              return { data: { path: storagePath }, error: null };
            },
            remove: async (paths: string[]) => {
              removedPaths.push(...paths);
              return { data: paths, error: null };
            },
          }),
        },
      } as any;

      const started = await startServer({
        host: "127.0.0.1",
        port: 0,
        attachFrontend: false,
        env: {
          NODE_ENV: "development",
          PDI_ENV: "development",
          VITE_PDI_ENV: "development",
          SUPABASE_URL: TEST_SUPABASE_URL,
          SUPABASE_SECRET_KEY: "sb_secret_p0_test_key",
        },
        dependencies: {
          supabaseAuthGateway: gateway as any,
          supabaseAdminClient: rollbackSupabaseAdmin,
        },
      });

      const base = `http://127.0.0.1:${started.port}`;
      try {
        const failedDbUploadRes = await fetch(`${base}/api/files`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${userAJwt}`,
          },
          body: JSON.stringify({
            projectId: PROJECT_A_UUID,
            fileName: "rollback-verify.json",
            mimeType: "application/json",
            contentBase64: Buffer.from('{"rollback":true}').toString("base64"),
          }),
        });

        expect(failedDbUploadRes.status).toBe(500);
        expect(uploadedPaths).toHaveLength(1);
        expect(removedPaths).toEqual(uploadedPaths);
        expect(projectFilesTable.size).toBe(0);
      } finally {
        await started.close();
      }
    });

    it("LOT P0-04 & Super Admin : contrôle le partage explicite des diagrammes par projet et préserve intégralement les accès Super Admin", async () => {
      resetInMemoryState();
      const started = await startServer({
        host: "127.0.0.1",
        port: 0,
        attachFrontend: false,
        env: {
          NODE_ENV: "development",
          PDI_ENV: "development",
          VITE_PDI_ENV: "development",
          SUPABASE_URL: TEST_SUPABASE_URL,
          SUPABASE_SECRET_KEY: "sb_secret_p0_test_key",
        },
        dependencies: {
          supabaseAuthGateway: gateway as any,
          supabaseAdminClient: mockSupabaseAdmin,
        },
      });

      const base = `http://127.0.0.1:${started.port}`;
      try {
        // 1. User B tente de partager le diagramme de User A -> 403 diagram/forbidden-share
        const bShareARes = await fetch(`${base}/api/diagrams/DIAG_A_01/share`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${userBJwt}`,
          },
          body: JSON.stringify({ isShared: true, projectId: PROJECT_B_UUID }),
        });
        expect(bShareARes.status).toBe(403);
        const bShareABody = await bShareARes.json();
        expect(bShareABody.code).toBe("diagram/forbidden-share");

        // 2. User A tente de partager globalement son diagramme SANS projet associé -> 400 diagram/project-required-for-share
        const globalShareRes = await fetch(`${base}/api/diagrams/DIAG_A_01/share`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${userAJwt}`,
          },
          body: JSON.stringify({ isShared: true, projectId: null }),
        });
        expect(globalShareRes.status).toBe(400);
        const globalShareBody = await globalShareRes.json();
        expect(globalShareBody.code).toBe("diagram/project-required-for-share");

        // 3. User A tente de partager son diagramme dans le projet de User B (PROJECT_B_UUID) -> 403 diagram/forbidden-project-share
        const crossProjectShareRes = await fetch(`${base}/api/diagrams/DIAG_A_01/share`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${userAJwt}`,
          },
          body: JSON.stringify({ isShared: true, projectId: PROJECT_B_UUID }),
        });
        expect(crossProjectShareRes.status).toBe(403);
        const crossProjectShareBody = await crossProjectShareRes.json();
        expect(crossProjectShareBody.code).toBe("diagram/forbidden-project-share");

        // 4. User A partage explicitement son diagramme au sein de son projet PROJECT_A_UUID -> 200 OK
        const validShareRes = await fetch(`${base}/api/diagrams/DIAG_A_01/share`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${userAJwt}`,
          },
          body: JSON.stringify({ isShared: true, projectId: PROJECT_A_UUID }),
        });
        expect(validShareRes.status).toBe(200);
        const validShareBody = await validShareRes.json();
        expect(validShareBody.ok).toBe(true);
        expect(validShareBody.diagram.is_shared).toBe(true);
        expect(validShareBody.diagram.project_id).toBe(PROJECT_A_UUID);

        // 5. NON-RÉGRESSION SUPER ADMIN : /api/auth/supabase/session et /api/admin/supabase/overview
        expect(PROTECTED_PRIMARY_SUPER_ADMIN_UUID).toBe("7243efe7-113d-45f2-8f2e-044799b25ff0");
        expect(SUPER_ADMIN_EMAIL).toBe("orthogonaleng@gmail.com");

        const saSessionRes = await fetch(`${base}/api/auth/supabase/session`, {
          headers: { Authorization: `Bearer ${superAdminJwt}` },
        });
        expect(saSessionRes.status).toBe(200);
        const saSessionBody = await saSessionRes.json();
        expect(saSessionBody.session.userId).toBe(SUPER_ADMIN_UUID);
        expect(saSessionBody.session.email).toBe(SUPER_ADMIN_EMAIL);
        expect(saSessionBody.session.role).toBe("super_admin");
        expect(saSessionBody.session.status).toBe("active");
        expect(saSessionBody.session.isSuperAdmin).toBe(true);

        const saOverviewRes = await fetch(`${base}/api/admin/supabase/overview`, {
          headers: { Authorization: `Bearer ${superAdminJwt}` },
        });
        expect(saOverviewRes.status).toBe(200);
        const saOverviewBody = await saOverviewRes.json();
        expect(saOverviewBody.ok).toBe(true);
        expect(saOverviewBody.overview.verifiedSuperAdmin.userId).toBe(SUPER_ADMIN_UUID);
      } finally {
        await started.close();
      }
    });
  });

  // =========================================================================
  // LOT P0-04 & MIG-06-P0-FIX-02 : VÉRIFICATION SQL PGLITE RÉELLE
  // (project_files.file_kind = 'storage_file', RLS + TRIGGER SECURITY INVOKER)
  // =========================================================================
  describe("LOT P0-04 & MIG-06-P0-FIX-02 — Vérification PGlite réelle du schéma, des contraintes project_files.file_kind et du trigger guard_interactive_diagram_sharing", () => {
    let db: PGlite;

    async function setSession(
      role: "anon" | "authenticated" | "service_role",
      uid: string | null
    ) {
      await db.query("SELECT set_config('request.jwt.claim.role', $1, false)", [role]);
      await db.query("SELECT set_config('request.jwt.claim.sub', $1, false)", [uid ?? ""]);
      if (role === "service_role") {
        await db.exec("RESET ROLE;");
      } else if (role === "authenticated") {
        await db.exec("SET ROLE authenticated;");
      } else {
        await db.exec("SET ROLE anon;");
      }
    }

    beforeAll(async () => {
      db = new PGlite();
      await db.exec(`
        CREATE ROLE anon NOLOGIN;
        CREATE ROLE authenticated NOLOGIN;
        CREATE ROLE service_role NOLOGIN BYPASSRLS;

        CREATE SCHEMA IF NOT EXISTS auth;
        CREATE TABLE IF NOT EXISTS auth.users (
          id uuid PRIMARY KEY,
          email text NOT NULL UNIQUE,
          email_confirmed_at timestamptz
        );

        CREATE OR REPLACE FUNCTION auth.uid()
        RETURNS uuid LANGUAGE sql STABLE AS $fn$
          SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid;
        $fn$;

        CREATE OR REPLACE FUNCTION auth.role()
        RETURNS text LANGUAGE sql STABLE AS $fn$
          SELECT COALESCE(
            NULLIF(current_setting('request.jwt.claim.role', true), ''),
            'anon'
          );
        $fn$;

        GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
        GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;
        GRANT SELECT ON auth.users TO anon, authenticated, service_role;
      `);

      for (const relPath of MIG06_MIGRATION_FILES) {
        const sql = fs.readFileSync(path.join(ROOT_DIR, relPath), "utf8");
        await db.exec(sql);
      }

      // Seed utilisateurs, profils et projet de User A en contexte service_role
      await setSession("service_role", null);
      await db.exec(`
        INSERT INTO auth.users (id, email, email_confirmed_at) VALUES
          ('${USER_A_UUID}', '${USER_A_EMAIL}', now()),
          ('${USER_B_UUID}', '${USER_B_EMAIL}', now()),
          ('${USER_VIEWER_UUID}', '${USER_VIEWER_EMAIL}', now());

        INSERT INTO public.profiles (id, email, name, role, status) VALUES
          ('${USER_A_UUID}', '${USER_A_EMAIL}', 'User A', 'client', 'active'),
          ('${USER_B_UUID}', '${USER_B_EMAIL}', 'User B', 'client', 'active'),
          ('${USER_VIEWER_UUID}', '${USER_VIEWER_EMAIL}', 'Viewer', 'client', 'active');

        INSERT INTO public.projects (id, owner_id, name) VALUES
          ('${PROJECT_A_UUID}', '${USER_A_UUID}', 'Project A');

        INSERT INTO public.project_members (project_id, user_id, member_role) VALUES
          ('${PROJECT_A_UUID}', '${USER_A_UUID}', 'owner'),
          ('${PROJECT_A_UUID}', '${USER_VIEWER_UUID}', 'viewer');
      `);
    });

    afterAll(async () => {
      await db.close();
    });

    it("MIG-06-P0-FIX-02 (P0) : accepte l'insertion PostgreSQL réelle de file_kind = 'storage_file' ainsi que les 4 valeurs historiques, rejette toute valeur non autorisée et supporte une réexécution idempotente", async () => {
      await setSession("service_role", null);

      // 1. Insertion réelle avec file_kind = 'storage_file' (exactement comme uploadProjectFile() dans supabaseRepositories.ts)
      const checksum = crypto.createHash("sha256").update("piping-spec").digest("hex");
      const storageInsert = await db.query<{
        id: string;
        file_kind: string;
        storage_bucket: string;
        storage_path: string;
      }>(
        `INSERT INTO public.project_files (
          project_id, owner_id, file_kind, name, mime_type, size_bytes,
          storage_bucket, storage_path, checksum_sha256, status
        ) VALUES ($1, $2, 'storage_file', 'line-10-P-100.json', 'application/json', 128,
          'pdi-project-files', $3, $4, 'draft'
        ) RETURNING id, file_kind, storage_bucket, storage_path`,
        [
          PROJECT_A_UUID,
          USER_A_UUID,
          `${USER_A_UUID}/${PROJECT_A_UUID}/a1b2c3_line-10-P-100.json`,
          checksum,
        ]
      );
      expect(storageInsert.rows).toHaveLength(1);
      expect(storageInsert.rows[0].file_kind).toBe("storage_file");
      expect(storageInsert.rows[0].storage_bucket).toBe("pdi-project-files");

      // 2. Vérifie que toutes les valeurs historiques ('drive_file', 'isometric', 'cad_export', 'attachment') restent acceptées
      for (const historicalKind of ["drive_file", "isometric", "cad_export", "attachment"]) {
        const res = await db.query<{ file_kind: string }>(
          `INSERT INTO public.project_files (project_id, owner_id, file_kind, name, mime_type, status)
           VALUES ($1, $2, $3, $4, 'application/json', 'draft')
           RETURNING file_kind`,
          [PROJECT_A_UUID, USER_A_UUID, historicalKind, `hist-${historicalKind}.json`]
        );
        expect(res.rows[0].file_kind).toBe(historicalKind);
      }

      // 3. Rejette strictement toute valeur file_kind non autorisée (violation de project_files_file_kind_check)
      await expect(
        db.query(
          `INSERT INTO public.project_files (project_id, owner_id, file_kind, name, mime_type, status)
           VALUES ($1, $2, 'invalid_untrusted_kind', 'bad.exe', 'application/octet-stream', 'draft')`,
          [PROJECT_A_UUID, USER_A_UUID]
        )
      ).rejects.toThrow(/project_files_file_kind_check|check constraint/i);

      // 4. Réexécution idempotente des migrations MIG-06-001 et MIG-06-002 sans erreur ni perte des lignes existantes
      const mig06001 = fs.readFileSync(
        path.join(ROOT_DIR, "supabase/migrations/20261128000100_mig06_supabase_complete_schema.sql"),
        "utf8"
      );
      const mig06002 = fs.readFileSync(
        path.join(ROOT_DIR, "supabase/migrations/20261128000200_mig06_supabase_rls_and_storage.sql"),
        "utf8"
      );
      await db.exec(mig06001);
      await db.exec(mig06002);

      const countRes = await db.query<{ cnt: string }>(
        `SELECT count(*)::text AS cnt FROM public.project_files WHERE project_id = $1`,
        [PROJECT_A_UUID]
      );
      expect(Number(countRes.rows[0].cnt)).toBe(5);
    });

    it("MIG-06-P0-FIX-02 (P1) : vérifie que guard_interactive_diagram_sharing() est SECURITY INVOKER avec search_path verrouillé sur pg_catalog, public, auth", async () => {
      await setSession("service_role", null);

      const fnMeta = await db.query<{
        prosecdef: boolean;
        proconfig: string[] | null;
      }>(`
        SELECT p.prosecdef, p.proconfig
        FROM pg_catalog.pg_proc p
        JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public' AND p.proname = 'guard_interactive_diagram_sharing'
      `);

      expect(fnMeta.rows).toHaveLength(1);
      // prosecdef = false confirme SECURITY INVOKER (aucune élévation de privilèges superflue)
      expect(fnMeta.rows[0].prosecdef).toBe(false);
      expect(fnMeta.rows[0].proconfig).toEqual(["search_path=pg_catalog, public, auth"]);
    });

    it("garantit qu'un diagramme créé par User A est privé par défaut, invisible pour User B, et qu'un client ne peut pas forcer is_shared = true sans passer par service_role", async () => {
      // 1. User A crée un diagramme privé (is_shared = false) -> autorisé
      await setSession("authenticated", USER_A_UUID);
      await db.query(
        `INSERT INTO public.interactive_diagrams (id, owner_id, project_id, title, category, is_shared, data)
         VALUES ('DIAG_PRIVATE_A', $1, $2, 'Private Plan A', 'piping', false, '{}'::jsonb)`,
        [USER_A_UUID, PROJECT_A_UUID]
      );

      // 2. User A tente d'insérer directement un diagramme avec is_shared = true depuis le client -> BLOQUÉ (42501)
      await expect(
        db.query(
          `INSERT INTO public.interactive_diagrams (id, owner_id, title, category, is_shared, data)
           VALUES ('DIAG_FORCED_SHARED', $1, 'Forced Shared', 'piping', true, '{}'::jsonb)`,
          [USER_A_UUID]
        )
      ).rejects.toThrow();

      // 2b. User A tente de passer is_shared à true par UPDATE direct depuis le client -> BLOQUÉ par le trigger SECURITY INVOKER (42501)
      await expect(
        db.query(
          `UPDATE public.interactive_diagrams SET is_shared = true WHERE id = 'DIAG_PRIVATE_A'`
        )
      ).rejects.toThrow(/sharing state must be updated via server-verified endpoint/i);

      // 3. User B (authentifié, mais non membre de PROJECT_A_UUID) ne voit AUCUN diagramme de User A
      await setSession("authenticated", USER_B_UUID);
      const userBViewPrivate = await db.query(`SELECT id FROM public.interactive_diagrams`);
      expect(userBViewPrivate.rows).toHaveLength(0);

      // 4. Même un Viewer membre de PROJECT_A_UUID ne voit PAS le diagramme tant que is_shared = false
      await setSession("authenticated", USER_VIEWER_UUID);
      const viewerBeforeShare = await db.query(
        `SELECT id FROM public.interactive_diagrams WHERE id = 'DIAG_PRIVATE_A'`
      );
      expect(viewerBeforeShare.rows).toHaveLength(0);

      // 5. Le serveur (service_role) active le partage sur DIAG_PRIVATE_A au sein de PROJECT_A_UUID
      await setSession("service_role", null);
      await db.query(
        `UPDATE public.interactive_diagrams SET is_shared = true WHERE id = 'DIAG_PRIVATE_A'`
      );

      // 6. Le membre autorisé de PROJECT_A_UUID (Viewer) voit désormais DIAG_PRIVATE_A
      await setSession("authenticated", USER_VIEWER_UUID);
      const viewerAfterShare = await db.query(
        `SELECT id FROM public.interactive_diagrams WHERE id = 'DIAG_PRIVATE_A'`
      );
      expect(viewerAfterShare.rows).toHaveLength(1);

      // 7. User B (tiers hors du projet PROJECT_A_UUID) ne voit TOUJOURS PAS DIAG_PRIVATE_A même avec is_shared = true !
      await setSession("authenticated", USER_B_UUID);
      const userBAfterShare = await db.query(
        `SELECT id FROM public.interactive_diagrams WHERE id = 'DIAG_PRIVATE_A'`
      );
      expect(userBAfterShare.rows).toHaveLength(0);
    });
  });
});
