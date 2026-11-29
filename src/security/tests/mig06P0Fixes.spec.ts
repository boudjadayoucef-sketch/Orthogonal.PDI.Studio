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
import {
  PDI_ALLOWED_STORAGE_EXTENSIONS,
  PDI_ALLOWED_STORAGE_MIME_TYPES,
  PDI_FORBIDDEN_EXECUTABLE_EXTENSIONS,
  PDI_MIME_TO_ALLOWED_EXTENSIONS,
  PDI_STORAGE_BUCKET,
  PROTECTED_PRIMARY_SUPER_ADMIN_UUID,
  assertNoForbiddenIntermediateOrFinalExtensions,
  validateUploadedFileContentAndMime,
} from "../../server/supabaseRepositories";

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
    const licenseKeysTable = new Map<string, any>();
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
      licenseKeysTable.clear();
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

      // Clés de licence (pour tests A-02 : pré-validation read-only à l'inscription + activation atomique post-confirmation)
      licenseKeysTable.set("PDI-VALID-PRO-2026", {
        id: "lic-valid-pro-01",
        code: "PDI-VALID-PRO-2026",
        type: "yearly",
        plan: "pro",
        status: "generated",
        assigned_to_email: null,
        activated_by_user_id: null,
        activated_by_email: null,
        expires_at: "2028-12-31T23:59:59.000Z",
      });
      licenseKeysTable.set("PDI-DEFERRED-REG-2026", {
        id: "lic-deferred-reg-01",
        code: "PDI-DEFERRED-REG-2026",
        type: "yearly",
        plan: "pro",
        status: "generated",
        assigned_to_email: null,
        activated_by_user_id: null,
        activated_by_email: null,
        expires_at: "2028-12-31T23:59:59.000Z",
      });
      licenseKeysTable.set("PDI-CONCURRENT-PRO-2026", {
        id: "lic-concurrent-pro-01",
        code: "PDI-CONCURRENT-PRO-2026",
        type: "yearly",
        plan: "pro",
        status: "generated",
        assigned_to_email: null,
        activated_by_user_id: null,
        activated_by_email: null,
        expires_at: "2028-12-31T23:59:59.000Z",
      });
      licenseKeysTable.set("PDI-ALREADY-USED-2026", {
        id: "lic-already-used-01",
        code: "PDI-ALREADY-USED-2026",
        type: "yearly",
        plan: "pro",
        status: "active",
        assigned_to_email: null,
        activated_by_user_id: USER_A_UUID,
        activated_by_email: USER_A_EMAIL,
        expires_at: "2028-12-31T23:59:59.000Z",
      });
      licenseKeysTable.set("PDI-EXPIRED-2026", {
        id: "lic-expired-01",
        code: "PDI-EXPIRED-2026",
        type: "yearly",
        plan: "pro",
        status: "generated",
        assigned_to_email: null,
        activated_by_user_id: null,
        activated_by_email: null,
        expires_at: "2020-01-01T00:00:00.000Z",
      });
      licenseKeysTable.set("PDI-BOUND-EMAIL-2026", {
        id: "lic-bound-email-01",
        code: "PDI-BOUND-EMAIL-2026",
        type: "yearly",
        plan: "pro",
        status: "generated",
        assigned_to_email: "vip-reserved@orthogonal.dz",
        activated_by_user_id: null,
        activated_by_email: null,
        expires_at: "2028-12-31T23:59:59.000Z",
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
          licenseKeys: licenseKeysTable.size,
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
          const userId = String(args.p_user_id ?? "").trim();
          const userEmail = String(args.p_user_email ?? "").trim().toLowerCase();

          // A-02 Defense-in-depth : la fonction SQL elle-même vérifie auth.users.email_confirmed_at IS NOT NULL
          const authUser = authUsers.get(userId);
          if (!authUser || !authUser.email_confirmed_at) {
            return {
              data: {
                ok: false,
                statusCode: 403,
                code: "auth/unverified-email",
                error: "L'adresse email du compte doit être confirmée avant d'activer une clé de licence.",
              },
              error: null,
            };
          }

          const licenseRow = licenseKeysTable.get(code);
          if (!licenseRow) {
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

          if (licenseRow.status !== "generated") {
            return {
              data: {
                ok: false,
                statusCode: 409,
                code: "license/already-used",
                error: `Cette clé de licence n'est plus disponible (statut: ${licenseRow.status}).`,
              },
              error: null,
            };
          }

          if (licenseRow.expires_at && new Date(licenseRow.expires_at).getTime() <= Date.now()) {
            return {
              data: {
                ok: false,
                statusCode: 410,
                code: "license/expired",
                error: "Cette clé de licence a expiré.",
              },
              error: null,
            };
          }

          if (
            licenseRow.assigned_to_email &&
            String(licenseRow.assigned_to_email).trim().toLowerCase() !== userEmail
          ) {
            return {
              data: {
                ok: false,
                statusCode: 403,
                code: "license/email-mismatch",
                error: "Cette clé de licence est réservée à une autre adresse email.",
              },
              error: null,
            };
          }

          // Consommation atomique en mémoire (équivalent du SELECT ... FOR UPDATE + UPDATE en PostgreSQL)
          const updatedLicense = {
            ...licenseRow,
            status: "active",
            activated_by_user_id: userId,
            activated_by_email: userEmail,
            activated_at: new Date().toISOString(),
          };
          licenseKeysTable.set(code, updatedLicense);

          const existing = profilesTable.get(userId) || {
            id: userId,
            email: userEmail,
            name: "Activated User",
            role: "client",
          };
          const updatedProfile = {
            ...existing,
            status: "active",
            account_type: licenseRow.plan || "pro",
            subscription_plan: licenseRow.billing_cycle || "yearly",
            license_key: code,
          };
          profilesTable.set(userId, updatedProfile);
          return {
            data: {
              ok: true,
              statusCode: 200,
              profile: updatedProfile,
              licenseKey: updatedLicense,
            },
            error: null,
          };
        }
        return { data: null, error: new Error(`Unknown RPC ${fnName}`) };
      },
      from: (table: string) => {
        if (table === "license_keys") {
          return {
            select: () => ({
              eq: (col: string, val: string) => ({
                maybeSingle: async () => {
                  if (col === "code") {
                    return { data: licenseKeysTable.get(val) ?? null, error: null };
                  }
                  return { data: null, error: null };
                },
              }),
            }),
          };
        }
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

    it("MIG-06-REMOTE-ALIGNMENT-02 (P1) : garantit que generateLink() ne positionne jamais confirmationEmailDispatched = true et teste les 13 types MIME canoniques + filtrage d'extension sur /api/files", async () => {
      resetInMemoryState();
      let generateLinkCalled = false;

      // Client Supabase Admin dépourvu de `auth.resend` mais disposant de `auth.admin.generateLink`
      const generateLinkOnlyAdmin = {
        ...mockSupabaseAdmin,
        auth: {
          admin: {
            ...mockSupabaseAdmin.auth.admin,
            generateLink: async () => {
              generateLinkCalled = true;
              return {
                data: { properties: { action_link: "https://example.supabase.co/verify" } },
                error: null,
              };
            },
          },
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
          supabaseAdminClient: generateLinkOnlyAdmin,
        },
      });

      const base = `http://127.0.0.1:${started.port}`;
      try {
        // 1. Inscription lorsque seul generateLink existe (sans auth.resend) :
        // confirmationEmailDispatched DOIT rester false (generateLink ne prouve aucun envoi d'email)
        const regNoResend = await fetch(`${base}/api/auth/supabase/register`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            email: "no-resend-provider@orthogonal.dz",
            password: "StrongPassword2026!",
            name: "No Resend User",
            countryCode: "DZ",
          }),
        });
        expect(regNoResend.status).toBe(201);
        const regNoResendBody = await regNoResend.json();
        expect(regNoResendBody.ok).toBe(true);
        expect(regNoResendBody.emailConfirmationRequired).toBe(true);
        expect(regNoResendBody.confirmationEmailDispatched).toBe(false);
        expect(generateLinkCalled).toBe(false);

        // 2. Vérifie que la liste canonique TypeScript comporte exactement les 13 types MIME autorisés
        const expectedCanonicalMimes = [
          "application/json",
          "application/pdf",
          "application/zip",
          "application/dxf",
          "application/octet-stream",
          "application/vnd.google-earth.kml+xml",
          "application/vnd.google-earth.kmz",
          "text/plain",
          "text/csv",
          "image/png",
          "image/jpeg",
          "image/svg+xml",
          "image/webp",
        ];
        expect([...PDI_ALLOWED_STORAGE_MIME_TYPES].sort()).toEqual(
          [...expectedCanonicalMimes].sort()
        );
        expect(PDI_ALLOWED_STORAGE_EXTENSIONS.has(".dxf")).toBe(true);
        expect(PDI_FORBIDDEN_EXECUTABLE_EXTENSIONS.has(".exe")).toBe(true);

        // 3. Test d'acceptation HTTP 201 pour chacun des 13 types MIME canoniques avec extension métier valide et signature binaire/texte conforme
        const validPngHeader = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
        const validJpegHeader = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);
        const validZipHeader = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00, 0x08, 0x00, 0x00, 0x00]);
        const validWebpHeader = Buffer.from("RIFF\x24\x00\x00\x00WEBPVP8 ", "binary");

        const validMimeCases: Array<{ mimeType: string; fileName: string; content: Buffer }> = [
          {
            mimeType: "application/json",
            fileName: "line-spec.json",
            content: Buffer.from('{"line":"10-P-100","pressureBar":42}', "utf8"),
          },
          {
            mimeType: "application/pdf",
            fileName: "isometric-sheet.pdf",
            content: Buffer.from("%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF", "utf8"),
          },
          {
            mimeType: "application/zip",
            fileName: "spool-package.zip",
            content: validZipHeader,
          },
          {
            mimeType: "application/dxf",
            fileName: "piping-layout.dxf",
            content: Buffer.from("0\nSECTION\n2\nHEADER\n9\n$ACADVER\n1\nAC1027\n0\nENDSEC\n0\nEOF\n", "utf8"),
          },
          {
            mimeType: "application/octet-stream",
            fileName: "legacy-cad.dwg",
            content: Buffer.from("AC1027\x00\x00\x00\x00\x00\x00OrthogonalDWG", "binary"),
          },
          {
            mimeType: "application/vnd.google-earth.kml+xml",
            fileName: "pipeline-route.kml",
            content: Buffer.from('<?xml version="1.0" encoding="UTF-8"?><kml xmlns="http://www.opengis.net/kml/2.2"><Document><name>Route</name></Document></kml>', "utf8"),
          },
          {
            mimeType: "application/vnd.google-earth.kmz",
            fileName: "pipeline-archive.kmz",
            content: validZipHeader,
          },
          {
            mimeType: "text/plain",
            fileName: "bom-notes.txt",
            content: Buffer.from("BILL OF MATERIALS - LINE 10-P-100\nITEM 1: ASTM A106 GR.B", "utf8"),
          },
          {
            mimeType: "text/csv",
            fileName: "valve-takeoff.csv",
            content: Buffer.from("tag,size_inch,rating,material\nXV-101,6,300,A216-WCB\n", "utf8"),
          },
          {
            mimeType: "image/png",
            fileName: "iso-preview.png",
            content: validPngHeader,
          },
          {
            mimeType: "image/jpeg",
            fileName: "site-photo.jpg",
            content: validJpegHeader,
          },
          {
            mimeType: "image/svg+xml",
            fileName: "pid-diagram.svg",
            content: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><line x1="0" y1="50" x2="100" y2="50" stroke="black"/></svg>', "utf8"),
          },
          {
            mimeType: "image/webp",
            fileName: "inspection-render.webp",
            content: validWebpHeader,
          },
        ];

        for (const testCase of validMimeCases) {
          const res = await fetch(`${base}/api/files`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${userAJwt}`,
            },
            body: JSON.stringify({
              projectId: PROJECT_A_UUID,
              fileName: testCase.fileName,
              mimeType: testCase.mimeType,
              contentBase64: testCase.content.toString("base64"),
            }),
          });
          expect(res.status, `Expected 201 for ${testCase.mimeType} (${testCase.fileName})`).toBe(
            201
          );
        }

        // 4. Test de rejet HTTP 400 pour chaque type MIME non autorisé
        const rejectedMimeTypes = [
          "text/html",
          "application/javascript",
          "application/x-msdownload",
          "application/x-sh",
          "video/mp4",
        ];
        for (const badMime of rejectedMimeTypes) {
          const res = await fetch(`${base}/api/files`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${userAJwt}`,
            },
            body: JSON.stringify({
              projectId: PROJECT_A_UUID,
              fileName: "attempt.json",
              mimeType: badMime,
              contentBase64: Buffer.from('{"ok":true}').toString("base64"),
            }),
          });
          expect(res.status, `Expected 400 for forbidden MIME ${badMime}`).toBe(400);
          const body = await res.json();
          expect(body.code).toBe("storage/validation-error");
        }

        // 5. Test de rejet HTTP 400 pour application/octet-stream (ou autre MIME) avec extension dangereuse (.exe, .html, .js, .sh, .php, .bat)
        const rejectedExtensions = [
          "payload.exe",
          "xss.html",
          "script.js",
          "exploit.sh",
          "webshell.php",
          "runner.bat",
          "noextension",
        ];
        for (const badFileName of rejectedExtensions) {
          const res = await fetch(`${base}/api/files`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${userAJwt}`,
            },
            body: JSON.stringify({
              projectId: PROJECT_A_UUID,
              fileName: badFileName,
              mimeType: "application/octet-stream",
              contentBase64: Buffer.from("binary").toString("base64"),
            }),
          });
          expect(res.status, `Expected 400 for dangerous file name ${badFileName}`).toBe(400);
          const body = await res.json();
          expect(body.code).toBe("storage/validation-error");
        }
      } finally {
        await started.close();
      }
    });

    it("MIG-06-REMOTE-ALIGNMENT-04 (A-02) : garantit qu'une clé de licence n'est JAMAIS consommée avant confirmation email (inscription avec clé, rejet clé déjà utilisée/expirée/réservée sans orphelin, concurrence atomique)", async () => {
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
        // 1. Inscription avec clé valide (PDI-DEFERRED-REG-2026) et email non confirmé :
        //    - L'inscription réussit (201 Created)
        //    - Le profil reste en status = 'pending_activation'
        //    - La clé de licence N'EST PAS consommée (status reste 'generated', user_id reste null)
        //    - licenseActivationDeferred = true
        const deferredRegRes = await fetch(`${base}/api/auth/supabase/register`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            email: "deferred-key-user@orthogonal.dz",
            password: "StrongPassword2026!",
            name: "Deferred Key Engineer",
            countryCode: "DZ",
            requestedPlan: "pro",
            activationKey: "PDI-DEFERRED-REG-2026",
          }),
        });
        expect(deferredRegRes.status).toBe(201);
        const deferredRegBody = await deferredRegRes.json();
        expect(deferredRegBody.ok).toBe(true);
        expect(deferredRegBody.profile.status).toBe("pending_activation");
        expect(deferredRegBody.emailConfirmationRequired).toBe(true);
        expect(deferredRegBody.licenseActivationDeferred).toBe(true);

        const keyAfterReg = licenseKeysTable.get("PDI-DEFERRED-REG-2026");
        expect(keyAfterReg.status).toBe("generated");
        expect(keyAfterReg.activated_by_user_id).toBeNull();

        // 2. Inscription avec clé déjà utilisée (409), expirée (410) ou réservée à un autre email (403) :
        //    - Rejet immédiat AVANT création d'utilisateur Auth (0 utilisateur orphelin, 0 appel deleteUser requis)
        const authSizeBeforeRejects = authUsers.size;
        const deleteCountBeforeRejects = deletedAuthUserIds.length;

        const usedKeyReg = await fetch(`${base}/api/auth/supabase/register`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            email: "try-used@orthogonal.dz",
            password: "StrongPassword2026!",
            name: "Try Used",
            activationKey: "PDI-ALREADY-USED-2026",
          }),
        });
        expect(usedKeyReg.status).toBe(409);
        expect((await usedKeyReg.json()).code).toBe("license/already-used");

        const expiredKeyReg = await fetch(`${base}/api/auth/supabase/register`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            email: "try-expired@orthogonal.dz",
            password: "StrongPassword2026!",
            name: "Try Expired",
            activationKey: "PDI-EXPIRED-2026",
          }),
        });
        expect(expiredKeyReg.status).toBe(410);
        expect((await expiredKeyReg.json()).code).toBe("license/expired");

        const boundEmailReg = await fetch(`${base}/api/auth/supabase/register`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            email: "wrong-email@orthogonal.dz",
            password: "StrongPassword2026!",
            name: "Wrong Email",
            activationKey: "PDI-BOUND-EMAIL-2026",
          }),
        });
        expect(boundEmailReg.status).toBe(403);
        expect((await boundEmailReg.json()).code).toBe("license/email-mismatch");

        expect(authUsers.size).toBe(authSizeBeforeRejects);
        expect(deletedAuthUserIds.length).toBe(deleteCountBeforeRejects);

        // 3. Tentative d'activation de PDI-DEFERRED-REG-2026 par l'utilisateur nouvellement inscrit AVANT confirmation email -> 403 auth/unverified-email et 0 consommation
        const createdUserId = deferredRegBody.profile.id;
        const unconfirmedNewUserJwt = makeJwt(createdUserId, "deferred-key-user@orthogonal.dz");
        const actBeforeConfirmRes = await fetch(`${base}/api/licenses/activate`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${unconfirmedNewUserJwt}`,
          },
          body: JSON.stringify({ licenseCode: "PDI-DEFERRED-REG-2026" }),
        });
        expect(actBeforeConfirmRes.status).toBe(403);
        expect((await actBeforeConfirmRes.json()).code).toBe("auth/unverified-email");
        expect(licenseKeysTable.get("PDI-DEFERRED-REG-2026").status).toBe("generated");

        // 4. Confirmation de l'email de l'utilisateur -> l'activation de PDI-DEFERRED-REG-2026 réussit (200 OK) et consomme la clé
        authUsers.set(createdUserId, {
          ...authUsers.get(createdUserId),
          email_confirmed_at: new Date().toISOString(),
        });
        const actAfterConfirmRes = await fetch(`${base}/api/licenses/activate`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${unconfirmedNewUserJwt}`,
          },
          body: JSON.stringify({ licenseCode: "PDI-DEFERRED-REG-2026" }),
        });
        expect(actAfterConfirmRes.status).toBe(200);
        const actAfterConfirmBody = await actAfterConfirmRes.json();
        expect(actAfterConfirmBody.ok).toBe(true);
        expect(actAfterConfirmBody.profile.status).toBe("active");
        expect(licenseKeysTable.get("PDI-DEFERRED-REG-2026").status).toBe("active");
        expect(licenseKeysTable.get("PDI-DEFERRED-REG-2026").activated_by_user_id).toBe(createdUserId);

        // 4b. Tentative d'usurpation d'email ou d'userId dans le corps de POST /api/licenses/activate (ex: tenter d'activer PDI-BOUND-EMAIL-2026 réservée à vip-reserved@orthogonal.dz) -> 403 auth/email-identity-mismatch et 0 consommation
        const spoofedEmailRes = await fetch(`${base}/api/licenses/activate`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${pendingConfirmedJwt}`,
          },
          body: JSON.stringify({
            licenseCode: "PDI-BOUND-EMAIL-2026",
            email: "vip-reserved@orthogonal.dz",
          }),
        });
        expect(spoofedEmailRes.status).toBe(403);
        expect((await spoofedEmailRes.json()).code).toBe("auth/email-identity-mismatch");
        expect(licenseKeysTable.get("PDI-BOUND-EMAIL-2026").status).toBe("generated");

        const spoofedUserIdRes = await fetch(`${base}/api/licenses/activate`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${pendingConfirmedJwt}`,
          },
          body: JSON.stringify({
            licenseCode: "PDI-VALID-PRO-2026",
            userId: USER_A_UUID,
          }),
        });
        expect(spoofedUserIdRes.status).toBe(403);
        expect((await spoofedUserIdRes.json()).code).toBe("auth/email-identity-mismatch");
        expect(licenseKeysTable.get("PDI-VALID-PRO-2026").status).toBe("generated");

        // 5. Deux tentatives concurrentes d'activation sur la MÊME clé (PDI-CONCURRENT-PRO-2026) par deux utilisateurs confirmés :
        //    Exactement 1 succès (200 OK) et 1 rejet (409 license/already-used)
        const [concRes1, concRes2] = await Promise.all([
          fetch(`${base}/api/licenses/activate`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${pendingConfirmedJwt}`,
            },
            body: JSON.stringify({ licenseCode: "PDI-CONCURRENT-PRO-2026" }),
          }),
          fetch(`${base}/api/licenses/activate`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${userAJwt}`,
            },
            body: JSON.stringify({ licenseCode: "PDI-CONCURRENT-PRO-2026" }),
          }),
        ]);
        const statuses = [concRes1.status, concRes2.status].sort((a, b) => a - b);
        expect(statuses).toEqual([200, 409]);
      } finally {
        await started.close();
      }
    });

    it("MIG-06-REMOTE-ALIGNMENT-04 & 05 (A-03) : applique la validation stricte croisée MIME <-> extension finale, bloque les doubles extensions dangereuses, les caractères spéciaux/encodés, les vecteurs XXE DTD/XInclude/foreignObject et les signatures binaires incompatibles", async () => {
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
        const validPdfBuf = Buffer.from("%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF", "utf8");
        const validDxfBuf = Buffer.from("0\nSECTION\n2\nHEADER\n0\nENDSEC\n0\nEOF\n", "utf8");
        const longCommentDxfBuf = Buffer.from(
          `999\n${"A".repeat(12000)}\n0\nSECTION\n2\nHEADER\n0\nENDSEC\n0\nEOF\n`,
          "utf8"
        );
        const validKmlBuf = Buffer.from('<?xml version="1.0"?><kml xmlns="http://www.opengis.net/kml/2.2"><Document/></kml>', "utf8");
        const validKmzBuf = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00, 0x08, 0x00]);
        const validPngBuf = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);

        // 1. Cas obligatoires ACCEPTÉS (HTTP 201) : document.pdf, plan.dxf, long-comment.dxf (>8 Ko de commentaires 999), terrain.kml, terrain.kmz, image.png
        const mandatoryValidUploads = [
          { fileName: "document.pdf", mimeType: "application/pdf", buf: validPdfBuf },
          { fileName: "plan.dxf", mimeType: "application/dxf", buf: validDxfBuf },
          { fileName: "long-comment.dxf", mimeType: "application/dxf", buf: longCommentDxfBuf },
          { fileName: "terrain.kml", mimeType: "application/vnd.google-earth.kml+xml", buf: validKmlBuf },
          { fileName: "terrain.kmz", mimeType: "application/vnd.google-earth.kmz", buf: validKmzBuf },
          { fileName: "image.png", mimeType: "image/png", buf: validPngBuf },
        ];

        for (const item of mandatoryValidUploads) {
          const res = await fetch(`${base}/api/files`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${userAJwt}`,
            },
            body: JSON.stringify({
              projectId: PROJECT_A_UUID,
              fileName: item.fileName,
              mimeType: item.mimeType,
              contentBase64: item.buf.toString("base64"),
            }),
          });
          expect(res.status, `Expected 201 for valid mandatory upload ${item.fileName}`).toBe(201);
        }

        // 2. Cas obligatoires REJETÉS — Doubles extensions dangereuses : doc.exe.json, script.js.pdf, document.pdf.exe
        const doubleExtensionAttacks = [
          { fileName: "doc.exe.json", mimeType: "application/json", buf: Buffer.from('{"a":1}') },
          { fileName: "script.js.pdf", mimeType: "application/pdf", buf: validPdfBuf },
          { fileName: "document.pdf.exe", mimeType: "application/octet-stream", buf: validPdfBuf },
          { fileName: "payload.php.dxf", mimeType: "application/dxf", buf: validDxfBuf },
          { fileName: "macro.vbs.csv", mimeType: "text/csv", buf: Buffer.from("a,b\n1,2") },
        ];

        for (const attack of doubleExtensionAttacks) {
          expect(() => assertNoForbiddenIntermediateOrFinalExtensions(attack.fileName)).toThrow();
          const res = await fetch(`${base}/api/files`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${userAJwt}`,
            },
            body: JSON.stringify({
              projectId: PROJECT_A_UUID,
              fileName: attack.fileName,
              mimeType: attack.mimeType,
              contentBase64: attack.buf.toString("base64"),
            }),
          });
          expect(res.status, `Expected 400 for double extension ${attack.fileName}`).toBe(400);
          expect((await res.json()).code).toBe("storage/validation-error");
        }

        // 3. Cas obligatoires REJETÉS — Extension autorisée + MIME incompatible & MIME autorisé + extension incompatible
        const mismatchedMimeExtensionCases = [
          // Extension autorisée (.png) mais MIME déclaré application/pdf
          { fileName: "image.png", mimeType: "application/pdf", buf: validPngBuf },
          // MIME autorisé (image/png) mais extension .pdf
          { fileName: "document.pdf", mimeType: "image/png", buf: validPdfBuf },
          // application/octet-stream interdit pour .json, .pdf, .png, .svg, .csv, .txt
          { fileName: "config.json", mimeType: "application/octet-stream", buf: Buffer.from('{"a":1}') },
          { fileName: "sheet.pdf", mimeType: "application/octet-stream", buf: validPdfBuf },
          { fileName: "diagram.svg", mimeType: "application/octet-stream", buf: Buffer.from("<svg/>") },
          // Anciennes extensions génériques .dat / .bin désormais retirées
          { fileName: "raw.dat", mimeType: "application/octet-stream", buf: Buffer.from("DATA") },
          { fileName: "firmware.bin", mimeType: "application/octet-stream", buf: Buffer.from("DATA") },
        ];

        for (const mismatch of mismatchedMimeExtensionCases) {
          const res = await fetch(`${base}/api/files`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${userAJwt}`,
            },
            body: JSON.stringify({
              projectId: PROJECT_A_UUID,
              fileName: mismatch.fileName,
              mimeType: mismatch.mimeType,
              contentBase64: mismatch.buf.toString("base64"),
            }),
          });
          expect(
            res.status,
            `Expected 400 for MIME/extension mismatch ${mismatch.fileName} (${mismatch.mimeType})`
          ).toBe(400);
          expect((await res.json()).code).toBe("storage/validation-error");
        }

        // 4. Cas obligatoires REJETÉS — Caractères spéciaux / encodés / RLO / traversal dans le nom de fichier
        const specialCharFileNames = [
          "plan%00.pdf",
          "..%2fsecret.pdf",
          "folder%5cplan.pdf",
          "%2e%2e/plan.pdf",
          "invoice\u202eepdf.exe.pdf",
          "double..dot.pdf",
          ".hidden.pdf",
          "trailingdot.pdf.",
        ];

        for (const badName of specialCharFileNames) {
          const res = await fetch(`${base}/api/files`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${userAJwt}`,
            },
            body: JSON.stringify({
              projectId: PROJECT_A_UUID,
              fileName: badName,
              mimeType: "application/pdf",
              contentBase64: validPdfBuf.toString("base64"),
            }),
          });
          expect(res.status, `Expected 400 for special/encoded fileName ${badName}`).toBe(400);
          expect((await res.json()).code).toBe("storage/validation-error");
        }

        // 5. Cas obligatoires REJETÉS — Contenu réel (magic bytes / XXE / XInclude / foreignObject) incompatible avec le MIME déclaré
        const spoofedContentCases = [
          // Exécutable Windows PE (MZ) renommé en plan.dxf avec application/octet-stream
          {
            fileName: "plan.dxf",
            mimeType: "application/octet-stream",
            buf: Buffer.from("MZ\x90\x00\x03\x00\x00\x00\x04\x00\x00\x00\xff\xff", "binary"),
          },
          // Binaire ELF Linux renommé en model.stp avec application/octet-stream
          {
            fileName: "model.stp",
            mimeType: "application/octet-stream",
            buf: Buffer.from("\x7fELF\x02\x01\x01\x00\x00\x00\x00\x00", "binary"),
          },
          // Charge HTML/XSS renommée en notes.txt avec text/plain
          {
            fileName: "notes.txt",
            mimeType: "text/plain",
            buf: Buffer.from("<!DOCTYPE html><html><script>alert(1)</script></html>", "utf8"),
          },
          // SVG contenant une balise <script>
          {
            fileName: "xss-pid.svg",
            mimeType: "image/svg+xml",
            buf: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>', "utf8"),
          },
          // SVG avec DOCTYPE SYSTEM externe (XXE) sans <!ENTITY
          {
            fileName: "xxe-doctype-pid.svg",
            mimeType: "image/svg+xml",
            buf: Buffer.from('<!DOCTYPE svg SYSTEM "http://169.254.169.254/latest/meta-data/"><svg xmlns="http://www.w3.org/2000/svg"/>', "utf8"),
          },
          // SVG avec XInclude
          {
            fileName: "xinclude-pid.svg",
            mimeType: "image/svg+xml",
            buf: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" xmlns:xi="http://www.w3.org/2001/XInclude"><xi:include href="file:///etc/passwd"/></svg>', "utf8"),
          },
          // SVG avec foreignObject
          {
            fileName: "foreign-pid.svg",
            mimeType: "image/svg+xml",
            buf: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><foreignObject><iframe src="https://evil.test"/></foreignObject></svg>', "utf8"),
          },
          // KML avec DOCTYPE SYSTEM externe (XXE)
          {
            fileName: "xxe-route.kml",
            mimeType: "application/vnd.google-earth.kml+xml",
            buf: Buffer.from('<?xml version="1.0"?><!DOCTYPE kml SYSTEM "http://evil.test/xxe.dtd"><kml xmlns="http://www.opengis.net/kml/2.2"><Document/></kml>', "utf8"),
          },
          // Faux PDF sans en-tête %PDF-
          {
            fileName: "document.pdf",
            mimeType: "application/pdf",
            buf: Buffer.from("NOT_A_REAL_PDF_CONTENT_12345", "utf8"),
          },
          // Faux PNG avec contenu texte
          {
            fileName: "image.png",
            mimeType: "image/png",
            buf: Buffer.from("plain text pretending to be png", "utf8"),
          },
        ];

        for (const spoofed of spoofedContentCases) {
          expect(() =>
            validateUploadedFileContentAndMime(
              spoofed.buf,
              spoofed.mimeType,
              path.extname(spoofed.fileName)
            )
          ).toThrow();

          const res = await fetch(`${base}/api/files`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${userAJwt}`,
            },
            body: JSON.stringify({
              projectId: PROJECT_A_UUID,
              fileName: spoofed.fileName,
              mimeType: spoofed.mimeType,
              contentBase64: spoofed.buf.toString("base64"),
            }),
          });
          expect(
            res.status,
            `Expected 400 for spoofed content in ${spoofed.fileName} (${spoofed.mimeType})`
          ).toBe(400);
          expect((await res.json()).code).toBe("storage/validation-error");
        }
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

        CREATE SCHEMA IF NOT EXISTS storage;
        CREATE TABLE IF NOT EXISTS storage.buckets (
          id text PRIMARY KEY,
          name text NOT NULL,
          public boolean NOT NULL DEFAULT false,
          file_size_limit bigint,
          allowed_mime_types text[]
        );
        CREATE TABLE IF NOT EXISTS storage.objects (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          bucket_id text NOT NULL REFERENCES storage.buckets(id),
          name text NOT NULL,
          owner uuid,
          created_at timestamptz DEFAULT now()
        );
        ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
        CREATE OR REPLACE FUNCTION storage.foldername(name text) RETURNS text[] LANGUAGE sql IMMUTABLE AS $fn$
          SELECT string_to_array(name, '/');
        $fn$;
        GRANT USAGE ON SCHEMA storage TO authenticated, service_role;
        GRANT SELECT, INSERT, UPDATE, DELETE ON storage.objects TO authenticated, service_role;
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

    it("MIG-06-P0-FIX-02 (P0) : accepte l'insertion PostgreSQL réelle de file_kind = 'storage_file' ainsi que les 4 valeurs historiques, rejette toute valeur non autorisée et supporte une réexécution idempotente sans DROP superflu de la contrainte", async () => {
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

      // 4. Vérifie que la réexécution de 20261129000100 NE SUPPRIME PAS inutilement project_files_file_kind_check (le con.oid reste strictement identique)
      const oidBefore = await db.query<{ oid: number }>(`
        SELECT con.oid::int AS oid
        FROM pg_catalog.pg_constraint con
        JOIN pg_catalog.pg_class rel ON rel.oid = con.conrelid
        JOIN pg_catalog.pg_namespace nsp ON nsp.oid = rel.relnamespace
        WHERE nsp.nspname = 'public'
          AND rel.relname = 'project_files'
          AND con.conname = 'project_files_file_kind_check'
      `);
      expect(oidBefore.rows).toHaveLength(1);

      const mig06003 = fs.readFileSync(
        path.join(
          ROOT_DIR,
          "supabase/migrations/20261129000100_mig06_remote_alignment_and_advisor_hardening.sql"
        ),
        "utf8"
      );
      await db.exec(mig06003);

      const oidAfter = await db.query<{ oid: number }>(`
        SELECT con.oid::int AS oid
        FROM pg_catalog.pg_constraint con
        JOIN pg_catalog.pg_class rel ON rel.oid = con.conrelid
        JOIN pg_catalog.pg_namespace nsp ON nsp.oid = rel.relnamespace
        WHERE nsp.nspname = 'public'
          AND rel.relname = 'project_files'
          AND con.conname = 'project_files_file_kind_check'
      `);
      expect(oidAfter.rows).toHaveLength(1);
      expect(oidAfter.rows[0].oid).toBe(oidBefore.rows[0].oid);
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

    it("MIG-06-REMOTE-ALIGNMENT-05 (Section 1 & 2) : aligne les 13 types MIME dans storage.buckets, ne modifie JAMAIS automatiquement rls_auto_enable(), et bloque tout upload direct malveillant sur storage.objects via RLS", async () => {
      await setSession("service_role", null);

      // 1. Vérifie l'égalité ensembliste stricte entre storage.buckets.allowed_mime_types et PDI_ALLOWED_STORAGE_MIME_TYPES
      const bucketRes = await db.query<{
        id: string;
        public: boolean;
        file_size_limit: string;
        allowed_mime_types: string[];
      }>(
        `SELECT id, public, file_size_limit::text, allowed_mime_types
         FROM storage.buckets
         WHERE id = $1`,
        [PDI_STORAGE_BUCKET]
      );
      expect(bucketRes.rows).toHaveLength(1);
      expect(bucketRes.rows[0].public).toBe(false);
      expect(Number(bucketRes.rows[0].file_size_limit)).toBe(52_428_800);
      expect([...bucketRes.rows[0].allowed_mime_types].sort()).toEqual(
        [...PDI_ALLOWED_STORAGE_MIME_TYPES].sort()
      );
      expect(bucketRes.rows[0].allowed_mime_types).toHaveLength(13);

      // 2. Vérifie que 20261129000100 ne contient AUCUNE boucle de modification automatique de rls_auto_enable
      const alignmentMigrationSql = fs.readFileSync(
        path.join(
          ROOT_DIR,
          "supabase/migrations/20261129000100_mig06_remote_alignment_and_advisor_hardening.sql"
        ),
        "utf8"
      );
      expect(alignmentMigrationSql).not.toMatch(/ALTER\s+FUNCTION[^;]*rls_auto_enable/i);
      expect(alignmentMigrationSql).not.toMatch(/REVOKE\s+EXECUTE\s+ON\s+FUNCTION[^;]*rls_auto_enable/i);

      // 3. Test des politiques RLS durcies sur storage.objects contre un appel direct au REST API Storage par un client authentifié :
      //    a) User A (propriétaire de PROJECT_A_UUID) insère un chemin 3-segments valide avec extension .dxf -> AUTORISÉ
      await setSession("authenticated", USER_A_UUID);
      const validDirectStorageInsert = await db.query<{ name: string }>(
        `INSERT INTO storage.objects (bucket_id, name, owner)
         VALUES ('pdi-project-files', $1, $2)
         RETURNING name`,
        [`${USER_A_UUID}/${PROJECT_A_UUID}/a1b2c3_piping-plan.dxf`, USER_A_UUID]
      );
      expect(validDirectStorageInsert.rows).toHaveLength(1);

      //    b) User A tente d'insérer un exécutable (.exe) ou une double extension (.exe.json, .js.pdf) directement dans storage.objects -> BLOQUÉ par RLS
      for (const badDirectName of [
        `${USER_A_UUID}/${PROJECT_A_UUID}/payload.exe`,
        `${USER_A_UUID}/${PROJECT_A_UUID}/doc.exe.json`,
        `${USER_A_UUID}/${PROJECT_A_UUID}/script.js.pdf`,
        `${USER_A_UUID}/${PROJECT_A_UUID}/webshell.php.dxf`,
        `${USER_A_UUID}/${PROJECT_A_UUID}/nested/sub/plan.dxf`,
      ]) {
        await expect(
          db.query(
            `INSERT INTO storage.objects (bucket_id, name, owner)
             VALUES ('pdi-project-files', $1, $2)`,
            [badDirectName, USER_A_UUID]
          )
        ).rejects.toThrow(/row-level security policy/i);
      }

      //    c) User B (ou Viewer sans droit d'édition sur PROJECT_A_UUID) tente d'insérer dans PROJECT_A_UUID -> BLOQUÉ par RLS (can_edit_project = false)
      await setSession("authenticated", USER_B_UUID);
      await expect(
        db.query(
          `INSERT INTO storage.objects (bucket_id, name, owner)
           VALUES ('pdi-project-files', $1, $2)`,
          [`${USER_B_UUID}/${PROJECT_A_UUID}/hijack-plan.dxf`, USER_B_UUID]
        )
      ).rejects.toThrow(/row-level security policy/i);

      await setSession("authenticated", USER_VIEWER_UUID);
      await expect(
        db.query(
          `INSERT INTO storage.objects (bucket_id, name, owner)
           VALUES ('pdi-project-files', $1, $2)`,
          [`${USER_VIEWER_UUID}/${PROJECT_A_UUID}/viewer-write.dxf`, USER_VIEWER_UUID]
        )
      ).rejects.toThrow(/row-level security policy/i);
    });

    it("MIG-06-REMOTE-ALIGNMENT-04 & 05 (A-02 SQL) : vérifie dans PostgreSQL (PGlite) que public.activate_license_key_atomic refuse tout email non confirmé ET toute usurpation d'email par rapport à auth.users.email", async () => {
      await setSession("service_role", null);

      await db.exec(`
        INSERT INTO auth.users (id, email, email_confirmed_at) VALUES
          ('${PENDING_UNCONFIRMED_UUID}', '${PENDING_UNCONFIRMED_EMAIL}', NULL),
          ('${PENDING_CONFIRMED_UUID}', '${PENDING_CONFIRMED_EMAIL}', now())
        ON CONFLICT (id) DO UPDATE SET email_confirmed_at = EXCLUDED.email_confirmed_at;

        INSERT INTO public.profiles (id, email, name, role, status) VALUES
          ('${PENDING_UNCONFIRMED_UUID}', '${PENDING_UNCONFIRMED_EMAIL}', 'Pending Unconfirmed SQL', 'client', 'pending_activation'),
          ('${PENDING_CONFIRMED_UUID}', '${PENDING_CONFIRMED_EMAIL}', 'Pending Confirmed SQL', 'client', 'pending_activation')
        ON CONFLICT (id) DO UPDATE SET status = EXCLUDED.status;

        INSERT INTO public.license_keys (code, type, plan, status, assigned_to_email, expires_at) VALUES
          ('PDI-SQL-GUARD-2026', 'yearly', 'pro', 'generated', NULL, now() + interval '1 year'),
          ('PDI-SQL-VIP-BOUND-2026', 'yearly', 'pro', 'generated', 'vip-only@orthogonal.dz', now() + interval '1 year')
        ON CONFLICT (code) DO UPDATE SET status = 'generated', activated_by_user_id = NULL, activated_by_email = NULL;
      `);

      // 1. Appel direct du RPC PostgreSQL pour un utilisateur dont email_confirmed_at IS NULL -> 403 auth/unverified-email et 0 consommation
      const unconfirmedRpc = await db.query<{ result: any }>(
        `SELECT public.activate_license_key_atomic($1::uuid, $2::text, $3::text) AS result`,
        [PENDING_UNCONFIRMED_UUID, PENDING_UNCONFIRMED_EMAIL, "PDI-SQL-GUARD-2026"]
      );
      expect(unconfirmedRpc.rows[0].result.ok).toBe(false);
      expect(unconfirmedRpc.rows[0].result.statusCode).toBe(403);
      expect(unconfirmedRpc.rows[0].result.code).toBe("auth/unverified-email");

      // 1b. Appel direct du RPC PostgreSQL avec un p_user_email falsifié ('vip-only@orthogonal.dz') différent de auth.users.email -> 403 auth/email-identity-mismatch et 0 consommation
      const spoofedEmailRpc = await db.query<{ result: any }>(
        `SELECT public.activate_license_key_atomic($1::uuid, $2::text, $3::text) AS result`,
        [PENDING_CONFIRMED_UUID, "vip-only@orthogonal.dz", "PDI-SQL-VIP-BOUND-2026"]
      );
      expect(spoofedEmailRpc.rows[0].result.ok).toBe(false);
      expect(spoofedEmailRpc.rows[0].result.statusCode).toBe(403);
      expect(spoofedEmailRpc.rows[0].result.code).toBe("auth/email-identity-mismatch");

      const vipKeyCheck = await db.query<{ status: string }>(
        `SELECT status FROM public.license_keys WHERE code = 'PDI-SQL-VIP-BOUND-2026'`
      );
      expect(vipKeyCheck.rows[0].status).toBe("generated");

      // 2. Appel direct du RPC PostgreSQL pour un utilisateur dont email_confirmed_at IS NOT NULL et email conforme -> 200 OK et consommation atomique
      const confirmedRpc = await db.query<{ result: any }>(
        `SELECT public.activate_license_key_atomic($1::uuid, $2::text, $3::text) AS result`,
        [PENDING_CONFIRMED_UUID, PENDING_CONFIRMED_EMAIL, "PDI-SQL-GUARD-2026"]
      );
      expect(confirmedRpc.rows[0].result.ok).toBe(true);
      expect(confirmedRpc.rows[0].result.statusCode).toBe(200);
      expect(confirmedRpc.rows[0].result.profile.status).toBe("active");

      const keyCheck2 = await db.query<{ status: string; activated_by_user_id: string | null; activated_by_email: string | null }>(
        `SELECT status, activated_by_user_id, activated_by_email FROM public.license_keys WHERE code = 'PDI-SQL-GUARD-2026'`
      );
      expect(keyCheck2.rows[0].status).toBe("active");
      expect(keyCheck2.rows[0].activated_by_user_id).toBe(PENDING_CONFIRMED_UUID);
      expect(keyCheck2.rows[0].activated_by_email).toBe(PENDING_CONFIRMED_EMAIL);

      // 3. Deuxième tentative sur la même clé -> 409 LICENSE_ALREADY_USED_OR_REVOKED
      const replayRpc = await db.query<{ result: any }>(
        `SELECT public.activate_license_key_atomic($1::uuid, $2::text, $3::text) AS result`,
        [USER_A_UUID, USER_A_EMAIL, "PDI-SQL-GUARD-2026"]
      );
      expect(replayRpc.rows[0].result.ok).toBe(false);
      expect(replayRpc.rows[0].result.statusCode).toBe(409);
      expect(replayRpc.rows[0].result.code).toBe("LICENSE_ALREADY_USED_OR_REVOKED");
    });

    it("MIG-06-REMOTE-ALIGNMENT-06 (Sections 2 à 9 — Verrouillage des diagnostics 17 tables, signatures regprocedure, politiques Storage normalisées, contrainte file_kind exacte, alignement 21 extensions / 45 interdites / 13 MIME et tests négatifs anti-faux-PASS)", async () => {
      await setSession("service_role", null);

      // 1. Alignement canonique exact : 21 extensions métier autorisées, 45 extensions exécutables/scripts interdites, 13 MIME types
      const expected21AllowedExtensions = [
        ".csv",
        ".dwg",
        ".dxf",
        ".ifc",
        ".iges",
        ".igs",
        ".iso",
        ".jpeg",
        ".jpg",
        ".json",
        ".kml",
        ".kmz",
        ".pcf",
        ".pdf",
        ".png",
        ".step",
        ".stp",
        ".svg",
        ".txt",
        ".webp",
        ".zip",
      ];
      expect(PDI_ALLOWED_STORAGE_EXTENSIONS.size).toBe(21);
      expect([...PDI_ALLOWED_STORAGE_EXTENSIONS].sort()).toEqual(expected21AllowedExtensions);
      expect(PDI_FORBIDDEN_EXECUTABLE_EXTENSIONS.size).toBe(44);
      expect(PDI_ALLOWED_STORAGE_MIME_TYPES.size).toBe(13);

      // Seed le compte Super Admin immuable dans PGlite pour valider le diagnostic
      await db.exec(`
        INSERT INTO auth.users (id, email, email_confirmed_at) VALUES
          ('${SUPER_ADMIN_UUID}', '${SUPER_ADMIN_EMAIL}', '2026-11-23T00:00:00.000Z')
        ON CONFLICT (id) DO NOTHING;

        INSERT INTO public.profiles (id, email, name, role, status) VALUES
          ('${SUPER_ADMIN_UUID}', '${SUPER_ADMIN_EMAIL}', 'Orthogonal Super Admin', 'super_admin', 'active')
        ON CONFLICT (id) DO NOTHING;
      `);

      // Requête SQL de diagnostic post-migration verrouillée (MIG-06-REMOTE-ALIGNMENT-06)
      const lockedDiagnosticSql = `
        WITH expected_tables(tablename, origin_migration) AS (
          VALUES
            ('profiles', '20261123000100'),
            ('user_identity_mappings', '20261123000100'),
            ('projects', '20261123000100'),
            ('project_members', '20261123000100'),
            ('project_files', '20261123000100'),
            ('license_keys', '20261123000100'),
            ('subscriptions', '20261123000100'),
            ('payments', '20261123000100'),
            ('connection_logs', '20261123000100'),
            ('subscriber_usage', '20261123000100'),
            ('audit_logs', '20261123000100'),
            ('feedback', '20261123000100'),
            ('payment_webhook_events', '20261128000100'),
            ('app_settings', '20261128000100'),
            ('commercial_visits', '20261128000100'),
            ('notifications', '20261128000100'),
            ('interactive_diagrams', '20261128000100')
        ),
        per_table_audit AS (
          SELECT
            et.tablename,
            CASE
              WHEN c.oid IS NOT NULL
               AND c.relrowsecurity = true
               AND c.relforcerowsecurity = true
               AND (SELECT count(*) FROM pg_catalog.pg_policies pol WHERE pol.schemaname = 'public' AND pol.tablename = et.tablename) >= 2
              THEN 'PASS'
              ELSE 'FAIL'
            END AS table_verdict
          FROM expected_tables et
          LEFT JOIN pg_catalog.pg_namespace n ON n.nspname = 'public'
          LEFT JOIN pg_catalog.pg_class c ON c.relnamespace = n.oid AND c.relname = et.tablename AND c.relkind = 'r'
        ),
        table_summary AS (
          SELECT
            count(*) = 17
            AND bool_and(table_verdict = 'PASS') AS ok
          FROM per_table_audit
        ),
        expected_functions(regproc_sig, proname, expected_secdef, expected_search_path, expected_public_exec, expected_anon_exec, expected_auth_exec, expected_sr_exec) AS (
          VALUES
            ('public.is_service_role()', 'is_service_role', false, 'search_path=pg_catalog, public, auth', false, false, true, true),
            ('public.is_super_admin()', 'is_super_admin', true, 'search_path=pg_catalog, public, auth', false, false, true, true),
            ('public.is_admin_or_super_admin()', 'is_admin_or_super_admin', true, 'search_path=pg_catalog, public, auth', false, false, true, true),
            ('public.is_project_member(uuid)', 'is_project_member', true, 'search_path=pg_catalog, public, auth', false, false, true, true),
            ('public.is_project_owner(uuid)', 'is_project_owner', true, 'search_path=pg_catalog, public, auth', false, false, true, true),
            ('public.can_edit_project(uuid)', 'can_edit_project', true, 'search_path=pg_catalog, public, auth', false, false, true, true),
            ('public.current_auth_email_matches(text)', 'current_auth_email_matches', true, 'search_path=pg_catalog, public, auth', false, false, true, true),
            ('public.current_user_matches_profile_email(text)', 'current_user_matches_profile_email', true, 'search_path=pg_catalog, public, auth', false, false, true, true),
            ('public.activate_license_key_atomic(uuid,text,text)', 'activate_license_key_atomic', true, 'search_path=pg_catalog, public, auth', false, false, false, true),
            ('public.acquire_webhook_event_lease(text,text,text,text,text,integer)', 'acquire_webhook_event_lease', true, 'search_path=pg_catalog, public, auth', false, false, false, true),
            ('public.associate_paddle_order_atomic(text,text,text,text,text,uuid,text,text,text,jsonb)', 'associate_paddle_order_atomic', true, 'search_path=pg_catalog, public, auth', false, false, false, true),
            ('public.complete_webhook_event_lease(text,text)', 'complete_webhook_event_lease', true, 'search_path=pg_catalog, public, auth', false, false, false, true),
            ('public.fail_webhook_event_lease(text,text,text)', 'fail_webhook_event_lease', true, 'search_path=pg_catalog, public, auth', false, false, false, true),
            ('public.guard_interactive_diagram_sharing()', 'guard_interactive_diagram_sharing', false, 'search_path=pg_catalog, public, auth', false, false, true, true),
            ('public.guard_profile_privileged_fields()', 'guard_profile_privileged_fields', false, 'search_path=pg_catalog, public, auth', true, true, true, true),
            ('public.guard_project_immutability()', 'guard_project_immutability', false, 'search_path=pg_catalog, public, auth', true, true, true, true),
            ('public.guard_project_member_role()', 'guard_project_member_role', false, 'search_path=pg_catalog, public, auth', false, false, true, true),
            ('public.guard_project_file_immutability()', 'guard_project_file_immutability', false, 'search_path=pg_catalog, public, auth', true, true, true, true),
            ('public.guard_feedback_fields()', 'guard_feedback_fields', false, 'search_path=pg_catalog, public, auth', true, true, true, true),
            ('public.set_current_timestamp_updated_at()', 'set_current_timestamp_updated_at', false, 'search_path=pg_catalog, public', true, true, true, true)
        ),
        per_function_audit AS (
          SELECT
            ef.regproc_sig,
            CASE
              WHEN p.oid IS NOT NULL
               AND n.nspname = 'public'
               AND (
                 SELECT count(*)
                 FROM pg_catalog.pg_proc p2
                 WHERE p2.pronamespace = n.oid AND p2.proname = ef.proname
               ) = 1
               AND p.prosecdef = ef.expected_secdef
               AND p.proconfig = ARRAY[ef.expected_search_path]::text[]
               AND (p.proacl IS NULL OR array_to_string(p.proacl, ',') ~ '(^|,)=[^/]*X') = ef.expected_public_exec
               AND pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') = ef.expected_anon_exec
               AND pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') = ef.expected_auth_exec
               AND pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') = ef.expected_sr_exec
              THEN 'PASS'
              ELSE 'FAIL'
            END AS fn_verdict
          FROM expected_functions ef
          LEFT JOIN pg_catalog.pg_proc p ON p.oid = to_regprocedure(ef.regproc_sig)
          LEFT JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
        ),
        functions_summary AS (
          SELECT
            count(*) = 20
            AND bool_and(fn_verdict = 'PASS') AS ok
          FROM per_function_audit
        ),
        file_kind_check AS (
          SELECT
            count(*) = 1
            AND bool_and(
              con.conname = 'project_files_file_kind_check'
              AND (
                SELECT array_agg(m[1] ORDER BY m[1])
                FROM regexp_matches(pg_catalog.pg_get_constraintdef(con.oid), '''([^'']+)''', 'g') AS m
              ) = ARRAY['attachment', 'cad_export', 'drive_file', 'isometric', 'storage_file']::text[]
            ) AS ok
          FROM pg_catalog.pg_constraint con
          JOIN pg_catalog.pg_class rel ON rel.oid = con.conrelid
          JOIN pg_catalog.pg_namespace nsp ON nsp.oid = rel.relnamespace
          JOIN pg_catalog.pg_attribute att ON att.attrelid = rel.oid AND att.attnum = con.conkey[1]
          WHERE nsp.nspname = 'public'
            AND rel.relname = 'project_files'
            AND con.contype = 'c'
            AND cardinality(con.conkey) = 1
            AND att.attname = 'file_kind'
        ),
        bucket_check AS (
          SELECT
            count(*) = 1
            AND bool_and(
              b.public = false
              AND b.file_size_limit = 52428800
              AND cardinality(b.allowed_mime_types) = 13
              AND (SELECT count(DISTINCT m) FROM unnest(b.allowed_mime_types) AS m) = 13
              AND b.allowed_mime_types @> ARRAY[
                'application/json','application/pdf','application/zip','application/dxf',
                'application/octet-stream','application/vnd.google-earth.kml+xml',
                'application/vnd.google-earth.kmz','text/plain','text/csv',
                'image/png','image/jpeg','image/svg+xml','image/webp'
              ]::text[]
              AND ARRAY[
                'application/json','application/pdf','application/zip','application/dxf',
                'application/octet-stream','application/vnd.google-earth.kml+xml',
                'application/vnd.google-earth.kmz','text/plain','text/csv',
                'image/png','image/jpeg','image/svg+xml','image/webp'
              ]::text[] @> b.allowed_mime_types
            ) AS ok
          FROM storage.buckets b
          WHERE b.id = 'pdi-project-files'
        ),
        expected_storage_policies(policyname, expected_cmd, expected_qual, expected_with_check) AS (
          VALUES
            (
              'pdi_storage_select_owner_or_super_admin',
              'SELECT',
              $pol$(bucket_id = 'pdi-project-files') AND ((split_part(name, '/', 1) = (auth.uid())::text) OR public.is_super_admin())$pol$,
              NULL
            ),
            (
              'pdi_storage_insert_owner_prefix_only',
              'INSERT',
              NULL,
              $pol$(bucket_id = 'pdi-project-files') AND (split_part(name, '/', 1) = (auth.uid())::text) AND (position('..' in name) = 0) AND (split_part(name, '/', 3) <> '') AND (split_part(name, '/', 4) = '') AND (split_part(name, '/', 2) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') AND (public.can_edit_project((split_part(name, '/', 2))::uuid) OR public.is_super_admin()) AND (split_part(name, '/', 3) ~* '^[a-zA-Z0-9_-]+(\\.[a-zA-Z0-9_-]+)*\\.(json|pdf|zip|dxf|dwg|pcf|iso|stp|step|igs|iges|ifc|kml|kmz|txt|csv|png|jpg|jpeg|svg|webp)$') AND (split_part(name, '/', 3) !~* '\\.(exe|dll|so|dylib|msi|apk|bat|cmd|sh|bash|ps1|vbs|vbe|js|jsx|ts|tsx|mjs|cjs|html|htm|xhtml|shtml|php|phtml|py|rb|pl|jar|war|com|scr|pif|hta|cpl|reg|inf|scf|lnk|jsp|asp|aspx|cgi|wasm)(\\.|$)')$pol$
            ),
            (
              'pdi_storage_update_owner_prefix_only',
              'UPDATE',
              $pol$(bucket_id = 'pdi-project-files') AND ((split_part(name, '/', 1) = (auth.uid())::text) OR public.is_super_admin())$pol$,
              $pol$(bucket_id = 'pdi-project-files') AND ((split_part(name, '/', 1) = (auth.uid())::text) OR public.is_super_admin()) AND (position('..' in name) = 0) AND (split_part(name, '/', 3) <> '') AND (split_part(name, '/', 4) = '') AND (split_part(name, '/', 2) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') AND (public.can_edit_project((split_part(name, '/', 2))::uuid) OR public.is_super_admin()) AND (split_part(name, '/', 3) ~* '^[a-zA-Z0-9_-]+(\\.[a-zA-Z0-9_-]+)*\\.(json|pdf|zip|dxf|dwg|pcf|iso|stp|step|igs|iges|ifc|kml|kmz|txt|csv|png|jpg|jpeg|svg|webp)$') AND (split_part(name, '/', 3) !~* '\\.(exe|dll|so|dylib|msi|apk|bat|cmd|sh|bash|ps1|vbs|vbe|js|jsx|ts|tsx|mjs|cjs|html|htm|xhtml|shtml|php|phtml|py|rb|pl|jar|war|com|scr|pif|hta|cpl|reg|inf|scf|lnk|jsp|asp|aspx|cgi|wasm)(\\.|$)')$pol$
            ),
            (
              'pdi_storage_delete_owner_or_super_admin',
              'DELETE',
              $pol$(bucket_id = 'pdi-project-files') AND ((split_part(name, '/', 1) = (auth.uid())::text) OR public.is_super_admin())$pol$,
              NULL
            )
        ),
        normalized_storage_policies AS (
          SELECT
            esp.policyname,
            esp.expected_cmd,
            esp.expected_qual,
            esp.expected_with_check,
            pol.permissive,
            pol.roles::text AS roles_txt,
            pol.cmd,
            pol.qual AS raw_qual,
            pol.with_check AS raw_with_check,
            regexp_replace(lower(COALESCE(pol.qual, '')), '[\\s()]+|::text|::uuid|public\\.', '', 'g') AS norm_qual,
            regexp_replace(lower(COALESCE(pol.with_check, '')), '[\\s()]+|::text|::uuid|public\\.', '', 'g') AS norm_check,
            regexp_replace(lower(COALESCE(esp.expected_qual, '')), '[\\s()]+|::text|::uuid|public\\.', '', 'g') AS expected_norm_qual,
            regexp_replace(lower(COALESCE(esp.expected_with_check, '')), '[\\s()]+|::text|::uuid|public\\.', '', 'g') AS expected_norm_check
          FROM expected_storage_policies esp
          LEFT JOIN pg_catalog.pg_policies pol
            ON pol.schemaname = 'storage' AND pol.tablename = 'objects' AND pol.policyname = esp.policyname
        ),
        per_storage_policy_audit AS (
          SELECT
            nsp.policyname,
            CASE
              WHEN nsp.cmd IS NULL THEN 'FAIL'
              WHEN nsp.permissive <> 'PERMISSIVE' OR nsp.roles_txt <> '{authenticated}' OR nsp.cmd <> nsp.expected_cmd THEN 'FAIL'
              WHEN (nsp.expected_qual IS NULL AND nsp.raw_qual IS NOT NULL)
                OR (nsp.expected_qual IS NOT NULL AND nsp.norm_qual <> nsp.expected_norm_qual) THEN 'FAIL'
              WHEN (nsp.expected_with_check IS NULL AND nsp.raw_with_check IS NOT NULL)
                OR (nsp.expected_with_check IS NOT NULL AND nsp.norm_check <> nsp.expected_norm_check) THEN 'FAIL'
              ELSE 'PASS'
            END AS policy_verdict
          FROM normalized_storage_policies nsp
        ),
        storage_policies_summary AS (
          SELECT
            count(*) = 4
            AND bool_and(policy_verdict = 'PASS') AS ok
          FROM per_storage_policy_audit
        ),
        super_admin_check AS (
          SELECT
            count(*) = 1
            AND bool_and(
              p.email = 'orthogonaleng@gmail.com'
              AND p.role = 'super_admin'
              AND p.status = 'active'
              AND u.email = 'orthogonaleng@gmail.com'
              AND u.email_confirmed_at IS NOT NULL
            ) AS ok
          FROM public.profiles p
          JOIN auth.users u ON u.id = p.id
          WHERE p.id = '7243efe7-113d-45f2-8f2e-044799b25ff0'::uuid
        )
        SELECT 'ALL_17_PUBLIC_TABLES_AND_FORCED_RLS' AS check_id, CASE WHEN ok THEN 'PASS' ELSE 'FAIL' END AS verdict FROM table_summary
        UNION ALL
        SELECT 'ALL_20_FUNCTIONS_EXACT_REGPROCEDURE_SIGNATURES', CASE WHEN ok THEN 'PASS' ELSE 'FAIL' END FROM functions_summary
        UNION ALL
        SELECT 'SINGLE_EXACT_5_VALUE_FILE_KIND_CHECK_CONSTRAINT', CASE WHEN ok THEN 'PASS' ELSE 'FAIL' END FROM file_kind_check
        UNION ALL
        SELECT 'STORAGE_BUCKET_13_EXACT_MIMES', CASE WHEN ok THEN 'PASS' ELSE 'FAIL' END FROM bucket_check
        UNION ALL
        SELECT 'STORAGE_OBJECTS_4_NORMALIZED_HARDENED_POLICIES', CASE WHEN ok THEN 'PASS' ELSE 'FAIL' END FROM storage_policies_summary
        UNION ALL
        SELECT 'SUPER_ADMIN_IMMUTABLE_INTEGRITY', CASE WHEN ok THEN 'PASS' ELSE 'FAIL' END FROM super_admin_check;
      `;

      const strictVerdicts = await db.query<{ check_id: string; verdict: string }>(
        lockedDiagnosticSql
      );

      expect(strictVerdicts.rows).toEqual([
        { check_id: "ALL_17_PUBLIC_TABLES_AND_FORCED_RLS", verdict: "PASS" },
        { check_id: "ALL_20_FUNCTIONS_EXACT_REGPROCEDURE_SIGNATURES", verdict: "PASS" },
        { check_id: "SINGLE_EXACT_5_VALUE_FILE_KIND_CHECK_CONSTRAINT", verdict: "PASS" },
        { check_id: "STORAGE_BUCKET_13_EXACT_MIMES", verdict: "PASS" },
        { check_id: "STORAGE_OBJECTS_4_NORMALIZED_HARDENED_POLICIES", verdict: "PASS" },
        { check_id: "SUPER_ADMIN_IMMUTABLE_INTEGRITY", verdict: "PASS" },
      ]);

      // =====================================================================
      // SECTION 9 — TESTS NÉGATIFS OBLIGATOIRES (DÉTECTION DES FAUX PASS)
      // Chaque altération est exécutée dans un bloc SAVEPOINT puis ROLLBACK
      // afin de prouver que le diagnostic bascule immédiatement en FAIL.
      // =====================================================================

      // Test négatif 1 : Table absente (ex: suppression de public.subscriber_usage) -> ALL_17_PUBLIC_TABLES_AND_FORCED_RLS = FAIL
      await db.exec("BEGIN; DROP TABLE public.subscriber_usage CASCADE;");
      try {
        const resMissingTable = await db.query<{ check_id: string; verdict: string }>(
          lockedDiagnosticSql
        );
        const tblRow = resMissingTable.rows.find(
          (r) => r.check_id === "ALL_17_PUBLIC_TABLES_AND_FORCED_RLS"
        );
        expect(tblRow?.verdict).toBe("FAIL");
      } finally {
        await db.exec("ROLLBACK;");
      }

      // Test négatif 2 : Fonction avec mauvaise signature (ex: suppression de associate_paddle_order_atomic à 10 arguments et remplacement par une signature à 2 arguments) -> FAIL
      await db.exec(`
        BEGIN;
        DROP FUNCTION public.associate_paddle_order_atomic(text,text,text,text,text,uuid,text,text,text,jsonb);
        CREATE FUNCTION public.associate_paddle_order_atomic(p_document_id text, p_order_id text)
        RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, auth
        AS $fn$ BEGIN RETURN '{}'::jsonb; END; $fn$;
      `);
      try {
        const resWrongSig = await db.query<{ check_id: string; verdict: string }>(
          lockedDiagnosticSql
        );
        const fnRow = resWrongSig.rows.find(
          (r) => r.check_id === "ALL_20_FUNCTIONS_EXACT_REGPROCEDURE_SIGNATURES"
        );
        expect(fnRow?.verdict).toBe("FAIL");
      } finally {
        await db.exec("ROLLBACK;");
      }

      // Test négatif 3 : Surcharge parasite non durcie portant le même proname (ex: is_super_admin(uuid)) -> FAIL
      await db.exec(`
        BEGIN;
        CREATE FUNCTION public.is_super_admin(p_override uuid)
        RETURNS boolean LANGUAGE sql STABLE
        AS $fn$ SELECT true; $fn$;
      `);
      try {
        const resOverload = await db.query<{ check_id: string; verdict: string }>(
          lockedDiagnosticSql
        );
        const fnRow = resOverload.rows.find(
          (r) => r.check_id === "ALL_20_FUNCTIONS_EXACT_REGPROCEDURE_SIGNATURES"
        );
        expect(fnRow?.verdict).toBe("FAIL");
      } finally {
        await db.exec("ROLLBACK;");
      }

      // Test négatif 4 : Politique Storage incomplète (contenant can_edit_project et !~* mais omettant la vérification de structure à 3 segments ou la liste des extensions) -> FAIL
      await db.exec(`
        BEGIN;
        DROP POLICY pdi_storage_insert_owner_prefix_only ON storage.objects;
        CREATE POLICY pdi_storage_insert_owner_prefix_only
          ON storage.objects FOR INSERT TO authenticated
          WITH CHECK (
            bucket_id = 'pdi-project-files'
            AND public.can_edit_project(split_part(name, '/', 2)::uuid)
            AND name !~* '\\.exe$'
          );
      `);
      try {
        const resIncompletePolicy = await db.query<{ check_id: string; verdict: string }>(
          lockedDiagnosticSql
        );
        const polRow = resIncompletePolicy.rows.find(
          (r) => r.check_id === "STORAGE_OBJECTS_4_NORMALIZED_HARDENED_POLICIES"
        );
        expect(polRow?.verdict).toBe("FAIL");
      } finally {
        await db.exec("ROLLBACK;");
      }

      // Test négatif 5 : Contrainte project_files_file_kind_check autorisant une 6e valeur supplémentaire ('malicious_extra_kind') -> FAIL
      await db.exec(`
        BEGIN;
        ALTER TABLE public.project_files DROP CONSTRAINT project_files_file_kind_check;
        ALTER TABLE public.project_files
          ADD CONSTRAINT project_files_file_kind_check
          CHECK (file_kind IN ('drive_file', 'storage_file', 'isometric', 'cad_export', 'attachment', 'malicious_extra_kind'));
      `);
      try {
        const resExtraKind = await db.query<{ check_id: string; verdict: string }>(
          lockedDiagnosticSql
        );
        const ckRow = resExtraKind.rows.find(
          (r) => r.check_id === "SINGLE_EXACT_5_VALUE_FILE_KIND_CHECK_CONSTRAINT"
        );
        expect(ckRow?.verdict).toBe("FAIL");
      } finally {
        await db.exec("ROLLBACK;");
      }
    });
  });
});

