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
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { Readable } from "node:stream";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { PGlite } from "@electric-sql/pglite";
import { beforeAll, afterAll, describe, expect, it } from "vitest";
import { startServer } from "../../../server";
import PdiAuthPage from "../../pdi/auth/PdiAuthPage";
import {
  MIG06_FIX03_MIGRATION_FILE,
  MIG06_FIX04_MIGRATION_FILE,
  MIG06_HISTORICAL_PHASE2_MIGRATION_FILES,
  MIG06_MIGRATION_FILES,
  MIG06_PHASE1_MIGRATION_FILE,
  MIG06_PHASE2_CONSOLIDATED_MIGRATION_FILE,
} from "../../db/supabaseSchema";
import {
  PDI_ALLOWED_STORAGE_EXTENSIONS,
  PDI_ALLOWED_STORAGE_MIME_TYPES,
  PDI_DEVELOPMENT_MAX_UPLOAD_BYTES,
  PDI_FORBIDDEN_EXECUTABLE_EXTENSIONS,
  PDI_MAX_UPLOAD_BYTES,
  PDI_MIME_TO_ALLOWED_EXTENSIONS,
  PDI_STORAGE_BUCKET,
  PDI_VERCEL_MVP_MAX_UPLOAD_BYTES,
  PROTECTED_PRIMARY_SUPER_ADMIN_UUID,
  StorageConcurrencyError,
  StorageDeletionPendingError,
  StoragePayloadTooLargeError,
  StorageUploadAbortedError,
  StorageUploadTimeoutError,
  UploadRuntimeConfigError,
  assertCanonicalProjectStorageObjectPath,
  assertNoForbiddenIntermediateOrFinalExtensions,
  classifyStorageRemoveOutcome,
  createSupabaseStorageService,
  createUploadConcurrencyLimiter,
  generateFileDeletionLeaseToken,
  reconcilePendingStorageDeletions,
  resolveServerUploadRuntimeConfig,
  spoolBinaryStreamToDisk,
  startPeriodicStorageDeletionReconciliationWorker,
  validateUploadedFileContentAndMime,
} from "../../server/supabaseRepositories";
import {
  EXPECTED_17_TABLES_RLS_SPEC,
  MIG06_PHASE1_SCHEMA_DIAGNOSTIC_SQL,
  MIG06_PHASE2_COMPREHENSIVE_DIAGNOSTIC_SQL,
  NOTIFICATIONS_COLUMN_PRIVILEGES_DIAGNOSTIC_SQL,
  STORAGE_OBJECTS_DETAILED_PRIVILEGES_DIAGNOSTIC_SQL,
  SUPPORT_PROFILES_RPC_DIRECT_ACCESS_DIAGNOSTIC_SQL,
  SUPPORT_PROFILES_VIEW_SECURITY_INVOKER_DIAGNOSTIC_SQL,
  buildAlignment10ComprehensiveDiagnosticSql,
  buildMig06Phase1SchemaDiagnosticSql,
  buildMig06Phase2ComprehensiveDiagnosticSql,
  buildNotificationsColumnPrivilegesDiagnosticSql,
  buildStorageObjectsDetailedPrivilegesDiagnosticSql,
  buildStrictReadOnlySecurityDiagnosticSql,
  buildSupportProfilesRpcDirectAccessDiagnosticSql,
  buildSupportProfilesViewSecurityInvokerDiagnosticSql,
} from "../../server/supabaseRlsDiagnosticsSpec";
import {
  PDI_CLIENT_HOSTINGER_MAX_UPLOAD_BYTES,
  PDI_CLIENT_VERCEL_MVP_MAX_UPLOAD_BYTES,
  estimateDecodedByteLengthFromBase64,
  fetchAccessibleProfilesFromSupabase,
  supabaseStorageFilesApi,
} from "../../lib/supabaseData";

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

const USER_ADMIN_UUID = "77777777-8888-4999-8aaa-bbbbbbbbbbbb";
const USER_ADMIN_EMAIL = "support-admin@orthogonal.dz";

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

      // Plafond mesuré à 2 400 000 octets (mesure réelle après intégration Supabase + Sanity CMS + SA-02/03/04 : 2 257 867 octets,
      // soit une marge contrôlée de ~142 Ko / ~6,3 % tout en restant très inférieur à l'ancien bundle Firebase/Firestore de 4,15 Mo).
      expect(stats.size).toBeLessThan(2_400_000);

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

      // Présence effective du contrat public Sanity réconcilié (SA-04 Lot 04 FIX-02)
      expect(bundleContent).toContain("/api/public/announcements");
      expect(bundleContent).toContain('?"available":"empty",isConfigured:!0');
      expect(bundleContent).toContain(
        'status:"unconfigured",isConfigured:!1,featured:[],footer:[],announcements:[]'
      );
      expect(bundleContent).toContain('code:"public/announcements-unavailable"');
      expect(bundleContent).toContain('setHeader("Cache-Control","no-store")');
      expect(bundleContent).toContain('.startsWith("drafts.")');
      expect(bundleContent).not.toContain("ok:!0,featured:");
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
    const storageObjectsSet = new Set<string>();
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
      storageObjectsSet.clear();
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
        if (fnName === "register_project_file_storage_upload") {
          const rec = {
            id: crypto.randomUUID(),
            project_id: args.p_project_id,
            owner_id: args.p_owner_id,
            file_kind: "storage_file",
            name: args.p_name,
            mime_type: args.p_mime_type,
            size_bytes: args.p_size_bytes,
            storage_bucket: args.p_storage_bucket,
            storage_path: args.p_storage_path,
            checksum_sha256: args.p_checksum_sha256,
            deletion_state: "active",
            status: args.p_status ?? "draft",
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          };
          projectFilesTable.set(rec.id, rec);
          return {
            data: {
              ok: true,
              record: rec,
              storage_used_kb: Number(args.p_size_bytes ?? 0) > 0 ? Math.ceil(Number(args.p_size_bytes) / 1024) : 0,
              total_storage_bytes: Number(args.p_size_bytes ?? 0),
            },
            error: null,
          };
        }
        if (fnName === "acquire_project_file_deletion_lease") {
          const fileId = String(args.p_file_id ?? "");
          const actorUserId = String(args.p_actor_user_id ?? "");
          const leaseToken = String(args.p_lease_token ?? "");
          const leaseDurationMs = Number(args.p_lease_duration_ms ?? 60_000);
          const cur = projectFilesTable.get(fileId);
          if (!cur) {
            return { data: { ok: true, outcome: "not_found", attempts: 0, record: null }, error: null };
          }
          if (cur.deletion_state === "deleted") {
            return {
              data: {
                ok: true,
                outcome: "already_deleted",
                attempts: Number(cur.deletion_attempts ?? 0),
                record: cur,
              },
              error: null,
            };
          }
          const nowMs = Date.now();
          const existingExp =
            typeof cur.deletion_lease_expires_at === "string"
              ? Date.parse(cur.deletion_lease_expires_at)
              : NaN;
          if (
            cur.deletion_state === "deletion_pending" &&
            typeof cur.deletion_lease_token === "string" &&
            cur.deletion_lease_token.length > 0 &&
            cur.deletion_lease_token !== leaseToken &&
            Number.isFinite(existingExp) &&
            existingExp > nowMs
          ) {
            return {
              data: {
                ok: true,
                outcome: "in_progress",
                attempts: Number(cur.deletion_attempts ?? 1),
                record: cur,
              },
              error: null,
            };
          }
          const nextAttempts = Number(cur.deletion_attempts ?? 0) + 1;
          const updated = {
            ...cur,
            deletion_state: "deletion_pending",
            deletion_requested_at: cur.deletion_requested_at || new Date(nowMs).toISOString(),
            deletion_requested_by: cur.deletion_requested_by || actorUserId,
            deletion_attempts: nextAttempts,
            deletion_lease_token: leaseToken,
            deletion_lease_expires_at: new Date(nowMs + leaseDurationMs).toISOString(),
          };
          projectFilesTable.set(fileId, updated);
          return {
            data: {
              ok: true,
              outcome: "acquired",
              attempts: nextAttempts,
              record: updated,
            },
            error: null,
          };
        }
        if (fnName === "complete_project_file_deletion_lease") {
          const fileId = String(args.p_file_id ?? "");
          const leaseToken = String(args.p_lease_token ?? "");
          const cur = projectFilesTable.get(fileId);
          if (!cur || cur.deletion_state === "deleted") {
            return { data: { ok: true, outcome: "already_deleted" }, error: null };
          }
          if (cur.deletion_state !== "deletion_pending" || cur.deletion_lease_token !== leaseToken) {
            return {
              data: { ok: false, outcome: "lease_conflict", code: "DELETION_LEASE_CONFLICT" },
              error: null,
            };
          }
          const updated = {
            ...cur,
            deletion_state: "deleted",
            deletion_completed_at: new Date().toISOString(),
            deletion_last_error: null,
            deletion_lease_token: null,
            deletion_lease_expires_at: null,
          };
          projectFilesTable.set(fileId, updated);
          return { data: { ok: true, outcome: "completed", record: updated }, error: null };
        }
        if (fnName === "fail_project_file_deletion_lease") {
          const fileId = String(args.p_file_id ?? "");
          const leaseToken = String(args.p_lease_token ?? "");
          const errorMessage = String(args.p_error_message ?? "");
          const cur = projectFilesTable.get(fileId);
          if (!cur || cur.deletion_state === "deleted") {
            return { data: { ok: false, outcome: "already_deleted" }, error: null };
          }
          if (cur.deletion_state !== "deletion_pending" || cur.deletion_lease_token !== leaseToken) {
            return {
              data: { ok: false, outcome: "lease_conflict", code: "DELETION_LEASE_CONFLICT" },
              error: null,
            };
          }
          const updated = {
            ...cur,
            deletion_state: "deletion_pending",
            deletion_last_error: errorMessage.slice(0, 500),
            deletion_lease_token: null,
            deletion_lease_expires_at: null,
          };
          projectFilesTable.set(fileId, updated);
          return {
            data: {
              ok: true,
              outcome: "recorded_pending",
              attempts: Number(updated.deletion_attempts ?? 1),
            },
            error: null,
          };
        }
        if (fnName === "claim_pending_project_file_deletion_batch") {
          const workerPrefix = String(args.p_worker_token_prefix ?? "recon");
          const batchSize = Number(args.p_batch_size ?? 50);
          const minPendingAgeMs = Number(args.p_min_pending_age_ms ?? 0);
          const leaseDurationMs = Number(args.p_lease_duration_ms ?? 60_000);
          const nowMs = Date.now();
          const cutoffIso = new Date(nowMs - minPendingAgeMs).toISOString();
          const leaseExpiresIso = new Date(nowMs + leaseDurationMs).toISOString();
          const claimed: any[] = [];
          for (const cur of projectFilesTable.values()) {
            if (claimed.length >= batchSize) break;
            if (cur.deletion_state !== "deletion_pending") continue;
            if (minPendingAgeMs > 0 && cur.deletion_requested_at && cur.deletion_requested_at > cutoffIso) {
              continue;
            }
            const expMs =
              typeof cur.deletion_lease_expires_at === "string"
                ? Date.parse(cur.deletion_lease_expires_at)
                : NaN;
            if (cur.deletion_lease_token && Number.isFinite(expMs) && expMs > nowMs) {
              continue;
            }
            const nextAttempts = Number(cur.deletion_attempts ?? 0) + 1;
            const leaseToken = `${workerPrefix}:${cur.id}:${nextAttempts}`.slice(0, 128);
            const updated = {
              ...cur,
              deletion_attempts: nextAttempts,
              deletion_lease_token: leaseToken,
              deletion_lease_expires_at: leaseExpiresIso,
            };
            projectFilesTable.set(cur.id, updated);
            claimed.push(updated);
          }
          return { data: claimed, error: null };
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
                order: (orderCol?: string, orderOpts?: { ascending?: boolean }) => ({
                  limit: async (maxRows?: number) => {
                    const rows = [...projectFilesTable.values()].filter((r) => r[col] === val);
                    if (orderCol) {
                      const asc = orderOpts?.ascending !== false;
                      rows.sort((a, b) => {
                        const av = String(a[orderCol] ?? "");
                        const bv = String(b[orderCol] ?? "");
                        return asc ? av.localeCompare(bv) : bv.localeCompare(av);
                      });
                    }
                    return {
                      data: typeof maxRows === "number" ? rows.slice(0, maxRows) : rows,
                      error: null,
                    };
                  },
                }),
              }),
            }),
            insert: (row: any) => {
              const rec = {
                id: row?.id || crypto.randomUUID(),
                deletion_state: "active",
                deletion_attempts: 0,
                deletion_requested_at: null,
                deletion_completed_at: null,
                deletion_last_error: null,
                deletion_requested_by: null,
                ...row,
              };
              projectFilesTable.set(rec.id, rec);
              return {
                then: (resolve: (value: any) => any, reject?: (err: any) => any) =>
                  Promise.resolve({ data: rec, error: null }).then(resolve, reject),
                select: () => ({
                  single: async () => ({ data: rec, error: null }),
                }),
              };
            },
            update: (patch: any) => ({
              eq: async (_col: string, id: string) => {
                const existing = projectFilesTable.get(id);
                if (!existing) {
                  return { data: null, error: null };
                }
                const updated = { ...existing, ...patch };
                projectFilesTable.set(id, updated);
                return { data: updated, error: null };
              },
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
          upload: async (storagePath: string, body?: any) => {
            if (body && typeof body.pipe === "function") {
              for await (const _chunk of body) {
                // Draine le flux Readable sans tamponner le fichier entier en mémoire
              }
            }
            storageObjectsSet.add(storagePath);
            return { data: { path: storagePath }, error: null };
          },
          remove: async (paths: string[]) => {
            for (const p of paths) {
              storageObjectsSet.delete(p);
            }
            return { data: paths, error: null };
          },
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
        rpc: async (fnName: string, args: Record<string, any>) => {
          if (fnName === "register_project_file_storage_upload") {
            return {
              data: null,
              error: new Error(
                'new row for relation "project_files" violates check constraint "project_files_file_kind_check"'
              ),
            };
          }
          return mockSupabaseAdmin.rpc(fnName, args);
        },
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

        // 5. MIG-06-REMOTE-ALIGNMENT-07 (Section 6) :
        //    a) Tentative d'imposer un chemin Storage, un bucket alternatif ou une URL signée d'upload dans POST /api/files -> 403 storage/forbidden-path-override
        for (const overridePayload of [
          { storagePath: `${USER_A_UUID}/${PROJECT_A_UUID}/custom.pdf` },
          { storage_path: `${USER_B_UUID}/${PROJECT_A_UUID}/hijack.pdf` },
          { storageBucket: "public-unvalidated-bucket" },
          {
            signedUploadUrl:
              "https://ffskadagffdiwsdaszxu.supabase.co/storage/v1/object/upload/sign/pdi-project-files/x",
          },
        ]) {
          const overrideRes = await fetch(`${base}/api/files`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${userAJwt}`,
            },
            body: JSON.stringify({
              projectId: PROJECT_A_UUID,
              fileName: "valid.pdf",
              mimeType: "application/pdf",
              contentBase64: Buffer.from(
                "%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF",
                "utf8"
              ).toString("base64"),
              ...overridePayload,
            }),
          });
          expect(overrideRes.status).toBe(403);
          expect((await overrideRes.json()).code).toBe("storage/forbidden-path-override");
        }

        //    a-bis) MIG-06-REMOTE-ALIGNMENT-09 (Section 3) :
        //           Rejet strict de toute tentative client de modifier la limite de taille (`maxAllowedBytes` / `X-PDI-Max-Upload-Bytes`) -> 403 storage/forbidden-limit-override
        const limitOverrideRes = await fetch(`${base}/api/files`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${userAJwt}`,
          },
          body: JSON.stringify({
            projectId: PROJECT_A_UUID,
            fileName: "valid.pdf",
            mimeType: "application/pdf",
            maxAllowedBytes: 999_999_999,
            contentBase64: Buffer.from("%PDF-1.7\n%%EOF", "utf8").toString("base64"),
          }),
        });
        expect(limitOverrideRes.status).toBe(403);
        expect((await limitOverrideRes.json()).code).toBe("storage/forbidden-limit-override");

        //    b) MIG-06-REMOTE-ALIGNMENT-08 (Section 4) :
        //       - Phase A (MVP Vercel : VERCEL=1) : limite effective 3 MB (3 145 728 octets) côté client et serveur
        //       - Phase B (Cible Hostinger KVM 2 : PDI_UPLOAD_TARGET=hostinger_kvm2) : limite jusqu'à 50 MB (52 428 800 octets) + contrat de flux binaire direct sans Base64
        const vercelUploadCfg = resolveServerUploadRuntimeConfig({ VERCEL: "1" });
        expect(vercelUploadCfg.deploymentTarget).toBe("vercel_mvp");
        expect(vercelUploadCfg.maxUploadBytes).toBe(PDI_VERCEL_MVP_MAX_UPLOAD_BYTES);
        expect(vercelUploadCfg.maxUploadBytes).toBe(3_145_728);
        expect(vercelUploadCfg.preferredTransport).toBe("json_base64");

        const hostingerUploadCfg = resolveServerUploadRuntimeConfig({
          PDI_UPLOAD_TARGET: "hostinger_kvm2",
        });
        expect(hostingerUploadCfg.deploymentTarget).toBe("hostinger_kvm2");
        expect(hostingerUploadCfg.maxUploadBytes).toBe(PDI_MAX_UPLOAD_BYTES);
        expect(hostingerUploadCfg.maxUploadBytes).toBe(52_428_800);
        expect(hostingerUploadCfg.preferredTransport).toBe("binary_stream");

        // Rejet côté client (supabaseStorageFilesApi.upload) dès qu'un fichier dépasse 3 MB (3 145 728 octets) sur le MVP Vercel
        const over3MbBase64 = Buffer.alloc(PDI_CLIENT_VERCEL_MVP_MAX_UPLOAD_BYTES + 10, 0x41).toString(
          "base64"
        );
        expect(estimateDecodedByteLengthFromBase64(over3MbBase64)).toBe(
          PDI_CLIENT_VERCEL_MVP_MAX_UPLOAD_BYTES + 10
        );
        await expect(
          supabaseStorageFilesApi.upload({
            projectId: PROJECT_A_UUID,
            fileName: "over-3mb-vercel.dxf",
            mimeType: "application/dxf",
            contentBase64: over3MbBase64,
          })
        ).rejects.toThrow(/dépasse la taille maximale autorisée de 3 Mo/i);

        // Rejet côté serveur en mode Vercel MVP (VERCEL=1 -> 3 MB max)
        const vercelStorageService = createSupabaseStorageService(mockSupabaseAdmin, {
          VERCEL: "1",
        });
        await expect(
          vercelStorageService.uploadProjectFile({
            userId: USER_A_UUID,
            projectId: PROJECT_A_UUID,
            fileName: "over-3mb-vercel.dxf",
            mimeType: "application/dxf",
            contentBase64: over3MbBase64,
          })
        ).rejects.toThrow(/File size must be between 1 byte and 3 MB/i);

        // Rejet côté serveur en mode Hostinger KVM 2 au-delà de 50 MB (52 428 801 octets)
        const hostingerStorageService = createSupabaseStorageService(mockSupabaseAdmin, {
          PDI_UPLOAD_TARGET: "hostinger_kvm2",
        });
        const oversized50MbBase64 = Buffer.alloc(52_428_801, 0x41).toString("base64");
        await expect(
          hostingerStorageService.uploadProjectFile({
            userId: USER_A_UUID,
            projectId: PROJECT_A_UUID,
            fileName: "oversized-model.dxf",
            mimeType: "application/dxf",
            contentBase64: oversized50MbBase64,
          })
        ).rejects.toThrow(/File size must be between 1 byte and 50 MB/i);

        // Contrat portable Hostinger KVM 2 : upload en flux binaire direct (HTTP POST /api/files avec Content-Type binaire + X-PDI-Project-Id / X-PDI-File-Name, sans Base64)
        const binaryStreamPdfBytes = Buffer.from(
          "%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n",
          "utf8"
        );
        const binaryStreamRes = await fetch(`${base}/api/files`, {
          method: "POST",
          headers: {
            "Content-Type": "application/pdf",
            Authorization: `Bearer ${userAJwt}`,
            "X-PDI-Project-Id": PROJECT_A_UUID,
            "X-PDI-File-Name": "hostinger-stream-plan.pdf",
            "X-PDI-Mime-Type": "application/pdf",
          },
          body: binaryStreamPdfBytes,
        });
        expect(binaryStreamRes.status).toBe(201);
        const binaryStreamJson = await binaryStreamRes.json();
        expect(binaryStreamJson.ok).toBe(true);
        expect(binaryStreamJson.file.name).toBe("hostinger-stream-plan.pdf");
        expect(binaryStreamJson.file.size_bytes).toBe(binaryStreamPdfBytes.byteLength);

        //    c) Durcissement du chemin canonique (MIG-06-REMOTE-ALIGNMENT-08 Section 5) :
        //       Rejet de tout chemin encodé (%2f, %5c, %2e, %00), caractère de contrôle, caractère Unicode bidirectionnel/invisible (RLO \u202E, ZWSP \u200B),
        //       double extension dangereuse, mauvais nombre de segments, mauvais owner/project ou mauvais bucket.
        for (const badCanonicalCase of [
          {
            path: `${USER_A_UUID}/${PROJECT_A_UUID}/a1b2c3_valid.pdf`,
            bucket: "other-bucket",
          },
          {
            path: `${USER_B_UUID}/${PROJECT_A_UUID}/a1b2c3_valid.pdf`,
            bucket: PDI_STORAGE_BUCKET,
          },
          {
            path: `${USER_A_UUID}/${PROJECT_B_UUID}/a1b2c3_valid.pdf`,
            bucket: PDI_STORAGE_BUCKET,
          },
          {
            path: `${USER_A_UUID}/${PROJECT_A_UUID}/sub/a1b2c3_valid.pdf`,
            bucket: PDI_STORAGE_BUCKET,
          },
          {
            path: `${USER_A_UUID}/a1b2c3_valid.pdf`,
            bucket: PDI_STORAGE_BUCKET,
          },
          {
            path: `${USER_A_UUID}/${PROJECT_A_UUID}/..%2fsecret.pdf`,
            bucket: PDI_STORAGE_BUCKET,
          },
          {
            path: `${USER_A_UUID}/${PROJECT_A_UUID}/dir%5csecret.pdf`,
            bucket: PDI_STORAGE_BUCKET,
          },
          {
            path: `${USER_A_UUID}/${PROJECT_A_UUID}/file\u202Efdp.exe.pdf`,
            bucket: PDI_STORAGE_BUCKET,
          },
          {
            path: `${USER_A_UUID}/${PROJECT_A_UUID}/file\u200Bhidden.pdf`,
            bucket: PDI_STORAGE_BUCKET,
          },
          {
            path: `${USER_A_UUID}/${PROJECT_A_UUID}/doc.exe.pdf`,
            bucket: PDI_STORAGE_BUCKET,
          },
          {
            path: ` ${USER_A_UUID}/${PROJECT_A_UUID}/leading-space.pdf`,
            bucket: PDI_STORAGE_BUCKET,
          },
        ]) {
          expect(() =>
            assertCanonicalProjectStorageObjectPath(
              badCanonicalCase.path,
              USER_A_UUID,
              PROJECT_A_UUID,
              badCanonicalCase.bucket
            )
          ).toThrow(/Forbidden|forbidden executable/i);
        }

        // Tentative de génération d'URL signée ou de suppression sur une ligne project_files dont storage_path pointe vers le répertoire d'un autre utilisateur -> 403 storage/invalid-storage-path
        const tamperedFileId = "file-tampered-path-999";
        projectFilesTable.set(tamperedFileId, {
          id: tamperedFileId,
          project_id: PROJECT_A_UUID,
          owner_id: USER_A_UUID,
          file_kind: "storage_file",
          name: "stolen.pdf",
          mime_type: "application/pdf",
          storage_bucket: PDI_STORAGE_BUCKET,
          storage_path: `${USER_B_UUID}/${PROJECT_B_UUID}/secret-b.pdf`,
          status: "draft",
        });

        const tamperedSignedRes = await fetch(
          `${base}/api/files/${encodeURIComponent(tamperedFileId)}/signed-url`,
          {
            headers: { Authorization: `Bearer ${userAJwt}` },
          }
        );
        expect(tamperedSignedRes.status).toBe(403);

        const tamperedDeleteRes = await fetch(
          `${base}/api/files/${encodeURIComponent(tamperedFileId)}`,
          {
            method: "DELETE",
            headers: { Authorization: `Bearer ${userAJwt}` },
          }
        );
        expect(tamperedDeleteRes.status).toBe(403);
        projectFilesTable.delete(tamperedFileId);

        //    c-bis) MIG-06-REMOTE-ALIGNMENT-08 & 09 (Section 2 — P0) :
        //           Vérifie la machine à états idempotente (`active` -> `deletion_pending` -> `deleted`) lors d'une panne réseau Storage
        const compFileId = String(binaryStreamJson.file.id);
        const compStoragePath = String(binaryStreamJson.file.storage_path);
        expect(projectFilesTable.has(compFileId)).toBe(true);
        expect(projectFilesTable.get(compFileId)?.deletion_state).toBe("active");
        expect(storageObjectsSet.has(compStoragePath)).toBe(true);

        // Simule une panne réseau ambiguë de storage.remove() lors de DELETE /api/files/:id :
        // la ligne passe en `deletion_pending` (JAMAIS réactivée en `active`) et attend une nouvelle tentative ou la réconciliation.
        const failingRemoveAdminClient = {
          ...mockSupabaseAdmin,
          storage: {
            from() {
              return {
                async remove() {
                  return { data: null, error: { statusCode: 503, message: "Simulated Storage network failure" } };
                },
              };
            },
          },
        } as any;
        const compensatingStorageService = createSupabaseStorageService(
          failingRemoveAdminClient,
          { PDI_UPLOAD_TARGET: "hostinger_kvm2" }
        );
        await expect(
          compensatingStorageService.deleteProjectFile(USER_A_UUID, compFileId, false, PROJECT_A_UUID)
        ).rejects.toThrow(StorageDeletionPendingError);

        // Après l'échec ambigu, l'enregistrement est conservé en `deletion_pending` (masqué des lectures/téléchargements, jamais orphelin)
        expect(projectFilesTable.get(compFileId)?.deletion_state).toBe("deletion_pending");
        expect(projectFilesTable.get(compFileId)?.deletion_attempts).toBe(1);
        expect(storageObjectsSet.has(compStoragePath)).toBe(true);

        // Un fichier en `deletion_pending` ne peut plus générer d'URL signée (404)
        const pendingSignedRes = await fetch(
          `${base}/api/files/${encodeURIComponent(compFileId)}/signed-url`,
          { headers: { Authorization: `Bearer ${userAJwt}` } }
        );
        expect(pendingSignedRes.status).toBe(404);

        // Nouvelle tentative idempotente via DELETE /api/files/:id après rétablissement Storage -> 200 OK, transition `deletion_pending` -> `deleted`
        const cleanDeleteRes = await fetch(
          `${base}/api/files/${encodeURIComponent(compFileId)}?projectId=${encodeURIComponent(PROJECT_A_UUID)}`,
          {
            method: "DELETE",
            headers: { Authorization: `Bearer ${userAJwt}` },
          }
        );
        expect(cleanDeleteRes.status).toBe(200);
        const cleanDeleteJson = await cleanDeleteRes.json();
        expect(cleanDeleteJson.ok).toBe(true);
        expect(cleanDeleteJson.deleted).toBe(true);
        expect(cleanDeleteJson.state).toBe("deleted");
        expect(projectFilesTable.get(compFileId)?.deletion_state).toBe("deleted");
        expect(storageObjectsSet.has(compStoragePath)).toBe(false);

        //    d) SVG avec référence externe (<use href="https://...">) -> 400 storage/validation-error
        const externalRefSvgRes = await fetch(`${base}/api/files`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${userAJwt}`,
          },
          body: JSON.stringify({
            projectId: PROJECT_A_UUID,
            fileName: "ext-ref.svg",
            mimeType: "image/svg+xml",
            contentBase64: Buffer.from(
              '<svg xmlns="http://www.w3.org/2000/svg"><use href="https://evil.example.com/payload.svg#icon"/></svg>',
              "utf8"
            ).toString("base64"),
          }),
        });
        expect(externalRefSvgRes.status).toBe(400);
        expect((await externalRefSvgRes.json()).code).toBe("storage/validation-error");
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

        -- Simule l'état initial Supabase distant de public.rls_auto_enable() et du trigger événementiel ensure_rls
        CREATE OR REPLACE FUNCTION public.rls_auto_enable()
        RETURNS event_trigger
        LANGUAGE plpgsql
        SECURITY DEFINER
        SET search_path = pg_catalog
        AS $rls_fn$
        DECLARE
          cmd record;
        BEGIN
          FOR cmd IN
            SELECT *
            FROM pg_event_trigger_ddl_commands()
            WHERE command_tag IN ('CREATE TABLE', 'CREATE TABLE AS', 'SELECT INTO')
              AND object_type IN ('table', 'partitioned table')
          LOOP
            IF cmd.schema_name IS NOT NULL AND cmd.schema_name IN ('public') THEN
              BEGIN
                EXECUTE format('alter table if exists %s enable row level security', cmd.object_identity);
              EXCEPTION
                WHEN OTHERS THEN
                  NULL;
              END;
            END IF;
          END LOOP;
        END;
        $rls_fn$;

        GRANT EXECUTE ON FUNCTION public.rls_auto_enable() TO PUBLIC, anon, authenticated;
        CREATE EVENT TRIGGER ensure_rls ON ddl_command_end EXECUTE FUNCTION public.rls_auto_enable();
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

      const phase2Consolidated = fs.readFileSync(
        path.join(
          ROOT_DIR,
          "supabase/migrations/20261130000100_mig06_phase2_remote_alignment_final.sql"
        ),
        "utf8"
      );
      await db.exec(phase2Consolidated);
      await db.exec(phase2Consolidated);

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

    it("MIG-06-REMOTE-ALIGNMENT-05, 07 & 08 : aligne les 13 types MIME dans storage.buckets, bloque 100 % des INSERT, UPDATE et DELETE directs clients (authenticated/anon) sur storage.objects, et vérifie la compatibilité du trigger guard_project_file_immutability() avec les 5 catégories de fichiers", async () => {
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

      // 2. Vérifie que 20261129000100 (archivé dans supabase/migrations_archive/) ne contient AUCUNE boucle de modification automatique de rls_auto_enable
      const alignmentMigrationSql = fs.readFileSync(
        path.join(
          ROOT_DIR,
          "supabase/migrations_archive/20261129000100_mig06_remote_alignment_and_advisor_hardening.sql"
        ),
        "utf8"
      );
      expect(alignmentMigrationSql).not.toMatch(/ALTER\s+FUNCTION[^;]*rls_auto_enable/i);
      expect(alignmentMigrationSql).not.toMatch(/REVOKE\s+EXECUTE\s+ON\s+FUNCTION[^;]*rls_auto_enable/i);

      // 3. MIG-06-REMOTE-ALIGNMENT-07 & 08 : TOUT upload direct (INSERT) sur storage.objects avec un JWT utilisateur (role = 'authenticated')
      //    est STRICTEMENT BLOQUÉ (permission denied ou RLS) — même si l'utilisateur est propriétaire du projet (User A) !
      await setSession("authenticated", USER_A_UUID);
      for (const directClientUploadAttempt of [
        `${USER_A_UUID}/${PROJECT_A_UUID}/a1b2c3_piping-plan.dxf`,
        `${USER_A_UUID}/${PROJECT_A_UUID}/a1b2c3_valid-spec.pdf`,
        `${USER_A_UUID}/${PROJECT_A_UUID}/payload.exe`,
        `${USER_A_UUID}/${PROJECT_A_UUID}/doc.exe.json`,
        `${USER_B_UUID}/${PROJECT_A_UUID}/cross-owner.dxf`,
      ]) {
        await expect(
          db.query(
            `INSERT INTO storage.objects (bucket_id, name, owner)
             VALUES ('pdi-project-files', $1, $2)`,
            [directClientUploadAttempt, USER_A_UUID]
          )
        ).rejects.toThrow(/row-level security policy|permission denied/i);
      }

      // 4. User B (non membre) et Viewer (lecture seule) sont également bloqués en INSERT direct sur storage.objects
      await setSession("authenticated", USER_B_UUID);
      await expect(
        db.query(
          `INSERT INTO storage.objects (bucket_id, name, owner)
           VALUES ('pdi-project-files', $1, $2)`,
          [`${USER_B_UUID}/${PROJECT_A_UUID}/hijack-plan.dxf`, USER_B_UUID]
        )
      ).rejects.toThrow(/row-level security policy|permission denied/i);

      await setSession("authenticated", USER_VIEWER_UUID);
      await expect(
        db.query(
          `INSERT INTO storage.objects (bucket_id, name, owner)
           VALUES ('pdi-project-files', $1, $2)`,
          [`${USER_VIEWER_UUID}/${PROJECT_A_UUID}/viewer-write.dxf`, USER_VIEWER_UUID]
        )
      ).rejects.toThrow(/row-level security policy|permission denied/i);

      // 5. MIG-06-REMOTE-ALIGNMENT-08 (Section 3 — Compatibilité des 5 catégories de fichiers avec guard_project_file_immutability()) :
      //    a) `storage_file` : création ou modification directe par un client `authenticated` est STRICTEMENT BLOQUÉE (42501)
      await setSession("authenticated", USER_A_UUID);
      await expect(
        db.query(
          `INSERT INTO public.project_files (project_id, owner_id, file_kind, name, mime_type, storage_bucket, storage_path, status)
           VALUES ($1, $2, 'storage_file', 'bypass.pdf', 'application/pdf', 'pdi-project-files', $3, 'draft')`,
          [PROJECT_A_UUID, USER_A_UUID, `${USER_A_UUID}/${PROJECT_A_UUID}/bypass.pdf`]
        )
      ).rejects.toThrow(/storage_file metadata and storage paths can only be registered by the server upload endpoint/i);

      // Création légitime d'un `storage_file` par le serveur (`service_role`) puis tentative de modification par le client (`authenticated`) -> BLOQUÉE
      await setSession("service_role", null);
      const validSha256Hex = crypto.createHash("sha256").update("server-file-pdf").digest("hex");
      const serverCreatedStorageFile = await db.query<{ id: string }>(
        `INSERT INTO public.project_files (
          project_id, owner_id, file_kind, name, mime_type, size_bytes, storage_bucket, storage_path, checksum_sha256, status
        ) VALUES ($1, $2, 'storage_file', 'server-file.pdf', 'application/pdf', 2048, 'pdi-project-files', $3, $4, 'draft')
        RETURNING id`,
        [
          PROJECT_A_UUID,
          USER_A_UUID,
          `${USER_A_UUID}/${PROJECT_A_UUID}/a1b2c3_server-file.pdf`,
          validSha256Hex,
        ]
      );
      const serverStorageFileId = serverCreatedStorageFile.rows[0].id;

      await setSession("authenticated", USER_A_UUID);
      await expect(
        db.query(
          `UPDATE public.project_files SET size_bytes = 9999 WHERE id = $1`,
          [serverStorageFileId]
        )
      ).rejects.toThrow(/storage_file metadata, storage_path, and checksums are immutable for client requests/i);
      await expect(
        db.query(
          `UPDATE public.project_files SET storage_path = $1 WHERE id = $2`,
          [`${USER_A_UUID}/${PROJECT_A_UUID}/a1b2c3_tampered.pdf`, serverStorageFileId]
        )
      ).rejects.toThrow(/storage_file metadata, storage_path, and checksums are immutable for client requests/i);

      //    b) Les 4 autres catégories (`drive_file`, `isometric`, `cad_export`, `attachment`) peuvent être créées et mises à jour
      //       (y compris `size_bytes`, `size_label`, `name`, `status`, `data_json`) par un éditeur authentifié (`User A`),
      //       tout en interdisant de les convertir en `storage_file` ou d'y injecter un `storage_path` !
      for (const nonStorageKind of ["drive_file", "isometric", "cad_export", "attachment"] as const) {
        const insertedNonStorage = await db.query<{ id: string; size_bytes: string }>(
          `INSERT INTO public.project_files (
            project_id, owner_id, file_kind, name, mime_type, size_bytes, size_label, status, data_json
          ) VALUES ($1, $2, $3, $4, 'application/json', 1024, '1 KB', 'draft', '{"rev":1}'::jsonb)
          RETURNING id, size_bytes::text`,
          [PROJECT_A_UUID, USER_A_UUID, nonStorageKind, `test-${nonStorageKind}.json`]
        );
        expect(insertedNonStorage.rows).toHaveLength(1);
        const rowId = insertedNonStorage.rows[0].id;

        // Mise à jour légitime de size_bytes, size_label, status et data_json sur cette catégorie -> AUTORISÉE
        const updatedNonStorage = await db.query<{ size_bytes: string; status: string }>(
          `UPDATE public.project_files
           SET size_bytes = 4096, size_label = '4 KB', status = 'approved', data_json = '{"rev":2}'::jsonb
           WHERE id = $1
           RETURNING size_bytes::text, status`,
          [rowId]
        );
        expect(updatedNonStorage.rows).toHaveLength(1);
        expect(Number(updatedNonStorage.rows[0].size_bytes)).toBe(4096);
        expect(updatedNonStorage.rows[0].status).toBe("approved");

        // Tentative d'injecter un storage_path ou de basculer file_kind vers 'storage_file' sur cette ligne -> BLOQUÉE
        await expect(
          db.query(
            `UPDATE public.project_files SET storage_path = $1 WHERE id = $2`,
            [`${USER_A_UUID}/${PROJECT_A_UUID}/a1b2c3_injected.pdf`, rowId]
          )
        ).rejects.toThrow(/storage_file metadata, storage_path, and checksums are immutable for client requests/i);

        await expect(
          db.query(
            `UPDATE public.project_files SET file_kind = 'storage_file' WHERE id = $1`,
            [rowId]
          )
        ).rejects.toThrow(/storage_file metadata, storage_path, and checksums are immutable for client requests/i);
      }

      // 6. Seul le serveur (service_role) peut insérer l'objet validé dans storage.objects
      await setSession("service_role", null);
      const serverStorageInsert = await db.query<{ name: string }>(
        `INSERT INTO storage.objects (bucket_id, name, owner)
         VALUES ('pdi-project-files', $1, $2)
         RETURNING name`,
        [`${USER_A_UUID}/${PROJECT_A_UUID}/a1b2c3_piping-plan.dxf`, USER_A_UUID]
      );
      expect(serverStorageInsert.rows).toHaveLength(1);

      // 7. Tentative d'écrasement (UPDATE) direct de l'objet existant par User A (authenticated) -> BLOQUÉ (permission denied ou 0 ligne)
      await setSession("authenticated", USER_A_UUID);
      await expect(
        db.query(
          `UPDATE storage.objects
           SET name = $1
           WHERE name = $2`,
          [
            `${USER_A_UUID}/${PROJECT_A_UUID}/a1b2c3_overwritten.dxf`,
            `${USER_A_UUID}/${PROJECT_A_UUID}/a1b2c3_piping-plan.dxf`,
          ]
        )
      ).rejects.toThrow(/permission denied|row-level security/i);

      // 8. MIG-06-REMOTE-ALIGNMENT-08 (Section 2 — P0) :
      //    Tentative de SUPPRESSION DIRECTE (DELETE) dans storage.objects par un utilisateur authentifié
      //    (même par le propriétaire User A !) -> STRICTEMENT REFUSÉE !
      await setSession("authenticated", USER_A_UUID);
      await expect(
        db.query(
          `DELETE FROM storage.objects WHERE bucket_id = 'pdi-project-files' AND name = $1`,
          [`${USER_A_UUID}/${PROJECT_A_UUID}/a1b2c3_piping-plan.dxf`]
        )
      ).rejects.toThrow(/permission denied|row-level security/i);

      // Vérifie que l'objet est toujours intact après la tentative de suppression directe par User A
      const ownerSelect = await db.query(
        `SELECT name FROM storage.objects WHERE bucket_id = 'pdi-project-files'`
      );
      expect(ownerSelect.rows).toHaveLength(1);

      // Viewer (membre du projet) peut lire l'objet mais ne peut PAS le supprimer directement
      await setSession("authenticated", USER_VIEWER_UUID);
      const viewerSelect = await db.query(
        `SELECT name FROM storage.objects WHERE bucket_id = 'pdi-project-files'`
      );
      expect(viewerSelect.rows).toHaveLength(1);

      await expect(
        db.query(`DELETE FROM storage.objects WHERE bucket_id = 'pdi-project-files'`)
      ).rejects.toThrow(/permission denied|row-level security/i);

      // User B (non membre) ne voit aucun objet de PROJECT_A_UUID (SELECT = 0) et ne peut PAS supprimer
      await setSession("authenticated", USER_B_UUID);
      const userBSelect = await db.query(
        `SELECT name FROM storage.objects WHERE bucket_id = 'pdi-project-files'`
      );
      expect(userBSelect.rows).toHaveLength(0);

      await expect(
        db.query(`DELETE FROM storage.objects WHERE bucket_id = 'pdi-project-files'`)
      ).rejects.toThrow(/permission denied|row-level security/i);

      // Seul service_role (via DELETE /api/files/:id) peut supprimer l'objet dans storage.objects
      await setSession("service_role", null);
      const serverDelete = await db.query<{ name: string }>(
        `DELETE FROM storage.objects WHERE bucket_id = 'pdi-project-files' AND name = $1 RETURNING name`,
        [`${USER_A_UUID}/${PROJECT_A_UUID}/a1b2c3_piping-plan.dxf`]
      );
      expect(serverDelete.rows).toHaveLength(1);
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

    it("MIG-06-REMOTE-ALIGNMENT-06 & 08 (Sections 2 à 9 — Verrouillage des diagnostics PASS / FAIL / NOT_VERIFIABLE, 17 tables, 20 signatures regprocedure + owner, 4 politiques Storage avec DELETE réservé à service_role, privilèges directs INSERT/UPDATE/DELETE révoqués et tests négatifs anti-faux-PASS)", async () => {
      await setSession("service_role", null);

      // 1. Alignement canonique exact : 21 extensions métier autorisées, 44 extensions exécutables/scripts interdites, 13 MIME types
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

      // Requête SQL de diagnostic post-migration verrouillée (MIG-06-REMOTE-ALIGNMENT-08 Section 6)
      // Distingue explicitement PASS, FAIL et NOT_VERIFIABLE (jamais PASS si un catalogue ou une table n'est pas accessible).
      const lockedDiagnosticSql = `
        WITH catalog_access AS (
          SELECT
            has_table_privilege(current_user, 'pg_catalog.pg_policies', 'SELECT')
            AND has_table_privilege(current_user, 'pg_catalog.pg_proc', 'SELECT')
            AND has_table_privilege(current_user, 'pg_catalog.pg_class', 'SELECT')
            AND to_regclass('storage.objects') IS NOT NULL
            AND to_regclass('storage.buckets') IS NOT NULL
            AND has_table_privilege(current_user, 'storage.buckets', 'SELECT') AS can_verify_storage,
            to_regclass('auth.users') IS NOT NULL
            AND has_table_privilege(current_user, 'auth.users', 'SELECT') AS can_verify_auth_users
        ),
        expected_tables(tablename, origin_migration) AS (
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
               AND pg_catalog.pg_get_userbyid(p.proowner) IN ('postgres', 'supabase_admin')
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
        expected_storage_policies(policyname, expected_cmd, expected_roles, expected_qual, expected_with_check) AS (
          VALUES
            (
              'pdi_storage_select_owner_or_super_admin',
              'SELECT',
              '{authenticated}',
              $pol$(bucket_id = 'pdi-project-files') AND ((CASE WHEN (split_part(name, '/', 2) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') THEN public.is_project_member((split_part(name, '/', 2))::uuid) ELSE false END) OR public.is_super_admin())$pol$,
              NULL
            ),
            (
              'pdi_storage_insert_owner_prefix_only',
              'INSERT',
              '{service_role}',
              NULL,
              $pol$(bucket_id = 'pdi-project-files') AND public.is_service_role() AND (position('..' in name) = 0) AND (split_part(name, '/', 1) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') AND (split_part(name, '/', 2) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') AND (split_part(name, '/', 3) <> '') AND (split_part(name, '/', 4) = '') AND (split_part(name, '/', 3) ~* '^[a-zA-Z0-9_-]+(\\.[a-zA-Z0-9_-]+)*\\.(json|pdf|zip|dxf|dwg|pcf|iso|stp|step|igs|iges|ifc|kml|kmz|txt|csv|png|jpg|jpeg|svg|webp)$') AND (split_part(name, '/', 3) !~* '\\.(exe|dll|so|dylib|msi|apk|bat|cmd|sh|bash|ps1|vbs|vbe|js|jsx|ts|tsx|mjs|cjs|html|htm|xhtml|shtml|php|phtml|py|rb|pl|jar|war|com|scr|pif|hta|cpl|reg|inf|scf|lnk|jsp|asp|aspx|cgi|wasm)(\\.|$)')$pol$
            ),
            (
              'pdi_storage_update_owner_prefix_only',
              'UPDATE',
              '{service_role}',
              $pol$(bucket_id = 'pdi-project-files') AND public.is_service_role()$pol$,
              $pol$(bucket_id = 'pdi-project-files') AND public.is_service_role() AND (position('..' in name) = 0) AND (split_part(name, '/', 1) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') AND (split_part(name, '/', 2) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') AND (split_part(name, '/', 3) <> '') AND (split_part(name, '/', 4) = '') AND (split_part(name, '/', 3) ~* '^[a-zA-Z0-9_-]+(\\.[a-zA-Z0-9_-]+)*\\.(json|pdf|zip|dxf|dwg|pcf|iso|stp|step|igs|iges|ifc|kml|kmz|txt|csv|png|jpg|jpeg|svg|webp)$') AND (split_part(name, '/', 3) !~* '\\.(exe|dll|so|dylib|msi|apk|bat|cmd|sh|bash|ps1|vbs|vbe|js|jsx|ts|tsx|mjs|cjs|html|htm|xhtml|shtml|php|phtml|py|rb|pl|jar|war|com|scr|pif|hta|cpl|reg|inf|scf|lnk|jsp|asp|aspx|cgi|wasm)(\\.|$)')$pol$
            ),
            (
              'pdi_storage_delete_owner_or_super_admin',
              'DELETE',
              '{service_role}',
              $pol$(bucket_id = 'pdi-project-files') AND public.is_service_role()$pol$,
              NULL
            )
        ),
        normalized_storage_policies AS (
          SELECT
            esp.policyname,
            esp.expected_cmd,
            esp.expected_roles,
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
              WHEN nsp.permissive <> 'PERMISSIVE' OR nsp.roles_txt <> nsp.expected_roles OR nsp.cmd <> nsp.expected_cmd THEN 'FAIL'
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
            AND bool_and(policy_verdict = 'PASS')
            AND (
              SELECT count(*) = 4
              FROM pg_catalog.pg_policies p_all
              WHERE p_all.schemaname = 'storage'
                AND p_all.tablename = 'objects'
            ) AS ok
          FROM per_storage_policy_audit
        ),
        no_direct_client_mutation_policy_check AS (
          SELECT
            count(*) = 0 AS ok
          FROM pg_catalog.pg_policies pol
          WHERE pol.schemaname = 'storage'
            AND pol.tablename = 'objects'
            AND (
              (pol.cmd IN ('INSERT', 'UPDATE', 'DELETE', 'ALL') AND pol.roles && ARRAY['public', 'anon', 'authenticated']::name[])
              OR pol.policyname NOT IN (
                'pdi_storage_select_owner_or_super_admin',
                'pdi_storage_insert_owner_prefix_only',
                'pdi_storage_update_owner_prefix_only',
                'pdi_storage_delete_owner_or_super_admin'
              )
            )
        ),
        no_excessive_storage_privileges_check AS (
          SELECT
            (
              SELECT
                (c.relacl IS NULL OR array_to_string(c.relacl, ',') !~ '(^|,)=[^/]*[arwdDxt]')
              FROM pg_catalog.pg_class c
              JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
              WHERE n.nspname = 'storage' AND c.relname = 'objects'
            )
            AND NOT has_table_privilege('anon', 'storage.objects', 'SELECT')
            AND NOT has_table_privilege('anon', 'storage.objects', 'INSERT')
            AND NOT has_table_privilege('anon', 'storage.objects', 'UPDATE')
            AND NOT has_table_privilege('anon', 'storage.objects', 'DELETE')
            AND NOT has_table_privilege('anon', 'storage.objects', 'TRUNCATE')
            AND NOT has_table_privilege('authenticated', 'storage.objects', 'INSERT')
            AND NOT has_table_privilege('authenticated', 'storage.objects', 'UPDATE')
            AND NOT has_table_privilege('authenticated', 'storage.objects', 'DELETE')
            AND NOT has_table_privilege('authenticated', 'storage.objects', 'TRUNCATE')
            AND NOT has_table_privilege('authenticated', 'storage.objects', 'TRIGGER')
            AND NOT has_table_privilege('authenticated', 'storage.objects', 'REFERENCES')
            AND has_table_privilege('service_role', 'storage.objects', 'SELECT')
            AND has_table_privilege('service_role', 'storage.objects', 'INSERT')
            AND has_table_privilege('service_role', 'storage.objects', 'UPDATE')
            AND has_table_privilege('service_role', 'storage.objects', 'DELETE') AS ok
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
        SELECT 'STORAGE_BUCKET_13_EXACT_MIMES',
          CASE
            WHEN NOT (SELECT can_verify_storage FROM catalog_access) THEN 'NOT_VERIFIABLE'
            WHEN ok THEN 'PASS'
            ELSE 'FAIL'
          END
        FROM bucket_check
        UNION ALL
        SELECT 'STORAGE_OBJECTS_4_NORMALIZED_HARDENED_POLICIES',
          CASE
            WHEN NOT (SELECT can_verify_storage FROM catalog_access) THEN 'NOT_VERIFIABLE'
            WHEN ok THEN 'PASS'
            ELSE 'FAIL'
          END
        FROM storage_policies_summary
        UNION ALL
        SELECT 'NO_DIRECT_CLIENT_STORAGE_MUTATION_POLICY',
          CASE
            WHEN NOT (SELECT can_verify_storage FROM catalog_access) THEN 'NOT_VERIFIABLE'
            WHEN ok THEN 'PASS'
            ELSE 'FAIL'
          END
        FROM no_direct_client_mutation_policy_check
        UNION ALL
        SELECT 'NO_EXCESSIVE_STORAGE_OBJECTS_PRIVILEGES',
          CASE
            WHEN NOT (SELECT can_verify_storage FROM catalog_access) THEN 'NOT_VERIFIABLE'
            WHEN ok THEN 'PASS'
            ELSE 'FAIL'
          END
        FROM no_excessive_storage_privileges_check
        UNION ALL
        SELECT 'SUPER_ADMIN_IMMUTABLE_INTEGRITY',
          CASE
            WHEN NOT (SELECT can_verify_auth_users FROM catalog_access) THEN 'NOT_VERIFIABLE'
            WHEN ok THEN 'PASS'
            ELSE 'FAIL'
          END
        FROM super_admin_check;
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
        { check_id: "NO_DIRECT_CLIENT_STORAGE_MUTATION_POLICY", verdict: "PASS" },
        { check_id: "NO_EXCESSIVE_STORAGE_OBJECTS_PRIVILEGES", verdict: "PASS" },
        { check_id: "SUPER_ADMIN_IMMUTABLE_INTEGRITY", verdict: "PASS" },
      ]);

      // =====================================================================
      // SECTION 9 — TESTS NÉGATIFS OBLIGATOIRES (DÉTECTION DES FAUX PASS)
      // Chaque altération est exécutée dans un bloc SAVEPOINT puis ROLLBACK
      // afin de prouver que le diagnostic bascule immédiatement en FAIL ou NOT_VERIFIABLE.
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

      // Test négatif 4 : Politique Storage autorisant un DELETE direct client (TO authenticated) ou une politique permissive additionnelle (FOR ALL) -> FAIL
      await db.exec(`
        BEGIN;
        DROP POLICY pdi_storage_delete_owner_or_super_admin ON storage.objects;
        CREATE POLICY pdi_storage_delete_owner_or_super_admin
          ON storage.objects FOR DELETE TO authenticated
          USING (bucket_id = 'pdi-project-files');
      `);
      try {
        const resDirectDeletePolicy = await db.query<{ check_id: string; verdict: string }>(
          lockedDiagnosticSql
        );
        const polRow = resDirectDeletePolicy.rows.find(
          (r) => r.check_id === "STORAGE_OBJECTS_4_NORMALIZED_HARDENED_POLICIES"
        );
        const noDirectRow = resDirectDeletePolicy.rows.find(
          (r) => r.check_id === "NO_DIRECT_CLIENT_STORAGE_MUTATION_POLICY"
        );
        expect(polRow?.verdict).toBe("FAIL");
        expect(noDirectRow?.verdict).toBe("FAIL");
      } finally {
        await db.exec("ROLLBACK;");
      }

      // Test négatif 4b : Privilège direct DELETE réaccordé à `authenticated` sur `storage.objects` -> NO_EXCESSIVE_STORAGE_OBJECTS_PRIVILEGES = FAIL
      await db.exec(`
        BEGIN;
        GRANT DELETE ON TABLE storage.objects TO authenticated;
      `);
      try {
        const resExcessiveGrant = await db.query<{ check_id: string; verdict: string }>(
          lockedDiagnosticSql
        );
        const privRow = resExcessiveGrant.rows.find(
          (r) => r.check_id === "NO_EXCESSIVE_STORAGE_OBJECTS_PRIVILEGES"
        );
        expect(privRow?.verdict).toBe("FAIL");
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

    it("MIG-06-REMOTE-ALIGNMENT-09 (Sections 5, 6, 7 & 8.4) : vérifie les 57 politiques RLS exactes des 17 tables public.*, les privilèges détaillés de storage.objects, le verrouillage BEFORE DELETE sur storage_file, l'idempotence de 20261129000300, tous les tests négatifs RLS et le verdict NOT_VERIFIABLE", async () => {
      await setSession("service_role", null);

      // 1. Spécification complète : exactement 55 politiques couvrant les 17 tables public.* (après suppression de notifications_insert_admin_or_self et profiles_select_admin_support_readonly)
      expect(EXPECTED_17_TABLES_RLS_SPEC.length).toBe(55);
      const distinctTablesInSpec = new Set(EXPECTED_17_TABLES_RLS_SPEC.map((p) => p.tablename));
      expect(distinctTablesInSpec.size).toBe(17);

      // 2. Réexécution idempotente de la migration Phase 2 consolidée 20261130000100 + correctifs MIG-06 FIX-03 (20261130000200) et FIX-04 (20261130000300)
      const mig06Phase2Consolidated = fs.readFileSync(
        path.join(
          ROOT_DIR,
          "supabase/migrations/20261130000100_mig06_phase2_remote_alignment_final.sql"
        ),
        "utf8"
      );
      const mig06Fix03Sql = fs.readFileSync(
        path.join(
          ROOT_DIR,
          "supabase/migrations/20261130000200_mig06_fix03_support_profiles_view_security_invoker.sql"
        ),
        "utf8"
      );
      const mig06Fix04Sql = fs.readFileSync(
        path.join(
          ROOT_DIR,
          "supabase/migrations/20261130000300_mig06_fix04_support_profiles_rpc_service_role_guard.sql"
        ),
        "utf8"
      );
      await db.exec(mig06Phase2Consolidated);
      await db.exec(mig06Phase2Consolidated);
      await db.exec(mig06Fix03Sql);
      await db.exec(mig06Fix03Sql);
      await db.exec(mig06Fix04Sql);
      await db.exec(mig06Fix04Sql);

      // 3. Exécution du diagnostic complet exact (10 contrôles stricts PASS / FAIL / NOT_VERIFIABLE)
      const exactDiagSql = buildStrictReadOnlySecurityDiagnosticSql();
      const diagRes = await db.query<{ check_id: string; verdict: string }>(exactDiagSql);
      expect(diagRes.rows).toEqual([
        { check_id: "ALL_17_PUBLIC_TABLES_AND_FORCED_RLS", verdict: "PASS" },
        { check_id: "EXACT_57_PUBLIC_RLS_POLICIES_SPEC_MATCH", verdict: "PASS" },
        { check_id: "ALL_20_FUNCTIONS_EXACT_REGPROCEDURE_SIGNATURES", verdict: "PASS" },
        { check_id: "SINGLE_EXACT_5_VALUE_FILE_KIND_CHECK_CONSTRAINT", verdict: "PASS" },
        { check_id: "PROJECT_FILES_DELETION_STATE_LIFECYCLE_CONSTRAINT", verdict: "PASS" },
        { check_id: "STORAGE_BUCKET_13_EXACT_MIMES", verdict: "PASS" },
        { check_id: "STORAGE_OBJECTS_4_NORMALIZED_HARDENED_POLICIES", verdict: "PASS" },
        { check_id: "NO_DIRECT_CLIENT_STORAGE_MUTATION_POLICY", verdict: "PASS" },
        { check_id: "NO_EXCESSIVE_STORAGE_OBJECTS_PRIVILEGES", verdict: "PASS" },
        { check_id: "SUPER_ADMIN_IMMUTABLE_INTEGRITY", verdict: "PASS" },
      ]);

      // 4. Diagnostic détaillé des privilèges et politiques de storage.objects (Section 6)
      const storagePrivDetail = await db.query<{
        table_owner: string;
        rls_enabled: boolean;
        policy_count: string;
        public_has_any_privilege: boolean;
        anon_select: boolean;
        anon_insert: boolean;
        anon_update: boolean;
        anon_delete: boolean;
        authenticated_select: boolean;
        authenticated_insert: boolean;
        authenticated_update: boolean;
        authenticated_delete: boolean;
        authenticated_truncate: boolean;
        authenticated_trigger: boolean;
        authenticated_references: boolean;
        service_role_select: boolean;
        service_role_insert: boolean;
        service_role_update: boolean;
        service_role_delete: boolean;
        client_mutation_policy_count: string;
      }>(STORAGE_OBJECTS_DETAILED_PRIVILEGES_DIAGNOSTIC_SQL);
      expect(storagePrivDetail.rows).toHaveLength(1);
      const priv = storagePrivDetail.rows[0];
      expect(priv.rls_enabled).toBe(true);
      expect(Number(priv.policy_count)).toBe(4);
      expect(priv.public_has_any_privilege).toBe(false);
      expect(priv.anon_select).toBe(false);
      expect(priv.anon_insert).toBe(false);
      expect(priv.anon_update).toBe(false);
      expect(priv.anon_delete).toBe(false);
      expect(priv.authenticated_select).toBe(true);
      expect(priv.authenticated_insert).toBe(false);
      expect(priv.authenticated_update).toBe(false);
      expect(priv.authenticated_delete).toBe(false);
      expect(priv.authenticated_truncate).toBe(false);
      expect(priv.authenticated_trigger).toBe(false);
      expect(priv.authenticated_references).toBe(false);
      expect(priv.service_role_select).toBe(true);
      expect(priv.service_role_insert).toBe(true);
      expect(priv.service_role_update).toBe(true);
      expect(priv.service_role_delete).toBe(true);
      expect(Number(priv.client_mutation_policy_count)).toBe(0);

      // 5. Trigger BEFORE DELETE & deletion_* immutability sur public.project_files (20261129000300) :
      //    - Un client `authenticated` (même propriétaire) NE PEUT PAS supprimer directement un `storage_file` dans project_files
      //    - Un client `authenticated` NE PEUT PAS muter `deletion_state` directement
      //    - Un client `authenticated` PEUT toujours créer, mettre à jour et supprimer les 4 catégories non-Storage (`drive_file`, `isometric`, `cad_export`, `attachment`)
      const sha = crypto.createHash("sha256").update("deletion-guard-test").digest("hex");
      const sfRes = await db.query<{ id: string }>(
        `INSERT INTO public.project_files (
          project_id, owner_id, file_kind, name, mime_type, size_bytes,
          storage_bucket, storage_path, checksum_sha256, status, deletion_state
        ) VALUES ($1, $2, 'storage_file', 'guarded-delete.pdf', 'application/pdf', 1024,
          'pdi-project-files', $3, $4, 'draft', 'active')
        RETURNING id`,
        [PROJECT_A_UUID, USER_A_UUID, `${USER_A_UUID}/${PROJECT_A_UUID}/ab12cd_guarded-delete.pdf`, sha]
      );
      const guardedStorageFileId = sfRes.rows[0].id;

      await setSession("authenticated", USER_A_UUID);
      await expect(
        db.query(`DELETE FROM public.project_files WHERE id = $1`, [guardedStorageFileId])
      ).rejects.toThrow(/storage_file records must be deleted via the server endpoint \/api\/files\/:id/i);

      await expect(
        db.query(`UPDATE public.project_files SET deletion_state = 'deleted' WHERE id = $1`, [
          guardedStorageFileId,
        ])
      ).rejects.toThrow(/deletion lifecycle fields on project_files are reserved to server authority/i);

      // Catégories non-Storage : INSERT + UPDATE + DELETE directs par User A restent pleinement fonctionnels
      const nonStorageIns = await db.query<{ id: string }>(
        `INSERT INTO public.project_files (project_id, owner_id, file_kind, name, mime_type, size_bytes, status)
         VALUES ($1, $2, 'drive_file', 'client-drive-delete-ok.json', 'application/json', 512, 'draft')
         RETURNING id`,
        [PROJECT_A_UUID, USER_A_UUID]
      );
      const driveRowId = nonStorageIns.rows[0].id;
      await expect(
        db.query(`UPDATE public.project_files SET deletion_state = 'deleted' WHERE id = $1`, [
          driveRowId,
        ])
      ).rejects.toThrow(/deletion lifecycle fields on project_files are reserved to server authority/i);

      const deletedDrive = await db.query<{ id: string }>(
        `DELETE FROM public.project_files WHERE id = $1 RETURNING id`,
        [driveRowId]
      );
      expect(deletedDrive.rows).toHaveLength(1);

      // =====================================================================
      // TESTS NÉGATIFS EXACTS RLS & NOT_VERIFIABLE (Section 8.4)
      // =====================================================================
      await setSession("service_role", null);

      // Négatif A : Table manquante -> ALL_17_PUBLIC_TABLES_AND_FORCED_RLS = FAIL & EXACT_57_PUBLIC_RLS_POLICIES_SPEC_MATCH = FAIL
      await db.exec("BEGIN; DROP TABLE public.commercial_visits CASCADE;");
      try {
        const res = await db.query<{ check_id: string; verdict: string }>(exactDiagSql);
        expect(res.rows.find((r) => r.check_id === "ALL_17_PUBLIC_TABLES_AND_FORCED_RLS")?.verdict).toBe("FAIL");
        expect(res.rows.find((r) => r.check_id === "EXACT_57_PUBLIC_RLS_POLICIES_SPEC_MATCH")?.verdict).toBe("FAIL");
      } finally {
        await db.exec("ROLLBACK;");
      }

      // Négatif B : Politique attendue absente -> EXACT_57_PUBLIC_RLS_POLICIES_SPEC_MATCH = FAIL
      await db.exec("BEGIN; DROP POLICY projects_select_member_or_super_admin ON public.projects;");
      try {
        const res = await db.query<{ check_id: string; verdict: string }>(exactDiagSql);
        expect(res.rows.find((r) => r.check_id === "EXACT_57_PUBLIC_RLS_POLICIES_SPEC_MATCH")?.verdict).toBe("FAIL");
      } finally {
        await db.exec("ROLLBACK;");
      }

      // Négatif C : Politique permissive supplémentaire -> EXACT_57_PUBLIC_RLS_POLICIES_SPEC_MATCH = FAIL
      await db.exec(`
        BEGIN;
        CREATE POLICY backdoor_permissive_projects
          ON public.projects FOR ALL TO authenticated
          USING (true) WITH CHECK (true);
      `);
      try {
        const res = await db.query<{ check_id: string; verdict: string }>(exactDiagSql);
        expect(res.rows.find((r) => r.check_id === "EXACT_57_PUBLIC_RLS_POLICIES_SPEC_MATCH")?.verdict).toBe("FAIL");
      } finally {
        await db.exec("ROLLBACK;");
      }

      // Négatif D : Mauvais rôle (TO public au lieu de TO authenticated) -> EXACT_57_PUBLIC_RLS_POLICIES_SPEC_MATCH = FAIL
      await db.exec(`
        BEGIN;
        DROP POLICY project_files_select_member_or_super_admin ON public.project_files;
        CREATE POLICY project_files_select_member_or_super_admin
          ON public.project_files FOR SELECT TO public
          USING (public.is_project_member(project_id) OR public.is_super_admin());
      `);
      try {
        const res = await db.query<{ check_id: string; verdict: string }>(exactDiagSql);
        expect(res.rows.find((r) => r.check_id === "EXACT_57_PUBLIC_RLS_POLICIES_SPEC_MATCH")?.verdict).toBe("FAIL");
      } finally {
        await db.exec("ROLLBACK;");
      }

      // Négatif E : Mauvaise commande (FOR ALL au lieu de FOR SELECT) -> EXACT_57_PUBLIC_RLS_POLICIES_SPEC_MATCH = FAIL
      await db.exec(`
        BEGIN;
        DROP POLICY profiles_select_self_or_super_admin ON public.profiles;
        CREATE POLICY profiles_select_self_or_super_admin
          ON public.profiles FOR ALL TO authenticated
          USING (id = auth.uid() OR public.is_super_admin());
      `);
      try {
        const res = await db.query<{ check_id: string; verdict: string }>(exactDiagSql);
        expect(res.rows.find((r) => r.check_id === "EXACT_57_PUBLIC_RLS_POLICIES_SPEC_MATCH")?.verdict).toBe("FAIL");
      } finally {
        await db.exec("ROLLBACK;");
      }

      // Négatif F : Mauvaise expression USING -> EXACT_57_PUBLIC_RLS_POLICIES_SPEC_MATCH = FAIL
      await db.exec(`
        BEGIN;
        DROP POLICY projects_select_member_or_super_admin ON public.projects;
        CREATE POLICY projects_select_member_or_super_admin
          ON public.projects FOR SELECT TO authenticated
          USING (true);
      `);
      try {
        const res = await db.query<{ check_id: string; verdict: string }>(exactDiagSql);
        expect(res.rows.find((r) => r.check_id === "EXACT_57_PUBLIC_RLS_POLICIES_SPEC_MATCH")?.verdict).toBe("FAIL");
      } finally {
        await db.exec("ROLLBACK;");
      }

      // Négatif G : Mauvaise expression WITH CHECK -> EXACT_57_PUBLIC_RLS_POLICIES_SPEC_MATCH = FAIL
      await db.exec(`
        BEGIN;
        DROP POLICY projects_insert_owner_only ON public.projects;
        CREATE POLICY projects_insert_owner_only
          ON public.projects FOR INSERT TO authenticated
          WITH CHECK (true);
      `);
      try {
        const res = await db.query<{ check_id: string; verdict: string }>(exactDiagSql);
        expect(res.rows.find((r) => r.check_id === "EXACT_57_PUBLIC_RLS_POLICIES_SPEC_MATCH")?.verdict).toBe("FAIL");
      } finally {
        await db.exec("ROLLBACK;");
      }

      // Négatif H : Politique/privilège direct DELETE sur storage.objects -> FAIL
      await db.exec(`
        BEGIN;
        GRANT DELETE ON TABLE storage.objects TO authenticated;
        DROP POLICY pdi_storage_delete_owner_or_super_admin ON storage.objects;
        CREATE POLICY pdi_storage_delete_owner_or_super_admin
          ON storage.objects FOR DELETE TO authenticated
          USING (bucket_id = 'pdi-project-files');
      `);
      try {
        const res = await db.query<{ check_id: string; verdict: string }>(exactDiagSql);
        expect(res.rows.find((r) => r.check_id === "STORAGE_OBJECTS_4_NORMALIZED_HARDENED_POLICIES")?.verdict).toBe("FAIL");
        expect(res.rows.find((r) => r.check_id === "NO_DIRECT_CLIENT_STORAGE_MUTATION_POLICY")?.verdict).toBe("FAIL");
        expect(res.rows.find((r) => r.check_id === "NO_EXCESSIVE_STORAGE_OBJECTS_PRIVILEGES")?.verdict).toBe("FAIL");
      } finally {
        await db.exec("ROLLBACK;");
      }

      // Négatif I : Accès catalogue insuffisant -> NOT_VERIFIABLE (JAMAIS PASS)
      const insufficientCatalogSql = buildStrictReadOnlySecurityDiagnosticSql({
        simulateInsufficientCatalogAccess: true,
      });
      const notVerifiableRes = await db.query<{ check_id: string; verdict: string }>(
        insufficientCatalogSql
      );
      expect(notVerifiableRes.rows.length).toBe(10);
      for (const row of notVerifiableRes.rows) {
        expect(row.verdict, `Expected NOT_VERIFIABLE for ${row.check_id}`).toBe("NOT_VERIFIABLE");
      }
    });
  });

  // =========================================================================
  // MIG-06-REMOTE-ALIGNMENT-09 — TESTS COMPLETS :
  // 1. Machine à états de suppression idempotente, erreurs ambiguës, réconciliation & concurrence
  // 2. Sélection explicite des 3 environnements (`vercel_mvp`, `hostinger_kvm2`, `development`) & rejets de contradictions
  // 3. Streaming binaire réel borné, spool disque 50 Mo, nettoyage sur interruption/dépassement/timeout & concurrence 429
  // =========================================================================
  describe("MIG-06-REMOTE-ALIGNMENT-09 — Garanties Storage, Environnements & Streaming Spool Disque", () => {
    function createIsolatedDeletionHarness() {
      const files = new Map<string, any>();
      const storageObjects = new Set<string>();
      const removeCalls: string[] = [];
      let removeImpl: (paths: string[]) => Promise<{ data?: any; error?: any }> = async (
        paths
      ) => {
        for (const p of paths) {
          removeCalls.push(p);
          if (!storageObjects.has(p)) {
            return { data: null, error: { statusCode: 404, message: "Object not found" } };
          }
          storageObjects.delete(p);
        }
        return { data: paths, error: null };
      };
      let failUpdatePredicate: ((patch: Record<string, any>) => Error | null) | null = null;

      const adminClient = {
        async rpc(fnName: string, args: Record<string, any>) {
          if (fnName === "acquire_project_file_deletion_lease") {
            const fileId = String(args.p_file_id ?? "");
            const actorUserId = String(args.p_actor_user_id ?? "");
            const leaseToken = String(args.p_lease_token ?? "");
            const leaseDurationMs = Number(args.p_lease_duration_ms ?? 60_000);
            const cur = files.get(fileId);
            if (!cur) {
              return { data: { ok: true, outcome: "not_found", attempts: 0, record: null }, error: null };
            }
            if (cur.deletion_state === "deleted") {
              return {
                data: {
                  ok: true,
                  outcome: "already_deleted",
                  attempts: Number(cur.deletion_attempts ?? 0),
                  record: cur,
                },
                error: null,
              };
            }
            const nowMs = Date.now();
            const existingExp =
              typeof cur.deletion_lease_expires_at === "string"
                ? Date.parse(cur.deletion_lease_expires_at)
                : NaN;
            if (
              cur.deletion_state === "deletion_pending" &&
              typeof cur.deletion_lease_token === "string" &&
              cur.deletion_lease_token.length > 0 &&
              cur.deletion_lease_token !== leaseToken &&
              Number.isFinite(existingExp) &&
              existingExp > nowMs
            ) {
              return {
                data: {
                  ok: true,
                  outcome: "in_progress",
                  attempts: Number(cur.deletion_attempts ?? 1),
                  record: cur,
                },
                error: null,
              };
            }
            const nextAttempts = Number(cur.deletion_attempts ?? 0) + 1;
            const patch = {
              deletion_state: "deletion_pending",
              deletion_requested_at: cur.deletion_requested_at || new Date(nowMs).toISOString(),
              deletion_requested_by: cur.deletion_requested_by || actorUserId,
              deletion_attempts: nextAttempts,
              deletion_lease_token: leaseToken,
              deletion_lease_expires_at: new Date(nowMs + leaseDurationMs).toISOString(),
            };
            if (failUpdatePredicate) {
              const err = failUpdatePredicate(patch);
              if (err) return { data: null, error: err };
            }
            const next = { ...cur, ...patch };
            files.set(fileId, next);
            return {
              data: {
                ok: true,
                outcome: "acquired",
                attempts: nextAttempts,
                record: next,
              },
              error: null,
            };
          }
          if (fnName === "complete_project_file_deletion_lease") {
            const fileId = String(args.p_file_id ?? "");
            const leaseToken = String(args.p_lease_token ?? "");
            const cur = files.get(fileId);
            if (!cur || cur.deletion_state === "deleted") {
              return { data: { ok: true, outcome: "already_deleted" }, error: null };
            }
            if (cur.deletion_state !== "deletion_pending" || cur.deletion_lease_token !== leaseToken) {
              return {
                data: { ok: false, outcome: "lease_conflict", code: "DELETION_LEASE_CONFLICT" },
                error: null,
              };
            }
            const patch = {
              deletion_state: "deleted",
              deletion_completed_at: new Date().toISOString(),
              deletion_last_error: null,
              deletion_lease_token: null,
              deletion_lease_expires_at: null,
            };
            if (failUpdatePredicate) {
              const err = failUpdatePredicate(patch);
              if (err) return { data: null, error: err };
            }
            const next = { ...cur, ...patch };
            files.set(fileId, next);
            return { data: { ok: true, outcome: "completed", record: next }, error: null };
          }
          if (fnName === "fail_project_file_deletion_lease") {
            const fileId = String(args.p_file_id ?? "");
            const leaseToken = String(args.p_lease_token ?? "");
            const errorMessage = String(args.p_error_message ?? "");
            const cur = files.get(fileId);
            if (!cur || cur.deletion_state === "deleted") {
              return { data: { ok: false, outcome: "already_deleted" }, error: null };
            }
            if (cur.deletion_state !== "deletion_pending" || cur.deletion_lease_token !== leaseToken) {
              return {
                data: { ok: false, outcome: "lease_conflict", code: "DELETION_LEASE_CONFLICT" },
                error: null,
              };
            }
            const patch = {
              deletion_state: "deletion_pending",
              deletion_last_error: errorMessage.slice(0, 500),
              deletion_lease_token: null,
              deletion_lease_expires_at: null,
            };
            if (failUpdatePredicate) {
              const err = failUpdatePredicate(patch);
              if (err) return { data: null, error: err };
            }
            const next = { ...cur, ...patch };
            files.set(fileId, next);
            return {
              data: {
                ok: true,
                outcome: "recorded_pending",
                attempts: Number(next.deletion_attempts ?? 1),
              },
              error: null,
            };
          }
          if (fnName === "claim_pending_project_file_deletion_batch") {
            const workerPrefix = String(args.p_worker_token_prefix ?? "recon");
            const batchSize = Number(args.p_batch_size ?? 50);
            const minPendingAgeMs = Number(args.p_min_pending_age_ms ?? 0);
            const leaseDurationMs = Number(args.p_lease_duration_ms ?? 60_000);
            const nowMs = Date.now();
            const cutoffIso = new Date(nowMs - minPendingAgeMs).toISOString();
            const leaseExpiresIso = new Date(nowMs + leaseDurationMs).toISOString();
            const claimed: any[] = [];
            for (const cur of files.values()) {
              if (claimed.length >= batchSize) break;
              if (cur.deletion_state !== "deletion_pending") continue;
              if (minPendingAgeMs > 0 && cur.deletion_requested_at && cur.deletion_requested_at > cutoffIso) {
                continue;
              }
              const expMs =
                typeof cur.deletion_lease_expires_at === "string"
                  ? Date.parse(cur.deletion_lease_expires_at)
                  : NaN;
              if (cur.deletion_lease_token && Number.isFinite(expMs) && expMs > nowMs) {
                continue;
              }
              const nextAttempts = Number(cur.deletion_attempts ?? 0) + 1;
              const leaseToken = `${workerPrefix}:${cur.id}:${nextAttempts}`.slice(0, 128);
              const next = {
                ...cur,
                deletion_attempts: nextAttempts,
                deletion_lease_token: leaseToken,
                deletion_lease_expires_at: leaseExpiresIso,
              };
              files.set(cur.id, next);
              claimed.push(next);
            }
            return { data: claimed, error: null };
          }
          return { data: null, error: new Error(`Unknown RPC ${fnName}`) };
        },
        from(table: string) {
          if (table === "projects") {
            return {
              select: () => ({
                eq: (_c: string, id: string) => ({
                  maybeSingle: async () => ({
                    data:
                      id === PROJECT_A_UUID
                        ? { id: PROJECT_A_UUID, owner_id: USER_A_UUID }
                        : id === PROJECT_B_UUID
                          ? { id: PROJECT_B_UUID, owner_id: USER_B_UUID }
                          : null,
                    error: null,
                  }),
                }),
              }),
            };
          }
          if (table === "project_members") {
            return {
              select: () => ({
                eq: (_c1: string, pid: string) => ({
                  eq: (_c2: string, uid: string) => ({
                    maybeSingle: async () => {
                      if (pid === PROJECT_A_UUID && uid === USER_VIEWER_UUID) {
                        return { data: { member_role: "viewer" }, error: null };
                      }
                      if (pid === PROJECT_A_UUID && uid === USER_EDITOR_UUID) {
                        return { data: { member_role: "editor" }, error: null };
                      }
                      return { data: null, error: null };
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
                  maybeSingle: async () => ({
                    data: col === "id" ? files.get(val) ?? null : null,
                    error: null,
                  }),
                  order: () => ({
                    limit: async (n: number) => ({
                      data: [...files.values()].filter((r) => r[col] === val).slice(0, n),
                      error: null,
                    }),
                  }),
                }),
              }),
              update: (patch: Record<string, any>) => ({
                eq: async (_c: string, id: string) => {
                  if (failUpdatePredicate) {
                    const err = failUpdatePredicate(patch);
                    if (err) return { data: null, error: err };
                  }
                  const cur = files.get(id);
                  if (!cur) return { data: null, error: null };
                  const next = { ...cur, ...patch };
                  files.set(id, next);
                  return { data: next, error: null };
                },
              }),
            };
          }
          return { insert: async () => ({ data: null, error: null }) };
        },
        storage: {
          from: () => ({
            remove: (paths: string[]) => removeImpl(paths),
            createSignedUrl: async (p: string) => ({
              data: { signedUrl: `https://signed.local/${p}` },
              error: null,
            }),
          }),
        },
      } as any;

      const seedFile = (id: string, overrides: Record<string, any> = {}) => {
        const storagePath = `${USER_A_UUID}/${PROJECT_A_UUID}/a1b2c3_${id}.pdf`;
        const row = {
          id,
          project_id: PROJECT_A_UUID,
          owner_id: USER_A_UUID,
          file_kind: "storage_file",
          name: `${id}.pdf`,
          mime_type: "application/pdf",
          size_bytes: 2048,
          storage_bucket: PDI_STORAGE_BUCKET,
          storage_path: storagePath,
          status: "draft",
          deletion_state: "active",
          deletion_attempts: 0,
          deletion_requested_at: null,
          deletion_completed_at: null,
          deletion_last_error: null,
          deletion_requested_by: null,
          ...overrides,
        };
        files.set(id, row);
        if (overrides.putInStorage !== false) {
          storageObjects.add(storagePath);
        }
        return row;
      };

      return {
        files,
        storageObjects,
        removeCalls,
        adminClient,
        seedFile,
        setRemoveImpl(fn: typeof removeImpl) {
          removeImpl = fn;
        },
        setFailUpdatePredicate(fn: typeof failUpdatePredicate) {
          failUpdatePredicate = fn;
        },
      };
    }

    it("Section 8.1 (P0) : valide les 10 scénarios applicatifs de suppression idempotente, erreurs ambiguës, réconciliation, concurrence et autorisations", async () => {
      // 1. Classification exacte des réponses Storage
      expect(classifyStorageRemoveOutcome({ data: ["p"], error: null })).toBe("deleted");
      expect(
        classifyStorageRemoveOutcome({ data: null, error: { statusCode: 404, message: "not_found" } })
      ).toBe("already_absent");
      expect(
        classifyStorageRemoveOutcome(null, new Error("ETIMEDOUT: request timed out"))
      ).toBe("ambiguous_error");
      expect(
        classifyStorageRemoveOutcome({ data: null, error: { statusCode: 503, message: "Service Unavailable" } })
      ).toBe("ambiguous_error");
      expect(
        classifyStorageRemoveOutcome({ data: null, error: { statusCode: 403, message: "Invalid bucket policy" } })
      ).toBe("definite_error");

      // 2. Suppression normale (`active` -> `deletion_pending` -> `deleted`)
      {
        const h = createIsolatedDeletionHarness();
        const row = h.seedFile("file-normal");
        const svc = createSupabaseStorageService(h.adminClient, { PDI_UPLOAD_TARGET: "development" });
        const res = await svc.deleteProjectFile(USER_A_UUID, row.id, false, PROJECT_A_UUID);
        expect(res).toEqual({
          found: true,
          deleted: true,
          state: "deleted",
          alreadyDeleted: false,
          storageOutcome: "deleted",
          attempts: 1,
        });
        expect(h.files.get(row.id).deletion_state).toBe("deleted");
        expect(h.files.get(row.id).deletion_completed_at).toBeTruthy();
        expect(h.storageObjects.has(row.storage_path)).toBe(false);
        expect(await svc.listUserFiles(USER_A_UUID, PROJECT_A_UUID, false)).toEqual([]);
        expect(await svc.createSignedDownloadUrl(USER_A_UUID, row.id, false, PROJECT_A_UUID)).toBeNull();
      }

      // 3. Objet Storage déjà absent (404) -> finalisé en `deleted` (`already_absent`)
      {
        const h = createIsolatedDeletionHarness();
        const row = h.seedFile("file-already-absent", { putInStorage: false });
        const svc = createSupabaseStorageService(h.adminClient, { PDI_UPLOAD_TARGET: "development" });
        const res = await svc.deleteProjectFile(USER_A_UUID, row.id, false, PROJECT_A_UUID);
        expect(res.deleted).toBe(true);
        expect(res.storageOutcome).toBe("already_absent");
        expect(h.files.get(row.id).deletion_state).toBe("deleted");
      }

      // 4. Timeout AVANT suppression effective -> reste `deletion_pending` (JAMAIS réactivé en `active`) + retry idempotent
      {
        const h = createIsolatedDeletionHarness();
        const row = h.seedFile("file-timeout-before");
        h.setRemoveImpl(async () => {
          throw new Error("ETIMEDOUT before reaching Storage");
        });
        const svc = createSupabaseStorageService(h.adminClient, { PDI_UPLOAD_TARGET: "development" });
        await expect(
          svc.deleteProjectFile(USER_A_UUID, row.id, false, PROJECT_A_UUID)
        ).rejects.toMatchObject({
          statusCode: 503,
          code: "storage/deletion-pending-reconciliation",
          deletionState: "deletion_pending",
        });
        expect(h.files.get(row.id).deletion_state).toBe("deletion_pending");
        expect(h.files.get(row.id).deletion_attempts).toBe(1);
        expect(h.files.get(row.id).deletion_last_error).toContain("ambiguous_error");
        expect(h.storageObjects.has(row.storage_path)).toBe(true);

        // Retry sûr après rétablissement réseau
        h.setRemoveImpl(async (paths) => {
          for (const p of paths) h.storageObjects.delete(p);
          return { data: paths, error: null };
        });
        const retryRes = await svc.deleteProjectFile(USER_A_UUID, row.id, false, PROJECT_A_UUID);
        expect(retryRes.deleted).toBe(true);
        expect(retryRes.attempts).toBe(2);
        expect(h.files.get(row.id).deletion_state).toBe("deleted");
        expect(h.files.get(row.id).deletion_last_error).toBeNull();
        expect(h.storageObjects.has(row.storage_path)).toBe(false);

        // 3e appel idempotent sur fichier déjà `deleted` -> 0 appel Storage supplémentaire
        let extraRemoveCalled = false;
        h.setRemoveImpl(async () => {
          extraRemoveCalled = true;
          return { data: [], error: null };
        });
        const idempotentRes = await svc.deleteProjectFile(USER_A_UUID, row.id, false, PROJECT_A_UUID);
        expect(idempotentRes.alreadyDeleted).toBe(true);
        expect(idempotentRes.state).toBe("deleted");
        expect(extraRemoveCalled).toBe(false);
      }

      // 5. Timeout APRÈS suppression effective avant réception de la réponse -> reste `deletion_pending`, puis réconcilié via `already_absent`
      {
        const h = createIsolatedDeletionHarness();
        const row = h.seedFile("file-timeout-after");
        h.setRemoveImpl(async (paths) => {
          // L'objet EST supprimé côté Storage distant, puis la connexion coupe avant le retour HTTP
          for (const p of paths) h.storageObjects.delete(p);
          throw new Error("socket hang up after server delete");
        });
        const svc = createSupabaseStorageService(h.adminClient, { PDI_UPLOAD_TARGET: "development" });
        await expect(
          svc.deleteProjectFile(USER_A_UUID, row.id, false, PROJECT_A_UUID)
        ).rejects.toThrow(StorageDeletionPendingError);
        expect(h.files.get(row.id).deletion_state).toBe("deletion_pending");
        expect(h.storageObjects.has(row.storage_path)).toBe(false);

        // La réconciliation périodique appelle remove(), reçoit 404 (`already_absent`) et finalise en `deleted` !
        h.setRemoveImpl(async (paths) => {
          const missing = paths.some((p) => !h.storageObjects.has(p));
          if (missing) return { data: null, error: { statusCode: 404, message: "Object not found" } };
          return { data: paths, error: null };
        });
        const reconReport = await reconcilePendingStorageDeletions(h.adminClient);
        expect(reconReport).toEqual({
          scanned: 1,
          finalized: 1,
          alreadyAbsent: 1,
          stillPending: 0,
          errors: [],
        });
        expect(h.files.get(row.id).deletion_state).toBe("deleted");
      }

      // 6. Erreur PostgreSQL lors de la finalisation (`deletion_pending` -> `deleted`) -> reste `deletion_pending`, puis réconcilié
      {
        const h = createIsolatedDeletionHarness();
        const row = h.seedFile("file-pg-finalize-fail");
        h.setFailUpdatePredicate((patch) =>
          patch.deletion_state === "deleted" ? new Error("PG connection lost during finalize") : null
        );
        const svc = createSupabaseStorageService(h.adminClient, { PDI_UPLOAD_TARGET: "development" });
        await expect(
          svc.deleteProjectFile(USER_A_UUID, row.id, false, PROJECT_A_UUID)
        ).rejects.toMatchObject({
          statusCode: 503,
          code: "storage/deletion-reconciliation-error",
          deletionState: "deletion_pending",
        });
        expect(h.files.get(row.id).deletion_state).toBe("deletion_pending");
        expect(h.storageObjects.has(row.storage_path)).toBe(false);

        // Réconciliation ultérieure une fois PostgreSQL rétabli -> `deleted`
        h.setFailUpdatePredicate(null);
        const recon = await reconcilePendingStorageDeletions(h.adminClient);
        expect(recon.finalized).toBe(1);
        expect(recon.alreadyAbsent).toBe(1);
        expect(h.files.get(row.id).deletion_state).toBe("deleted");
      }

      // 7. Échec de mise à jour d'erreur / compensation après erreur Storage -> 503 `storage/deletion-reconciliation-error`
      {
        const h = createIsolatedDeletionHarness();
        const row = h.seedFile("file-comp-fail");
        h.setRemoveImpl(async () => ({
          data: null,
          error: { statusCode: 502, message: "Bad Gateway" },
        }));
        h.setFailUpdatePredicate((patch) =>
          typeof patch.deletion_last_error === "string"
            ? new Error("PG unavailable while recording deletion_last_error")
            : null
        );
        const svc = createSupabaseStorageService(h.adminClient, { PDI_UPLOAD_TARGET: "development" });
        await expect(
          svc.deleteProjectFile(USER_A_UUID, row.id, false, PROJECT_A_UUID)
        ).rejects.toMatchObject({
          statusCode: 503,
          code: "storage/deletion-reconciliation-error",
        });
        expect(h.files.get(row.id).deletion_state).toBe("deletion_pending");
      }

      // 8. Suppression concurrente (2 appels simultanés sur le même fileId) -> sérialisés, 1 seul `storage.remove()`, 2 succès idempotents
      {
        const h = createIsolatedDeletionHarness();
        const row = h.seedFile("file-concurrent");
        let removeCount = 0;
        h.setRemoveImpl(async (paths) => {
          removeCount += 1;
          await new Promise((r) => setTimeout(r, 40));
          for (const p of paths) h.storageObjects.delete(p);
          return { data: paths, error: null };
        });
        const svc = createSupabaseStorageService(h.adminClient, { PDI_UPLOAD_TARGET: "development" });
        const [r1, r2] = await Promise.all([
          svc.deleteProjectFile(USER_A_UUID, row.id, false, PROJECT_A_UUID),
          svc.deleteProjectFile(USER_EDITOR_UUID, row.id, false, PROJECT_A_UUID),
        ]);
        expect(removeCount).toBe(1);
        expect(r1.deleted).toBe(true);
        expect(r2.deleted).toBe(true);
        expect(r1.alreadyDeleted).toBe(false);
        expect(r2.alreadyDeleted).toBe(true);
        expect(h.files.get(row.id).deletion_state).toBe("deleted");
      }

      // 9 & 10. Tentative inter-projets, utilisateur non autorisé (User B) et Viewer -> 403 sans altérer `deletion_state`
      {
        const h = createIsolatedDeletionHarness();
        const row = h.seedFile("file-authz-check");
        const svc = createSupabaseStorageService(h.adminClient, { PDI_UPLOAD_TARGET: "development" });

        await expect(
          svc.deleteProjectFile(USER_A_UUID, row.id, false, PROJECT_B_UUID)
        ).rejects.toMatchObject({ statusCode: 403, code: "storage/forbidden-file-access" });
        await expect(
          svc.deleteProjectFile(USER_B_UUID, row.id, false, PROJECT_A_UUID)
        ).rejects.toMatchObject({ statusCode: 403, code: "storage/forbidden-file-access" });
        await expect(
          svc.deleteProjectFile(USER_VIEWER_UUID, row.id, false, PROJECT_A_UUID)
        ).rejects.toMatchObject({ statusCode: 403, code: "storage/forbidden-file-access" });

        expect(h.files.get(row.id).deletion_state).toBe("active");
        expect(h.storageObjects.has(row.storage_path)).toBe(true);
      }
    });

    it("Section 8.2 (P1) : sélection explicite des 3 environnements (`vercel_mvp`, `hostinger_kvm2`, `development`), repli conservateur sans 50 Mo implicite et rejet de toute configuration inconnue ou contradictoire", () => {
      // 1. Cible explicite `vercel_mvp`
      const vercelCfg = resolveServerUploadRuntimeConfig({ PDI_UPLOAD_TARGET: "vercel_mvp" });
      expect(vercelCfg.deploymentTarget).toBe("vercel_mvp");
      expect(vercelCfg.explicitTargetConfigured).toBe(true);
      expect(vercelCfg.maxUploadBytes).toBe(PDI_VERCEL_MVP_MAX_UPLOAD_BYTES);
      expect(vercelCfg.maxUploadBytes).toBe(3_145_728);
      expect(vercelCfg.httpBodyLimit).toBe("4352kb");
      expect(vercelCfg.preferredTransport).toBe("json_base64");
      expect(vercelCfg.useDiskSpoolForStreams).toBe(false);

      // 2. Cible explicite `hostinger_kvm2` avec paramètres serveur dédiés
      const hostingerCfg = resolveServerUploadRuntimeConfig({
        PDI_UPLOAD_TARGET: "hostinger_kvm2",
        PDI_MAX_UPLOAD_BYTES: String(50 * 1024 * 1024),
        PDI_UPLOAD_REVERSE_PROXY_MAX_BODY_BYTES: String(52 * 1024 * 1024),
        PDI_UPLOAD_TIMEOUT_MS: "90000",
        PDI_UPLOAD_MAX_CONCURRENT: "6",
      });
      expect(hostingerCfg.deploymentTarget).toBe("hostinger_kvm2");
      expect(hostingerCfg.explicitTargetConfigured).toBe(true);
      expect(hostingerCfg.maxUploadBytes).toBe(52_428_800);
      expect(hostingerCfg.preferredTransport).toBe("binary_stream");
      expect(hostingerCfg.useDiskSpoolForStreams).toBe(true);
      expect(hostingerCfg.reverseProxyMaxBodyBytes).toBe(52 * 1024 * 1024);
      expect(hostingerCfg.uploadTimeoutMs).toBe(90_000);
      expect(hostingerCfg.maxConcurrentUploads).toBe(6);

      // 3. Cible explicite `development` (5 Mo contrôlé, JAMAIS 50 Mo implicite)
      const devCfg = resolveServerUploadRuntimeConfig({ PDI_UPLOAD_TARGET: "development" });
      expect(devCfg.deploymentTarget).toBe("development");
      expect(devCfg.explicitTargetConfigured).toBe(true);
      expect(devCfg.maxUploadBytes).toBe(PDI_DEVELOPMENT_MAX_UPLOAD_BYTES);
      expect(devCfg.maxUploadBytes).toBe(5_242_880);
      expect(devCfg.maxUploadBytes).toBeLessThan(PDI_MAX_UPLOAD_BYTES);

      // 4. Variables absentes : JAMAIS de bascule implicite vers `hostinger_kvm2` ou 50 Mo !
      const emptyDevCfg = resolveServerUploadRuntimeConfig({ NODE_ENV: "development" });
      expect(emptyDevCfg.deploymentTarget).toBe("development");
      expect(emptyDevCfg.maxUploadBytes).toBe(5_242_880);

      const prodWithoutTargetCfg = resolveServerUploadRuntimeConfig({ NODE_ENV: "production" });
      expect(prodWithoutTargetCfg.deploymentTarget).toBe("vercel_mvp");
      expect(prodWithoutTargetCfg.explicitTargetConfigured).toBe(false);
      expect(prodWithoutTargetCfg.maxUploadBytes).toBe(3_145_728);

      // Variables client VITE_* strictement ignorées côté serveur
      const viteSpoofCfg = resolveServerUploadRuntimeConfig({
        NODE_ENV: "production",
        VITE_PDI_UPLOAD_TARGET: "hostinger_kvm2",
        VITE_PDI_MAX_UPLOAD_BYTES: "52428800",
      });
      expect(viteSpoofCfg.deploymentTarget).toBe("vercel_mvp");
      expect(viteSpoofCfg.maxUploadBytes).toBe(3_145_728);

      // 5. Cible inconnue -> rejet explicite UploadRuntimeConfigError
      expect(() =>
        resolveServerUploadRuntimeConfig({ PDI_UPLOAD_TARGET: "unknown_cloud_provider" })
      ).toThrow(UploadRuntimeConfigError);
      expect(() =>
        resolveServerUploadRuntimeConfig({ PDI_UPLOAD_TARGET: "hostinger" })
      ).toThrow(UploadRuntimeConfigError);

      // 6. Combinaisons contradictoires -> rejet explicite UploadRuntimeConfigError
      expect(() =>
        resolveServerUploadRuntimeConfig({ VERCEL: "1", PDI_UPLOAD_TARGET: "hostinger_kvm2" })
      ).toThrow(UploadRuntimeConfigError);
      expect(() =>
        resolveServerUploadRuntimeConfig({ VERCEL: "1", PDI_UPLOAD_TARGET: "development" })
      ).toThrow(UploadRuntimeConfigError);
      expect(() =>
        resolveServerUploadRuntimeConfig({
          PDI_UPLOAD_TARGET: "vercel_mvp",
          PDI_MAX_UPLOAD_BYTES: String(10 * 1024 * 1024),
        })
      ).toThrow(UploadRuntimeConfigError);
      expect(() =>
        resolveServerUploadRuntimeConfig({
          PDI_UPLOAD_TARGET: "hostinger_kvm2",
          PDI_MAX_UPLOAD_BYTES: String(60 * 1024 * 1024),
        })
      ).toThrow(UploadRuntimeConfigError);
      expect(() =>
        resolveServerUploadRuntimeConfig({
          PDI_UPLOAD_TARGET: "hostinger_kvm2",
          PDI_MAX_UPLOAD_BYTES: String(50 * 1024 * 1024),
          PDI_UPLOAD_REVERSE_PROXY_MAX_BODY_BYTES: String(20 * 1024 * 1024),
        })
      ).toThrow(UploadRuntimeConfigError);
      expect(() =>
        resolveServerUploadRuntimeConfig({
          PDI_UPLOAD_TARGET: "vercel_mvp",
          PDI_UPLOAD_USE_DISK_SPOOL: "true",
        })
      ).toThrow(UploadRuntimeConfigError);
    });

    it("Section 8.3 (P1) : valide 3 Mo sur Vercel, rejet > 3 Mo (413), streaming borné 50 Mo sur spool disque (0o700/0o600 + Readable + duplex:'half' + nettoyage garanti) uniquement sous hostinger_kvm2, flux interrompu, dépassement en cours de flux, timeout et limite de concurrence 429", async () => {
      const testSpoolDir = fs.mkdtempSync(path.join(os.tmpdir(), "pdi-align09-spool-"));

      try {
        // Prépare un mock Supabase qui valide l'objet envoyé à `storage.upload()`
        let lastUploadedBody: any = null;
        let lastUploadedOpts: any = null;
        let lastUploadedByteCount = 0;
        let lastSpoolFileModeObserved: number | null = null;
        let uploadDelayMs = 0;
        const insertedFiles: any[] = [];

        const streamMockAdmin = {
          from(table: string) {
            if (table === "projects") {
              return {
                select: () => ({
                  eq: (_c: string, id: string) => ({
                    maybeSingle: async () => ({
                      data: id === PROJECT_A_UUID ? { id: PROJECT_A_UUID, owner_id: USER_A_UUID } : null,
                      error: null,
                    }),
                  }),
                }),
              };
            }
            if (table === "project_files") {
              return {
                insert: (row: any) => ({
                  select: () => ({
                    single: async () => {
                      const rec = { id: crypto.randomUUID(), ...row };
                      insertedFiles.push(rec);
                      return { data: rec, error: null };
                    },
                  }),
                }),
              };
            }
            return { insert: async () => ({ data: null, error: null }) };
          },
          rpc: async (fnName: string, args: Record<string, any>) => {
            if (fnName === "register_project_file_storage_upload") {
              const rec = {
                id: crypto.randomUUID(),
                project_id: args.p_project_id,
                owner_id: args.p_owner_id,
                file_kind: "storage_file",
                name: args.p_name,
                mime_type: args.p_mime_type,
                size_bytes: args.p_size_bytes,
                storage_bucket: args.p_storage_bucket,
                storage_path: args.p_storage_path,
                checksum_sha256: args.p_checksum_sha256,
                deletion_state: "active",
                status: args.p_status ?? "draft",
              };
              insertedFiles.push(rec);
              return {
                data: {
                  ok: true,
                  record: rec,
                  storage_used_kb: Number(args.p_size_bytes ?? 0) > 0 ? Math.ceil(Number(args.p_size_bytes) / 1024) : 0,
                  total_storage_bytes: Number(args.p_size_bytes ?? 0),
                },
                error: null,
              };
            }
            return { data: null, error: { message: `unexpected rpc ${fnName}` } };
          },
          storage: {
            from: () => ({
              upload: async (storagePath: string, body: any, opts: any) => {
                lastUploadedBody = body;
                lastUploadedOpts = opts;
                lastUploadedByteCount = 0;
                if (uploadDelayMs > 0) {
                  await new Promise((r) => setTimeout(r, uploadDelayMs));
                }
                if (body && typeof body.pipe === "function") {
                  // Vérifie les permissions 0600 du fichier spool tant qu'il existe pendant l'upload
                  const spoolFilesNow = fs.readdirSync(testSpoolDir);
                  if (spoolFilesNow.length > 0) {
                    const st = fs.statSync(path.join(testSpoolDir, spoolFilesNow[0]));
                    lastSpoolFileModeObserved = st.mode & 0o777;
                  }
                  for await (const chunk of body) {
                    lastUploadedByteCount += Buffer.isBuffer(chunk) ? chunk.byteLength : Buffer.byteLength(chunk);
                  }
                } else if (Buffer.isBuffer(body)) {
                  lastUploadedByteCount = body.byteLength;
                }
                return { data: { path: storagePath }, error: null };
              },
              remove: async () => ({ data: [], error: null }),
            }),
          },
        } as any;

        // Helper générateur de flux PDF valide de taille exacte sans allouer toute la taille en RAM
        function createPdfByteStream(
          totalBytes: number,
          options?: { abortAfterBytes?: number; emitErrorAfterBytes?: number; chunkDelayMs?: number }
        ): Readable {
          const header = Buffer.from("%PDF-1.7\n%Orthogonal Stream Test\n", "utf8");
          const chunkSize = 64 * 1024;
          const fillerChunk = Buffer.alloc(chunkSize, 0x20); // espaces valides PDF
          let emitted = 0;
          return new Readable({
            async read() {
              if (options?.chunkDelayMs) {
                await new Promise((r) => setTimeout(r, options.chunkDelayMs));
              }
              if (options?.emitErrorAfterBytes && emitted >= options.emitErrorAfterBytes) {
                this.destroy(new Error("Simulated client TCP disconnect mid-stream"));
                return;
              }
              if (emitted === 0) {
                const slice = header.subarray(0, Math.min(header.byteLength, totalBytes));
                emitted += slice.byteLength;
                this.push(slice);
                if (emitted >= totalBytes) this.push(null);
                return;
              }
              if (emitted >= totalBytes) {
                this.push(null);
                return;
              }
              const remaining = totalBytes - emitted;
              const size = Math.min(chunkSize, remaining);
              const out = size === chunkSize ? fillerChunk : fillerChunk.subarray(0, size);
              emitted += size;
              this.push(out);
              if (emitted >= totalBytes) {
                this.push(null);
              }
            },
          });
        }

        // 1. Fichier exact 3 Mo (3 145 728 octets) ACCEPTÉ sur `vercel_mvp`
        const vercelSvc = createSupabaseStorageService(streamMockAdmin, {
          PDI_UPLOAD_TARGET: "vercel_mvp",
        });
        const exact3MbPdf = Buffer.concat([
          Buffer.from("%PDF-1.7\n", "utf8"),
          Buffer.alloc(PDI_VERCEL_MVP_MAX_UPLOAD_BYTES - 9, 0x20),
        ]);
        const ok3Mb = await vercelSvc.uploadProjectFile({
          userId: USER_A_UUID,
          projectId: PROJECT_A_UUID,
          fileName: "vercel-exact-3mb.pdf",
          mimeType: "application/pdf",
          contentBase64: exact3MbPdf.toString("base64"),
        });
        expect(ok3Mb.size_bytes).toBe(PDI_VERCEL_MVP_MAX_UPLOAD_BYTES);

        // 2. Fichier > 3 Mo REJETÉ (StoragePayloadTooLargeError -> 413) sur `vercel_mvp`
        await expect(
          vercelSvc.uploadProjectFile({
            userId: USER_A_UUID,
            projectId: PROJECT_A_UUID,
            fileName: "vercel-over-3mb.pdf",
            mimeType: "application/pdf",
            contentBuffer: Buffer.concat([exact3MbPdf, Buffer.from("X")]),
          })
        ).rejects.toMatchObject({
          statusCode: 413,
          code: "storage/file-too-large",
          deploymentTarget: "vercel_mvp",
        });

        // 3. Fichier 50 Mo (52 428 800 octets) ACCEPTÉ UNIQUEMENT sous `hostinger_kvm2` en streaming borné sur spool disque
        const hostingerSvc = createSupabaseStorageService(streamMockAdmin, {
          PDI_UPLOAD_TARGET: "hostinger_kvm2",
          PDI_UPLOAD_SPOOL_DIR: testSpoolDir,
          PDI_UPLOAD_TIMEOUT_MS: "60000",
          PDI_UPLOAD_MAX_CONCURRENT: "2",
        });

        const ok50Mb = await hostingerSvc.uploadProjectFile({
          userId: USER_A_UUID,
          projectId: PROJECT_A_UUID,
          fileName: "hostinger-50mb-asbuilt.pdf",
          mimeType: "application/pdf",
          contentStream: createPdfByteStream(52_428_800),
        });
        expect(ok50Mb.size_bytes).toBe(52_428_800);
        expect(lastUploadedByteCount).toBe(52_428_800);
        expect(lastUploadedBody instanceof Readable).toBe(true);
        expect(lastUploadedOpts?.duplex).toBe("half");
        expect(lastSpoolFileModeObserved).toBe(0o600);
        // Permissions du répertoire de spool 0700 et ZÉRO fichier temporaire résiduel après upload
        expect(fs.statSync(testSpoolDir).mode & 0o777).toBe(0o700);
        expect(fs.readdirSync(testSpoolDir)).toEqual([]);

        // Vérifie qu'un fichier de 6 Mo est REJETÉ sous `development` (plafond 5 Mo)
        const devSvc = createSupabaseStorageService(streamMockAdmin, {
          PDI_UPLOAD_TARGET: "development",
          PDI_UPLOAD_SPOOL_DIR: testSpoolDir,
        });
        await expect(
          devSvc.uploadProjectFile({
            userId: USER_A_UUID,
            projectId: PROJECT_A_UUID,
            fileName: "dev-over-5mb.pdf",
            mimeType: "application/pdf",
            contentStream: createPdfByteStream(6 * 1024 * 1024),
          })
        ).rejects.toMatchObject({
          statusCode: 413,
          code: "storage/file-too-large",
          deploymentTarget: "development",
        });
        expect(fs.readdirSync(testSpoolDir)).toEqual([]);

        // 4. Flux interrompu (déconnexion client en cours de flux) -> StorageUploadAbortedError & 0 résidu disque
        await expect(
          hostingerSvc.uploadProjectFile({
            userId: USER_A_UUID,
            projectId: PROJECT_A_UUID,
            fileName: "interrupted-stream.pdf",
            mimeType: "application/pdf",
            contentStream: createPdfByteStream(5 * 1024 * 1024, {
              emitErrorAfterBytes: 256 * 1024,
            }),
          })
        ).rejects.toThrow(StorageUploadAbortedError);
        expect(fs.readdirSync(testSpoolDir)).toEqual([]);

        // 5. Flux dépassant la limite en cours de transfert (50 Mo + 128 Ko) -> destruction immédiate + 413 + 0 résidu disque
        const oversizedStream = createPdfByteStream(52_428_800 + 128 * 1024);
        await expect(
          hostingerSvc.uploadProjectFile({
            userId: USER_A_UUID,
            projectId: PROJECT_A_UUID,
            fileName: "midflight-oversized.pdf",
            mimeType: "application/pdf",
            contentStream: oversizedStream,
          })
        ).rejects.toThrow(StoragePayloadTooLargeError);
        expect(oversizedStream.destroyed).toBe(true);
        expect(fs.readdirSync(testSpoolDir)).toEqual([]);

        // 6. Timeout en cours de flux -> StorageUploadTimeoutError (408) & 0 résidu disque
        await expect(
          spoolBinaryStreamToDisk(
            createPdfByteStream(5 * 1024 * 1024, { chunkDelayMs: 60 }),
            {
              spoolDir: testSpoolDir,
              maxAllowedBytes: 10 * 1024 * 1024,
              maxUploadLabel: "10 MB",
              deploymentTarget: "hostinger_kvm2",
              timeoutMs: 90,
              fileExt: ".pdf",
            }
          )
        ).rejects.toThrow(StorageUploadTimeoutError);
        expect(fs.readdirSync(testSpoolDir)).toEqual([]);

        // 7. Limitation de concurrence (`maxConcurrentUploads = 2`) -> 3e upload simultané rejeté 429, puis slots relâchés à 0
        uploadDelayMs = 80;
        const limiter = createUploadConcurrencyLimiter(2);
        const limitedSvc = createSupabaseStorageService(
          streamMockAdmin,
          {
            PDI_UPLOAD_TARGET: "hostinger_kvm2",
            PDI_UPLOAD_SPOOL_DIR: testSpoolDir,
            PDI_UPLOAD_MAX_CONCURRENT: "2",
          },
          { concurrencyLimiter: limiter }
        );
        const p1 = limitedSvc.uploadProjectFile({
          userId: USER_A_UUID,
          projectId: PROJECT_A_UUID,
          fileName: "conc-1.pdf",
          mimeType: "application/pdf",
          contentStream: createPdfByteStream(16 * 1024),
        });
        const p2 = limitedSvc.uploadProjectFile({
          userId: USER_A_UUID,
          projectId: PROJECT_A_UUID,
          fileName: "conc-2.pdf",
          mimeType: "application/pdf",
          contentStream: createPdfByteStream(16 * 1024),
        });
        // Attends un tick pour que p1 et p2 aient acquis leurs slots
        await new Promise((r) => setTimeout(r, 15));
        await expect(
          limitedSvc.uploadProjectFile({
            userId: USER_A_UUID,
            projectId: PROJECT_A_UUID,
            fileName: "conc-3-rejected.pdf",
            mimeType: "application/pdf",
            contentStream: createPdfByteStream(16 * 1024),
          })
        ).rejects.toThrow(StorageConcurrencyError);

        await Promise.all([p1, p2]);
        expect(limiter.getActiveCount()).toBe(0);
        expect(fs.readdirSync(testSpoolDir)).toEqual([]);
      } finally {
        fs.rmSync(testSpoolDir, { recursive: true, force: true });
      }
    }, 30_000);
  });

  // =========================================================================
  // MIG-06-REMOTE-ALIGNMENT-10 — TESTS FINAUX AVANT APPLICATION DISTANTE :
  // 1. Zéro fenêtre de sécurité Storage lors de l'application séquentielle de chaque migration MIG-06
  // 2. Durcissement de public.rls_auto_enable() sans casser le trigger événementiel ensure_rls
  // 3. Privilèges storage.objects (REVOKED vs GRANTED_BUT_BLOCKED_BY_RLS sous supabase_storage_admin vs NOT_VERIFIABLE)
  // 4. Concurrence distribuée multi-instances par bail PostgreSQL (FOR UPDATE / FOR UPDATE SKIP LOCKED / fencing token / expiration / non-régression deleted)
  // 5. Endpoint opérationnel POST /api/admin/storage/reconcile-deletions (401/403 non-Super Admin, 200 Super Admin) & worker périodique
  // =========================================================================
  describe("MIG-06-REMOTE-ALIGNMENT-10 — Zéro fenêtre Storage, rls_auto_enable, bail PostgreSQL distribué & réconciliation opérationnelle", () => {
    it("Sections 3, 4, 5 & 9 : vérifie sur une instance PGlite partant de l'état distant MIG-02 qu'aucune étape de migration MIG-06 n'ouvre de fenêtre d'écriture Storage à authenticated, que rls_auto_enable() est durci avec ensure_rls actif, et que GRANTED_BUT_BLOCKED_BY_RLS bloque 100 % des mutations clientes", async () => {
      const seqDb = new PGlite();
      try {
        await seqDb.exec(`
          CREATE ROLE anon NOLOGIN;
          CREATE ROLE authenticated NOLOGIN;
          CREATE ROLE service_role NOLOGIN BYPASSRLS;
          CREATE ROLE supabase_storage_admin NOLOGIN;

          CREATE SCHEMA IF NOT EXISTS auth;
          CREATE TABLE IF NOT EXISTS auth.users (
            id uuid PRIMARY KEY,
            email text NOT NULL UNIQUE,
            email_confirmed_at timestamptz
          );
          CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $fn$
            SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid;
          $fn$;
          CREATE OR REPLACE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $fn$
            SELECT COALESCE(NULLIF(current_setting('request.jwt.claim.role', true), ''), 'anon');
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
          GRANT USAGE ON SCHEMA storage TO anon, authenticated, service_role;
          GRANT SELECT, INSERT, UPDATE, DELETE ON storage.objects TO anon, authenticated, service_role;

          -- État initial distant de public.rls_auto_enable() (SECURITY DEFINER, owner postgres, search_path=pg_catalog, exécutable par PUBLIC/anon/authenticated)
          CREATE OR REPLACE FUNCTION public.rls_auto_enable()
          RETURNS event_trigger
          LANGUAGE plpgsql
          SECURITY DEFINER
          SET search_path = pg_catalog
          AS $rls_fn$
          DECLARE
            cmd record;
          BEGIN
            FOR cmd IN
              SELECT *
              FROM pg_event_trigger_ddl_commands()
              WHERE command_tag IN ('CREATE TABLE', 'CREATE TABLE AS', 'SELECT INTO')
                AND object_type IN ('table', 'partitioned table')
            LOOP
              IF cmd.schema_name IS NOT NULL AND cmd.schema_name IN ('public') THEN
                BEGIN
                  EXECUTE format('alter table if exists %s enable row level security', cmd.object_identity);
                EXCEPTION
                  WHEN OTHERS THEN
                    NULL;
                END;
              END IF;
            END LOOP;
          END;
          $rls_fn$;

          GRANT EXECUTE ON FUNCTION public.rls_auto_enable() TO PUBLIC, anon, authenticated;
          CREATE EVENT TRIGGER ensure_rls ON ddl_command_end EXECUTE FUNCTION public.rls_auto_enable();
        `);

        // 1. Applique d'abord les 3 migrations MIG-02 (état exact de Supabase distant avant MIG-06)
        const mig02Files = MIG06_MIGRATION_FILES.slice(0, 3);
        for (const relPath of mig02Files) {
          await seqDb.exec(fs.readFileSync(path.join(ROOT_DIR, relPath), "utf8"));
        }

        // Seed Super Admin, User A et Project A en contexte service_role
        await seqDb.query("SELECT set_config('request.jwt.claim.role', 'service_role', false)");
        await seqDb.exec(`
          INSERT INTO auth.users (id, email, email_confirmed_at) VALUES
            ('${SUPER_ADMIN_UUID}', '${SUPER_ADMIN_EMAIL}', '2026-11-23T00:00:00.000Z'),
            ('${USER_A_UUID}', '${USER_A_EMAIL}', now());
          INSERT INTO public.profiles (id, email, name, role, status) VALUES
            ('${SUPER_ADMIN_UUID}', '${SUPER_ADMIN_EMAIL}', 'Orthogonal Super Admin', 'super_admin', 'active'),
            ('${USER_A_UUID}', '${USER_A_EMAIL}', 'User A', 'client', 'active');
          INSERT INTO public.projects (id, owner_id, name) VALUES
            ('${PROJECT_A_UUID}', '${USER_A_UUID}', 'Project A');
          INSERT INTO public.project_members (project_id, user_id, member_role) VALUES
            ('${PROJECT_A_UUID}', '${USER_A_UUID}', 'owner');
        `);

        // Vérifie qu'avant MIG-06, rls_auto_enable() est bien exécutable par anon et authenticated (état distant observé)
        const beforeRlsAuto = await seqDb.query<{
          anon_exec: boolean;
          auth_exec: boolean;
          pub_exec: boolean;
        }>(`
          SELECT
            pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_exec,
            pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth_exec,
            (p.proacl IS NULL OR array_to_string(p.proacl, ',') ~ '(^|,)=[^/]*X') AS pub_exec
          FROM pg_catalog.pg_proc p
          JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
          WHERE n.nspname = 'public' AND p.proname = 'rls_auto_enable'
        `);
        expect(beforeRlsAuto.rows[0]).toEqual({
          anon_exec: true,
          auth_exec: true,
          pub_exec: true,
        });

        // 2. Section 3 (P0) : Applique séquentiellement CHAQUE migration MIG-06 (Phase 1 puis Phase 2 consolidée)
        //    et vérifie APRÈS CHAQUE FICHIER qu'aucune politique sur storage.objects n'accorde INSERT, UPDATE ou DELETE
        //    à public, anon ou authenticated (ZÉRO fenêtre de sécurité temporaire !).
        const mig06FilesOnly = MIG06_MIGRATION_FILES.slice(3);
        expect(mig06FilesOnly).toEqual([
          MIG06_PHASE1_MIGRATION_FILE,
          MIG06_PHASE2_CONSOLIDATED_MIGRATION_FILE,
          MIG06_FIX03_MIGRATION_FILE,
          MIG06_FIX04_MIGRATION_FILE,
        ]);

        for (const relPath of mig06FilesOnly) {
          await seqDb.exec("RESET ROLE;");
          await seqDb.query("SELECT set_config('request.jwt.claim.role', 'service_role', false)");
          await seqDb.exec(fs.readFileSync(path.join(ROOT_DIR, relPath), "utf8"));

          const windowCheck = await seqDb.query<{ unsafe_count: string }>(`
            SELECT count(*)::text AS unsafe_count
            FROM pg_catalog.pg_policies pol
            WHERE pol.schemaname = 'storage'
              AND pol.tablename = 'objects'
              AND pol.cmd IN ('INSERT', 'UPDATE', 'DELETE', 'ALL')
              AND pol.roles && ARRAY['public', 'anon', 'authenticated']::name[]
          `);
          expect(
            Number(windowCheck.rows[0].unsafe_count),
            `Security window detected right after ${relPath}`
          ).toBe(0);

          // Dès que le bucket existe (à partir de 20261128000200), vérifie qu'un client authenticated (User A)
          // est refusé en INSERT direct sur storage.objects à CHAQUE étape intermédiaire !
          if (relPath >= "supabase/migrations/20261128000200") {
            await seqDb.query("SELECT set_config('request.jwt.claim.role', 'authenticated', false)");
            await seqDb.query("SELECT set_config('request.jwt.claim.sub', $1, false)", [USER_A_UUID]);
            await seqDb.exec("SET ROLE authenticated;");
            await expect(
              seqDb.query(
                `INSERT INTO storage.objects (bucket_id, name, owner)
                 VALUES ('pdi-project-files', $1, $2)`,
                [`${USER_A_UUID}/${PROJECT_A_UUID}/a1b2c3_step-check.pdf`, USER_A_UUID]
              )
            ).rejects.toThrow(/row-level security policy|permission denied/i);
            await seqDb.exec("RESET ROLE;");
          }
        }

        // 3. Section 5 (P1) : Vérifie que public.rls_auto_enable() est durci (EXECUTE révoqué pour PUBLIC, anon, authenticated)
        //    ET que l'event trigger ensure_rls fonctionne toujours lorsqu'une table est créée !
        await seqDb.exec("RESET ROLE;");
        await seqDb.query("SELECT set_config('request.jwt.claim.role', 'service_role', false)");
        const afterRlsAuto = await seqDb.query<{
          anon_exec: boolean;
          auth_exec: boolean;
          pub_exec: boolean;
          prosecdef: boolean;
          proconfig: string[];
          evt_enabled: string;
        }>(`
          SELECT
            pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_exec,
            pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth_exec,
            (p.proacl IS NULL OR array_to_string(p.proacl, ',') ~ '(^|,)=[^/]*X') AS pub_exec,
            p.prosecdef,
            p.proconfig,
            evt.evtenabled AS evt_enabled
          FROM pg_catalog.pg_proc p
          JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
          JOIN pg_catalog.pg_event_trigger evt ON evt.evtfoid = p.oid AND evt.evtname = 'ensure_rls'
          WHERE n.nspname = 'public' AND p.proname = 'rls_auto_enable'
        `);
        expect(afterRlsAuto.rows).toHaveLength(1);
        expect(afterRlsAuto.rows[0]).toEqual({
          anon_exec: false,
          auth_exec: false,
          pub_exec: false,
          prosecdef: true,
          proconfig: ["search_path=pg_catalog"],
          evt_enabled: "O",
        });

        // Preuve fonctionnelle que l'event trigger ensure_rls active toujours automatiquement RLS sur une nouvelle table public.*
        await seqDb.exec("BEGIN; CREATE TABLE public._tmp_ensure_rls_probe (id int);");
        try {
          const probeRls = await seqDb.query<{ relrowsecurity: boolean }>(`
            SELECT c.relrowsecurity
            FROM pg_catalog.pg_class c
            JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = 'public' AND c.relname = '_tmp_ensure_rls_probe'
          `);
          expect(probeRls.rows[0]?.relrowsecurity).toBe(true);
        } finally {
          await seqDb.exec("ROLLBACK;");
        }

        // 4. Section 9 : Exécute les 13 contrôles du diagnostic complet MIG-06-REMOTE-ALIGNMENT-10
        const compSql = buildAlignment10ComprehensiveDiagnosticSql();
        const compRes = await seqDb.query<{ check_id: string; verdict: string }>(compSql);
        expect(compRes.rows).toEqual([
          { check_id: "ALL_17_PUBLIC_TABLES_AND_FORCED_RLS", verdict: "PASS" },
          { check_id: "EXACT_57_PUBLIC_RLS_POLICIES_SPEC_MATCH", verdict: "PASS" },
          { check_id: "ALL_20_CORE_FUNCTIONS_EXACT_REGPROCEDURE_SIGNATURES", verdict: "PASS" },
          { check_id: "DELETION_LEASE_4_FUNCTIONS_EXACT_SIGNATURES", verdict: "PASS" },
          { check_id: "RLS_AUTO_ENABLE_AND_ENSURE_RLS_EVENT_TRIGGER", verdict: "PASS" },
          { check_id: "STORAGE_BUCKET_13_EXACT_MIMES", verdict: "PASS" },
          { check_id: "STORAGE_OBJECTS_4_NORMALIZED_HARDENED_POLICIES", verdict: "PASS" },
          { check_id: "NO_DIRECT_CLIENT_STORAGE_MUTATION_POLICY", verdict: "PASS" },
          { check_id: "STORAGE_OBJECTS_PRIVILEGES_AND_RLS_MUTATION_BLOCK", verdict: "PASS" },
          { check_id: "PROJECT_FILES_COLUMNS_AND_CONSTRAINTS", verdict: "PASS" },
          { check_id: "PROJECT_FILES_IMMUTABILITY_TRIGGER_ACTIVE", verdict: "PASS" },
          { check_id: "SUPER_ADMIN_IMMUTABLE_INTEGRITY", verdict: "PASS" },
          { check_id: "PROJECT_FILES_DELETION_STATE_CONSISTENCY", verdict: "PASS" },
        ]);

        // Vérifie que tous les 13 contrôles renvoient NOT_VERIFIABLE (jamais PASS) si l'accès catalogue est insuffisant
        const compNotVerifiable = await seqDb.query<{ check_id: string; verdict: string }>(
          buildAlignment10ComprehensiveDiagnosticSql({ simulateInsufficientCatalogAccess: true })
        );
        expect(compNotVerifiable.rows).toHaveLength(13);
        for (const row of compNotVerifiable.rows) {
          expect(row.verdict).toBe("NOT_VERIFIABLE");
        }

        // 5. Section 4 (P1) : Simule l'état exact de Supabase distant où storage.objects appartient à
        //    `supabase_storage_admin` et où les privilèges SQL de table (INSERT, UPDATE, DELETE) restent accordés
        //    à `authenticated` et `anon` (car REVOKE par postgres lève insufficient_privilege).
        //    Vérifie :
        //    a) `privilege_disposition = 'GRANTED_BUT_BLOCKED_BY_RLS'`
        //    b) `STORAGE_OBJECTS_PRIVILEGES_AND_RLS_MUTATION_BLOCK = 'PASS'`
        //    c) Tout INSERT, UPDATE ou DELETE direct par `authenticated` (même propriétaire User A) échoue par RLS !
        await seqDb.exec(`
          INSERT INTO storage.objects (bucket_id, name, owner)
          VALUES ('pdi-project-files', '${USER_A_UUID}/${PROJECT_A_UUID}/a1b2c3_existing.pdf', '${USER_A_UUID}');
          ALTER TABLE storage.objects OWNER TO supabase_storage_admin;
          GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE storage.objects TO anon, authenticated;
        `);
        try {
          const privHosted = await seqDb.query<{
            table_owner: string;
            authenticated_insert: boolean;
            authenticated_delete: boolean;
            client_mutation_policy_count: string;
            privilege_disposition: string;
          }>(STORAGE_OBJECTS_DETAILED_PRIVILEGES_DIAGNOSTIC_SQL);
          expect(privHosted.rows[0].table_owner).toBe("supabase_storage_admin");
          expect(privHosted.rows[0].authenticated_insert).toBe(true);
          expect(privHosted.rows[0].authenticated_delete).toBe(true);
          expect(Number(privHosted.rows[0].client_mutation_policy_count)).toBe(0);
          expect(privHosted.rows[0].privilege_disposition).toBe("GRANTED_BUT_BLOCKED_BY_RLS");

          const compHosted = await seqDb.query<{ check_id: string; verdict: string }>(compSql);
          expect(
            compHosted.rows.find((r) => r.check_id === "STORAGE_OBJECTS_PRIVILEGES_AND_RLS_MUTATION_BLOCK")?.verdict
          ).toBe("PASS");

          // Preuve réelle dans PostgreSQL : même avec GRANT INSERT, UPDATE, DELETE ON storage.objects TO authenticated,
          // RLS bloque 100 % des INSERT, UPDATE et DELETE directs d'un utilisateur authentifié !
          await seqDb.query("SELECT set_config('request.jwt.claim.role', 'authenticated', false)");
          await seqDb.query("SELECT set_config('request.jwt.claim.sub', $1, false)", [USER_A_UUID]);
          await seqDb.exec("SET ROLE authenticated;");

          await expect(
            seqDb.query(
              `INSERT INTO storage.objects (bucket_id, name, owner)
               VALUES ('pdi-project-files', $1, $2)`,
              [`${USER_A_UUID}/${PROJECT_A_UUID}/a1b2c3_direct-bypass.pdf`, USER_A_UUID]
            )
          ).rejects.toThrow(/row-level security policy/i);

          const updHosted = await seqDb.query(
            `UPDATE storage.objects SET name = $1 WHERE bucket_id = 'pdi-project-files' RETURNING name`,
            [`${USER_A_UUID}/${PROJECT_A_UUID}/a1b2c3_hacked.pdf`]
          );
          expect(updHosted.rows).toHaveLength(0);

          const delHosted = await seqDb.query(
            `DELETE FROM storage.objects WHERE bucket_id = 'pdi-project-files' RETURNING name`
          );
          expect(delHosted.rows).toHaveLength(0);

          await seqDb.exec("RESET ROLE;");
          const stillIntact = await seqDb.query(
            `SELECT name FROM storage.objects WHERE bucket_id = 'pdi-project-files'`
          );
          expect(stillIntact.rows).toHaveLength(1);
        } finally {
          await seqDb.exec("RESET ROLE;");
        }
      } finally {
        await seqDb.close();
      }
    });

    it("Section 6 (P0) : garantit la concurrence distribuée multi-instances du cycle de suppression via bail atomique PostgreSQL (2 instances concurrentes, 2 workers de réconciliation SKIP LOCKED, expiration de bail, crash recovery, fencing token et irréversibilité de deleted)", async () => {
      const leaseDb = new PGlite();
      try {
        await leaseDb.exec(`
          CREATE ROLE anon NOLOGIN;
          CREATE ROLE authenticated NOLOGIN;
          CREATE ROLE service_role NOLOGIN BYPASSRLS;
          CREATE SCHEMA IF NOT EXISTS auth;
          CREATE TABLE IF NOT EXISTS auth.users (
            id uuid PRIMARY KEY,
            email text NOT NULL UNIQUE,
            email_confirmed_at timestamptz
          );
          CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $fn$
            SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid;
          $fn$;
          CREATE OR REPLACE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $fn$
            SELECT COALESCE(NULLIF(current_setting('request.jwt.claim.role', true), ''), 'anon');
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
          GRANT USAGE ON SCHEMA storage TO authenticated, service_role;
          GRANT SELECT, INSERT, UPDATE, DELETE ON storage.objects TO authenticated, service_role;
          CREATE OR REPLACE FUNCTION public.rls_auto_enable()
          RETURNS event_trigger
          LANGUAGE plpgsql
          SECURITY DEFINER
          SET search_path = pg_catalog
          AS $rls$
          DECLARE
            cmd record;
          BEGIN
            FOR cmd IN
              SELECT *
              FROM pg_event_trigger_ddl_commands()
              WHERE command_tag IN ('CREATE TABLE', 'CREATE TABLE AS', 'SELECT INTO')
                AND object_type IN ('table', 'partitioned table')
            LOOP
              IF cmd.schema_name IS NOT NULL AND cmd.schema_name IN ('public') THEN
                BEGIN
                  EXECUTE format('alter table if exists %s enable row level security', cmd.object_identity);
                EXCEPTION
                  WHEN OTHERS THEN NULL;
                END;
              END IF;
            END LOOP;
          END;
          $rls$;
          GRANT EXECUTE ON FUNCTION public.rls_auto_enable() TO PUBLIC, anon, authenticated;
          CREATE EVENT TRIGGER ensure_rls ON ddl_command_end EXECUTE FUNCTION public.rls_auto_enable();
        `);

        for (const relPath of MIG06_MIGRATION_FILES) {
          await leaseDb.exec(fs.readFileSync(path.join(ROOT_DIR, relPath), "utf8"));
        }

        await leaseDb.query("SELECT set_config('request.jwt.claim.role', 'service_role', false)");
        await leaseDb.exec(`
          INSERT INTO auth.users (id, email, email_confirmed_at) VALUES
            ('${USER_A_UUID}', '${USER_A_EMAIL}', now()),
            ('${USER_EDITOR_UUID}', '${USER_EDITOR_EMAIL}', now());
          INSERT INTO public.profiles (id, email, name, role, status) VALUES
            ('${USER_A_UUID}', '${USER_A_EMAIL}', 'User A', 'client', 'active'),
            ('${USER_EDITOR_UUID}', '${USER_EDITOR_EMAIL}', 'Editor', 'client', 'active');
          INSERT INTO public.projects (id, owner_id, name) VALUES
            ('${PROJECT_A_UUID}', '${USER_A_UUID}', 'Project A');
          INSERT INTO public.project_members (project_id, user_id, member_role) VALUES
            ('${PROJECT_A_UUID}', '${USER_A_UUID}', 'owner'),
            ('${PROJECT_A_UUID}', '${USER_EDITOR_UUID}', 'editor');
        `);

        // Crée un adaptateur Supabase Admin branché directement sur PGlite (exécutant les vrais RPC SQL !)
        const storageObjects = new Set<string>();
        const removeHistory: string[] = [];
        let customRemoveImpl: ((paths: string[]) => Promise<{ data: any; error: any }>) | null = null;

        function createPgBackedSupabaseClient() {
          return {
            async rpc(fnName: string, args: Record<string, any>) {
              await leaseDb.query("SELECT set_config('request.jwt.claim.role', 'service_role', false)");
              if (fnName === "acquire_project_file_deletion_lease") {
                const res = await leaseDb.query<{ result: any }>(
                  `SELECT public.acquire_project_file_deletion_lease($1::uuid, $2::uuid, $3::text, $4::integer) AS result`,
                  [args.p_file_id, args.p_actor_user_id, args.p_lease_token, args.p_lease_duration_ms]
                );
                return { data: res.rows[0]?.result ?? null, error: null };
              }
              if (fnName === "claim_pending_project_file_deletion_batch") {
                const res = await leaseDb.query<{ result: any }>(
                  `SELECT public.claim_pending_project_file_deletion_batch($1::text, $2::integer, $3::integer, $4::integer) AS result`,
                  [args.p_worker_token_prefix, args.p_batch_size, args.p_min_pending_age_ms, args.p_lease_duration_ms]
                );
                return { data: res.rows[0]?.result ?? [], error: null };
              }
              if (fnName === "complete_project_file_deletion_lease") {
                const res = await leaseDb.query<{ result: any }>(
                  `SELECT public.complete_project_file_deletion_lease($1::uuid, $2::text) AS result`,
                  [args.p_file_id, args.p_lease_token]
                );
                return { data: res.rows[0]?.result ?? null, error: null };
              }
              if (fnName === "fail_project_file_deletion_lease") {
                const res = await leaseDb.query<{ result: any }>(
                  `SELECT public.fail_project_file_deletion_lease($1::uuid, $2::text, $3::text) AS result`,
                  [args.p_file_id, args.p_lease_token, args.p_error_message]
                );
                return { data: res.rows[0]?.result ?? null, error: null };
              }
              throw new Error(`Unexpected RPC ${fnName}`);
            },
            from(table: string) {
              if (table === "projects") {
                return {
                  select: () => ({
                    eq: (_c: string, id: string) => ({
                      maybeSingle: async () => {
                        const r = await leaseDb.query(
                          `SELECT id, owner_id FROM public.projects WHERE id = $1::uuid`,
                          [id]
                        );
                        return { data: r.rows[0] ?? null, error: null };
                      },
                    }),
                  }),
                };
              }
              if (table === "project_members") {
                return {
                  select: () => ({
                    eq: (_c1: string, pid: string) => ({
                      eq: (_c2: string, uid: string) => ({
                        maybeSingle: async () => {
                          const r = await leaseDb.query(
                            `SELECT member_role FROM public.project_members WHERE project_id = $1::uuid AND user_id = $2::uuid`,
                            [pid, uid]
                          );
                          return { data: r.rows[0] ?? null, error: null };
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
                        const r = await leaseDb.query(
                          `SELECT * FROM public.project_files WHERE ${col} = $1::uuid`,
                          [val]
                        );
                        return { data: r.rows[0] ?? null, error: null };
                      },
                    }),
                  }),
                };
              }
              return { insert: async () => ({ data: null, error: null }) };
            },
            storage: {
              from: () => ({
                remove: async (paths: string[]) => {
                  if (customRemoveImpl) {
                    return customRemoveImpl(paths);
                  }
                  for (const p of paths) {
                    removeHistory.push(p);
                    if (!storageObjects.has(p)) {
                      return { data: null, error: { statusCode: 404, message: "Object not found" } };
                    }
                    storageObjects.delete(p);
                  }
                  return { data: paths, error: null };
                },
              }),
            },
          } as any;
        }

        async function insertPgStorageFile(label: string): Promise<{ id: string; storage_path: string }> {
          const storagePath = `${USER_A_UUID}/${PROJECT_A_UUID}/a1b2c3_${label}.pdf`;
          const sha = crypto.createHash("sha256").update(label).digest("hex");
          const res = await leaseDb.query<{ id: string; storage_path: string }>(
            `INSERT INTO public.project_files (
              project_id, owner_id, file_kind, name, mime_type, size_bytes,
              storage_bucket, storage_path, checksum_sha256, status, deletion_state
            ) VALUES ($1::uuid, $2::uuid, 'storage_file', $3, 'application/pdf', 1024,
              'pdi-project-files', $4, $5, 'draft', 'active')
            RETURNING id::text, storage_path`,
            [PROJECT_A_UUID, USER_A_UUID, `${label}.pdf`, storagePath, sha]
          );
          storageObjects.add(storagePath);
          return res.rows[0];
        }

        // Deux instances serveur indépendantes (chacune possède sa propre Map locale inFlightDeletions,
        // prouvant que la coordination repose sur le bail transactionnel PostgreSQL !)
        const instanceA = createSupabaseStorageService(createPgBackedSupabaseClient(), {
          PDI_UPLOAD_TARGET: "development",
        });
        const instanceB = createSupabaseStorageService(createPgBackedSupabaseClient(), {
          PDI_UPLOAD_TARGET: "development",
        });

        // 1. 2 instances concurrentes supprimant le même fichier simultanément
        const file1 = await insertPgStorageFile("multi-instance-concurrent");
        let storageRemoveCallCount = 0;
        customRemoveImpl = async (paths) => {
          storageRemoveCallCount += 1;
          await new Promise((r) => setTimeout(r, 60));
          for (const p of paths) storageObjects.delete(p);
          return { data: paths, error: null };
        };

        const [resA, resB] = await Promise.all([
          instanceA.deleteProjectFile(USER_A_UUID, file1.id, false, PROJECT_A_UUID),
          instanceB.deleteProjectFile(USER_EDITOR_UUID, file1.id, false, PROJECT_A_UUID),
        ]);

        // Un seul appel réel à Storage.remove() grâce au bail PostgreSQL, et les 2 instances reçoivent un résultat cohérent
        expect(storageRemoveCallCount).toBe(1);
        expect(resA.deleted).toBe(true);
        expect(resB.deleted).toBe(true);
        expect([resA.alreadyDeleted, resB.alreadyDeleted].sort()).toEqual([false, true]);

        const dbRow1 = await leaseDb.query<{
          deletion_state: string;
          deletion_lease_token: string | null;
          deletion_lease_expires_at: string | null;
          deletion_attempts: number;
        }>(
          `SELECT deletion_state, deletion_lease_token, deletion_lease_expires_at::text, deletion_attempts
           FROM public.project_files WHERE id = $1::uuid`,
          [file1.id]
        );
        expect(dbRow1.rows[0]).toEqual({
          deletion_state: "deleted",
          deletion_lease_token: null,
          deletion_lease_expires_at: null,
          deletion_attempts: 1,
        });

        // 2. Expiration de bail, crash d'une instance en cours de suppression & fencing token anti-régression
        customRemoveImpl = null;
        const fileCrash = await insertPgStorageFile("crash-recovery-lease");
        const staleToken = generateFileDeletionLeaseToken("crashed-node-1");

        // L'instance 1 acquiert un bail court (1000 ms) puis tombe en panne avant d'appeler Storage
        const lease1 = await leaseDb.query<{ result: any }>(
          `SELECT public.acquire_project_file_deletion_lease($1::uuid, $2::uuid, $3::text, 1000) AS result`,
          [fileCrash.id, USER_A_UUID, staleToken]
        );
        expect(lease1.rows[0].result.outcome).toBe("acquired");
        expect(lease1.rows[0].result.attempts).toBe(1);

        // Tant que le bail de l'instance 1 n'a pas expiré, un autre appel voit `in_progress` et la réconciliation l'ignore
        const secondAttemptWhileActive = await leaseDb.query<{ result: any }>(
          `SELECT public.acquire_project_file_deletion_lease($1::uuid, $2::uuid, $3::text, 30000) AS result`,
          [fileCrash.id, USER_A_UUID, generateFileDeletionLeaseToken("node-2")]
        );
        expect(secondAttemptWhileActive.rows[0].result.outcome).toBe("in_progress");

        // Force l'expiration du bail dans PostgreSQL (simule l'écoulement de 2 secondes après le crash de node-1)
        await leaseDb.query(
          `UPDATE public.project_files
           SET deletion_lease_expires_at = now() - interval '2 seconds'
           WHERE id = $1::uuid`,
          [fileCrash.id]
        );

        // L'instance B reprend le bail expiré et finalise la suppression (`attempts = 2`, `deletion_state = 'deleted'`)
        const takeoverRes = await instanceB.deleteProjectFile(
          USER_A_UUID,
          fileCrash.id,
          false,
          PROJECT_A_UUID
        );
        expect(takeoverRes).toEqual({
          found: true,
          deleted: true,
          state: "deleted",
          alreadyDeleted: false,
          storageOutcome: "deleted",
          attempts: 2,
        });

        // Si l'instance 1 "zombie" se réveille en retard avec son ancien token (`staleToken`) et tente d'enregistrer un échec
        // (`fail_project_file_deletion_lease`) ou une complétion, le fencing token la rejette (`already_deleted`)
        // et l'état `deleted` ne régresse JAMAIS vers `deletion_pending` !
        const lateFail = await leaseDb.query<{ result: any }>(
          `SELECT public.fail_project_file_deletion_lease($1::uuid, $2::text, 'late timeout from crashed node-1') AS result`,
          [fileCrash.id, staleToken]
        );
        expect(lateFail.rows[0].result.ok).toBe(false);
        expect(lateFail.rows[0].result.outcome).toBe("already_deleted");

        const lateComplete = await leaseDb.query<{ result: any }>(
          `SELECT public.complete_project_file_deletion_lease($1::uuid, $2::text) AS result`,
          [fileCrash.id, staleToken]
        );
        expect(lateComplete.rows[0].result.ok).toBe(true);
        expect(lateComplete.rows[0].result.outcome).toBe("already_deleted");

        // Même une requête SQL UPDATE directe exécutée par `service_role` ne peut PAS faire régresser `deleted` vers `deletion_pending` ou `active` !
        await expect(
          leaseDb.query(
            `UPDATE public.project_files SET deletion_state = 'deletion_pending' WHERE id = $1::uuid`,
            [fileCrash.id]
          )
        ).rejects.toThrow(/terminal deletion_state 'deleted' on project_files cannot regress/i);

        await expect(
          leaseDb.query(
            `UPDATE public.project_files SET deletion_state = 'active' WHERE id = $1::uuid`,
            [fileCrash.id]
          )
        ).rejects.toThrow(/terminal deletion_state 'deleted' on project_files cannot regress/i);

        // 3. 2 workers de réconciliation concurrents (`FOR UPDATE SKIP LOCKED`)
        const batchFiles = await Promise.all([
          insertPgStorageFile("recon-batch-1"),
          insertPgStorageFile("recon-batch-2"),
          insertPgStorageFile("recon-batch-3"),
          insertPgStorageFile("recon-batch-4"),
        ]);
        // Place les 4 fichiers en `deletion_pending` avec un bail expiré (prêts à être réconciliés)
        for (const f of batchFiles) {
          await leaseDb.query(
            `UPDATE public.project_files
             SET deletion_state = 'deletion_pending',
                 deletion_requested_at = now() - interval '20 seconds',
                 deletion_attempts = 1,
                 deletion_lease_token = NULL,
                 deletion_lease_expires_at = NULL
             WHERE id = $1::uuid`,
            [f.id]
          );
        }

        const removedByWorkers: string[] = [];
        customRemoveImpl = async (paths) => {
          for (const p of paths) {
            removedByWorkers.push(p);
            storageObjects.delete(p);
          }
          return { data: paths, error: null };
        };

        // Simule 2 workers réclamant chacun un lot de 2 fichiers dans PostgreSQL via claim_pending_project_file_deletion_batch
        const clientW1 = createPgBackedSupabaseClient();
        const clientW2 = createPgBackedSupabaseClient();
        const r1 = await reconcilePendingStorageDeletions(clientW1, {
          batchSize: 2,
          minPendingAgeMs: 1000,
          leaseDurationMs: 30_000,
        });
        const r2 = await reconcilePendingStorageDeletions(clientW2, {
          batchSize: 2,
          minPendingAgeMs: 1000,
          leaseDurationMs: 30_000,
        });

        expect(r1.scanned + r2.scanned).toBe(4);
        expect(r1.finalized + r2.finalized).toBe(4);
        expect(removedByWorkers.length).toBe(4);
        expect(new Set(removedByWorkers).size).toBe(4); // 0 doublon de suppression Storage !
      } finally {
        await leaseDb.close();
      }
    });

    it("Section 7 (P1) : vérifie l'endpoint opérationnel POST /api/admin/storage/reconcile-deletions (401 anonyme, 403 utilisateur non-Super Admin, 200 Super Admin avec validation des bornes et audit_logs) ainsi que le worker périodique", async () => {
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
      const clientJwt = makeJwt(USER_A_UUID, USER_A_EMAIL);

      const pendingRowId = "99999999-1111-4222-8333-444444444444";
      const pendingStoragePath = `${USER_A_UUID}/${PROJECT_A_UUID}/a1b2c3_pending-admin-recon.pdf`;
      const storageObjects = new Set<string>([pendingStoragePath]);
      const auditLogs: any[] = [];
      let fileState = "deletion_pending";

      const mockSupabaseForRecon = {
        auth: {
          async getUser(token: string) {
            if (token === superAdminJwt) {
              return {
                data: {
                  user: {
                    id: SUPER_ADMIN_UUID,
                    email: SUPER_ADMIN_EMAIL,
                    email_confirmed_at: "2026-11-23T00:00:00.000Z",
                    user_metadata: { role: "super_admin" },
                  },
                },
                error: null,
              };
            }
            if (token === clientJwt) {
              return {
                data: {
                  user: {
                    id: USER_A_UUID,
                    email: USER_A_EMAIL,
                    email_confirmed_at: "2026-11-23T00:00:00.000Z",
                    user_metadata: { role: "client" },
                  },
                },
                error: null,
              };
            }
            return { data: { user: null }, error: { message: "Invalid JWT" } };
          },
        },
        async rpc(fnName: string, args: Record<string, any>) {
          if (fnName === "claim_pending_project_file_deletion_batch") {
            if (fileState !== "deletion_pending") {
              return { data: [], error: null };
            }
            return {
              data: [
                {
                  id: pendingRowId,
                  project_id: PROJECT_A_UUID,
                  owner_id: USER_A_UUID,
                  file_kind: "storage_file",
                  storage_bucket: PDI_STORAGE_BUCKET,
                  storage_path: pendingStoragePath,
                  deletion_state: "deletion_pending",
                  deletion_attempts: 2,
                  deletion_lease_token: `${String(args.p_worker_token_prefix ?? "recon")}:${pendingRowId}:2`,
                },
              ],
              error: null,
            };
          }
          if (fnName === "complete_project_file_deletion_lease") {
            fileState = "deleted";
            return { data: { ok: true, outcome: "completed" }, error: null };
          }
          if (fnName === "fail_project_file_deletion_lease") {
            return { data: { ok: true, outcome: "recorded_pending" }, error: null };
          }
          return { data: null, error: null };
        },
        from(table: string) {
          if (table === "profiles") {
            return {
              select: () => ({
                eq: (_col: string, id: string) => ({
                  maybeSingle: async () => ({
                    data:
                      id === SUPER_ADMIN_UUID
                        ? {
                            id: SUPER_ADMIN_UUID,
                            email: SUPER_ADMIN_EMAIL,
                            name: "Orthogonal Super Admin",
                            role: "super_admin",
                            status: "active",
                          }
                        : {
                            id: USER_A_UUID,
                            email: USER_A_EMAIL,
                            name: "User A",
                            role: "client",
                            status: "active",
                          },
                    error: null,
                  }),
                }),
              }),
            };
          }
          if (table === "audit_logs") {
            return {
              insert: async (entry: any) => {
                auditLogs.push(entry);
                return { data: entry, error: null };
              },
            };
          }
          return {
            select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }),
            insert: async () => ({ data: null, error: null }),
          };
        },
        storage: {
          from: () => ({
            remove: async (paths: string[]) => {
              for (const p of paths) storageObjects.delete(p);
              return { data: paths, error: null };
            },
          }),
        },
      } as any;

      const reconGateway = {
        verifyAccessTokenAndGetUser: async (token: string) => {
          if (token === superAdminJwt) {
            return {
              id: SUPER_ADMIN_UUID,
              email: SUPER_ADMIN_EMAIL,
              email_confirmed_at: "2026-11-23T00:00:00.000Z",
              user_metadata: { role: "super_admin" },
            };
          }
          if (token === clientJwt) {
            return {
              id: USER_A_UUID,
              email: USER_A_EMAIL,
              email_confirmed_at: "2026-11-23T00:00:00.000Z",
              user_metadata: { role: "client" },
            };
          }
          return null;
        },
        findProfileByUserId: async (userId: string) => {
          if (userId === SUPER_ADMIN_UUID) {
            return {
              id: SUPER_ADMIN_UUID,
              email: SUPER_ADMIN_EMAIL,
              name: "Orthogonal Super Admin",
              role: "super_admin",
              status: "active",
            };
          }
          if (userId === USER_A_UUID) {
            return {
              id: USER_A_UUID,
              email: USER_A_EMAIL,
              name: "User A",
              role: "client",
              status: "active",
            };
          }
          return null;
        },
        getSuperAdminOverview: async () => ({} as any),
      };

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
          supabaseAuthGateway: reconGateway as any,
          supabaseAdminClient: mockSupabaseForRecon,
        },
      });

      try {
        const base = `http://127.0.0.1:${started.port}`;

        // 1. Appel sans authentification -> 401
        const unauthRes = await fetch(`${base}/api/admin/storage/reconcile-deletions`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ batchSize: 10 }),
        });
        expect(unauthRes.status).toBe(401);

        // 2. Appel par un utilisateur non-Super Admin (User A) -> 403 refusé
        const forbiddenRes = await fetch(`${base}/api/admin/storage/reconcile-deletions`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${clientJwt}`,
          },
          body: JSON.stringify({ batchSize: 10 }),
        });
        expect(forbiddenRes.status).toBe(403);
        expect(fileState).toBe("deletion_pending");

        // 3. Appel par le Super Admin avec un batchSize hors bornes (> 200) -> 400 validation error
        const badBatchRes = await fetch(`${base}/api/admin/storage/reconcile-deletions`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${superAdminJwt}`,
          },
          body: JSON.stringify({ batchSize: 500 }),
        });
        expect(badBatchRes.status).toBe(400);
        expect((await badBatchRes.json()).code).toBe("storage/invalid-reconciliation-params");

        // 4. Appel par le Super Admin avec des paramètres valides -> 200 OK, fichier réconcilié en `deleted`, audit_log enregistré
        const okRes = await fetch(`${base}/api/admin/storage/reconcile-deletions`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${superAdminJwt}`,
          },
          body: JSON.stringify({ batchSize: 25, minPendingAgeMs: 0, leaseDurationMs: 15_000 }),
        });
        expect(okRes.status).toBe(200);
        const okJson = await okRes.json();
        expect(okJson.ok).toBe(true);
        expect(okJson.auditRecorded).toBe(true);
        expect(okJson.reconciliation).toEqual({
          scanned: 1,
          finalized: 1,
          alreadyAbsent: 0,
          stillPending: 0,
          errors: [],
        });
        expect(fileState).toBe("deleted");
        expect(storageObjects.has(pendingStoragePath)).toBe(false);
        // SA-04 LOT 05 FIX-02.4 : 1 entrée `denied` (étape 2 client 403) + 1 entrée `success` (étape 4 super_admin 200)
        expect(auditLogs).toHaveLength(2);
        expect(auditLogs[0].event_type).toBe("storage_deletions_reconciled");
        expect(auditLogs[0].actor_user_id).toBe(USER_A_UUID);
        expect(auditLogs[0].metadata?.outcome).toBe("denied");
        expect(auditLogs[1].event_type).toBe("storage_deletions_reconciled");
        expect(auditLogs[1].actor_user_id).toBe(SUPER_ADMIN_UUID);
        expect(auditLogs[1].metadata?.outcome).toBe("success");

        // 5. Vérifie le worker périodique Hostinger KVM 2 (`startPeriodicStorageDeletionReconciliationWorker`)
        const worker = startPeriodicStorageDeletionReconciliationWorker(mockSupabaseForRecon, {
          intervalMs: 5_000,
          batchSize: 10,
        });
        expect(worker.isRunning()).toBe(true);
        const manualTickReport = await worker.runOnce();
        expect(manualTickReport.scanned).toBe(0);
        worker.stop();
        expect(worker.isRunning()).toBe(false);
      } finally {
        await started.close();
      }
    });
  });

  // =========================================================================
  // MIG-06-REMOTE-ALIGNMENT-11 — FAIL-CLOSED DES RPC DE SUPPRESSION,
  // DIAGNOSTIC COMPLET DES PRIVILÈGES STORAGE (TRUNCATE/TRIGGER/REFERENCES)
  // ET TRAÇABILITÉ EXPLICITE DE L'AUDIT DE RÉCONCILIATION
  // =========================================================================
  describe("MIG-06-REMOTE-ALIGNMENT-11 — Fail-Closed des RPC de suppression, Diagnostic complet des privilèges Storage et Audit de réconciliation", () => {
    it("Sections 1 & 4 (P0) : fail-closed strict des 4 RPC obligatoires (RPC absente, 42883 ou 42501), zéro appel storage.remove() sans bail acquis, zéro fallback SELECT/UPDATE direct, concurrence inter-instances, expiration de bail, jeton périmé rejeté et absence de régression depuis deleted", async () => {
      const fileId = "11111111-aaaa-4222-8333-444444444444";
      const storagePath = `${USER_A_UUID}/${PROJECT_A_UUID}/a1b2c3_align11-file.pdf`;

      const createFailClosedHarness = (rpcBehavior: {
        omitRpcMethod?: boolean;
        acquireError?: any;
        completeError?: any;
        failError?: any;
        claimBatchError?: any;
      }) => {
        let directUpdateCalls = 0;
        let storageRemoveCalls = 0;
        const rows = new Map<string, any>([
          [
            fileId,
            {
              id: fileId,
              project_id: PROJECT_A_UUID,
              owner_id: USER_A_UUID,
              file_kind: "storage_file",
              name: "align11-file.pdf",
              mime_type: "application/pdf",
              size_bytes: 1024,
              storage_bucket: PDI_STORAGE_BUCKET,
              storage_path: storagePath,
              status: "draft",
              deletion_state: "active",
              deletion_attempts: 0,
              deletion_requested_at: null,
              deletion_completed_at: null,
              deletion_last_error: null,
              deletion_requested_by: null,
              deletion_lease_token: null,
              deletion_lease_expires_at: null,
            },
          ],
        ]);

        const client: any = {
          from(table: string) {
            if (table === "projects") {
              return {
                select: () => ({
                  eq: (_c: string, id: string) => ({
                    maybeSingle: async () => ({
                      data: id === PROJECT_A_UUID ? { id: PROJECT_A_UUID, owner_id: USER_A_UUID } : null,
                      error: null,
                    }),
                  }),
                }),
              };
            }
            if (table === "project_files") {
              return {
                select: () => ({
                  eq: (col: string, val: string) => ({
                    maybeSingle: async () => ({
                      data: col === "id" ? rows.get(val) ?? null : null,
                      error: null,
                    }),
                    order: () => ({
                      limit: async () => ({
                        data: [...rows.values()],
                        error: null,
                      }),
                    }),
                  }),
                }),
                update: () => ({
                  eq: async () => {
                    directUpdateCalls += 1;
                    throw new Error("FORBIDDEN_NON_ATOMIC_DIRECT_UPDATE_CALLED");
                  },
                }),
              };
            }
            return { insert: async () => ({ data: null, error: null }) };
          },
          storage: {
            from: () => ({
              remove: async (paths: string[]) => {
                storageRemoveCalls += 1;
                return { data: paths, error: null };
              },
            }),
          },
        };

        if (!rpcBehavior.omitRpcMethod) {
          client.rpc = async (fnName: string, args: Record<string, any>) => {
            if (fnName === "acquire_project_file_deletion_lease") {
              if (rpcBehavior.acquireError) {
                return { data: null, error: rpcBehavior.acquireError };
              }
              const cur = rows.get(String(args.p_file_id));
              if (!cur) {
                return { data: { ok: true, outcome: "not_found", attempts: 0, record: null }, error: null };
              }
              const next = {
                ...cur,
                deletion_state: "deletion_pending",
                deletion_attempts: Number(cur.deletion_attempts ?? 0) + 1,
                deletion_lease_token: String(args.p_lease_token),
                deletion_lease_expires_at: new Date(Date.now() + 60_000).toISOString(),
              };
              rows.set(cur.id, next);
              return {
                data: {
                  ok: true,
                  outcome: "acquired",
                  attempts: next.deletion_attempts,
                  record: next,
                },
                error: null,
              };
            }
            if (fnName === "complete_project_file_deletion_lease") {
              if (rpcBehavior.completeError) {
                return { data: null, error: rpcBehavior.completeError };
              }
              const cur = rows.get(String(args.p_file_id));
              if (!cur || cur.deletion_lease_token !== args.p_lease_token) {
                return {
                  data: { ok: false, outcome: "lease_conflict", code: "DELETION_LEASE_CONFLICT" },
                  error: null,
                };
              }
              const next = {
                ...cur,
                deletion_state: "deleted",
                deletion_lease_token: null,
                deletion_lease_expires_at: null,
              };
              rows.set(cur.id, next);
              return { data: { ok: true, outcome: "completed", record: next }, error: null };
            }
            if (fnName === "fail_project_file_deletion_lease") {
              if (rpcBehavior.failError) {
                return { data: null, error: rpcBehavior.failError };
              }
              const cur = rows.get(String(args.p_file_id));
              if (!cur || cur.deletion_lease_token !== args.p_lease_token) {
                return {
                  data: { ok: false, outcome: "lease_conflict", code: "DELETION_LEASE_CONFLICT" },
                  error: null,
                };
              }
              const next = {
                ...cur,
                deletion_state: "deletion_pending",
                deletion_last_error: String(args.p_error_message ?? ""),
                deletion_lease_token: null,
                deletion_lease_expires_at: null,
              };
              rows.set(cur.id, next);
              return { data: { ok: true, outcome: "recorded_pending" }, error: null };
            }
            if (fnName === "claim_pending_project_file_deletion_batch") {
              if (rpcBehavior.claimBatchError) {
                return { data: null, error: rpcBehavior.claimBatchError };
              }
              return { data: [], error: null };
            }
            return { data: null, error: new Error(`Unknown RPC ${fnName}`) };
          };
        }

        return {
          client,
          rows,
          getDirectUpdateCalls: () => directUpdateCalls,
          getStorageRemoveCalls: () => storageRemoveCalls,
        };
      };

      // 1. RPC absente sur le client (`adminClient.rpc` absent) -> fail-closed 503, 0 storage.remove(), 0 project_files.update()
      {
        const h = createFailClosedHarness({ omitRpcMethod: true });
        const svc = createSupabaseStorageService(h.client, { PDI_UPLOAD_TARGET: "development" });

        await expect(
          svc.deleteProjectFile(USER_A_UUID, fileId, false, PROJECT_A_UUID)
        ).rejects.toMatchObject({
          statusCode: 503,
          code: "storage/deletion-lease-rpc-unavailable",
        });
        expect(h.getStorageRemoveCalls()).toBe(0);
        expect(h.getDirectUpdateCalls()).toBe(0);

        await expect(reconcilePendingStorageDeletions(h.client)).rejects.toMatchObject({
          statusCode: 503,
          code: "storage/deletion-lease-rpc-unavailable",
        });
        expect(h.getStorageRemoveCalls()).toBe(0);
        expect(h.getDirectUpdateCalls()).toBe(0);
      }

      // 2. RPC absente en base PostgreSQL (`42883 function does not exist`) -> fail-closed 503, 0 storage.remove(), 0 fallback .update()
      {
        const h = createFailClosedHarness({
          acquireError: {
            code: "42883",
            message:
              "function public.acquire_project_file_deletion_lease(uuid, uuid, text, integer) does not exist",
          },
          claimBatchError: {
            code: "42883",
            message:
              "function public.claim_pending_project_file_deletion_batch(text, integer, integer, integer) does not exist",
          },
        });
        const svc = createSupabaseStorageService(h.client, { PDI_UPLOAD_TARGET: "development" });

        await expect(
          svc.deleteProjectFile(USER_A_UUID, fileId, false, PROJECT_A_UUID)
        ).rejects.toMatchObject({
          statusCode: 503,
          code: "storage/deletion-lease-rpc-unavailable",
        });
        expect(h.getStorageRemoveCalls()).toBe(0);
        expect(h.getDirectUpdateCalls()).toBe(0);

        await expect(reconcilePendingStorageDeletions(h.client)).rejects.toMatchObject({
          statusCode: 503,
          code: "storage/deletion-lease-rpc-unavailable",
        });
        expect(h.getStorageRemoveCalls()).toBe(0);
        expect(h.getDirectUpdateCalls()).toBe(0);
      }

      // 3. RPC inaccessible (`42501 permission denied for function`) -> fail-closed 503, 0 storage.remove(), 0 fallback .update()
      {
        const h = createFailClosedHarness({
          acquireError: {
            code: "42501",
            message: "permission denied for function acquire_project_file_deletion_lease",
          },
          claimBatchError: {
            code: "42501",
            message: "permission denied for function claim_pending_project_file_deletion_batch",
          },
        });
        const svc = createSupabaseStorageService(h.client, { PDI_UPLOAD_TARGET: "development" });

        await expect(
          svc.deleteProjectFile(USER_A_UUID, fileId, false, PROJECT_A_UUID)
        ).rejects.toMatchObject({
          statusCode: 503,
          code: "storage/deletion-lease-rpc-unavailable",
        });
        expect(h.getStorageRemoveCalls()).toBe(0);
        expect(h.getDirectUpdateCalls()).toBe(0);

        await expect(reconcilePendingStorageDeletions(h.client)).rejects.toMatchObject({
          statusCode: 503,
          code: "storage/deletion-lease-rpc-unavailable",
        });
        expect(h.getStorageRemoveCalls()).toBe(0);
        expect(h.getDirectUpdateCalls()).toBe(0);
      }

      // 4. RPC de finalisation (`complete_project_file_deletion_lease`) absente (42883) ou inaccessible (42501) :
      //    après le bail acquis et l'appel Storage, la finalisation échoue de manière fermée (503) SANS fallback .update() !
      {
        const h = createFailClosedHarness({
          completeError: {
            code: "42883",
            message: "function public.complete_project_file_deletion_lease(uuid, text) does not exist",
          },
          failError: {
            code: "42883",
            message: "function public.fail_project_file_deletion_lease(uuid, text, text) does not exist",
          },
        });
        const svc = createSupabaseStorageService(h.client, { PDI_UPLOAD_TARGET: "development" });

        await expect(
          svc.deleteProjectFile(USER_A_UUID, fileId, false, PROJECT_A_UUID)
        ).rejects.toMatchObject({
          statusCode: 503,
          code: "storage/deletion-reconciliation-error",
        });
        expect(h.getDirectUpdateCalls()).toBe(0);
        expect(h.rows.get(fileId)?.deletion_state).toBe("deletion_pending");
      }

      // 5. Preuve statique sur le code de production `src/server/supabaseRepositories.ts` :
      //    aucune mise à jour directe `.from("project_files").update(` n'existe dans tout le fichier !
      const repoSource = fs.readFileSync(
        path.join(ROOT_DIR, "src/server/supabaseRepositories.ts"),
        "utf8"
      );
      expect(repoSource).not.toMatch(/\.from\(\s*["']project_files["']\s*\)\s*\.update\s*\(/);
      expect(repoSource).not.toMatch(/Fallback atomique simulé/i);
      expect(repoSource).not.toMatch(/function \.\* does not exist/i);
    });

    it("Section 2 & 4 (P1) : le diagnostic des privilèges Storage classe immédiatement TRUNCATE, TRIGGER ou REFERENCES accordé à PUBLIC, anon ou authenticated comme EXPOSED_UNSAFE (JAMAIS GRANTED_BUT_BLOCKED_BY_RLS) et retourne NOT_VERIFIABLE si le catalogue est inaccessible", async () => {
      const db = new PGlite();
      try {
        await db.exec(`
          CREATE ROLE anon NOLOGIN;
          CREATE ROLE authenticated NOLOGIN;
          CREATE ROLE service_role NOLOGIN BYPASSRLS;
          CREATE ROLE supabase_storage_admin NOLOGIN;

          CREATE SCHEMA IF NOT EXISTS auth;
          CREATE TABLE IF NOT EXISTS auth.users (
            id uuid PRIMARY KEY,
            email text UNIQUE NOT NULL,
            email_confirmed_at timestamptz
          );
          CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $fn$
            SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid;
          $fn$;
          CREATE OR REPLACE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $fn$
            SELECT COALESCE(NULLIF(current_setting('request.jwt.claim.role', true), ''), 'anon');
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
            bucket_id text NOT NULL REFERENCES storage.buckets(id) ON DELETE CASCADE,
            name text NOT NULL,
            owner uuid,
            created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
            updated_at timestamptz NOT NULL DEFAULT timezone('utc', now())
          );
          ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
          GRANT USAGE ON SCHEMA storage TO anon, authenticated, service_role;
          GRANT SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON TABLE storage.objects TO anon, authenticated, service_role;
          CREATE OR REPLACE FUNCTION public.rls_auto_enable()
          RETURNS event_trigger
          LANGUAGE plpgsql
          SECURITY DEFINER
          SET search_path = pg_catalog
          AS $rls$
          DECLARE
            cmd record;
          BEGIN
            FOR cmd IN
              SELECT *
              FROM pg_event_trigger_ddl_commands()
              WHERE command_tag IN ('CREATE TABLE', 'CREATE TABLE AS', 'SELECT INTO')
                AND object_type IN ('table', 'partitioned table')
            LOOP
              IF cmd.schema_name IS NOT NULL AND cmd.schema_name IN ('public') THEN
                BEGIN
                  EXECUTE format('alter table if exists %s enable row level security', cmd.object_identity);
                EXCEPTION
                  WHEN OTHERS THEN NULL;
                END;
              END IF;
            END LOOP;
          END;
          $rls$;
          GRANT EXECUTE ON FUNCTION public.rls_auto_enable() TO PUBLIC, anon, authenticated;
          CREATE EVENT TRIGGER ensure_rls ON ddl_command_end EXECUTE FUNCTION public.rls_auto_enable();
        `);

        for (const relPath of MIG06_MIGRATION_FILES) {
          const sql = fs.readFileSync(path.join(ROOT_DIR, relPath), "utf8");
          await db.exec(sql);
        }

        await db.query("SELECT set_config('request.jwt.claim.role', 'service_role', false)");
        await db.exec(`
          INSERT INTO auth.users (id, email, email_confirmed_at)
          VALUES ('${SUPER_ADMIN_UUID}', '${SUPER_ADMIN_EMAIL}', '2026-11-23T00:00:00Z');
          INSERT INTO public.profiles (id, email, name, role, status)
          VALUES ('${SUPER_ADMIN_UUID}', '${SUPER_ADMIN_EMAIL}', 'Orthogonal Super Admin', 'super_admin', 'active');
          ALTER TABLE storage.objects OWNER TO supabase_storage_admin;
        `);

        const fullDiagSql = buildAlignment10ComprehensiveDiagnosticSql();

        // État nominal après les 6 migrations (avec storage.objects appartenant à supabase_storage_admin et REVOKE appliqués) :
        {
          const privRes = await db.query<Record<string, any>>(
            STORAGE_OBJECTS_DETAILED_PRIVILEGES_DIAGNOSTIC_SQL
          );
          expect(privRes.rows).toHaveLength(1);
          expect(privRes.rows[0].table_owner).toBe("supabase_storage_admin");
          expect(privRes.rows[0].rls_enabled).toBe(true);
          expect(privRes.rows[0].public_has_any_privilege).toBe(false);
          expect(privRes.rows[0].public_truncate).toBe(false);
          expect(privRes.rows[0].anon_truncate).toBe(false);
          expect(privRes.rows[0].authenticated_truncate).toBe(false);
          expect(["REVOKED", "GRANTED_BUT_BLOCKED_BY_RLS"]).toContain(
            privRes.rows[0].privilege_disposition
          );
        }

        // Cas A : Simule l'état distant Supabase où les privilèges DML (SELECT, INSERT, UPDATE, DELETE) restent accordés
        //         sur storage.objects (propriétaire supabase_storage_admin), MAIS SANS TRUNCATE/TRIGGER/REFERENCES ni PUBLIC
        //         -> `GRANTED_BUT_BLOCKED_BY_RLS` et `PASS`
        await db.exec("BEGIN;");
        try {
          await db.exec(`
            GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE storage.objects TO anon, authenticated;
          `);
          const privRes = await db.query<Record<string, any>>(
            STORAGE_OBJECTS_DETAILED_PRIVILEGES_DIAGNOSTIC_SQL
          );
          expect(privRes.rows[0].privilege_disposition).toBe("GRANTED_BUT_BLOCKED_BY_RLS");

          const diagRes = await db.query<{ check_id: string; verdict: string }>(fullDiagSql);
          expect(
            diagRes.rows.find((r) => r.check_id === "STORAGE_OBJECTS_PRIVILEGES_AND_RLS_MUTATION_BLOCK")
              ?.verdict
          ).toBe("PASS");
        } finally {
          await db.exec("ROLLBACK;");
        }

        // Cas B (Exigence critique Section 2) : TRUNCATE accordé à `anon` sur storage.objects (même avec RLS activé,
        //         table appartenant à supabase_storage_admin et 0 politique de mutation client)
        //         -> RLS ne protège PAS TRUNCATE : doit retourner `EXPOSED_UNSAFE` et `FAIL` !
        await db.exec("BEGIN;");
        try {
          await db.exec(`
            GRANT TRUNCATE ON TABLE storage.objects TO anon;
          `);
          const privRes = await db.query<Record<string, any>>(
            STORAGE_OBJECTS_DETAILED_PRIVILEGES_DIAGNOSTIC_SQL
          );
          expect(privRes.rows[0].anon_truncate).toBe(true);
          expect(privRes.rows[0].privilege_disposition).toBe("EXPOSED_UNSAFE");

          const diagRes = await db.query<{ check_id: string; verdict: string }>(fullDiagSql);
          expect(
            diagRes.rows.find((r) => r.check_id === "STORAGE_OBJECTS_PRIVILEGES_AND_RLS_MUTATION_BLOCK")
              ?.verdict
          ).toBe("FAIL");
        } finally {
          await db.exec("ROLLBACK;");
        }

        // Cas C (Exigence critique Section 2) : TRUNCATE accordé à `PUBLIC` sur storage.objects
        //         -> doit retourner `EXPOSED_UNSAFE` et `FAIL` !
        await db.exec("BEGIN;");
        try {
          await db.exec(`
            GRANT TRUNCATE ON TABLE storage.objects TO PUBLIC;
          `);
          const privRes = await db.query<Record<string, any>>(
            STORAGE_OBJECTS_DETAILED_PRIVILEGES_DIAGNOSTIC_SQL
          );
          expect(privRes.rows[0].public_has_any_privilege).toBe(true);
          expect(privRes.rows[0].public_truncate).toBe(true);
          expect(privRes.rows[0].privilege_disposition).toBe("EXPOSED_UNSAFE");

          const diagRes = await db.query<{ check_id: string; verdict: string }>(fullDiagSql);
          expect(
            diagRes.rows.find((r) => r.check_id === "STORAGE_OBJECTS_PRIVILEGES_AND_RLS_MUTATION_BLOCK")
              ?.verdict
          ).toBe("FAIL");
        } finally {
          await db.exec("ROLLBACK;");
        }

        // Cas D : TRUNCATE, TRIGGER ou REFERENCES accordé à `authenticated` sur storage.objects
        //         -> doit retourner `EXPOSED_UNSAFE` et `FAIL` !
        for (const dangerousPriv of ["TRUNCATE", "TRIGGER", "REFERENCES"] as const) {
          await db.exec("BEGIN;");
          try {
            await db.exec(`GRANT ${dangerousPriv} ON TABLE storage.objects TO authenticated;`);
            const privRes = await db.query<Record<string, any>>(
              STORAGE_OBJECTS_DETAILED_PRIVILEGES_DIAGNOSTIC_SQL
            );
            expect(
              privRes.rows[0].privilege_disposition,
              `Expected EXPOSED_UNSAFE when ${dangerousPriv} is granted to authenticated`
            ).toBe("EXPOSED_UNSAFE");

            const diagRes = await db.query<{ check_id: string; verdict: string }>(fullDiagSql);
            expect(
              diagRes.rows.find(
                (r) => r.check_id === "STORAGE_OBJECTS_PRIVILEGES_AND_RLS_MUTATION_BLOCK"
              )?.verdict
            ).toBe("FAIL");
          } finally {
            await db.exec("ROLLBACK;");
          }
        }

        // Cas E : Privilèges incomplets ou catalogue inaccessible -> `NOT_VERIFIABLE` (jamais `PASS` ni `REVOKED`)
        {
          const notVerifiablePrivSql = buildStorageObjectsDetailedPrivilegesDiagnosticSql({
            simulateInsufficientCatalogAccess: true,
          });
          const nvPrivRes = await db.query<Record<string, any>>(notVerifiablePrivSql);
          expect(nvPrivRes.rows).toHaveLength(1);
          expect(nvPrivRes.rows[0].privilege_disposition).toBe("NOT_VERIFIABLE");

          const notVerifiableFullSql = buildAlignment10ComprehensiveDiagnosticSql({
            simulateInsufficientCatalogAccess: true,
          });
          const nvFullRes = await db.query<{ check_id: string; verdict: string }>(
            notVerifiableFullSql
          );
          expect(
            nvFullRes.rows.find(
              (r) => r.check_id === "STORAGE_OBJECTS_PRIVILEGES_AND_RLS_MUTATION_BLOCK"
            )?.verdict
          ).toBe("NOT_VERIFIABLE");
        }
      } finally {
        await db.close();
      }
    });

    it("Section 3 (Auditabilité de la réconciliation) : POST /api/admin/storage/reconcile-deletions échoue de manière explicite (503 storage/reconciliation-audit-failed, auditRecorded: false) si l'écriture dans audit_logs échoue ou retourne une erreur, sans jamais exposer service_role", async () => {
      const nowEpoch = Math.floor(Date.now() / 1000);
      const superAdminJwt = buildTestSupabaseJwt({
        sub: SUPER_ADMIN_UUID,
        email: SUPER_ADMIN_EMAIL,
        aud: "authenticated",
        role: "authenticated",
        iss: `${TEST_SUPABASE_URL}/auth/v1`,
        exp: nowEpoch + 3600,
        iat: nowEpoch - 30,
      });

      let simulateAuditInsertMode: "ok" | "return_error" | "throw_exception" = "return_error";

      const mockAdminClient = {
        async rpc(fnName: string) {
          if (fnName === "claim_pending_project_file_deletion_batch") {
            return { data: [], error: null };
          }
          return { data: { ok: true }, error: null };
        },
        from(table: string) {
          if (table === "audit_logs") {
            return {
              insert: async () => {
                if (simulateAuditInsertMode === "return_error") {
                  return {
                    data: null,
                    error: { code: "42P01", message: "relation public.audit_logs is unavailable" },
                  };
                }
                if (simulateAuditInsertMode === "throw_exception") {
                  throw new Error("Connection reset while writing to audit_logs (sb_secret_hidden)");
                }
                return { data: {}, error: null };
              },
            };
          }
          return {
            select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }),
            insert: async () => ({ data: null, error: null }),
          };
        },
        storage: {
          from: () => ({
            remove: async (paths: string[]) => ({ data: paths, error: null }),
          }),
        },
      } as any;

      const reconGateway = {
        verifyAccessTokenAndGetUser: async (token: string) =>
          token === superAdminJwt
            ? {
                id: SUPER_ADMIN_UUID,
                email: SUPER_ADMIN_EMAIL,
                email_confirmed_at: "2026-11-23T00:00:00.000Z",
                user_metadata: { role: "super_admin" },
              }
            : null,
        findProfileByUserId: async (userId: string) =>
          userId === SUPER_ADMIN_UUID
            ? {
                id: SUPER_ADMIN_UUID,
                email: SUPER_ADMIN_EMAIL,
                name: "Orthogonal Super Admin",
                role: "super_admin",
                status: "active",
              }
            : null,
        getSuperAdminOverview: async () => ({} as any),
      };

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
          supabaseAuthGateway: reconGateway as any,
          supabaseAdminClient: mockAdminClient,
        },
      });

      try {
        const base = `http://127.0.0.1:${started.port}`;

        // 1. `audit_logs.insert` retourne `{ error }` -> 503 explicite, ok: false, auditRecorded: false
        simulateAuditInsertMode = "return_error";
        const errRes = await fetch(`${base}/api/admin/storage/reconcile-deletions`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${superAdminJwt}`,
          },
          body: JSON.stringify({ batchSize: 10 }),
        });
        expect(errRes.status).toBe(503);
        const errBody = await errRes.json();
        expect(errBody.ok).toBe(false);
        expect(errBody.auditRecorded).toBe(false);
        expect(errBody.code).toBe("storage/reconciliation-audit-failed");
        expect(JSON.stringify(errBody)).not.toContain("sb_secret_");

        // 2. `audit_logs.insert` lève une exception -> 503 explicite, ok: false, auditRecorded: false, zéro fuite de secret
        simulateAuditInsertMode = "throw_exception";
        const excRes = await fetch(`${base}/api/admin/storage/reconcile-deletions`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${superAdminJwt}`,
          },
          body: JSON.stringify({ batchSize: 10 }),
        });
        expect(excRes.status).toBe(503);
        const excBody = await excRes.json();
        expect(excBody.ok).toBe(false);
        expect(excBody.auditRecorded).toBe(false);
        expect(excBody.code).toBe("storage/reconciliation-audit-failed");
        expect(JSON.stringify(excBody)).not.toContain("sb_secret_");

        // 3. `audit_logs.insert` réussit -> 200 OK, ok: true, auditRecorded: true
        simulateAuditInsertMode = "ok";
        const okRes = await fetch(`${base}/api/admin/storage/reconcile-deletions`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${superAdminJwt}`,
          },
          body: JSON.stringify({ batchSize: 10 }),
        });
        expect(okRes.status).toBe(200);
        const okBody = await okRes.json();
        expect(okBody.ok).toBe(true);
        expect(okBody.auditRecorded).toBe(true);
      } finally {
        await started.close();
      }
    });
  });

  // =========================================================================
  // MIG-06-REMOTE-ALIGNMENT-12 — VALIDATION STRICTE DES RÉPONSES RPC
  // (fail_project_file_deletion_lease / complete_project_file_deletion_lease)
  // ET AUDIT FAIL-CLOSED STRICT SUR POST /api/admin/storage/reconcile-deletions
  // =========================================================================
  describe("MIG-06-REMOTE-ALIGNMENT-12 — Validation stricte des réponses RPC et Audit fail-closed", () => {
    it("Section 1 : POST /api/admin/storage/reconcile-deletions refuse strictement toute réponse audit_logs.insert() null, undefined, invalide ou avec error (503 storage/reconciliation-audit-failed, auditRecorded: false) et n'autorise auditRecorded: true que sur une réponse Supabase valide avec error: null", async () => {
      const nowEpoch = Math.floor(Date.now() / 1000);
      const superAdminJwt = buildTestSupabaseJwt({
        sub: SUPER_ADMIN_UUID,
        email: SUPER_ADMIN_EMAIL,
        aud: "authenticated",
        role: "authenticated",
        iss: `${TEST_SUPABASE_URL}/auth/v1`,
        exp: nowEpoch + 3600,
        iat: nowEpoch - 30,
      });

      type AuditMockMode =
        | "valid_no_error"
        | "with_error"
        | "null_response"
        | "undefined_response"
        | "empty_object_without_error_key"
        | "throw_exception";

      let mode: AuditMockMode = "null_response";

      const mockAdminClient = {
        async rpc(fnName: string) {
          if (fnName === "claim_pending_project_file_deletion_batch") {
            return { data: [], error: null };
          }
          return { data: { ok: true, outcome: "completed" }, error: null };
        },
        from(table: string) {
          if (table === "audit_logs") {
            return {
              insert: async () => {
                if (mode === "null_response") return null;
                if (mode === "undefined_response") return undefined;
                if (mode === "empty_object_without_error_key") return {};
                if (mode === "with_error") {
                  return {
                    data: null,
                    error: {
                      code: "42501",
                      message: "permission denied for table audit_logs (sb_secret_leaked_check)",
                    },
                  };
                }
                if (mode === "throw_exception") {
                  throw new Error("Socket closed during audit_logs insert (sb_secret_leaked_check)");
                }
                return { data: [{ id: "audit-1" }], error: null };
              },
            };
          }
          return {
            select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }),
            insert: async () => ({ data: null, error: null }),
          };
        },
        storage: {
          from: () => ({
            remove: async (paths: string[]) => ({ data: paths, error: null }),
          }),
        },
      } as any;

      const reconGateway = {
        verifyAccessTokenAndGetUser: async (token: string) =>
          token === superAdminJwt
            ? {
                id: SUPER_ADMIN_UUID,
                email: SUPER_ADMIN_EMAIL,
                email_confirmed_at: "2026-11-23T00:00:00.000Z",
                user_metadata: { role: "super_admin" },
              }
            : null,
        findProfileByUserId: async (userId: string) =>
          userId === SUPER_ADMIN_UUID
            ? {
                id: SUPER_ADMIN_UUID,
                email: SUPER_ADMIN_EMAIL,
                name: "Orthogonal Super Admin",
                role: "super_admin",
                status: "active",
              }
            : null,
        getSuperAdminOverview: async () => ({} as any),
      };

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
          supabaseAuthGateway: reconGateway as any,
          supabaseAdminClient: mockAdminClient,
        },
      });

      try {
        const base = `http://127.0.0.1:${started.port}`;

        const callReconcile = async () => {
          const res = await fetch(`${base}/api/admin/storage/reconcile-deletions`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${superAdminJwt}`,
            },
            body: JSON.stringify({ batchSize: 10 }),
          });
          const body = await res.json();
          return { status: res.status, body };
        };

        // 1. Réponse `null` -> 503, auditRecorded: false
        mode = "null_response";
        {
          const { status, body } = await callReconcile();
          expect(status).toBe(503);
          expect(body.ok).toBe(false);
          expect(body.auditRecorded).toBe(false);
          expect(body.code).toBe("storage/reconciliation-audit-failed");
        }

        // 2. Réponse `undefined` -> 503, auditRecorded: false
        mode = "undefined_response";
        {
          const { status, body } = await callReconcile();
          expect(status).toBe(503);
          expect(body.ok).toBe(false);
          expect(body.auditRecorded).toBe(false);
          expect(body.code).toBe("storage/reconciliation-audit-failed");
        }

        // 3. Réponse objet invalide sans clé `error` (`{}`) -> 503, auditRecorded: false
        mode = "empty_object_without_error_key";
        {
          const { status, body } = await callReconcile();
          expect(status).toBe(503);
          expect(body.ok).toBe(false);
          expect(body.auditRecorded).toBe(false);
          expect(body.code).toBe("storage/reconciliation-audit-failed");
        }

        // 4. Réponse avec `error` non nul -> 503, auditRecorded: false, zéro secret exposé
        mode = "with_error";
        {
          const { status, body } = await callReconcile();
          expect(status).toBe(503);
          expect(body.ok).toBe(false);
          expect(body.auditRecorded).toBe(false);
          expect(body.code).toBe("storage/reconciliation-audit-failed");
          expect(JSON.stringify(body)).not.toContain("sb_secret_");
        }

        // 5. Exception levée pendant l'insertion -> 503, auditRecorded: false, zéro secret exposé
        mode = "throw_exception";
        {
          const { status, body } = await callReconcile();
          expect(status).toBe(503);
          expect(body.ok).toBe(false);
          expect(body.auditRecorded).toBe(false);
          expect(body.code).toBe("storage/reconciliation-audit-failed");
          expect(JSON.stringify(body)).not.toContain("sb_secret_");
        }

        // 6. Réponse Supabase valide sans erreur (`{ data: [...], error: null }`) -> 200 OK, ok: true, auditRecorded: true
        mode = "valid_no_error";
        {
          const { status, body } = await callReconcile();
          expect(status).toBe(200);
          expect(body.ok).toBe(true);
          expect(body.auditRecorded).toBe(true);
        }
      } finally {
        await started.close();
      }
    });

    it("Section 2 : failClaimedRow() dans reconcilePendingStorageDeletions() vérifie strictement payload.ok === true et payload.outcome === 'recorded_pending', rejette tout payload arbitraire/incomplet/ok:false/lease_conflict/already_deleted, trace distinctement l'échec de la RPC sans masquer l'erreur Storage initiale et ne régresse jamais un état deleted", async () => {
      const fileId = "22222222-bbbb-4333-8444-555555555555";
      const storagePath = `${USER_A_UUID}/${PROJECT_A_UUID}/a1b2c3_align12-recon.pdf`;
      const leaseToken = "recon_align12_valid_lease_token";

      const runReconWithFailRpcResponse = async (
        failRpcResult: { data?: any; error?: any } | (() => Promise<any>)
      ) => {
        let directUpdateCount = 0;
        const client: any = {
          async rpc(fnName: string, args: Record<string, any>) {
            if (fnName === "claim_pending_project_file_deletion_batch") {
              return {
                data: [
                  {
                    id: fileId,
                    project_id: PROJECT_A_UUID,
                    owner_id: USER_A_UUID,
                    file_kind: "storage_file",
                    storage_bucket: PDI_STORAGE_BUCKET,
                    storage_path: storagePath,
                    deletion_state: "deletion_pending",
                    deletion_attempts: 2,
                    deletion_lease_token: leaseToken,
                  },
                ],
                error: null,
              };
            }
            if (fnName === "fail_project_file_deletion_lease") {
              expect(args.p_file_id).toBe(fileId);
              expect(args.p_lease_token).toBe(leaseToken);
              if (typeof failRpcResult === "function") {
                return await failRpcResult();
              }
              return failRpcResult;
            }
            return { data: null, error: new Error(`Unexpected RPC ${fnName}`) };
          },
          from() {
            return {
              update: () => ({
                eq: async () => {
                  directUpdateCount += 1;
                  throw new Error("FORBIDDEN_DIRECT_UPDATE");
                },
              }),
            };
          },
          storage: {
            from: () => ({
              // Simule une erreur Storage ambiguë (503) pour déclencher failClaimedRow()
              remove: async () => ({
                data: null,
                error: { statusCode: 503, message: "Upstream Storage gateway timeout" },
              }),
            }),
          },
        };

        const report = await reconcilePendingStorageDeletions(client);
        expect(directUpdateCount).toBe(0);
        return report;
      };

      // 1. Cas nominal positif : `{ ok: true, outcome: "recorded_pending" }` -> 1 seule erreur (l'erreur Storage initiale), aucune erreur RPC
      {
        const report = await runReconWithFailRpcResponse({
          data: { ok: true, outcome: "recorded_pending", attempts: 2 },
          error: null,
        });
        expect(report.scanned).toBe(1);
        expect(report.stillPending).toBe(1);
        expect(report.finalized).toBe(0);
        expect(report.errors).toHaveLength(1);
        expect(report.errors[0]).toEqual({
          fileId,
          reason: "[ambiguous_error] Upstream Storage gateway timeout",
        });
      }

      // 2. Objet JSON quelconque `{}` ou `{ status: "deletion_pending" }` ou `{ ok: true }` sans `outcome: "recorded_pending"`
      //    -> refusé, l'erreur Storage initiale ET l'échec de la RPC apparaissent tous deux distinctement dans report.errors !
      for (const invalidPayload of [
        {},
        { foo: "bar" },
        { ok: true },
        { ok: true, outcome: "unknown_status" },
        { ok: false, outcome: "recorded_pending" },
      ]) {
        const report = await runReconWithFailRpcResponse({
          data: invalidPayload,
          error: null,
        });
        expect(report.scanned).toBe(1);
        expect(report.stillPending).toBe(1);
        expect(report.errors).toHaveLength(2);
        expect(report.errors[0].reason).toContain(
          "[ambiguous_error] Upstream Storage gateway timeout"
        );
        expect(report.errors[1].reason).toContain("[fail_lease_rpc_failed:invalid_payload]");
      }

      // 3. `lease_conflict` (`{ ok: false, outcome: "lease_conflict", code: "DELETION_LEASE_CONFLICT" }`)
      //    -> leaseConflicts incrémenté, erreur Storage initiale + erreur RPC distincte
      {
        const report = await runReconWithFailRpcResponse({
          data: { ok: false, outcome: "lease_conflict", code: "DELETION_LEASE_CONFLICT" },
          error: null,
        });
        expect(report.scanned).toBe(1);
        expect(report.leaseConflicts).toBe(1);
        expect(report.errors).toHaveLength(2);
        expect(report.errors[0].reason).toContain(
          "[ambiguous_error] Upstream Storage gateway timeout"
        );
        expect(report.errors[1].reason).toContain("[fail_lease_rpc_failed:lease_conflict]");
      }

      // 4. `already_deleted` (`{ ok: false, outcome: "already_deleted", code: "ALREADY_TERMINAL_DELETED" }`)
      //    -> jamais de régression de `deleted`, finalized = 1, erreur Storage initiale + trace distincte du rejet RPC `already_deleted`
      {
        const report = await runReconWithFailRpcResponse({
          data: { ok: false, outcome: "already_deleted", code: "ALREADY_TERMINAL_DELETED" },
          error: null,
        });
        expect(report.scanned).toBe(1);
        expect(report.finalized).toBe(1);
        expect(report.stillPending).toBe(0);
        expect(report.errors).toHaveLength(2);
        expect(report.errors[0].reason).toContain(
          "[ambiguous_error] Upstream Storage gateway timeout"
        );
        expect(report.errors[1].reason).toContain("[fail_lease_rpc_failed:already_deleted]");
      }

      // 5. Réponse RPC `data: null` ou erreur SQL ou exception levée
      //    -> erreur Storage initiale + erreur `[fail_lease_rpc_failed:rpc_error]` distincte
      {
        const reportNull = await runReconWithFailRpcResponse({ data: null, error: null });
        expect(reportNull.errors).toHaveLength(2);
        expect(reportNull.errors[0].reason).toContain(
          "[ambiguous_error] Upstream Storage gateway timeout"
        );
        expect(reportNull.errors[1].reason).toContain("[fail_lease_rpc_failed:rpc_error]");

        const reportThrow = await runReconWithFailRpcResponse(async () => {
          throw new Error("Database connection lost during fail_project_file_deletion_lease");
        });
        expect(reportThrow.errors).toHaveLength(2);
        expect(reportThrow.errors[0].reason).toContain(
          "[ambiguous_error] Upstream Storage gateway timeout"
        );
        expect(reportThrow.errors[1].reason).toContain("[fail_lease_rpc_failed:rpc_error]");
      }
    });
  });

  // =========================================================================
  // MIG-06 REMOTE ALIGNMENT — PHASE 1/2 :
  // - Alignement du schéma et création contrôlée des 5 tables absentes
  // - Extension contrôlée de public.project_files (storage_bucket, storage_path, checksum_sha256, storage_file)
  // - Sécurité initiale par défaut (ENABLE + FORCE RLS, REVOKE PUBLIC/anon/authenticated, GRANT service_role, 0 policy métier)
  // - 5 RPC transactionnelles Phase 1 (service_role uniquement)
  // - Vérification structurelle fail-closed (pas de CREATE TABLE IF NOT EXISTS aveugle)
  // - Diagnostics SQL lecture seule (10 contrôles PHASE1_01 à PHASE1_10 : PASS / FAIL / NOT_VERIFIABLE)
  // - Non-régression Super Admin et compatibilité complète avec la Phase 2
  // =========================================================================
  describe("MIG-06 REMOTE ALIGNMENT — PHASE 1/2 — Alignement du schéma, 5 tables absentes & diagnostics SQL Phase 1", () => {
    it("vérifie sur PGlite l'application isolée de la Phase 1 après MIG-02, l'idempotence, le rejet fail-closed d'une table préexistante incompatible, les 10 diagnostics SQL Phase 1 (PASS/FAIL/NOT_VERIFIABLE) et l'enchaînement propre avec la Phase 2", async () => {
      const phase1Db = new PGlite();
      try {
        await phase1Db.exec(`
          CREATE ROLE anon NOLOGIN;
          CREATE ROLE authenticated NOLOGIN;
          CREATE ROLE service_role NOLOGIN BYPASSRLS;
          CREATE ROLE supabase_storage_admin NOLOGIN;

          CREATE SCHEMA IF NOT EXISTS auth;
          CREATE TABLE IF NOT EXISTS auth.users (
            id uuid PRIMARY KEY,
            email text NOT NULL UNIQUE,
            email_confirmed_at timestamptz
          );
          CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $fn$
            SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid;
          $fn$;
          CREATE OR REPLACE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $fn$
            SELECT COALESCE(NULLIF(current_setting('request.jwt.claim.role', true), ''), 'anon');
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
          GRANT USAGE ON SCHEMA storage TO anon, authenticated, service_role;
          GRANT SELECT, INSERT, UPDATE, DELETE ON storage.objects TO anon, authenticated, service_role;

          CREATE OR REPLACE FUNCTION public.rls_auto_enable()
          RETURNS event_trigger
          LANGUAGE plpgsql
          SECURITY DEFINER
          SET search_path = pg_catalog
          AS $rls_fn$
          DECLARE
            cmd record;
          BEGIN
            FOR cmd IN
              SELECT *
              FROM pg_event_trigger_ddl_commands()
              WHERE command_tag IN ('CREATE TABLE', 'CREATE TABLE AS', 'SELECT INTO')
                AND object_type IN ('table', 'partitioned table')
            LOOP
              IF cmd.schema_name IS NOT NULL AND cmd.schema_name IN ('public') THEN
                BEGIN
                  EXECUTE format('alter table if exists %s enable row level security', cmd.object_identity);
                EXCEPTION
                  WHEN OTHERS THEN
                    NULL;
                END;
              END IF;
            END LOOP;
          END;
          $rls_fn$;

          GRANT EXECUTE ON FUNCTION public.rls_auto_enable() TO PUBLIC, anon, authenticated;
          CREATE EVENT TRIGGER ensure_rls ON ddl_command_end EXECUTE FUNCTION public.rls_auto_enable();
        `);

        // 1. Applique uniquement les 3 migrations MIG-02 (état distant connu avant Phase 1)
        const mig02Files = MIG06_MIGRATION_FILES.slice(0, 3);
        for (const relPath of mig02Files) {
          await phase1Db.exec(fs.readFileSync(path.join(ROOT_DIR, relPath), "utf8"));
        }

        // Seed du Super Admin intouchable et d'un utilisateur/projet de test
        await phase1Db.query("SELECT set_config('request.jwt.claim.role', 'service_role', false)");
        await phase1Db.exec(`
          INSERT INTO auth.users (id, email, email_confirmed_at) VALUES
            ('${SUPER_ADMIN_UUID}', '${SUPER_ADMIN_EMAIL}', '2026-11-23T00:00:00.000Z'),
            ('${USER_A_UUID}', '${USER_A_EMAIL}', now());
          INSERT INTO public.profiles (id, email, name, role, status) VALUES
            ('${SUPER_ADMIN_UUID}', '${SUPER_ADMIN_EMAIL}', 'Orthogonal Super Admin', 'super_admin', 'active'),
            ('${USER_A_UUID}', '${USER_A_EMAIL}', 'User A', 'client', 'active');
          INSERT INTO public.projects (id, owner_id, name) VALUES
            ('${PROJECT_A_UUID}', '${USER_A_UUID}', 'Project A');
          INSERT INTO public.project_members (project_id, user_id, member_role) VALUES
            ('${PROJECT_A_UUID}', '${USER_A_UUID}', 'owner');
        `);

        const phase1Sql = fs.readFileSync(
          path.join(
            ROOT_DIR,
            "supabase/migrations/20261128000100_mig06_supabase_complete_schema.sql"
          ),
          "utf8"
        );

        // 2. Avant Phase 1 : le diagnostic Phase 1 doit signaler FAIL sur les tables/colonnes/RPC absentes
        //    mais PASS sur les 12 tables MIG-02 déjà en place et l'absence d'objets Phase 2
        const beforePhase1Diag = await phase1Db.query<{
          check_id: string;
          verdict: string;
        }>(MIG06_PHASE1_SCHEMA_DIAGNOSTIC_SQL);
        expect(beforePhase1Diag.rows).toHaveLength(10);
        const beforeMap = new Map(beforePhase1Diag.rows.map((r) => [r.check_id, r]));
        expect(beforeMap.get("PHASE1_07_TWELVE_MIG02_TABLES_UNMODIFIED")?.verdict).toBe("PASS");
        expect(beforeMap.get("PHASE1_10_NO_PHASE2_OBJECTS_PREMATURE_OR_DUPLICATED")?.verdict).toBe("PASS");
        expect(beforeMap.get("PHASE1_01_ALL_17_PUBLIC_TABLES_PRESENT")?.verdict).toBe("FAIL");
        expect(beforeMap.get("PHASE1_02_FIVE_NEW_TABLES_EXACT_STRUCTURE")?.verdict).toBe("FAIL");
        expect(beforeMap.get("PHASE1_03_PROJECT_FILES_PHASE1_COLUMNS")?.verdict).toBe("FAIL");
        expect(beforeMap.get("PHASE1_04_PROJECT_FILES_FILE_KIND_STORAGE_FILE_CONSTRAINT")?.verdict).toBe("FAIL");
        expect(beforeMap.get("PHASE1_09_PHASE1_RPC_FUNCTIONS_EXACT_SIGNATURES")?.verdict).toBe("FAIL");

        // 3. MIG-06 PHASE 1/2 — FIX-01 (Section 6) : Tests de non-régression obligatoires avant application nominale :
        //    Vérifie les scénarios 1 à 7 d'incompatibilité structurelle et démontre le ROLLBACK complet de la transaction
        //    (les 5 tables de Phase 1 restent absentes et project_files reste à l'état MIG-02 à 23 colonnes après chaque rejet).
        const assertPhase1RolledBackCompletely = async () => {
          const tblCountRes = await phase1Db.query<{ cnt: number }>(`
            SELECT count(*)::int AS cnt
            FROM pg_catalog.pg_class c
            JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = 'public'
              AND c.relname IN (
                'payment_webhook_events',
                'app_settings',
                'commercial_visits',
                'notifications',
                'interactive_diagrams'
              )
          `);
          expect(tblCountRes.rows[0].cnt).toBe(0);

          const pfColCountRes = await phase1Db.query<{ cnt: number }>(`
            SELECT count(*)::int AS cnt
            FROM pg_catalog.pg_attribute a
            WHERE a.attrelid = to_regclass('public.project_files')
              AND a.attnum > 0
              AND NOT a.attisdropped
          `);
          expect(pfColCountRes.rows[0].cnt).toBe(23);
        };

        // Scénario 1 : Table préexistante avec toutes les colonnes, types, NOT NULL et DEFAULT corrects, mais une PK incorrecte (PK sur (key, is_public) au lieu de (key)) -> rejetée + rollback complet
        await phase1Db.exec(`
          CREATE TABLE public.app_settings (
            key text NOT NULL CHECK (key ~ '^[a-z0-9_.-]{2,96}$'),
            value jsonb NOT NULL DEFAULT '{}'::jsonb,
            is_public boolean NOT NULL DEFAULT false,
            updated_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
            created_at timestamptz NOT NULL DEFAULT now(),
            updated_at timestamptz NOT NULL DEFAULT now(),
            PRIMARY KEY (key, is_public)
          );
        `);
        await expect(phase1Db.exec(phase1Sql)).rejects.toThrow(
          /MIG-06 Phase 1 structural incompatibility detected on Phase 1 PRIMARY KEY constraints/
        );
        await phase1Db.exec(`ROLLBACK;`);
        await phase1Db.exec(`DROP TABLE public.app_settings;`);
        await assertPhase1RolledBackCompletely();

        // Scénario 2 : Table préexistante avec colonnes et PK correctes, mais une FK incorrecte (ON DELETE CASCADE au lieu de ON DELETE SET NULL sur updated_by) -> rejetée + rollback complet
        await phase1Db.exec(`
          CREATE TABLE public.app_settings (
            key text PRIMARY KEY CHECK (key ~ '^[a-z0-9_.-]{2,96}$'),
            value jsonb NOT NULL DEFAULT '{}'::jsonb,
            is_public boolean NOT NULL DEFAULT false,
            updated_by uuid REFERENCES public.profiles(id) ON DELETE CASCADE,
            created_at timestamptz NOT NULL DEFAULT now(),
            updated_at timestamptz NOT NULL DEFAULT now()
          );
        `);
        await expect(phase1Db.exec(phase1Sql)).rejects.toThrow(
          /MIG-06 Phase 1 structural incompatibility detected on Phase 1 FOREIGN KEY constraints/
        );
        await phase1Db.exec(`ROLLBACK;`);
        await phase1Db.exec(`DROP TABLE public.app_settings;`);
        await assertPhase1RolledBackCompletely();

        // Scénario 3 : Table préexistante avec colonnes, PK et FK correctes, mais contrainte CHECK manquante ou incorrecte -> rejetée + rollback complet
        await phase1Db.exec(`
          CREATE TABLE public.app_settings (
            key text PRIMARY KEY CHECK (char_length(key) >= 1),
            value jsonb NOT NULL DEFAULT '{}'::jsonb,
            is_public boolean NOT NULL DEFAULT false,
            updated_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
            created_at timestamptz NOT NULL DEFAULT now(),
            updated_at timestamptz NOT NULL DEFAULT now()
          );
        `);
        await expect(phase1Db.exec(phase1Sql)).rejects.toThrow(
          /MIG-06 Phase 1 structural incompatibility detected on Phase 1 CHECK constraints/
        );
        await phase1Db.exec(`ROLLBACK;`);
        await phase1Db.exec(`DROP TABLE public.app_settings;`);
        await assertPhase1RolledBackCompletely();

        // Scénario 4 : Table préexistante avec colonnes, PK, FK et CHECK corrects, mais valeur DEFAULT incorrecte (is_public DEFAULT true au lieu de false) -> rejetée + rollback complet
        await phase1Db.exec(`
          CREATE TABLE public.app_settings (
            key text PRIMARY KEY CHECK (key ~ '^[a-z0-9_.-]{2,96}$'),
            value jsonb NOT NULL DEFAULT '{}'::jsonb,
            is_public boolean NOT NULL DEFAULT true,
            updated_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
            created_at timestamptz NOT NULL DEFAULT now(),
            updated_at timestamptz NOT NULL DEFAULT now()
          );
        `);
        await expect(phase1Db.exec(phase1Sql)).rejects.toThrow(
          /MIG-06 Phase 1 structural incompatibility detected on Phase 1 columns\/defaults/
        );
        await phase1Db.exec(`ROLLBACK;`);
        await phase1Db.exec(`DROP TABLE public.app_settings;`);
        await assertPhase1RolledBackCompletely();

        // Scénario 5 : Table préexistante avec un index de définition incorrecte (idx_commercial_visits_created en ASC au lieu de DESC) -> rejetée sans suppression automatique + rollback complet
        await phase1Db.exec(`
          CREATE TABLE public.commercial_visits (
            id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
            visitor_user_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
            visitor_email text CHECK (visitor_email IS NULL OR char_length(btrim(visitor_email)) BETWEEN 3 AND 320),
            country text CHECK (country IS NULL OR char_length(country) <= 100),
            country_code char(2) CHECK (country_code IS NULL OR country_code ~ '^[A-Z]{2}$'),
            city text CHECK (city IS NULL OR char_length(city) <= 100),
            source text CHECK (source IS NULL OR char_length(source) <= 120),
            page_path text CHECK (page_path IS NULL OR char_length(page_path) <= 255),
            user_agent text CHECK (user_agent IS NULL OR char_length(user_agent) <= 500),
            created_at timestamptz NOT NULL DEFAULT now()
          );
          CREATE INDEX idx_commercial_visits_created ON public.commercial_visits (created_at ASC);
        `);
        await expect(phase1Db.exec(phase1Sql)).rejects.toThrow(
          /MIG-06 Phase 1 structural incompatibility detected on Phase 1 INDEX definitions/
        );
        await phase1Db.exec(`ROLLBACK;`);
        await phase1Db.exec(`DROP TABLE public.commercial_visits;`);
        await assertPhase1RolledBackCompletely();

        // Scénario 6 : Table préexistante avec un trigger incorrect (AFTER UPDATE au lieu de BEFORE UPDATE ou fonction différente) -> détectée et rejetée sans DROP TRIGGER automatique + rollback complet
        await phase1Db.exec(`
          CREATE TABLE public.app_settings (
            key text PRIMARY KEY CHECK (key ~ '^[a-z0-9_.-]{2,96}$'),
            value jsonb NOT NULL DEFAULT '{}'::jsonb,
            is_public boolean NOT NULL DEFAULT false,
            updated_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
            created_at timestamptz NOT NULL DEFAULT now(),
            updated_at timestamptz NOT NULL DEFAULT now()
          );
          CREATE TRIGGER trg_app_settings_set_updated_at
            AFTER UPDATE ON public.app_settings
            FOR EACH ROW
            EXECUTE FUNCTION public.set_current_timestamp_updated_at();
        `);
        await expect(phase1Db.exec(phase1Sql)).rejects.toThrow(
          /MIG-06 Phase 1 structural incompatibility detected on Phase 1 TRIGGER definitions/
        );
        await phase1Db.exec(`ROLLBACK;`);
        await phase1Db.exec(`DROP TABLE public.app_settings;`);
        await assertPhase1RolledBackCompletely();

        // Scénario 7 (FIX-01 / FIX-02 #7) : Contrainte CHECK supplémentaire et inconnue sur `project_files.file_kind` -> provoque un arrêt explicite SANS suppression de la contrainte inconnue + rollback complet
        await phase1Db.exec(`
          ALTER TABLE public.project_files
            ADD CONSTRAINT custom_unknown_file_kind_guard
            CHECK (file_kind <> 'forbidden_custom_kind');
        `);
        await expect(phase1Db.exec(phase1Sql)).rejects.toThrow(
          /unknown or additional CHECK constraint\(s\) detected and preserved without deletion: custom_unknown_file_kind_guard/
        );
        await phase1Db.exec(`ROLLBACK;`);
        // Vérifie que la contrainte supplémentaire inconnue n'a PAS été supprimée
        const unknownConStillExists = await phase1Db.query<{ cnt: number }>(`
          SELECT count(*)::int AS cnt
          FROM pg_catalog.pg_constraint
          WHERE conrelid = to_regclass('public.project_files')
            AND conname = 'custom_unknown_file_kind_guard'
        `);
        expect(unknownConStillExists.rows[0].cnt).toBe(1);
        await phase1Db.exec(`
          ALTER TABLE public.project_files
            DROP CONSTRAINT custom_unknown_file_kind_guard;
        `);
        await assertPhase1RolledBackCompletely();

        // FIX-02 Scénario 3 : Expression à 5 valeurs avec `OR true` -> rejetée avec rollback complet
        await phase1Db.exec(`
          ALTER TABLE public.project_files DROP CONSTRAINT project_files_file_kind_check;
          ALTER TABLE public.project_files
            ADD CONSTRAINT project_files_file_kind_check
            CHECK (file_kind = ANY (ARRAY['attachment','cad_export','drive_file','isometric','storage_file']) OR true);
        `);
        await expect(phase1Db.exec(phase1Sql)).rejects.toThrow(
          /MIG-06 Phase 1 structural incompatibility on project_files_file_kind_check: unexpected constraint definition/
        );
        await phase1Db.exec(`ROLLBACK;`);
        await assertPhase1RolledBackCompletely();

        // FIX-02 Scénario 4 : Expression à 5 valeurs avec une condition supplémentaire -> rejetée avec rollback complet
        await phase1Db.exec(`
          ALTER TABLE public.project_files DROP CONSTRAINT project_files_file_kind_check;
          ALTER TABLE public.project_files
            ADD CONSTRAINT project_files_file_kind_check
            CHECK (file_kind IN ('drive_file', 'storage_file', 'isometric', 'cad_export', 'attachment') AND name IS NOT NULL);
        `);
        await expect(phase1Db.exec(phase1Sql)).rejects.toThrow(
          /MIG-06 Phase 1 structural incompatibility on project_files_file_kind_check/
        );
        await phase1Db.exec(`ROLLBACK;`);
        await assertPhase1RolledBackCompletely();

        // FIX-02 Scénario 5 : Expression contenant les bonnes valeurs mais une logique inversée -> rejetée avec rollback complet
        await phase1Db.exec(`
          ALTER TABLE public.project_files DROP CONSTRAINT project_files_file_kind_check;
          ALTER TABLE public.project_files
            ADD CONSTRAINT project_files_file_kind_check
            CHECK (file_kind <> ALL (ARRAY['drive_file', 'storage_file', 'isometric', 'cad_export', 'attachment']));
        `);
        await expect(phase1Db.exec(phase1Sql)).rejects.toThrow(
          /MIG-06 Phase 1 structural incompatibility on project_files_file_kind_check: unexpected constraint definition/
        );
        await phase1Db.exec(`ROLLBACK;`);
        await assertPhase1RolledBackCompletely();

        // FIX-02 Scénario 6 : Contrainte `NOT VALID` (`convalidated = false`) -> rejetée avec rollback complet
        await phase1Db.exec(`
          ALTER TABLE public.project_files DROP CONSTRAINT project_files_file_kind_check;
          ALTER TABLE public.project_files
            ADD CONSTRAINT project_files_file_kind_check
            CHECK (file_kind IN ('drive_file', 'storage_file', 'isometric', 'cad_export', 'attachment')) NOT VALID;
        `);
        await expect(phase1Db.exec(phase1Sql)).rejects.toThrow(
          /MIG-06 Phase 1 structural incompatibility on project_files_file_kind_check: constraint is NOT VALID \(convalidated=false\)/
        );
        await phase1Db.exec(`ROLLBACK;`);
        await assertPhase1RolledBackCompletely();

        // Restaure l'expression historique MIG-02 exacte à 4 valeurs avant de tester les précontrôles de colonnes MIG-02
        await phase1Db.exec(`
          ALTER TABLE public.project_files DROP CONSTRAINT project_files_file_kind_check;
          ALTER TABLE public.project_files
            ADD CONSTRAINT project_files_file_kind_check
            CHECK (file_kind IN ('drive_file', 'isometric', 'cad_export', 'attachment'));
        `);

        // FIX-02 Scénario 8 : Colonne MIG-02 manquante sur `project_files` -> rejetée avant modification avec rollback complet
        await phase1Db.exec(`
          ALTER TABLE public.project_files RENAME COLUMN fluid_code TO fluid_code_temporarily_renamed;
        `);
        await expect(phase1Db.exec(phase1Sql)).rejects.toThrow(
          /MIG-06 Phase 1 pre-check failure on public\.project_files before modification: .*col=fluid_code expected=\(type=text, notnull=false\) actual=\(type=MISSING, notnull=MISSING\)/
        );
        await phase1Db.exec(`ROLLBACK;`);
        await phase1Db.exec(`
          ALTER TABLE public.project_files RENAME COLUMN fluid_code_temporarily_renamed TO fluid_code;
        `);
        await assertPhase1RolledBackCompletely();

        // FIX-02 Scénario 9 : Mauvais type ou nullabilité sur une colonne MIG-02 de `project_files` -> rejetée avant modification avec rollback complet
        await phase1Db.exec(`
          ALTER TABLE public.project_files ALTER COLUMN name DROP NOT NULL;
        `);
        await expect(phase1Db.exec(phase1Sql)).rejects.toThrow(
          /MIG-06 Phase 1 pre-check failure on public\.project_files before modification: col=name expected=\(type=text, notnull=true\) actual=\(type=text, notnull=false\)/
        );
        await phase1Db.exec(`ROLLBACK;`);
        await phase1Db.exec(`
          ALTER TABLE public.project_files ALTER COLUMN name SET NOT NULL;
        `);
        await assertPhase1RolledBackCompletely();

        // FIX-02 Scénario 1 & FIX-01 Scénario 8 : Expression exacte à 4 valeurs -> remplacement historique autorisé
        //              SANS toucher aux autres contraintes de `project_files` (leurs OID restent strictement identiques)
        const otherProjectFilesConstraintsBefore = await phase1Db.query<{
          conname: string;
          oid: number;
        }>(`
          SELECT conname, oid::int AS oid
          FROM pg_catalog.pg_constraint
          WHERE conrelid = to_regclass('public.project_files')
            AND conname <> 'project_files_file_kind_check'
          ORDER BY conname
        `);
        expect(otherProjectFilesConstraintsBefore.rows.length).toBeGreaterThanOrEqual(11);

        // 4. Exécute le lot SQL Phase 1 nominal (remplace l'expression historique à 4 valeurs par l'expression Phase 1 à 5 valeurs)
        await phase1Db.exec(phase1Sql);

        const otherProjectFilesConstraintsAfter = await phase1Db.query<{
          conname: string;
          oid: number;
        }>(`
          SELECT conname, oid::int AS oid
          FROM pg_catalog.pg_constraint
          WHERE conrelid = to_regclass('public.project_files')
            AND conname NOT IN (
              'project_files_file_kind_check',
              'project_files_storage_bucket_check',
              'project_files_storage_path_check',
              'project_files_checksum_sha256_check'
            )
          ORDER BY conname
        `);
        expect(otherProjectFilesConstraintsAfter.rows).toEqual(
          otherProjectFilesConstraintsBefore.rows
        );

        // 5. Exécute les 10 contrôles du diagnostic SQL Phase 1 : tous doivent être à PASS
        const afterPhase1Diag = await phase1Db.query<{
          check_id: string;
          verdict: string;
        }>(MIG06_PHASE1_SCHEMA_DIAGNOSTIC_SQL);
        expect(afterPhase1Diag.rows).toHaveLength(10);
        for (const row of afterPhase1Diag.rows) {
          expect(row.verdict, row.check_id).toBe("PASS");
        }

        // Vérifie que le diagnostic `PHASE1_04_PROJECT_FILES_FILE_KIND_STORAGE_FILE_CONSTRAINT` retourne `FAIL`
        // pour chacune des dérives d'expression ou de validation (`OR true`, condition supplémentaire, logique inversée, `NOT VALID`)
        for (const badConstraintSql of [
          `CHECK (file_kind = ANY (ARRAY['attachment','cad_export','drive_file','isometric','storage_file']) OR true)`,
          `CHECK (file_kind IN ('drive_file', 'storage_file', 'isometric', 'cad_export', 'attachment') AND name IS NOT NULL)`,
          `CHECK (file_kind <> ALL (ARRAY['drive_file', 'storage_file', 'isometric', 'cad_export', 'attachment']))`,
          `CHECK (file_kind IN ('drive_file', 'storage_file', 'isometric', 'cad_export', 'attachment')) NOT VALID`,
        ]) {
          await phase1Db.exec(`
            ALTER TABLE public.project_files DROP CONSTRAINT project_files_file_kind_check;
            ALTER TABLE public.project_files ADD CONSTRAINT project_files_file_kind_check ${badConstraintSql};
          `);
          const badFileKindDiag = await phase1Db.query<{
            check_id: string;
            verdict: string;
          }>(MIG06_PHASE1_SCHEMA_DIAGNOSTIC_SQL);
          const badFileKindMap = new Map(badFileKindDiag.rows.map((r) => [r.check_id, r.verdict]));
          expect(
            badFileKindMap.get("PHASE1_04_PROJECT_FILES_FILE_KIND_STORAGE_FILE_CONSTRAINT"),
            badConstraintSql
          ).toBe("FAIL");
        }

        // Restaure l'expression canonique Phase 1 à 5 valeurs validée
        await phase1Db.exec(`
          ALTER TABLE public.project_files DROP CONSTRAINT project_files_file_kind_check;
          ALTER TABLE public.project_files
            ADD CONSTRAINT project_files_file_kind_check
            CHECK (file_kind IN ('drive_file', 'storage_file', 'isometric', 'cad_export', 'attachment'));
        `);

        // Scénario 9 (FIX-01) : Une colonne supplémentaire non prévue sur `project_files` provoque `FAIL` dans le diagnostic `PHASE1_03_PROJECT_FILES_PHASE1_COLUMNS`
        //              ET est rejetée par le précontrôle Phase 1 lors d'une réexécution
        await phase1Db.exec(`
          ALTER TABLE public.project_files ADD COLUMN unexpected_extra_col text;
        `);
        const extraColDiag = await phase1Db.query<{
          check_id: string;
          verdict: string;
        }>(MIG06_PHASE1_SCHEMA_DIAGNOSTIC_SQL);
        const extraColMap = new Map(extraColDiag.rows.map((r) => [r.check_id, r.verdict]));
        expect(extraColMap.get("PHASE1_03_PROJECT_FILES_PHASE1_COLUMNS")).toBe("FAIL");

        await expect(phase1Db.exec(phase1Sql)).rejects.toThrow(
          /MIG-06 Phase 1 pre-check failure on public\.project_files before modification: col=unexpected_extra_col expected=\(type=ABSENT, notnull=ABSENT\) actual=\(type=text, notnull=false\)/
        );
        await phase1Db.exec(`ROLLBACK;`);
        await phase1Db.exec(`
          ALTER TABLE public.project_files DROP COLUMN unexpected_extra_col;
        `);

        // Vérifie que `PHASE1_05_FOREIGN_KEYS_CONSTRAINTS_AND_INDEXES` vérifie les définitions réelles (et pas juste les noms/comptages) :
        // Si un index a le bon nom mais une mauvaise définition (ex: ASC au lieu de DESC), `PHASE1_05` doit retourner `FAIL`
        await phase1Db.exec(`
          DROP INDEX public.idx_commercial_visits_created;
          CREATE INDEX idx_commercial_visits_created ON public.commercial_visits (created_at ASC);
        `);
        const badIdxDiag = await phase1Db.query<{
          check_id: string;
          verdict: string;
        }>(MIG06_PHASE1_SCHEMA_DIAGNOSTIC_SQL);
        const badIdxMap = new Map(badIdxDiag.rows.map((r) => [r.check_id, r.verdict]));
        expect(badIdxMap.get("PHASE1_05_FOREIGN_KEYS_CONSTRAINTS_AND_INDEXES")).toBe("FAIL");

        // Restaure l'index canonique DESC et vérifie que les 10 contrôles repassent à PASS
        await phase1Db.exec(`
          DROP INDEX public.idx_commercial_visits_created;
          CREATE INDEX idx_commercial_visits_created ON public.commercial_visits (created_at DESC);
        `);
        const restoredDiag = await phase1Db.query<{
          check_id: string;
          verdict: string;
        }>(MIG06_PHASE1_SCHEMA_DIAGNOSTIC_SQL);
        for (const row of restoredDiag.rows) {
          expect(row.verdict, row.check_id).toBe("PASS");
        }

        // 6. Vérifie que si l'accès aux catalogues est insuffisant, tous les contrôles retournent NOT_VERIFIABLE (jamais PASS)
        const notVerifiableDiag = await phase1Db.query<{
          check_id: string;
          verdict: string;
        }>(buildMig06Phase1SchemaDiagnosticSql({ simulateInsufficientCatalogAccess: true }));
        expect(notVerifiableDiag.rows).toHaveLength(10);
        for (const row of notVerifiableDiag.rows) {
          expect(row.verdict).toBe("NOT_VERIFIABLE");
        }

        // 7. Vérifie l'idempotence stricte de la Phase 1 :
        //    Une ré-exécution complète du script Phase 1 réussit sans erreur et conserve le même OID de contrainte project_files_file_kind_check
        const fkCheckOidBefore = await phase1Db.query<{ oid: number }>(`
          SELECT oid::int AS oid
          FROM pg_catalog.pg_constraint
          WHERE conrelid = to_regclass('public.project_files')
            AND conname = 'project_files_file_kind_check'
        `);
        expect(fkCheckOidBefore.rows).toHaveLength(1);

        await phase1Db.exec(phase1Sql);

        const fkCheckOidAfter = await phase1Db.query<{ oid: number }>(`
          SELECT oid::int AS oid
          FROM pg_catalog.pg_constraint
          WHERE conrelid = to_regclass('public.project_files')
            AND conname = 'project_files_file_kind_check'
        `);
        expect(fkCheckOidAfter.rows[0].oid).toBe(fkCheckOidBefore.rows[0].oid);

        // 8. Vérifie que le Super Admin existant est strictement préservé et intouché
        const saProfile = await phase1Db.query<{
          id: string;
          email: string;
          role: string;
          status: string;
        }>(`
          SELECT id, email, role, status
          FROM public.profiles
          WHERE id = '${SUPER_ADMIN_UUID}'
        `);
        expect(saProfile.rows[0]).toEqual({
          id: SUPER_ADMIN_UUID,
          email: SUPER_ADMIN_EMAIL,
          role: "super_admin",
          status: "active",
        });

        // 9. Vérifie qu'en Phase 1 (avant Phase 2), les 5 nouvelles tables sont fermées par défaut
        //    (ENABLE + FORCE RLS, REVOKE ALL FROM PUBLIC/anon/authenticated, 0 policy)
        for (const roleName of ["anon", "authenticated"]) {
          await phase1Db.exec(`SET ROLE ${roleName};`);
          for (const tbl of [
            "payment_webhook_events",
            "app_settings",
            "commercial_visits",
            "notifications",
            "interactive_diagrams",
          ]) {
            await expect(phase1Db.query(`SELECT * FROM public.${tbl}`)).rejects.toThrow(
              /permission denied/i
            );
          }
          await phase1Db.exec("RESET ROLE;");
        }

        // 10. Scénario 10 : Vérifie qu'une Phase 1 correcte est 100 % compatible avec la migration consolidée de Phase 2
        //     (20261130000100_mig06_phase2_remote_alignment_final.sql + 20261130000200_mig06_fix03 + 20261130000300_mig06_fix04) et passe les 13 contrôles MIG-06 ainsi que les 21 contrôles Phase 2
        const phase2Files = MIG06_MIGRATION_FILES.slice(4);
        expect(phase2Files).toEqual([
          MIG06_PHASE2_CONSOLIDATED_MIGRATION_FILE,
          MIG06_FIX03_MIGRATION_FILE,
          MIG06_FIX04_MIGRATION_FILE,
        ]);
        for (const relPath of phase2Files) {
          await phase1Db.exec(fs.readFileSync(path.join(ROOT_DIR, relPath), "utf8"));
        }

        const afterPhase2Diag = await phase1Db.query<{
          check_id: string;
          verdict: string;
        }>(buildAlignment10ComprehensiveDiagnosticSql());
        expect(afterPhase2Diag.rows).toHaveLength(13);
        for (const row of afterPhase2Diag.rows) {
          expect(row.verdict, row.check_id).toBe("PASS");
        }

        const afterPhase2StructuredDiag = await phase1Db.query<{
          check_id: string;
          verdict: string;
          details: string;
          expected: string;
          actual: string;
        }>(buildMig06Phase2ComprehensiveDiagnosticSql());
        expect(afterPhase2StructuredDiag.rows).toHaveLength(21);
        for (const row of afterPhase2StructuredDiag.rows) {
          expect(row.verdict, `${row.check_id}: ${row.details} (actual=${row.actual})`).toBe("PASS");
        }
      } finally {
        await phase1Db.close();
      }
    }, 30_000);
  });

  // ============================================================================
  // MIG-06 REMOTE ALIGNMENT — PHASE 2/2 : CONSOLIDATION TRANSACTIONNELLE FINALE
  // ============================================================================
  describe("MIG-06 REMOTE ALIGNMENT — PHASE 2/2 — Consolidation transactionnelle finale (Catégories A à F)", () => {
    const phase1Path = path.join(ROOT_DIR, MIG06_PHASE1_MIGRATION_FILE);
    const phase2Path = path.join(ROOT_DIR, MIG06_PHASE2_CONSOLIDATED_MIGRATION_FILE);
    const fix03Path = path.join(ROOT_DIR, MIG06_FIX03_MIGRATION_FILE);
    const fix04Path = path.join(ROOT_DIR, MIG06_FIX04_MIGRATION_FILE);
    const phase1Sql = fs.readFileSync(phase1Path, "utf8");
    const phase2Sql = fs.readFileSync(phase2Path, "utf8");
    const fix03Sql = fs.readFileSync(fix03Path, "utf8");
    const fix04Sql = fs.readFileSync(fix04Path, "utf8");

    async function createBootstrappedPhase1Pglite(): Promise<PGlite> {
      const db = new PGlite();
      await db.exec(`
        CREATE ROLE anon NOLOGIN;
        CREATE ROLE authenticated NOLOGIN;
        CREATE ROLE service_role NOLOGIN BYPASSRLS;
        CREATE ROLE supabase_storage_admin NOLOGIN;

        CREATE SCHEMA IF NOT EXISTS auth;
        CREATE TABLE IF NOT EXISTS auth.users (
          id uuid PRIMARY KEY,
          email text UNIQUE NOT NULL,
          email_confirmed_at timestamptz
        );
        CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $fn$
          SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid;
        $fn$;
        CREATE OR REPLACE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $fn$
          SELECT COALESCE(NULLIF(current_setting('request.jwt.claim.role', true), ''), 'anon');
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
          bucket_id text NOT NULL REFERENCES storage.buckets(id) ON DELETE CASCADE,
          name text NOT NULL,
          owner uuid,
          created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
          updated_at timestamptz NOT NULL DEFAULT timezone('utc', now())
        );
        ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
        CREATE OR REPLACE FUNCTION storage.foldername(name text) RETURNS text[] LANGUAGE sql IMMUTABLE AS $fn$
          SELECT string_to_array(name, '/');
        $fn$;
        GRANT USAGE ON SCHEMA storage TO anon, authenticated, service_role;
        GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE storage.objects TO anon, authenticated, service_role;

        CREATE OR REPLACE FUNCTION public.rls_auto_enable()
        RETURNS event_trigger
        LANGUAGE plpgsql
        SECURITY DEFINER
        SET search_path = pg_catalog
        AS $rls$
        DECLARE
          cmd record;
        BEGIN
          FOR cmd IN
            SELECT *
            FROM pg_event_trigger_ddl_commands()
            WHERE command_tag IN ('CREATE TABLE', 'CREATE TABLE AS', 'SELECT INTO')
              AND object_type IN ('table', 'partitioned table')
          LOOP
            IF cmd.schema_name IS NOT NULL AND cmd.schema_name IN ('public') THEN
              BEGIN
                EXECUTE format('alter table if exists %s enable row level security', cmd.object_identity);
              EXCEPTION
                WHEN OTHERS THEN NULL;
              END;
            END IF;
          END LOOP;
        END;
        $rls$;
        GRANT EXECUTE ON FUNCTION public.rls_auto_enable() TO PUBLIC, anon, authenticated;
        CREATE EVENT TRIGGER ensure_rls ON ddl_command_end EXECUTE FUNCTION public.rls_auto_enable();
      `);

      for (const relPath of MIG06_MIGRATION_FILES.slice(0, 4)) {
        await db.exec(fs.readFileSync(path.join(ROOT_DIR, relPath), "utf8"));
      }

      await db.query("SELECT set_config('request.jwt.claim.role', 'service_role', false)");
      await db.exec(`
        INSERT INTO auth.users (id, email, email_confirmed_at) VALUES
          ('${SUPER_ADMIN_UUID}', '${SUPER_ADMIN_EMAIL}', '2026-11-23T00:00:00Z'),
          ('${USER_A_UUID}', '${USER_A_EMAIL}', '2026-11-23T00:00:00Z'),
          ('${USER_B_UUID}', '${USER_B_EMAIL}', '2026-11-23T00:00:00Z');
        INSERT INTO public.profiles (id, email, name, role, status) VALUES
          ('${SUPER_ADMIN_UUID}', '${SUPER_ADMIN_EMAIL}', 'Orthogonal Super Admin', 'super_admin', 'active'),
          ('${USER_A_UUID}', '${USER_A_EMAIL}', 'User A', 'client', 'active'),
          ('${USER_B_UUID}', '${USER_B_EMAIL}', 'User B', 'client', 'active');
        INSERT INTO public.projects (id, owner_id, name) VALUES
          ('${PROJECT_A_UUID}', '${USER_A_UUID}', 'Project A');
        INSERT INTO public.project_members (project_id, user_id, member_role) VALUES
          ('${PROJECT_A_UUID}', '${USER_A_UUID}', 'owner');
      `);
      return db;
    }

    it("Catégorie A (Migration) : lot SQL Phase 2 unique, transactionnel (1 seul BEGIN / 1 seul COMMIT), Phase 1 intacte, exécution nominale, idempotence, rollback atomique et rejet fail-closed des états incompatibles", async () => {
      // 1. Vérification statique de la transaction unique et de l'absence d'état permissif intermédiaire
      const beginMatches = phase2Sql.match(/^\s*BEGIN\s*;/gim) ?? [];
      const commitMatches = phase2Sql.match(/^\s*COMMIT\s*;/gim) ?? [];
      expect(beginMatches).toHaveLength(1);
      expect(commitMatches).toHaveLength(1);
      expect(phase2Sql).not.toMatch(/pdi_project_files_insert_owner_or_super_admin/);
      expect(phase2Sql).not.toMatch(/pdi_project_files_update_owner_or_super_admin/);
      expect(phase2Sql).not.toMatch(/pdi_project_files_delete_owner_or_super_admin/);
      expect(phase1Sql).not.toMatch(/deletion_state|pdi-project-files|acquire_project_file_deletion_lease/);

      // Vérifie que les 5 fichiers historiques de Phase 2 sont conservés pour la traçabilité
      expect(MIG06_HISTORICAL_PHASE2_MIGRATION_FILES).toHaveLength(5);
      for (const histFile of MIG06_HISTORICAL_PHASE2_MIGRATION_FILES) {
        expect(fs.existsSync(path.join(ROOT_DIR, histFile))).toBe(true);
      }

      const db = await createBootstrappedPhase1Pglite();
      try {
        // 2. Rejet fail-closed + Rollback transactionnel si un prérequis Phase 1 est incompatible
        await db.exec(`ALTER TABLE public.project_files DROP CONSTRAINT project_files_file_kind_check;`);
        await db.exec(`
          ALTER TABLE public.project_files
          ADD CONSTRAINT project_files_file_kind_check
          CHECK (file_kind = ANY (ARRAY['attachment','cad_export','drive_file','isometric','storage_file']) OR true);
        `);
        await expect(db.exec(phase2Sql)).rejects.toThrow(/Phase 2 prerequisite failure.*project_files_file_kind_check/i);
        await db.exec("ROLLBACK;");

        // Preuve du rollback complet : aucune colonne Phase 2 ni bucket n'a été créé
        const afterRollbackCols = await db.query<{ cnt: string }>(`
          SELECT count(*)::text AS cnt
          FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'project_files'
        `);
        expect(Number(afterRollbackCols.rows[0].cnt)).toBe(26);

        // Restaure la contrainte canonique Phase 1
        await db.exec(`ALTER TABLE public.project_files DROP CONSTRAINT project_files_file_kind_check;`);
        await db.exec(`
          ALTER TABLE public.project_files
          ADD CONSTRAINT project_files_file_kind_check
          CHECK (file_kind IN ('drive_file', 'storage_file', 'isometric', 'cad_export', 'attachment'));
        `);

        // 3. Rejet d'une policy RLS inattendue sur l'une des 5 tables Phase 1 (sans la supprimer)
        await db.exec(`
          CREATE POLICY rogue_notifications_policy ON public.notifications
          FOR SELECT TO authenticated USING (true);
        `);
        await expect(db.exec(phase2Sql)).rejects.toThrow(
          /unexpected or permissive RLS policy detected on Phase 1.*tables.*notifications\.rogue_notifications_policy/i
        );
        await db.exec("ROLLBACK;");
        await db.exec(`DROP POLICY rogue_notifications_policy ON public.notifications;`);

        // 4. Rejet d'une policy Storage permissive préexistante sur storage.objects (sans la supprimer)
        await db.exec(`
          CREATE POLICY pdi_project_files_insert_owner_or_super_admin ON storage.objects
          FOR INSERT TO authenticated WITH CHECK (bucket_id = 'pdi-project-files');
        `);
        await expect(db.exec(phase2Sql)).rejects.toThrow(/unexpected or client-permissive policy detected.*pdi_project_files_insert_owner_or_super_admin/i);
        await db.exec("ROLLBACK;");
        await db.exec(`DROP POLICY pdi_project_files_insert_owner_or_super_admin ON storage.objects;`);

        // 5. Rejet d'un grant dangereux (TRUNCATE accordé à authenticated sur storage.objects et subsistant après tentative de REVOKE)
        await db.exec(`
          GRANT USAGE ON SCHEMA storage TO supabase_storage_admin;
          ALTER TABLE storage.objects OWNER TO supabase_storage_admin;
          SET ROLE supabase_storage_admin;
          GRANT TRUNCATE ON TABLE storage.objects TO service_role WITH GRANT OPTION;
          SET ROLE service_role;
          GRANT TRUNCATE ON TABLE storage.objects TO authenticated;
          RESET ROLE;
        `);
        await expect(db.exec(phase2Sql)).rejects.toThrow(/dangerous non-RLS privilege \(TRUNCATE, TRIGGER, or REFERENCES\) granted to anon or authenticated on storage\.objects/i);
        await db.exec("ROLLBACK;");
        await db.exec(`
          SET ROLE supabase_storage_admin;
          REVOKE TRUNCATE ON TABLE storage.objects FROM service_role CASCADE;
          RESET ROLE;
          ALTER TABLE storage.objects OWNER TO postgres;
        `);

        // 6. Exécution nominale de Phase 2
        await db.exec(phase2Sql);

        // 7. Idempotence complète : réexécution de Phase 2 sur une base déjà migrée Phase 2
        await db.exec(phase2Sql);

        // 8. Rejet si une policy existante porte le bon nom mais une définition altérée lors d'une réexécution
        await db.exec(`
          DROP POLICY notifications_select_recipient_or_admin ON public.notifications;
          CREATE POLICY notifications_select_recipient_or_admin ON public.notifications
          FOR SELECT TO authenticated USING (true);
        `);
        await expect(db.exec(phase2Sql)).rejects.toThrow(/security incompatibility on policy notifications\.notifications_select_recipient_or_admin/i);
        await db.exec("ROLLBACK;");
        await db.exec(`
          DROP POLICY notifications_select_recipient_or_admin ON public.notifications;
          CREATE POLICY notifications_select_recipient_or_admin ON public.notifications
          FOR SELECT TO authenticated USING (recipient_user_id = auth.uid() OR public.is_admin_or_super_admin());
        `);
      } finally {
        await db.close();
      }
    });

    it("Catégorie B, C & E (Storage, Suppression distribuée & rls_auto_enable) : verrouillage complet de storage.objects, cycle des 4 RPC de lease, irréversibilité de deleted et protection ciblée de rls_auto_enable()", async () => {
      const db = await createBootstrappedPhase1Pglite();
      try {
        // Test E.4 : Rejet de Phase 2 si le corps ou le propriétaire de public.rls_auto_enable() a été altéré avant la migration
        await db.exec(`
          CREATE OR REPLACE FUNCTION public.rls_auto_enable()
          RETURNS event_trigger
          LANGUAGE plpgsql
          SECURITY DEFINER
          SET search_path = pg_catalog
          AS $rls$
          BEGIN
            NULL;
          END;
          $rls$;
        `);
        await expect(db.exec(phase2Sql)).rejects.toThrow(/public\.rls_auto_enable\(\).*unexpected function body/i);
        await db.exec("ROLLBACK;");

        // Restaure le corps canonique de rls_auto_enable()
        await db.exec(`
          CREATE OR REPLACE FUNCTION public.rls_auto_enable()
          RETURNS event_trigger
          LANGUAGE plpgsql
          SECURITY DEFINER
          SET search_path = pg_catalog
          AS $rls$
          DECLARE
            cmd record;
          BEGIN
            FOR cmd IN
              SELECT *
              FROM pg_event_trigger_ddl_commands()
              WHERE command_tag IN ('CREATE TABLE', 'CREATE TABLE AS', 'SELECT INTO')
                AND object_type IN ('table', 'partitioned table')
            LOOP
              IF cmd.schema_name IS NOT NULL AND cmd.schema_name IN ('public') THEN
                BEGIN
                  EXECUTE format('alter table if exists %s enable row level security', cmd.object_identity);
                EXCEPTION
                  WHEN OTHERS THEN NULL;
                END;
              END IF;
            END LOOP;
          END;
          $rls$;
          GRANT EXECUTE ON FUNCTION public.rls_auto_enable() TO PUBLIC, anon, authenticated;
        `);

        // Applique Phase 2
        await db.exec(phase2Sql);

        // Catégorie E : Vérifie que EXECUTE sur public.rls_auto_enable() est révoqué pour PUBLIC, anon, authenticated
        //               et préservé pour postgres, sans altérer l'event trigger ensure_rls
        const rlsFnCheck = await db.query<{
          pub_exec: boolean;
          anon_exec: boolean;
          auth_exec: boolean;
          pg_exec: boolean;
          evt_enabled: string;
        }>(`
          SELECT
            (p.proacl IS NULL OR array_to_string(p.proacl, ',') ~ '(^|,)=[^/]*X') AS pub_exec,
            pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_exec,
            pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth_exec,
            pg_catalog.has_function_privilege(p.proowner, p.oid, 'EXECUTE') AS pg_exec,
            evt.evtenabled AS evt_enabled
          FROM pg_catalog.pg_proc p
          JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
          JOIN pg_catalog.pg_event_trigger evt ON evt.evtfoid = p.oid AND evt.evtname = 'ensure_rls'
          WHERE n.nspname = 'public' AND p.proname = 'rls_auto_enable'
        `);
        expect(rlsFnCheck.rows[0]).toEqual({
          pub_exec: false,
          anon_exec: false,
          auth_exec: false,
          pg_exec: true,
          evt_enabled: "O",
        });

        // Catégorie B : Storage privé, refus INSERT/UPDATE/DELETE direct par authenticated et anon, lecture autorisée uniquement aux membres du projet
        const fileId = "dddddddd-1111-4222-8333-444444444444";
        const storagePath = `${USER_A_UUID}/${PROJECT_A_UUID}/a1b2c3_p2-spec.pdf`;
        await db.query("SELECT set_config('request.jwt.claim.role', 'service_role', false)");
        await db.exec(`
          INSERT INTO storage.objects (bucket_id, name, owner)
          VALUES ('pdi-project-files', '${storagePath}', '${USER_A_UUID}');
          INSERT INTO public.project_files (
            id, project_id, owner_id, file_kind, name, mime_type, size_bytes,
            storage_bucket, storage_path
          ) VALUES (
            '${fileId}', '${PROJECT_A_UUID}', '${USER_A_UUID}', 'storage_file', 'p2-spec.pdf',
            'application/pdf', 2048, 'pdi-project-files', '${storagePath}'
          );
        `);

        // Test B : anon n'a aucun accès SELECT/INSERT/UPDATE/DELETE
        await db.query("SELECT set_config('request.jwt.claim.role', 'anon', false)");
        await db.query("SELECT set_config('request.jwt.claim.sub', '', false)");
        await db.exec("SET ROLE anon;");
        await expect(
          db.query(`SELECT name FROM storage.objects WHERE bucket_id = 'pdi-project-files'`)
        ).rejects.toThrow(/permission denied/i);
        await db.exec("RESET ROLE;");

        // Test B : authenticated membre (User A) peut lire via SELECT mais ne peut ni INSERT, ni UPDATE, ni DELETE directement
        await db.query("SELECT set_config('request.jwt.claim.role', 'authenticated', false)");
        await db.query("SELECT set_config('request.jwt.claim.sub', $1, false)", [USER_A_UUID]);
        await db.exec("SET ROLE authenticated;");
        const memberSelect = await db.query(`SELECT name FROM storage.objects WHERE bucket_id = 'pdi-project-files'`);
        expect(memberSelect.rows).toHaveLength(1);
        await expect(
          db.query(
            `INSERT INTO storage.objects (bucket_id, name, owner) VALUES ('pdi-project-files', $1, $2)`,
            [`${USER_A_UUID}/${PROJECT_A_UUID}/a1b2c3_forged.pdf`, USER_A_UUID]
          )
        ).rejects.toThrow(/permission denied|row-level security/i);
        await expect(
          db.query(`UPDATE storage.objects SET name = 'hacked' WHERE bucket_id = 'pdi-project-files'`)
        ).rejects.toThrow(/permission denied|row-level security/i);
        await expect(
          db.query(`DELETE FROM storage.objects WHERE bucket_id = 'pdi-project-files'`)
        ).rejects.toThrow(/permission denied|row-level security/i);
        await db.exec("RESET ROLE;");

        // Test B : authenticated non-membre (User B) voit 0 ligne en SELECT
        await db.query("SELECT set_config('request.jwt.claim.role', 'authenticated', false)");
        await db.query("SELECT set_config('request.jwt.claim.sub', $1, false)", [USER_B_UUID]);
        await db.exec("SET ROLE authenticated;");
        const nonMemberSelect = await db.query(`SELECT name FROM storage.objects WHERE bucket_id = 'pdi-project-files'`);
        expect(nonMemberSelect.rows).toHaveLength(0);
        await db.exec("RESET ROLE;");

        // Catégorie C : Cycle complet des 4 RPC de lease + concurrence + expiration + état terminal deleted irréversible
        await db.query("SELECT set_config('request.jwt.claim.role', 'service_role', false)");
        await db.query("SELECT set_config('request.jwt.claim.sub', '', false)");
        const token1 = "11111111-aaaa-4bbb-8ccc-111111111111";
        const token2 = "22222222-bbbb-4ccc-8ddd-222222222222";

        const acq1 = await db.query<{ res: any }>(
          `SELECT public.acquire_project_file_deletion_lease($1::uuid, $2::uuid, $3::text, 60000) AS res`,
          [fileId, USER_A_UUID, token1]
        );
        expect(acq1.rows[0].res.outcome).toBe("acquired");
        expect(acq1.rows[0].res.leaseToken).toBe(token1);

        // Second worker concurrent avec token2 pendant que le bail est actif -> in_progress
        const acq2 = await db.query<{ res: any }>(
          `SELECT public.acquire_project_file_deletion_lease($1::uuid, $2::uuid, $3::text, 60000) AS res`,
          [fileId, USER_A_UUID, token2]
        );
        expect(acq2.rows[0].res.outcome).toBe("in_progress");

        // Jeton invalide refusé sur fail_project_file_deletion_lease et complete_project_file_deletion_lease
        const badFail = await db.query<{ res: any }>(
          `SELECT public.fail_project_file_deletion_lease($1::uuid, $2::text, 'fake error') AS res`,
          [fileId, token2]
        );
        expect(badFail.rows[0].res.ok).toBe(false);
        expect(badFail.rows[0].res.outcome).toBe("lease_conflict");

        const badComp = await db.query<{ res: any }>(
          `SELECT public.complete_project_file_deletion_lease($1::uuid, $2::text) AS res`,
          [fileId, token2]
        );
        expect(badComp.rows[0].res.ok).toBe(false);
        expect(badComp.rows[0].res.outcome).toBe("lease_conflict");

        // Échec Storage enregistré avec le bon jeton token1 -> recorded_pending, bail libéré
        const goodFail = await db.query<{ res: any }>(
          `SELECT public.fail_project_file_deletion_lease($1::uuid, $2::text, 'storage timeout') AS res`,
          [fileId, token1]
        );
        expect(goodFail.rows[0].res.ok).toBe(true);
        expect(goodFail.rows[0].res.outcome).toBe("recorded_pending");

        // Réconciliation batch via claim_pending_project_file_deletion_batch
        const workerPrefix = "recon_worker_p2";
        const batchClaim = await db.query<{ res: any }>(
          `SELECT public.claim_pending_project_file_deletion_batch($1::text, 10, 0, 60000) AS res`,
          [workerPrefix]
        );
        expect(batchClaim.rows[0].res).toHaveLength(1);
        expect(batchClaim.rows[0].res[0].id).toBe(fileId);
        const claimedLeaseToken = batchClaim.rows[0].res[0].deletion_lease_token;
        expect(claimedLeaseToken).toContain(workerPrefix);

        // Finalisation avec claimedLeaseToken -> completed
        const goodComp = await db.query<{ res: any }>(
          `SELECT public.complete_project_file_deletion_lease($1::uuid, $2::text) AS res`,
          [fileId, claimedLeaseToken]
        );
        expect(goodComp.rows[0].res.ok).toBe(true);
        expect(goodComp.rows[0].res.outcome).toBe("completed");

        // Idempotence après deleted -> already_deleted
        const afterDelAcq = await db.query<{ res: any }>(
          `SELECT public.acquire_project_file_deletion_lease($1::uuid, $2::uuid, $3::text, 60000) AS res`,
          [fileId, USER_A_UUID, token1]
        );
        expect(afterDelAcq.rows[0].res.outcome).toBe("already_deleted");

        // Irréversibilité de l'état terminal deleted : aucun retour vers deletion_pending ou active n'est possible, même en service_role
        await expect(
          db.query(
            `UPDATE public.project_files SET deletion_state = 'deletion_pending', deletion_completed_at = NULL WHERE id = $1`,
            [fileId]
          )
        ).rejects.toThrow(/terminal deletion_state 'deleted' on project_files cannot regress/i);
      } finally {
        await db.close();
      }
    });

    it("Catégorie F (Diagnostics Phase 2) : retourne PASS sur les 21 contrôles à l'état nominal, FAIL sur tout objet absent ou altéré, et NOT_VERIFIABLE lorsque le catalogue est inaccessible (zéro faux PASS)", async () => {
      const db = await createBootstrappedPhase1Pglite();
      try {
        await db.exec(phase2Sql);

        // 1. État nominal : 21 PASS
        const nominalRes = await db.query<{
          check_id: string;
          verdict: string;
          details: string;
          expected: string;
          actual: string;
        }>(MIG06_PHASE2_COMPREHENSIVE_DIAGNOSTIC_SQL);
        expect(nominalRes.rows).toHaveLength(21);
        for (const row of nominalRes.rows) {
          expect(row.verdict, `${row.check_id}: ${row.details} (actual=${row.actual})`).toBe("PASS");
        }

        // 2. Catalogue inaccessible : 21 NOT_VERIFIABLE (aucun PASS)
        const notVerifiableRes = await db.query<{
          check_id: string;
          verdict: string;
        }>(buildMig06Phase2ComprehensiveDiagnosticSql({ simulateInsufficientCatalogAccess: true }));
        expect(notVerifiableRes.rows).toHaveLength(21);
        for (const row of notVerifiableRes.rows) {
          expect(row.verdict, row.check_id).toBe("NOT_VERIFIABLE");
        }

        // 3. Altération ciblée : bucket rendu public -> PHASE2_05_STORAGE_BUCKET_PRIVATE_EXISTENCE passe à FAIL
        await db.exec(`UPDATE storage.buckets SET public = true WHERE id = 'pdi-project-files';`);
        const failBucketRes = await db.query<{ check_id: string; verdict: string }>(
          MIG06_PHASE2_COMPREHENSIVE_DIAGNOSTIC_SQL
        );
        expect(
          failBucketRes.rows.find((r) => r.check_id === "PHASE2_05_STORAGE_BUCKET_PRIVATE_EXISTENCE")?.verdict
        ).toBe("FAIL");
        await db.exec(`UPDATE storage.buckets SET public = false WHERE id = 'pdi-project-files';`);

        // 4. Altération ciblée : réouverture de EXECUTE sur rls_auto_enable() à authenticated -> PHASE2_19_RLS_AUTO_ENABLE_ACL_SECURITY passe à FAIL
        await db.exec(`GRANT EXECUTE ON FUNCTION public.rls_auto_enable() TO authenticated;`);
        const failRlsAutoRes = await db.query<{ check_id: string; verdict: string }>(
          MIG06_PHASE2_COMPREHENSIVE_DIAGNOSTIC_SQL
        );
        expect(
          failRlsAutoRes.rows.find((r) => r.check_id === "PHASE2_19_RLS_AUTO_ENABLE_ACL_SECURITY")?.verdict
        ).toBe("FAIL");
        await db.exec(`REVOKE EXECUTE ON FUNCTION public.rls_auto_enable() FROM authenticated;`);
      } finally {
        await db.close();
      }
    });

    it("PHASE 2 FIX-01 (P0 & P1 Red Team) : neutralisation des 5 migrations historiques hors de supabase/migrations/, cast UUID CASE WHEN sur storage.objects, verrouillage INSERT notifications et colonnes sensibles profiles, et suppressions en cascade project_files par rôle et état", async () => {
      // =======================================================================
      // 1. P0 : Vérification du répertoire actif supabase/migrations/ et de l'archive supabase/migrations_archive/
      // =======================================================================
      const activeMigDir = path.join(ROOT_DIR, "supabase/migrations");
      const archiveMigDir = path.join(ROOT_DIR, "supabase/migrations_archive");
      const activeFiles = fs
        .readdirSync(activeMigDir)
        .filter((f) => f.endsWith(".sql"))
        .sort();

      expect(activeFiles).toEqual([
        "20261123000100_mig02_supabase_core_schema.sql",
        "20261123000200_mig02_supabase_rls_and_security.sql",
        "20261123000300_mig02_fix01_security_definer_service_role_guard.sql",
        "20261128000100_mig06_supabase_complete_schema.sql",
        "20261130000100_mig06_phase2_remote_alignment_final.sql",
        "20261130000200_mig06_fix03_support_profiles_view_security_invoker.sql",
        "20261130000300_mig06_fix04_support_profiles_rpc_service_role_guard.sql",
        "20261216000100_com04_announcement_notification_receipts.sql",
        "20261223000100_sa04_lot05_fix04_atomic_storage_quota_accounting.sql",
      ]);

      // Aucune des 5 anciennes migrations Phase 2 ne doit figurer dans supabase/migrations/ ni dans MIG06_MIGRATION_FILES
      const forbiddenHistoricalNames = [
        "20261128000200_mig06_supabase_rls_and_storage.sql",
        "20261129000100_mig06_remote_alignment_and_advisor_hardening.sql",
        "20261129000200_mig06_disable_direct_client_storage_upload.sql",
        "20261129000300_mig06_storage_deletion_reconciliation.sql",
        "20261129000400_mig06_distributed_deletion_lease_and_rls_auto_enable.sql",
      ];
      for (const forbidden of forbiddenHistoricalNames) {
        expect(activeFiles).not.toContain(forbidden);
        expect(fs.existsSync(path.join(activeMigDir, forbidden))).toBe(false);
        expect(MIG06_MIGRATION_FILES.some((p) => p.includes(forbidden))).toBe(false);
      }

      // Vérification byte-for-byte (SHA-256) des 5 migrations historiques archivées et de la Phase 1 verrouillée
      const sha256File = (absPath: string) =>
        crypto.createHash("sha256").update(fs.readFileSync(absPath)).digest("hex");

      expect(
        sha256File(path.join(activeMigDir, "20261128000100_mig06_supabase_complete_schema.sql"))
      ).toBe("67078a6113093473c0cf2d37690ab63f1e5c1c6902430d87ca498e9e766a9e56");

      const expectedArchiveHashes: Record<string, string> = {
        "20261128000200_mig06_supabase_rls_and_storage.sql":
          "68fc81bf07e9fb6c65699462d076570c332fa82fb6c95540d33206fc3312d199",
        "20261129000100_mig06_remote_alignment_and_advisor_hardening.sql":
          "82d8557b9aafa9607d40c1d0389dd46c306af4cc13265bd67f8ff876b69a2447",
        "20261129000200_mig06_disable_direct_client_storage_upload.sql":
          "636199eb6d116e47fdc00685ce064a22693633cdf2b1a41d407bf0ca9e38c11a",
        "20261129000300_mig06_storage_deletion_reconciliation.sql":
          "46cb7f9b295e52f178c39f94a4d5610052c9503faaae41a2a2d80095ec52651c",
        "20261129000400_mig06_distributed_deletion_lease_and_rls_auto_enable.sql":
          "11f0e4b42634ceace290045e9b4de720c3fbbb741962029391fc155951f14b43",
      };
      for (const [fileName, expectedHash] of Object.entries(expectedArchiveHashes)) {
        const archivedPath = path.join(archiveMigDir, fileName);
        expect(fs.existsSync(archivedPath)).toBe(true);
        expect(sha256File(archivedPath)).toBe(expectedHash);
      }

      const db = await createBootstrappedPhase1Pglite();
      try {
        await db.exec(phase2Sql);

        // =====================================================================
        // 2. P1 : Cast UUID Storage protégé par CASE WHEN sur pdi_storage_select_owner_or_super_admin
        // =====================================================================
        const polQualRes = await db.query<{ qual: string }>(`
          SELECT qual
          FROM pg_catalog.pg_policies
          WHERE schemaname = 'storage'
            AND tablename = 'objects'
            AND policyname = 'pdi_storage_select_owner_or_super_admin'
        `);
        expect(polQualRes.rows).toHaveLength(1);
        expect(polQualRes.rows[0].qual).toMatch(/CASE\s+WHEN/i);

        // Insère en tant que superuser postgres (contourne RLS) des objets aux chemins malformés
        // dans pdi-project-files et dans un autre bucket pour prouver qu'aucune erreur de cast ::uuid n'est levée lors d'un SELECT
        await db.exec(`
          RESET ROLE;
          INSERT INTO storage.buckets (id, name, public)
          VALUES ('other-bucket', 'other-bucket', false)
          ON CONFLICT (id) DO NOTHING;

          INSERT INTO storage.objects (bucket_id, name, owner) VALUES
            ('pdi-project-files', 'no-second-segment.pdf', '${USER_A_UUID}'),
            ('pdi-project-files', '${USER_A_UUID}//empty-second-segment.pdf', '${USER_A_UUID}'),
            ('pdi-project-files', '${USER_A_UUID}/arbitrary-text-not-uuid/spec.pdf', '${USER_A_UUID}'),
            ('pdi-project-files', '${USER_A_UUID}/12345678-1234-1234-1234-12345678901z/malformed-uuid.pdf', '${USER_A_UUID}'),
            ('pdi-project-files', '${USER_A_UUID}/99999999-9999-4999-8999-999999999999/nonexistent-project.pdf', '${USER_A_UUID}'),
            ('pdi-project-files', '${USER_A_UUID}/${PROJECT_A_UUID}/a1b2c3_valid-member-project.pdf', '${USER_A_UUID}'),
            ('other-bucket', 'not-a-uuid/ also-not-a-uuid /other.pdf', '${USER_A_UUID}');
        `);

        // Client membre de PROJECT_A_UUID (User A) : aucun crash ::uuid sur les lignes malformées, voit uniquement l'objet de PROJECT_A_UUID
        await db.query("SELECT set_config('request.jwt.claim.role', 'authenticated', false)");
        await db.query("SELECT set_config('request.jwt.claim.sub', $1, false)", [USER_A_UUID]);
        await db.exec("SET ROLE authenticated;");
        const userAObjects = await db.query<{ bucket_id: string; name: string }>(
          `SELECT bucket_id, name FROM storage.objects ORDER BY name`
        );
        expect(userAObjects.rows).toEqual([
          {
            bucket_id: "pdi-project-files",
            name: `${USER_A_UUID}/${PROJECT_A_UUID}/a1b2c3_valid-member-project.pdf`,
          },
        ]);

        // Client non-membre (User B) : aucun crash ::uuid, 0 objet retourné
        await db.exec("RESET ROLE;");
        await db.query("SELECT set_config('request.jwt.claim.sub', $1, false)", [USER_B_UUID]);
        await db.exec("SET ROLE authenticated;");
        const userBObjects = await db.query<{ name: string }>(`SELECT name FROM storage.objects`);
        expect(userBObjects.rows).toHaveLength(0);

        // Super Admin : voit tous les objets du bucket pdi-project-files (et 0 objet de other-bucket), sans erreur ::uuid
        await db.exec("RESET ROLE;");
        await db.query("SELECT set_config('request.jwt.claim.sub', $1, false)", [SUPER_ADMIN_UUID]);
        await db.exec("SET ROLE authenticated;");
        const superAdminObjects = await db.query<{ bucket_id: string; name: string }>(
          `SELECT bucket_id, name FROM storage.objects ORDER BY name`
        );
        expect(superAdminObjects.rows).toHaveLength(6);
        expect(superAdminObjects.rows.every((r) => r.bucket_id === "pdi-project-files")).toBe(true);
        await db.exec("RESET ROLE;");

        // =====================================================================
        // 3. P1 : Notifications (absence de INSERT client/admin) & Protection des colonnes sensibles de profiles
        // =====================================================================
        await db.query("SELECT set_config('request.jwt.claim.role', 'service_role', false)");
        await db.query("SELECT set_config('request.jwt.claim.sub', '', false)");
        await db.exec(`
          INSERT INTO auth.users (id, email, email_confirmed_at)
          VALUES ('${USER_ADMIN_UUID}', '${USER_ADMIN_EMAIL}', '2026-11-23T00:00:00Z')
          ON CONFLICT (id) DO NOTHING;

          INSERT INTO public.profiles (
            id, firebase_uid, email, name, role, status,
            payment_gateway, currency, photo_url, login_count, storage_used_kb
          ) VALUES (
            '${USER_ADMIN_UUID}', 'fb_support_admin_01', '${USER_ADMIN_EMAIL}', 'Support Admin', 'admin', 'active',
            'paddle', 'EUR', 'https://example.test/admin.png', 5, 120
          )
          ON CONFLICT (id) DO UPDATE SET role = 'admin', status = 'active';

          UPDATE public.profiles
          SET
            firebase_uid = 'fb_secret_user_a',
            payment_gateway = 'slickpay_baridimob',
            currency = 'DZD',
            photo_url = 'https://example.test/private-a.png',
            login_count = 42,
            storage_used_kb = 8192
          WHERE id = '${USER_A_UUID}';
        `);

        // 3a. Aucun utilisateur authenticated (ni client User A, ni admin Support) ne peut faire INSERT ou DELETE sur public.notifications
        for (const actorUuid of [USER_A_UUID, USER_ADMIN_UUID]) {
          await db.query("SELECT set_config('request.jwt.claim.role', 'authenticated', false)");
          await db.query("SELECT set_config('request.jwt.claim.sub', $1, false)", [actorUuid]);
          await db.exec("SET ROLE authenticated;");
          await expect(
            db.query(
              `INSERT INTO public.notifications (recipient_user_id, actor_user_id, title, message, severity)
               VALUES ($1, $2, 'Spam', 'Attempted client insert', 'info')`,
              [USER_A_UUID, actorUuid]
            )
          ).rejects.toThrow(/permission denied for table notifications/i);
          await db.exec("RESET ROLE;");
        }

        // L'insertion par service_role fonctionne et la lecture/mise à jour ciblée fonctionne
        await db.query("SELECT set_config('request.jwt.claim.role', 'service_role', false)");
        await db.query("SELECT set_config('request.jwt.claim.sub', '', false)");
        const notifIns = await db.query<{ id: string }>(
          `INSERT INTO public.notifications (recipient_user_id, actor_user_id, title, message, severity)
           VALUES ($1, $1, 'Server Notif A', 'Legitimate server notification', 'info')
           RETURNING id`,
          [USER_A_UUID]
        );
        const notifId = notifIns.rows[0].id;

        // User A lit et marque sa propre notification comme lue ; User B ne la voit pas
        await db.query("SELECT set_config('request.jwt.claim.role', 'authenticated', false)");
        await db.query("SELECT set_config('request.jwt.claim.sub', $1, false)", [USER_B_UUID]);
        await db.exec("SET ROLE authenticated;");
        expect((await db.query(`SELECT id FROM public.notifications WHERE id = $1`, [notifId])).rows).toHaveLength(0);
        await db.exec("RESET ROLE;");

        await db.query("SELECT set_config('request.jwt.claim.sub', $1, false)", [USER_A_UUID]);
        await db.exec("SET ROLE authenticated;");
        const updatedNotif = await db.query<{ id: string }>(
          `UPDATE public.notifications SET read_at = now() WHERE id = $1 RETURNING id`,
          [notifId]
        );
        expect(updatedNotif.rows).toHaveLength(1);
        await db.exec("RESET ROLE;");

        // 3b. Protection de public.profiles :
        // Un admin support qui interroge directement public.profiles ne voit QUE sa propre ligne (jamais celles des autres utilisateurs)
        await db.query("SELECT set_config('request.jwt.claim.role', 'authenticated', false)");
        await db.query("SELECT set_config('request.jwt.claim.sub', $1, false)", [USER_ADMIN_UUID]);
        await db.exec("SET ROLE authenticated;");
        const adminDirectProfiles = await db.query<{ id: string; firebase_uid: string | null }>(
          `SELECT id, firebase_uid FROM public.profiles`
        );
        expect(adminDirectProfiles.rows).toHaveLength(1);
        expect(adminDirectProfiles.rows[0].id).toBe(USER_ADMIN_UUID);

        // Via public.support_profiles_view, l'admin support voit tous les profils mais UNIQUEMENT les 16 colonnes non sensibles
        const adminSupportView = await db.query<Record<string, unknown>>(
          `SELECT * FROM public.support_profiles_view ORDER BY email`
        );
        expect(adminSupportView.rows.length).toBeGreaterThanOrEqual(4);
        for (const sensitiveCol of [
          "firebase_uid",
          "payment_gateway",
          "currency",
          "photo_url",
          "login_count",
          "storage_used_kb",
        ]) {
          expect(Object.prototype.hasOwnProperty.call(adminSupportView.rows[0], sensitiveCol)).toBe(false);
          await expect(
            db.query(`SELECT ${sensitiveCol} FROM public.support_profiles_view`)
          ).rejects.toThrow(/does not exist/i);
        }
        await db.exec("RESET ROLE;");

        // User A conserve l'accès complet à son propre profil dans public.profiles, et ne voit que lui-même dans support_profiles_view
        await db.query("SELECT set_config('request.jwt.claim.sub', $1, false)", [USER_A_UUID]);
        await db.exec("SET ROLE authenticated;");
        const userAOwnProfile = await db.query<{ id: string; firebase_uid: string; currency: string }>(
          `SELECT id, firebase_uid, currency FROM public.profiles`
        );
        expect(userAOwnProfile.rows).toEqual([
          { id: USER_A_UUID, firebase_uid: "fb_secret_user_a", currency: "DZD" },
        ]);
        const userASupportView = await db.query<{ id: string }>(
          `SELECT id FROM public.support_profiles_view`
        );
        expect(userASupportView.rows).toEqual([{ id: USER_A_UUID }]);
        await db.exec("RESET ROLE;");

        // Super Admin conserve l'accès complet à toutes les lignes et colonnes de public.profiles
        await db.query("SELECT set_config('request.jwt.claim.sub', $1, false)", [SUPER_ADMIN_UUID]);
        await db.exec("SET ROLE authenticated;");
        const superAdminProfiles = await db.query<{ id: string; firebase_uid: string | null }>(
          `SELECT id, firebase_uid FROM public.profiles`
        );
        expect(superAdminProfiles.rows.length).toBeGreaterThanOrEqual(4);
        await db.exec("RESET ROLE;");

        // =====================================================================
        // 4. P1 : Suppressions en cascade (DELETE FROM public.projects -> ON DELETE CASCADE sur project_files)
        //         Test des 4 états de fichiers sous authenticated vs service_role
        // =====================================================================
        const projNonStorageAuth = "10000000-0000-4000-8000-000000000001";
        const projNonStorageSr = "10000000-0000-4000-8000-000000000002";
        const projActiveStorage = "20000000-0000-4000-8000-000000000001";
        const projPendingStorage = "30000000-0000-4000-8000-000000000001";
        const projDeletedStorage = "40000000-0000-4000-8000-000000000001";

        const fileActiveStorage = "20000000-1111-4000-8000-000000000001";
        const filePendingStorage = "30000000-1111-4000-8000-000000000001";
        const fileDeletedStorage = "40000000-1111-4000-8000-000000000001";

        await db.query("SELECT set_config('request.jwt.claim.role', 'service_role', false)");
        await db.query("SELECT set_config('request.jwt.claim.sub', '', false)");
        await db.exec(`
          INSERT INTO public.projects (id, owner_id, name) VALUES
            ('${projNonStorageAuth}', '${USER_A_UUID}', 'Proj Non-Storage Auth'),
            ('${projNonStorageSr}', '${USER_A_UUID}', 'Proj Non-Storage SR'),
            ('${projActiveStorage}', '${USER_A_UUID}', 'Proj Active Storage'),
            ('${projPendingStorage}', '${USER_A_UUID}', 'Proj Pending Storage'),
            ('${projDeletedStorage}', '${USER_A_UUID}', 'Proj Deleted Storage');

          -- Cas 1 : Fichiers actifs non-Storage (drive_file / isometric)
          INSERT INTO public.project_files (project_id, owner_id, file_kind, name, mime_type, status)
          VALUES
            ('${projNonStorageAuth}', '${USER_A_UUID}', 'drive_file', 'non-storage-auth.json', 'application/json', 'draft'),
            ('${projNonStorageSr}', '${USER_A_UUID}', 'isometric', 'non-storage-sr.json', 'application/json', 'draft');

          -- Cas 2 : Fichier storage_file actif
          INSERT INTO public.project_files (
            id, project_id, owner_id, file_kind, name, mime_type, size_bytes,
            storage_bucket, storage_path, deletion_state
          ) VALUES (
            '${fileActiveStorage}', '${projActiveStorage}', '${USER_A_UUID}', 'storage_file',
            'active-storage.pdf', 'application/pdf', 1024, 'pdi-project-files',
            '${USER_A_UUID}/${projActiveStorage}/a1b2c3_active-storage.pdf', 'active'
          );

          -- Cas 3 : Fichier storage_file en deletion_pending
          INSERT INTO public.project_files (
            id, project_id, owner_id, file_kind, name, mime_type, size_bytes,
            storage_bucket, storage_path, deletion_state, deletion_requested_at, deletion_attempts
          ) VALUES (
            '${filePendingStorage}', '${projPendingStorage}', '${USER_A_UUID}', 'storage_file',
            'pending-storage.pdf', 'application/pdf', 1024, 'pdi-project-files',
            '${USER_A_UUID}/${projPendingStorage}/a1b2c3_pending-storage.pdf', 'deletion_pending', now(), 1
          );

          -- Cas 4 : Fichier storage_file déjà purgé (deletion_state = 'deleted')
          INSERT INTO public.project_files (
            id, project_id, owner_id, file_kind, name, mime_type, size_bytes,
            storage_bucket, storage_path, deletion_state, deletion_requested_at, deletion_completed_at, deletion_attempts
          ) VALUES (
            '${fileDeletedStorage}', '${projDeletedStorage}', '${USER_A_UUID}', 'storage_file',
            'deleted-storage.pdf', 'application/pdf', 1024, 'pdi-project-files',
            '${USER_A_UUID}/${projDeletedStorage}/a1b2c3_deleted-storage.pdf', 'deleted', now(), now(), 1
          );
        `);

        // Cas 1 (Fichier actif non-Storage) : suppression du projet parent réussit en cascade sous authenticated ET sous service_role
        await db.query("SELECT set_config('request.jwt.claim.role', 'authenticated', false)");
        await db.query("SELECT set_config('request.jwt.claim.sub', $1, false)", [USER_A_UUID]);
        await db.exec("SET ROLE authenticated;");
        const delNonStorageAuthRes = await db.query<{ id: string }>(
          `DELETE FROM public.projects WHERE id = $1 RETURNING id`,
          [projNonStorageAuth]
        );
        expect(delNonStorageAuthRes.rows).toHaveLength(1);
        await db.exec("RESET ROLE;");

        await db.query("SELECT set_config('request.jwt.claim.role', 'service_role', false)");
        await db.query("SELECT set_config('request.jwt.claim.sub', '', false)");
        const delNonStorageSrRes = await db.query<{ id: string }>(
          `DELETE FROM public.projects WHERE id = $1 RETURNING id`,
          [projNonStorageSr]
        );
        expect(delNonStorageSrRes.rows).toHaveLength(1);

        // Cas 2 (Fichier storage_file actif) :
        // - BLOQUÉ sous authenticated (interdit de contourner /api/files/:id par suppression en cascade du projet)
        await db.query("SELECT set_config('request.jwt.claim.role', 'authenticated', false)");
        await db.query("SELECT set_config('request.jwt.claim.sub', $1, false)", [USER_A_UUID]);
        await db.exec("SET ROLE authenticated;");
        await expect(
          db.query(`DELETE FROM public.projects WHERE id = $1`, [projActiveStorage])
        ).rejects.toThrow(/storage_file records must be deleted via the server endpoint \/api\/files\/:id/i);
        await db.exec("RESET ROLE;");

        // - BLOQUÉ même sous service_role tant que le fichier Storage est 'active' (évite tout objet Storage orphelin)
        await db.query("SELECT set_config('request.jwt.claim.role', 'service_role', false)");
        await db.query("SELECT set_config('request.jwt.claim.sub', '', false)");
        await expect(
          db.query(`DELETE FROM public.projects WHERE id = $1`, [projActiveStorage])
        ).rejects.toThrow(/unpurged storage_file record \(deletion_state=active\) cannot be physically deleted/i);

        // Cas 3 (Fichier en deletion_pending) :
        // - BLOQUÉ sous authenticated
        await db.query("SELECT set_config('request.jwt.claim.role', 'authenticated', false)");
        await db.query("SELECT set_config('request.jwt.claim.sub', $1, false)", [USER_A_UUID]);
        await db.exec("SET ROLE authenticated;");
        await expect(
          db.query(`DELETE FROM public.projects WHERE id = $1`, [projPendingStorage])
        ).rejects.toThrow(/storage_file records must be deleted via the server endpoint \/api\/files\/:id/i);
        await db.exec("RESET ROLE;");

        // - BLOQUÉ sous service_role tant que deletion_state = 'deletion_pending'
        await db.query("SELECT set_config('request.jwt.claim.role', 'service_role', false)");
        await db.query("SELECT set_config('request.jwt.claim.sub', '', false)");
        await expect(
          db.query(`DELETE FROM public.projects WHERE id = $1`, [projPendingStorage])
        ).rejects.toThrow(/unpurged storage_file record \(deletion_state=deletion_pending\) cannot be physically deleted/i);

        // Cas 4 (Fichier à l'état terminal 'deleted') :
        // - BLOQUÉ sous authenticated direct (un client ne peut pas supprimer directement les traces d'un storage_file)
        await db.query("SELECT set_config('request.jwt.claim.role', 'authenticated', false)");
        await db.query("SELECT set_config('request.jwt.claim.sub', $1, false)", [USER_A_UUID]);
        await db.exec("SET ROLE authenticated;");
        await expect(
          db.query(`DELETE FROM public.projects WHERE id = $1`, [projDeletedStorage])
        ).rejects.toThrow(/storage_file records must be deleted via the server endpoint \/api\/files\/:id/i);
        await db.exec("RESET ROLE;");

        // - AUTORISÉ sous service_role une fois que la purge Storage est finalisée (deletion_state = 'deleted')
        await db.query("SELECT set_config('request.jwt.claim.role', 'service_role', false)");
        await db.query("SELECT set_config('request.jwt.claim.sub', '', false)");
        const delCompletedProjRes = await db.query<{ id: string }>(
          `DELETE FROM public.projects WHERE id = $1 RETURNING id`,
          [projDeletedStorage]
        );
        expect(delCompletedProjRes.rows).toHaveLength(1);

        // Et une fois projActiveStorage et projPendingStorage purgés via les RPC de bail distribué (-> 'deleted'),
        // service_role peut supprimer les projets parents proprement :
        const leaseTokA = "lease_purge_active_0001";
        await db.query(
          `SELECT public.acquire_project_file_deletion_lease($1::uuid, $2::uuid, $3::text, 60000)`,
          [fileActiveStorage, USER_A_UUID, leaseTokA]
        );
        await db.query(
          `SELECT public.complete_project_file_deletion_lease($1::uuid, $2::text)`,
          [fileActiveStorage, leaseTokA]
        );
        const delAfterPurgeA = await db.query<{ id: string }>(
          `DELETE FROM public.projects WHERE id = $1 RETURNING id`,
          [projActiveStorage]
        );
        expect(delAfterPurgeA.rows).toHaveLength(1);
      } finally {
        await db.close();
      }
    });

    it("PHASE 2 FIX-02 (P1 Privilège de colonne notifications.read_at) : authenticated peut uniquement modifier read_at sur ses notifications, rejet atomique de toute modification de severity/title/message/actor_user_id/recipient_user_id/project_id/metadata/created_at ou de mise à jour mixte, préservation de service_role et détection diagnostique de toute réintroduction d'un UPDATE global", async () => {
      const db = await createBootstrappedPhase1Pglite();
      try {
        await db.exec(phase2Sql);

        // 0. Diagnostic ACL table + 10 colonnes à l'état nominal : 11 lignes PASS
        //    - TABLE public.notifications : authenticated_update = false, anon_update = false, service_role_update = true
        //    - COLUMN read_at : authenticated_update = true
        //    - 9 autres colonnes : authenticated_update = false
        const aclDiagRes = await db.query<{
          target_type: string;
          target_name: string;
          raw_acl: string;
          anon_update: boolean;
          authenticated_update: boolean;
          service_role_update: boolean;
          expected_authenticated_update: boolean;
          verdict: string;
        }>(NOTIFICATIONS_COLUMN_PRIVILEGES_DIAGNOSTIC_SQL);

        expect(aclDiagRes.rows).toHaveLength(11);
        for (const row of aclDiagRes.rows) {
          expect(row.verdict, `${row.target_type} ${row.target_name} (acl=${row.raw_acl})`).toBe("PASS");
          expect(row.anon_update).toBe(false);
          expect(row.service_role_update).toBe(true);
          expect(row.authenticated_update).toBe(row.expected_authenticated_update);
        }

        const tableDiagRow = aclDiagRes.rows.find((r) => r.target_type === "TABLE");
        expect(tableDiagRow?.authenticated_update).toBe(false);
        expect(tableDiagRow?.raw_acl).toMatch(/authenticated=r\//);
        expect(tableDiagRow?.raw_acl).not.toMatch(/authenticated=[^,]*w/);

        const readAtDiagRow = aclDiagRes.rows.find((r) => r.target_name === "read_at");
        expect(readAtDiagRow?.authenticated_update).toBe(true);
        expect(readAtDiagRow?.raw_acl).toMatch(/authenticated=w\//);

        for (const forbiddenCol of [
          "id",
          "recipient_user_id",
          "actor_user_id",
          "project_id",
          "title",
          "message",
          "severity",
          "metadata",
          "created_at",
        ]) {
          const colRow = aclDiagRes.rows.find((r) => r.target_name === forbiddenCol);
          expect(colRow?.authenticated_update, forbiddenCol).toBe(false);
        }

        // Simulation d'accès catalogue insuffisant -> 11 NOT_VERIFIABLE
        const nvDiag = await db.query<{ verdict: string }>(
          buildNotificationsColumnPrivilegesDiagnosticSql({ simulateInsufficientCatalogAccess: true })
        );
        expect(nvDiag.rows).toHaveLength(11);
        expect(nvDiag.rows.every((r) => r.verdict === "NOT_VERIFIABLE")).toBe(true);

        // Préparation par service_role : 1 notification pour User A et 1 notification pour User B
        await db.query("SELECT set_config('request.jwt.claim.role', 'service_role', false)");
        await db.query("SELECT set_config('request.jwt.claim.sub', '', false)");
        const insARes = await db.query<{ id: string }>(
          `INSERT INTO public.notifications (
             recipient_user_id, actor_user_id, project_id, title, message, severity, metadata
           ) VALUES ($1, $1, $2, 'Initial Title A', 'Initial Message A', 'info', '{"source":"server"}'::jsonb)
           RETURNING id`,
          [USER_A_UUID, PROJECT_A_UUID]
        );
        const notifAId = insARes.rows[0].id;

        const insBRes = await db.query<{ id: string }>(
          `INSERT INTO public.notifications (
             recipient_user_id, actor_user_id, title, message, severity
           ) VALUES ($1, $1, 'Initial Title B', 'Initial Message B', 'warning')
           RETURNING id`,
          [USER_B_UUID]
        );
        const notifBId = insBRes.rows[0].id;

        // Passe en session authenticated (User A)
        await db.query("SELECT set_config('request.jwt.claim.role', 'authenticated', false)");
        await db.query("SELECT set_config('request.jwt.claim.sub', $1, false)", [USER_A_UUID]);
        await db.exec("SET ROLE authenticated;");

        // Test 2 : Il ne peut pas modifier severity
        await expect(
          db.query(`UPDATE public.notifications SET severity = 'critical' WHERE id = $1`, [notifAId])
        ).rejects.toThrow(/permission denied for table notifications/i);

        // Test 3 : Il ne peut pas modifier title ou message
        await expect(
          db.query(`UPDATE public.notifications SET title = 'Forged Title' WHERE id = $1`, [notifAId])
        ).rejects.toThrow(/permission denied for table notifications/i);
        await expect(
          db.query(`UPDATE public.notifications SET message = 'Forged Message' WHERE id = $1`, [notifAId])
        ).rejects.toThrow(/permission denied for table notifications/i);

        // Test 4 : Il ne peut pas modifier actor_user_id (ni recipient_user_id)
        await expect(
          db.query(`UPDATE public.notifications SET actor_user_id = $2 WHERE id = $1`, [
            notifAId,
            SUPER_ADMIN_UUID,
          ])
        ).rejects.toThrow(/permission denied for table notifications/i);
        await expect(
          db.query(`UPDATE public.notifications SET recipient_user_id = $2 WHERE id = $1`, [
            notifAId,
            USER_B_UUID,
          ])
        ).rejects.toThrow(/permission denied for table notifications/i);

        // Test 5 : Il ne peut pas modifier project_id
        await expect(
          db.query(`UPDATE public.notifications SET project_id = NULL WHERE id = $1`, [notifAId])
        ).rejects.toThrow(/permission denied for table notifications/i);

        // Test 6 : Il ne peut pas modifier metadata (ni created_at ni id)
        await expect(
          db.query(
            `UPDATE public.notifications SET metadata = '{"tampered":true}'::jsonb WHERE id = $1`,
            [notifAId]
          )
        ).rejects.toThrow(/permission denied for table notifications/i);
        await expect(
          db.query(`UPDATE public.notifications SET created_at = now() WHERE id = $1`, [notifAId])
        ).rejects.toThrow(/permission denied for table notifications/i);

        // Test Mixte : Tentative de mise à jour multiple mélangeant read_at et un champ interdit (ex: severity ou title)
        // -> Doit échouer entièrement sans aucune modification partielle de read_at !
        await expect(
          db.query(
            `UPDATE public.notifications SET read_at = '2026-12-01T12:00:00Z'::timestamptz, severity = 'critical' WHERE id = $1`,
            [notifAId]
          )
        ).rejects.toThrow(/permission denied for table notifications/i);

        const afterFailedAttempts = await db.query<{
          title: string;
          message: string;
          severity: string;
          actor_user_id: string;
          recipient_user_id: string;
          project_id: string;
          read_at: string | null;
          metadata: Record<string, unknown>;
        }>(
          `SELECT title, message, severity, actor_user_id, recipient_user_id, project_id, read_at, metadata
           FROM public.notifications WHERE id = $1`,
          [notifAId]
        );
        expect(afterFailedAttempts.rows[0]).toEqual({
          title: "Initial Title A",
          message: "Initial Message A",
          severity: "info",
          actor_user_id: USER_A_UUID,
          recipient_user_id: USER_A_UUID,
          project_id: PROJECT_A_UUID,
          read_at: null,
          metadata: { source: "server" },
        });

        // Test 1 : Un utilisateur authentifié PEUT mettre à jour read_at sur sa propre notification
        const markReadRes = await db.query<{ id: string; read_at: string | null }>(
          `UPDATE public.notifications
           SET read_at = '2026-12-01T15:30:00Z'::timestamptz
           WHERE id = $1
           RETURNING id, read_at`,
          [notifAId]
        );
        expect(markReadRes.rows).toHaveLength(1);
        expect(markReadRes.rows[0].read_at).not.toBeNull();

        // Test 7 : Il ne peut pas modifier la notification d'un autre utilisateur (User B), même sur read_at (bloqué par RLS : 0 ligne affectée)
        const crossUserUpdate = await db.query<{ id: string }>(
          `UPDATE public.notifications
           SET read_at = '2026-12-01T16:00:00Z'::timestamptz
           WHERE id = $1
           RETURNING id`,
          [notifBId]
        );
        expect(crossUserUpdate.rows).toHaveLength(0);

        // Test 8 : Un utilisateur ne peut pas créer une notification par INSERT direct
        await expect(
          db.query(
            `INSERT INTO public.notifications (recipient_user_id, actor_user_id, title, message, severity)
             VALUES ($1, $1, 'Direct Insert', 'Forbidden', 'info')`,
            [USER_A_UUID]
          )
        ).rejects.toThrow(/permission denied for table notifications/i);

        await db.exec("RESET ROLE;");

        // Test 9 : service_role conserve toutes les opérations serveur nécessaires (INSERT, UPDATE sur toutes les colonnes, SELECT, DELETE)
        await db.query("SELECT set_config('request.jwt.claim.role', 'service_role', false)");
        await db.query("SELECT set_config('request.jwt.claim.sub', '', false)");

        const checkNotifBUnread = await db.query<{ read_at: string | null }>(
          `SELECT read_at FROM public.notifications WHERE id = $1`,
          [notifBId]
        );
        expect(checkNotifBUnread.rows[0].read_at).toBeNull();

        const srFullUpdate = await db.query<{
          id: string;
          title: string;
          severity: string;
          metadata: Record<string, unknown>;
        }>(
          `UPDATE public.notifications
           SET title = 'Server Updated Title A',
               message = 'Server Updated Message A',
               severity = 'success',
               metadata = '{"server_updated":true}'::jsonb
           WHERE id = $1
           RETURNING id, title, severity, metadata`,
          [notifAId]
        );
        expect(srFullUpdate.rows[0]).toEqual({
          id: notifAId,
          title: "Server Updated Title A",
          severity: "success",
          metadata: { server_updated: true },
        });

        const srDeleteB = await db.query<{ id: string }>(
          `DELETE FROM public.notifications WHERE id = $1 RETURNING id`,
          [notifBId]
        );
        expect(srDeleteB.rows).toHaveLength(1);

        // Test 10 : Les diagnostics détectent immédiatement une réintroduction accidentelle du privilège UPDATE global
        //           ou d'un privilège UPDATE sur une colonne sensible (ex: severity)
        await db.exec(`GRANT UPDATE ON TABLE public.notifications TO authenticated;`);
        const diagAfterGlobalGrant = await db.query<{ check_id: string; verdict: string }>(
          MIG06_PHASE2_COMPREHENSIVE_DIAGNOSTIC_SQL
        );
        expect(
          diagAfterGlobalGrant.rows.find((r) => r.check_id === "PHASE2_04_FIVE_TABLES_EFFECTIVE_GRANTS")
            ?.verdict
        ).toBe("FAIL");
        expect(
          diagAfterGlobalGrant.rows.find(
            (r) => r.check_id === "PHASE2_21_FULL_MIG06_57_POLICIES_24_FUNCTIONS_COHERENCE"
          )?.verdict
        ).toBe("FAIL");

        const colDiagAfterGlobalGrant = await db.query<{
          target_type: string;
          target_name: string;
          verdict: string;
        }>(NOTIFICATIONS_COLUMN_PRIVILEGES_DIAGNOSTIC_SQL);
        expect(
          colDiagAfterGlobalGrant.rows.find((r) => r.target_type === "TABLE")?.verdict
        ).toBe("FAIL");
        expect(
          colDiagAfterGlobalGrant.rows.find((r) => r.target_name === "severity")?.verdict
        ).toBe("FAIL");

        // Révocation du grant global et test d'un grant accidentel sur la seule colonne severity
        await db.exec(`
          REVOKE UPDATE ON TABLE public.notifications FROM authenticated;
          GRANT UPDATE (read_at, severity) ON TABLE public.notifications TO authenticated;
        `);
        const colDiagAfterColGrant = await db.query<{
          target_type: string;
          target_name: string;
          verdict: string;
        }>(NOTIFICATIONS_COLUMN_PRIVILEGES_DIAGNOSTIC_SQL);
        expect(
          colDiagAfterColGrant.rows.find((r) => r.target_type === "TABLE")?.verdict
        ).toBe("PASS");
        expect(
          colDiagAfterColGrant.rows.find((r) => r.target_name === "read_at")?.verdict
        ).toBe("PASS");
        expect(
          colDiagAfterColGrant.rows.find((r) => r.target_name === "severity")?.verdict
        ).toBe("FAIL");

        const phase2DiagAfterColGrant = await db.query<{ check_id: string; verdict: string }>(
          MIG06_PHASE2_COMPREHENSIVE_DIAGNOSTIC_SQL
        );
        expect(
          phase2DiagAfterColGrant.rows.find((r) => r.check_id === "PHASE2_04_FIVE_TABLES_EFFECTIVE_GRANTS")
            ?.verdict
        ).toBe("FAIL");

        // Restauration par réexécution idempotente de Phase 2 -> tous les diagnostics repassent à PASS
        await db.exec(phase2Sql);
        const restoredColDiag = await db.query<{ verdict: string }>(
          NOTIFICATIONS_COLUMN_PRIVILEGES_DIAGNOSTIC_SQL
        );
        expect(restoredColDiag.rows.every((r) => r.verdict === "PASS")).toBe(true);
      } finally {
        await db.close();
      }
    });

    it("MIG-06 FIX-03 (security_definer_view sur public.support_profiles_view) : suppression de l'alerte Security Advisor via security_invoker = true + security_barrier = true, isolation stricte par rôle, confidentialité des 6 colonnes sensibles et non-régression de fetchAccessibleProfilesFromSupabase()", async () => {
      // 1. Immuabilité stricte des migrations antérieures déjà appliquées sur Supabase Cloud
      const sha256File = (absPath: string) =>
        crypto.createHash("sha256").update(fs.readFileSync(absPath)).digest("hex");

      const activeMigDir = path.join(ROOT_DIR, "supabase/migrations");
      expect(
        sha256File(path.join(activeMigDir, "20261128000100_mig06_supabase_complete_schema.sql"))
      ).toBe("67078a6113093473c0cf2d37690ab63f1e5c1c6902430d87ca498e9e766a9e56");
      expect(
        sha256File(path.join(activeMigDir, "20261130000100_mig06_phase2_remote_alignment_final.sql"))
      ).toBe("bf15d2ed6386ee80f63a57baadafa27199f6d04960c65474d92a3e5cb8cd359c");

      // Vérifie que la migration corrective FIX-03 est bien atomique (1 seul BEGIN / 1 seul COMMIT)
      expect(fix03Sql.match(/^\s*BEGIN\s*;/gim) ?? []).toHaveLength(1);
      expect(fix03Sql.match(/^\s*COMMIT\s*;/gim) ?? []).toHaveLength(1);

      const db = await createBootstrappedPhase1Pglite();
      try {
        await db.exec(phase2Sql);

        // Avant FIX-03 : la vue issue de Phase 2 n'a que security_barrier=true (pas security_invoker=true),
        // ce qui déclenche l'alerte Supabase Security Advisor 0010_security_definer_view.
        const preFix03Diag = await db.query<{
          check_id: string;
          verdict: string;
          details: string;
        }>(SUPPORT_PROFILES_VIEW_SECURITY_INVOKER_DIAGNOSTIC_SQL);
        expect(
          preFix03Diag.rows.find((r) => r.check_id === "FIX03_01_NO_PUBLIC_SECURITY_DEFINER_VIEW")
            ?.verdict
        ).toBe("FAIL");
        expect(
          preFix03Diag.rows.find(
            (r) => r.check_id === "FIX03_02_SUPPORT_PROFILES_VIEW_SECURITY_INVOKER_AND_BARRIER"
          )?.verdict
        ).toBe("FAIL");

        // Application idempotente (2x) de la migration corrective MIG-06 FIX-03
        await db.exec(fix03Sql);
        await db.exec(fix03Sql);

        // 2. Après FIX-03 (dès sa toute première application, avant même FIX-04) :
        //    - les 5 contrôles du diagnostic FIX-03 sont PASS ;
        //    - les 2 contrôles du diagnostic RPC direct (absence de is_service_role() / current_user
        //      et garde explicite auth.role() = 'service_role' + exclusion GUC authenticated/anon) sont PASS ;
        //    - les 21 contrôles Phase 2 sont PASS.
        const postFix03Diag = await db.query<{
          check_id: string;
          verdict: string;
          details: string;
        }>(SUPPORT_PROFILES_VIEW_SECURITY_INVOKER_DIAGNOSTIC_SQL);
        expect(postFix03Diag.rows).toHaveLength(5);
        for (const row of postFix03Diag.rows) {
          expect(row.verdict, `${row.check_id}: ${row.details}`).toBe("PASS");
        }

        const postFix03RpcDiag = await db.query<{
          check_id: string;
          verdict: string;
          details: string;
        }>(SUPPORT_PROFILES_RPC_DIRECT_ACCESS_DIAGNOSTIC_SQL);
        expect(postFix03RpcDiag.rows).toHaveLength(2);
        for (const row of postFix03RpcDiag.rows) {
          expect(row.verdict, `${row.check_id}: ${row.details}`).toBe("PASS");
        }

        const notVerifiableDiag = await db.query<{ check_id: string; verdict: string }>(
          buildSupportProfilesViewSecurityInvokerDiagnosticSql({
            simulateInsufficientCatalogAccess: true,
          })
        );
        expect(notVerifiableDiag.rows.every((r) => r.verdict === "NOT_VERIFIABLE")).toBe(true);

        const phase2Diag = await db.query<{ check_id: string; verdict: string }>(
          MIG06_PHASE2_COMPREHENSIVE_DIAGNOSTIC_SQL
        );
        expect(phase2Diag.rows).toHaveLength(21);
        expect(phase2Diag.rows.every((r) => r.verdict === "PASS")).toBe(true);

        // Vérification directe pg_class.reloptions (requête exacte du linter Supabase Security Advisor 0010_security_definer_view)
        const viewReloptionsRes = await db.query<{
          relname: string;
          reloptions: string[];
        }>(`
          SELECT c.relname::text AS relname, coalesce(c.reloptions, ARRAY[]::text[]) AS reloptions
          FROM pg_catalog.pg_class c
          JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND c.relkind = 'v'
        `);
        expect(viewReloptionsRes.rows).toEqual([
          {
            relname: "support_profiles_view",
            reloptions: expect.arrayContaining([
              "security_invoker=true",
              "security_barrier=true",
            ]),
          },
        ]);

        // 3. Préparation des profils de test :
        //    - SUPER_ADMIN_UUID (super_admin, active, confirmé)
        //    - USER_ADMIN_UUID (admin support, active, confirmé)
        //    - SUSPENDED_ADMIN_UUID (admin support mais status = 'suspended' -> ne doit PAS avoir d'accès inter-utilisateurs)
        //    - UNCONFIRMED_ADMIN_UUID (admin support mais email_confirmed_at = NULL -> ne doit PAS avoir d'accès inter-utilisateurs)
        //    - USER_A_UUID (client ordinaire, active, confirmé, avec valeurs sensibles peuplées)
        //    - USER_B_UUID (client ordinaire, active, confirmé, avec valeurs sensibles peuplées)
        const SUSPENDED_ADMIN_UUID = "88888888-9999-4aaa-8bbb-cccccccccccc";
        const UNCONFIRMED_ADMIN_UUID = "99999999-aaaa-4bbb-8ccc-dddddddddddd";

        await db.query("SELECT set_config('request.jwt.claim.role', 'service_role', false)");
        await db.query("SELECT set_config('request.jwt.claim.sub', '', false)");
        await db.exec(`
          INSERT INTO auth.users (id, email, email_confirmed_at) VALUES
            ('${USER_ADMIN_UUID}', '${USER_ADMIN_EMAIL}', '2026-11-23T00:00:00Z'),
            ('${SUSPENDED_ADMIN_UUID}', 'suspended-admin@orthogonal.dz', '2026-11-23T00:00:00Z'),
            ('${UNCONFIRMED_ADMIN_UUID}', 'unconfirmed-admin@orthogonal.dz', NULL)
          ON CONFLICT (id) DO NOTHING;

          INSERT INTO public.profiles (
            id, firebase_uid, email, name, display_name, company, country, country_code, city,
            role, account_type, subscription_plan, status,
            payment_gateway, currency, photo_url, login_count, projects_count, storage_used_kb
          ) VALUES
            (
              '${USER_ADMIN_UUID}', 'fb_support_admin', '${USER_ADMIN_EMAIL}', 'Support Admin', 'Support Admin',
              'Orthogonal Support', 'Algeria', 'DZ', 'Algiers',
              'admin', 'team', 'yearly', 'active',
              'paddle', 'EUR', 'https://example.test/support.png', 12, 0, 256
            ),
            (
              '${SUSPENDED_ADMIN_UUID}', 'fb_suspended_admin', 'suspended-admin@orthogonal.dz', 'Suspended Admin', 'Suspended Admin',
              'Orthogonal Support', 'Algeria', 'DZ', 'Oran',
              'admin', 'team', 'yearly', 'suspended',
              'paddle', 'EUR', 'https://example.test/suspended.png', 3, 0, 64
            ),
            (
              '${UNCONFIRMED_ADMIN_UUID}', 'fb_unconfirmed_admin', 'unconfirmed-admin@orthogonal.dz', 'Unconfirmed Admin', 'Unconfirmed Admin',
              'Orthogonal Support', 'Algeria', 'DZ', 'Constantine',
              'admin', 'team', 'yearly', 'active',
              'paddle', 'EUR', 'https://example.test/unconfirmed.png', 1, 0, 16
            )
          ON CONFLICT (id) DO NOTHING;

          UPDATE public.profiles
          SET
            firebase_uid = 'fb_confidential_user_a',
            company = 'Sonatrach Engineering',
            country = 'Algeria',
            country_code = 'DZ',
            city = 'Hassi Messaoud',
            account_type = 'pro',
            subscription_plan = 'yearly',
            payment_gateway = 'slickpay_baridimob',
            currency = 'DZD',
            photo_url = 'https://example.test/secret-photo-a.png',
            login_count = 77,
            projects_count = 4,
            storage_used_kb = 16384
          WHERE id = '${USER_A_UUID}';

          UPDATE public.profiles
          SET
            firebase_uid = 'fb_confidential_user_b',
            company = 'GRTG Pipeline',
            country = 'Algeria',
            country_code = 'DZ',
            city = 'Arzew',
            account_type = 'enterprise',
            subscription_plan = 'monthly',
            payment_gateway = 'paddle',
            currency = 'USD',
            photo_url = 'https://example.test/secret-photo-b.png',
            login_count = 19,
            projects_count = 2,
            storage_used_kb = 4096
          WHERE id = '${USER_B_UUID}';
        `);

        // 4. Rôle anon (Cas 5) : refus total (permission denied) sur support_profiles_view ET sur list_support_accessible_profiles()
        //    En mode security_invoker = true, l'invocation s'exécute sous les privilèges de l'appelant.
        await db.query("SELECT set_config('request.jwt.claim.role', 'anon', false)");
        await db.query("SELECT set_config('request.jwt.claim.sub', '', false)");
        await db.exec("SET ROLE anon;");
        await expect(db.query(`SELECT * FROM public.support_profiles_view`)).rejects.toThrow(
          /permission denied/i
        );
        await expect(
          db.query(`SELECT * FROM public.list_support_accessible_profiles()`)
        ).rejects.toThrow(/permission denied/i);
        await db.exec("RESET ROLE;");

        // 5. Utilisateurs ordinaires User A et User B (Cas 1, 2, 3, 4 & 10) :
        //    - User A ne lit que son propre profil dans support_profiles_view ET via l'appel RPC direct list_support_accessible_profiles()
        //    - User A ne peut jamais lire le profil de User B (et inversement)
        //    - User A ne peut pas obtenir tous les profils via la RPC directe même sans SET ROLE (current_user = postgres)
        //    - User A ne peut pas usurper service_role en modifiant request.jwt.claim.role = 'service_role' sous SET ROLE authenticated
        await db.query("SELECT set_config('request.jwt.claim.role', 'authenticated', false)");
        await db.query("SELECT set_config('request.jwt.claim.sub', $1, false)", [USER_A_UUID]);
        await db.exec("SET ROLE authenticated;");

        const userAViewRows = await db.query<Record<string, unknown>>(
          `SELECT * FROM public.support_profiles_view`
        );
        expect(userAViewRows.rows).toHaveLength(1);
        expect(userAViewRows.rows[0].id).toBe(USER_A_UUID);
        expect(userAViewRows.rows[0].company).toBe("Sonatrach Engineering");

        const userARpcRows = await db.query<Record<string, unknown>>(
          `SELECT * FROM public.list_support_accessible_profiles()`
        );
        expect(userARpcRows.rows).toHaveLength(1);
        expect(userARpcRows.rows[0].id).toBe(USER_A_UUID);

        const userADirectProfiles = await db.query<{ id: string }>(
          `SELECT id FROM public.profiles`
        );
        expect(userADirectProfiles.rows).toEqual([{ id: USER_A_UUID }]);
        await db.exec("RESET ROLE;");

        // Même sans SET ROLE (session/current_user = postgres) avec JWT authenticated de User A : 1 seule ligne
        const userARpcWithoutSetRole = await db.query<{ id: string }>(
          `SELECT id FROM public.list_support_accessible_profiles()`
        );
        expect(userARpcWithoutSetRole.rows).toEqual([{ id: USER_A_UUID }]);

        // Tentative d'usurpation de service_role via claim JWT sous SET ROLE authenticated : bloquée, 1 seule ligne
        await db.query("SELECT set_config('request.jwt.claim.role', 'service_role', false)");
        await db.query("SELECT set_config('request.jwt.claim.sub', $1, false)", [USER_A_UUID]);
        await db.exec("SET ROLE authenticated;");
        const userASpoofedView = await db.query<{ id: string }>(
          `SELECT id FROM public.support_profiles_view`
        );
        expect(userASpoofedView.rows).toEqual([{ id: USER_A_UUID }]);
        const userASpoofedRpc = await db.query<{ id: string }>(
          `SELECT id FROM public.list_support_accessible_profiles()`
        );
        expect(userASpoofedRpc.rows).toEqual([{ id: USER_A_UUID }]);
        await db.exec("RESET ROLE;");

        // User B : ne voit que son propre profil (jamais celui de User A) via la vue ET via la RPC directe
        await db.query("SELECT set_config('request.jwt.claim.role', 'authenticated', false)");
        await db.query("SELECT set_config('request.jwt.claim.sub', $1, false)", [USER_B_UUID]);
        await db.exec("SET ROLE authenticated;");
        const userBViewRows = await db.query<{ id: string }>(
          `SELECT id FROM public.support_profiles_view`
        );
        expect(userBViewRows.rows).toEqual([{ id: USER_B_UUID }]);
        const userBRpcRows = await db.query<{ id: string }>(
          `SELECT id FROM public.list_support_accessible_profiles()`
        );
        expect(userBRpcRows.rows).toEqual([{ id: USER_B_UUID }]);
        await db.exec("RESET ROLE;");

        // 6. Admin suspendu ou non confirmé (Cas 7) :
        //    is_admin_or_super_admin() exige status = 'active' ET email_confirmed_at IS NOT NULL.
        //    Ils ne voient donc QUE leur propre ligne (`p.id = auth.uid()`), jamais les autres profils, tant via la vue que via la RPC directe.
        for (const restrictedAdminUuid of [SUSPENDED_ADMIN_UUID, UNCONFIRMED_ADMIN_UUID]) {
          await db.query("SELECT set_config('request.jwt.claim.role', 'authenticated', false)");
          await db.query("SELECT set_config('request.jwt.claim.sub', $1, false)", [
            restrictedAdminUuid,
          ]);
          await db.exec("SET ROLE authenticated;");
          const restrictedRows = await db.query<{ id: string }>(
            `SELECT id FROM public.support_profiles_view`
          );
          expect(restrictedRows.rows).toEqual([{ id: restrictedAdminUuid }]);
          const restrictedRpcRows = await db.query<{ id: string }>(
            `SELECT id FROM public.list_support_accessible_profiles()`
          );
          expect(restrictedRpcRows.rows).toEqual([{ id: restrictedAdminUuid }]);
          await db.exec("RESET ROLE;");
        }

        // 7. Support / Admin autorisé (USER_ADMIN_UUID, role = 'admin', status = 'active', email confirmé) (Cas 6, 10, 11 & 12) :
        //    - voit tous les profils via public.support_profiles_view ET via list_support_accessible_profiles() (16 colonnes non sensibles)
        //    - n'a accès à AUCUNE des 6 colonnes sensibles via support_profiles_view ni via list_support_accessible_profiles()
        //    - n'a AUCUN accès direct plus large à public.profiles (ne voit que sa propre ligne dans public.profiles)
        await db.query("SELECT set_config('request.jwt.claim.role', 'authenticated', false)");
        await db.query("SELECT set_config('request.jwt.claim.sub', $1, false)", [USER_ADMIN_UUID]);
        await db.exec("SET ROLE authenticated;");

        const adminViewRows = await db.query<Record<string, unknown>>(
          `SELECT * FROM public.support_profiles_view ORDER BY email ASC`
        );
        expect(adminViewRows.rows.length).toBe(6);

        const adminRpcRows = await db.query<Record<string, unknown>>(
          `SELECT * FROM public.list_support_accessible_profiles() ORDER BY email ASC`
        );
        expect(adminRpcRows.rows.length).toBe(6);

        const expected16Columns = [
          "id",
          "email",
          "name",
          "display_name",
          "company",
          "country",
          "country_code",
          "city",
          "role",
          "account_type",
          "subscription_plan",
          "status",
          "projects_count",
          "last_login_at",
          "created_at",
          "updated_at",
        ];
        expect(Object.keys(adminViewRows.rows[0])).toEqual(expected16Columns);
        expect(Object.keys(adminRpcRows.rows[0])).toEqual(expected16Columns);

        const forbidden6SensitiveColumns = [
          "firebase_uid",
          "payment_gateway",
          "currency",
          "photo_url",
          "login_count",
          "storage_used_kb",
        ];
        for (const sensitiveCol of forbidden6SensitiveColumns) {
          expect(Object.prototype.hasOwnProperty.call(adminViewRows.rows[0], sensitiveCol)).toBe(
            false
          );
          expect(Object.prototype.hasOwnProperty.call(adminRpcRows.rows[0], sensitiveCol)).toBe(
            false
          );
          await expect(
            db.query(`SELECT ${sensitiveCol} FROM public.support_profiles_view`)
          ).rejects.toThrow(/does not exist/i);
          await expect(
            db.query(`SELECT ${sensitiveCol} FROM public.list_support_accessible_profiles()`)
          ).rejects.toThrow(/does not exist/i);
        }

        // Vérification qu'aucun accès direct plus large à public.profiles n'existe pour l'admin support
        const adminDirectTableRows = await db.query<{ id: string; firebase_uid: string | null }>(
          `SELECT id, firebase_uid FROM public.profiles`
        );
        expect(adminDirectTableRows.rows).toEqual([
          { id: USER_ADMIN_UUID, firebase_uid: "fb_support_admin" },
        ]);

        // Cas 12 : Les privilèges d'écriture (INSERT, UPDATE, DELETE) restent strictement interdits sur la vue
        await expect(
          db.query(`DELETE FROM public.support_profiles_view WHERE id = $1`, [USER_A_UUID])
        ).rejects.toThrow(/permission denied|cannot delete/i);
        await expect(
          db.query(`UPDATE public.support_profiles_view SET name = 'Tampered' WHERE id = $1`, [
            USER_A_UUID,
          ])
        ).rejects.toThrow(/permission denied|cannot update/i);
        await db.exec("RESET ROLE;");

        // 8. Super Admin (Cas 8) : accès complet conservé sur support_profiles_view, list_support_accessible_profiles() ET public.profiles
        await db.query("SELECT set_config('request.jwt.claim.role', 'authenticated', false)");
        await db.query("SELECT set_config('request.jwt.claim.sub', $1, false)", [SUPER_ADMIN_UUID]);
        await db.exec("SET ROLE authenticated;");

        const superAdminViewRows = await db.query<{ id: string }>(
          `SELECT id FROM public.support_profiles_view`
        );
        expect(superAdminViewRows.rows.length).toBe(6);

        const superAdminRpcRows = await db.query<{ id: string }>(
          `SELECT id FROM public.list_support_accessible_profiles()`
        );
        expect(superAdminRpcRows.rows.length).toBe(6);

        const superAdminDirectRows = await db.query<{ id: string; firebase_uid: string | null }>(
          `SELECT id, firebase_uid FROM public.profiles ORDER BY email ASC`
        );
        expect(superAdminDirectRows.rows.length).toBe(6);
        await db.exec("RESET ROLE;");

        // 9. service_role (Cas 9) : accès serveur complet conservé
        await db.query("SELECT set_config('request.jwt.claim.role', 'service_role', false)");
        await db.query("SELECT set_config('request.jwt.claim.sub', '', false)");
        await db.exec("SET ROLE service_role;");

        const serviceRoleViewRows = await db.query<{ id: string }>(
          `SELECT id FROM public.support_profiles_view`
        );
        expect(serviceRoleViewRows.rows.length).toBe(6);

        const serviceRoleRpcRows = await db.query<{ id: string }>(
          `SELECT id FROM public.list_support_accessible_profiles()`
        );
        expect(serviceRoleRpcRows.rows.length).toBe(6);

        const serviceRoleDirectRows = await db.query<{ id: string }>(
          `SELECT id FROM public.profiles`
        );
        expect(serviceRoleDirectRows.rows.length).toBe(6);
        await db.exec("RESET ROLE;");

        // 10. Non-régression fonctionnelle de fetchAccessibleProfilesFromSupabase() adossé à support_profiles_view
        await db.query("SELECT set_config('request.jwt.claim.role', 'authenticated', false)");
        await db.query("SELECT set_config('request.jwt.claim.sub', $1, false)", [USER_ADMIN_UUID]);
        await db.exec("SET ROLE authenticated;");
        const pgliteBackedViewRows = await db.query<Record<string, unknown>>(
          `SELECT
             id, email, name, display_name, company, country, country_code, city,
             role, account_type, subscription_plan, status,
             projects_count, last_login_at, created_at, updated_at
           FROM public.support_profiles_view
           ORDER BY created_at DESC`
        );
        await db.exec("RESET ROLE;");

        let queriedTable = "";
        let queriedColumns = "";
        let queriedLimit = 0;
        const mockSupabaseClient = {
          from: (table: string) => {
            queriedTable = table;
            return {
              select: (cols: string) => {
                queriedColumns = cols;
                return {
                  order: () => ({
                    limit: async (lim: number) => {
                      queriedLimit = lim;
                      return {
                        data: pgliteBackedViewRows.rows,
                        error: null,
                      };
                    },
                  }),
                };
              },
            };
          },
        } as unknown as NonNullable<Parameters<typeof fetchAccessibleProfilesFromSupabase>[1]>;

        const mappedProfiles = await fetchAccessibleProfilesFromSupabase(100, mockSupabaseClient);
        expect(queriedTable).toBe("support_profiles_view");
        expect(queriedLimit).toBe(100);
        for (const sensitiveCol of forbidden6SensitiveColumns) {
          expect(queriedColumns).not.toContain(sensitiveCol);
        }
        expect(mappedProfiles).toHaveLength(6);
        const mappedUserA = mappedProfiles.find((p) => p.uid === USER_A_UUID);
        expect(mappedUserA).toBeDefined();
        expect(mappedUserA?.email).toBe(USER_A_EMAIL);
        expect(mappedUserA?.company).toBe("Sonatrach Engineering");
        expect(mappedUserA?.role).toBe("client");
        expect(mappedUserA?.status).toBe("active");
        expect(mappedUserA?.projectsCount).toBe(4);
        // Les champs sensibles non exposés par la vue restent strictement undefined
        expect(mappedUserA?.paymentGateway).toBeUndefined();
        expect(mappedUserA?.currency).toBeUndefined();
        expect(mappedUserA?.loginCount).toBeUndefined();
        expect(mappedUserA?.storageUsedKb).toBeUndefined();

        // 11. Test négatif Red Team : si security_invoker est désactivé sur support_profiles_view,
        //     les contrôles FIX03_01 et FIX03_02 passent immédiatement à FAIL, et la réexécution de fix03Sql restaure PASS.
        await db.exec(`ALTER VIEW public.support_profiles_view SET (security_invoker = false);`);
        const tamperedDiag = await db.query<{ check_id: string; verdict: string }>(
          SUPPORT_PROFILES_VIEW_SECURITY_INVOKER_DIAGNOSTIC_SQL
        );
        expect(
          tamperedDiag.rows.find((r) => r.check_id === "FIX03_01_NO_PUBLIC_SECURITY_DEFINER_VIEW")
            ?.verdict
        ).toBe("FAIL");
        expect(
          tamperedDiag.rows.find(
            (r) => r.check_id === "FIX03_02_SUPPORT_PROFILES_VIEW_SECURITY_INVOKER_AND_BARRIER"
          )?.verdict
        ).toBe("FAIL");

        await db.exec(fix03Sql);
        const restoredDiag = await db.query<{ check_id: string; verdict: string }>(
          SUPPORT_PROFILES_VIEW_SECURITY_INVOKER_DIAGNOSTIC_SQL
        );
        expect(restoredDiag.rows.every((r) => r.verdict === "PASS")).toBe(true);
      } finally {
        await db.close();
      }
    });

    it("MIG-06 FIX-04 (P0 SECURITY DEFINER / fuite potentielle via RPC directe public.list_support_accessible_profiles()) : neutralisation de toute élévation via current_user / is_service_role(), tests RPC directs et vue séparés sous les 8 rôles, absence des 6 colonnes sensibles et non-régression complète", async () => {
      // =======================================================================
      // 1. Immuabilité stricte des migrations antérieures (MIG-02, Phase 1, Phase 2) et cohérence FIX-03 / FIX-04
      // =======================================================================
      const sha256File = (absPath: string) =>
        crypto.createHash("sha256").update(fs.readFileSync(absPath)).digest("hex");

      const activeMigDir = path.join(ROOT_DIR, "supabase/migrations");
      expect(
        sha256File(path.join(activeMigDir, "20261123000100_mig02_supabase_core_schema.sql"))
      ).toBe("410d01aaef912d9cf160598b5fbc1ae97fecde04b0cafa2c6fa539eb6858ad93");
      expect(
        sha256File(path.join(activeMigDir, "20261123000200_mig02_supabase_rls_and_security.sql"))
      ).toBe("cec931d1971a1337aec1b03499ef05e18ddda023ae3692b5bac1b990321bb67d");
      expect(
        sha256File(
          path.join(
            activeMigDir,
            "20261123000300_mig02_fix01_security_definer_service_role_guard.sql"
          )
        )
      ).toBe("b90c9d387ab5625ae045cc420c162814b437b0cf52b2b309e864afb292b721f5");
      expect(
        sha256File(path.join(activeMigDir, "20261128000100_mig06_supabase_complete_schema.sql"))
      ).toBe("67078a6113093473c0cf2d37690ab63f1e5c1c6902430d87ca498e9e766a9e56");
      expect(
        sha256File(
          path.join(activeMigDir, "20261130000100_mig06_phase2_remote_alignment_final.sql")
        )
      ).toBe("bf15d2ed6386ee80f63a57baadafa27199f6d04960c65474d92a3e5cb8cd359c");
      expect(
        sha256File(
          path.join(
            activeMigDir,
            "20261130000200_mig06_fix03_support_profiles_view_security_invoker.sql"
          )
        )
      ).toBe("4eed18f9966813bb61da39f9b5985a1a940185b84a087ab3ceac0c8481eb0400");
      expect(
        sha256File(
          path.join(
            activeMigDir,
            "20261130000300_mig06_fix04_support_profiles_rpc_service_role_guard.sql"
          )
        )
      ).toBe("33ec8a0605a1b147433a9580b9a68c3849664bc74d56fcff94050631bca49f9f");

      // Vérifie que la migration corrective FIX-04 est transactionnelle (1 seul BEGIN / 1 seul COMMIT)
      expect(fix04Sql.match(/^\s*BEGIN\s*;/gim) ?? []).toHaveLength(1);
      expect(fix04Sql.match(/^\s*COMMIT\s*;/gim) ?? []).toHaveLength(1);

      const db = await createBootstrappedPhase1Pglite();
      try {
        await db.exec(phase2Sql);
        await db.exec(fix03Sql);

        // =====================================================================
        // 2. Dès l'application de FIX-03 durcie, les deux contrôles FIX-04 sont PASS.
        //    On vérifie également par test négatif qu'une régression réintroduisant
        //    public.is_service_role() dans la fonction fait passer FIX04_01 et FIX04_02
        //    à FAIL, puis que l'application idempotente (2x) de FIX-04 restaure PASS.
        // =====================================================================
        const afterHardenedFix03Diag = await db.query<{
          check_id: string;
          verdict: string;
          details: string;
        }>(SUPPORT_PROFILES_RPC_DIRECT_ACCESS_DIAGNOSTIC_SQL);
        expect(afterHardenedFix03Diag.rows.every((r) => r.verdict === "PASS")).toBe(true);

        // Simulation négative d'une définition vulnérable utilisant public.is_service_role()
        await db.exec(`
          CREATE OR REPLACE FUNCTION public.list_support_accessible_profiles()
          RETURNS TABLE (
            id uuid, email text, name text, display_name text, company text,
            country text, country_code character(2), city text, role text,
            account_type text, subscription_plan text, status text,
            projects_count integer, last_login_at timestamptz,
            created_at timestamptz, updated_at timestamptz
          )
          LANGUAGE sql STABLE SECURITY DEFINER
          SET search_path = pg_catalog, public, auth
          AS $fn$
            SELECT
              p.id, p.email, p.name, p.display_name, p.company, p.country, p.country_code,
              p.city, p.role, p.account_type, p.subscription_plan, p.status,
              p.projects_count, p.last_login_at, p.created_at, p.updated_at
            FROM public.profiles AS p
            WHERE p.id = auth.uid()
               OR public.is_admin_or_super_admin()
               OR public.is_service_role();
          $fn$;
        `);

        const preFix04Diag = await db.query<{
          check_id: string;
          verdict: string;
          details: string;
        }>(SUPPORT_PROFILES_RPC_DIRECT_ACCESS_DIAGNOSTIC_SQL);
        expect(
          preFix04Diag.rows.find(
            (r) => r.check_id === "FIX04_01_RPC_NO_IS_SERVICE_ROLE_OR_CURRENT_USER"
          )?.verdict
        ).toBe("FAIL");
        expect(
          preFix04Diag.rows.find(
            (r) => r.check_id === "FIX04_02_RPC_EXPLICIT_JWT_SERVICE_ROLE_GUARD"
          )?.verdict
        ).toBe("FAIL");

        // Application idempotente (2x) de la migration corrective MIG-06 FIX-04
        await db.exec(fix04Sql);
        await db.exec(fix04Sql);

        // Après FIX-04 : les diagnostics FIX-04, FIX-03 et Phase 2 sont tous PASS
        const postFix04Diag = await db.query<{
          check_id: string;
          verdict: string;
          details: string;
        }>(SUPPORT_PROFILES_RPC_DIRECT_ACCESS_DIAGNOSTIC_SQL);
        expect(postFix04Diag.rows).toHaveLength(2);
        for (const row of postFix04Diag.rows) {
          expect(row.verdict, `${row.check_id}: ${row.details}`).toBe("PASS");
        }

        const notVerifiableFix04 = await db.query<{ check_id: string; verdict: string }>(
          buildSupportProfilesRpcDirectAccessDiagnosticSql({
            simulateInsufficientCatalogAccess: true,
          })
        );
        expect(notVerifiableFix04.rows.every((r) => r.verdict === "NOT_VERIFIABLE")).toBe(true);

        const fix03DiagAfterFix04 = await db.query<{
          check_id: string;
          verdict: string;
          details: string;
        }>(SUPPORT_PROFILES_VIEW_SECURITY_INVOKER_DIAGNOSTIC_SQL);
        expect(fix03DiagAfterFix04.rows).toHaveLength(5);
        for (const row of fix03DiagAfterFix04.rows) {
          expect(row.verdict, `${row.check_id}: ${row.details}`).toBe("PASS");
        }

        // =====================================================================
        // 3. Vérification du propriétaire effectif de la fonction SECURITY DEFINER
        //    et preuve qu'un utilisateur ordinaire ne bénéficie JAMAIS du privilège du propriétaire
        // =====================================================================
        const ownerRes = await db.query<{
          proname: string;
          prosecdef: boolean;
          owner_name: string;
          owner_super: boolean;
          owner_bypassrls: boolean;
        }>(`
          SELECT
            p.proname::text AS proname,
            p.prosecdef,
            r.rolname::text AS owner_name,
            r.rolsuper AS owner_super,
            r.rolbypassrls AS owner_bypassrls
          FROM pg_catalog.pg_proc p
          JOIN pg_catalog.pg_roles r ON r.oid = p.proowner
          WHERE p.oid = to_regprocedure('public.list_support_accessible_profiles()')
        `);
        expect(ownerRes.rows).toHaveLength(1);
        expect(ownerRes.rows[0].prosecdef).toBe(true);
        expect(ownerRes.rows[0].owner_name).toBe("postgres");
        expect(ownerRes.rows[0].owner_super).toBe(true);

        // Préparation des 6 profils couvrant tous les rôles et états requis
        const SUSPENDED_ADMIN_UUID = "88888888-9999-4aaa-8bbb-cccccccccccc";
        const UNCONFIRMED_ADMIN_UUID = "99999999-aaaa-4bbb-8ccc-dddddddddddd";

        await db.query("SELECT set_config('request.jwt.claim.role', 'service_role', false)");
        await db.query("SELECT set_config('request.jwt.claim.sub', '', false)");
        await db.exec(`
          INSERT INTO auth.users (id, email, email_confirmed_at) VALUES
            ('${USER_ADMIN_UUID}', '${USER_ADMIN_EMAIL}', '2026-11-23T00:00:00Z'),
            ('${SUSPENDED_ADMIN_UUID}', 'suspended-admin@orthogonal.dz', '2026-11-23T00:00:00Z'),
            ('${UNCONFIRMED_ADMIN_UUID}', 'unconfirmed-admin@orthogonal.dz', NULL)
          ON CONFLICT (id) DO NOTHING;

          INSERT INTO public.profiles (
            id, firebase_uid, email, name, display_name, company, country, country_code, city,
            role, account_type, subscription_plan, status,
            payment_gateway, currency, photo_url, login_count, projects_count, storage_used_kb
          ) VALUES
            (
              '${USER_ADMIN_UUID}', 'fb_support_admin', '${USER_ADMIN_EMAIL}', 'Support Admin', 'Support Admin',
              'Orthogonal Support', 'Algeria', 'DZ', 'Algiers',
              'admin', 'team', 'yearly', 'active',
              'paddle', 'EUR', 'https://example.test/support.png', 12, 0, 256
            ),
            (
              '${SUSPENDED_ADMIN_UUID}', 'fb_suspended_admin', 'suspended-admin@orthogonal.dz', 'Suspended Admin', 'Suspended Admin',
              'Orthogonal Support', 'Algeria', 'DZ', 'Oran',
              'admin', 'team', 'yearly', 'suspended',
              'paddle', 'EUR', 'https://example.test/suspended.png', 3, 0, 64
            ),
            (
              '${UNCONFIRMED_ADMIN_UUID}', 'fb_unconfirmed_admin', 'unconfirmed-admin@orthogonal.dz', 'Unconfirmed Admin', 'Unconfirmed Admin',
              'Orthogonal Support', 'Algeria', 'DZ', 'Constantine',
              'admin', 'team', 'yearly', 'active',
              'paddle', 'EUR', 'https://example.test/unconfirmed.png', 1, 0, 16
            )
          ON CONFLICT (id) DO NOTHING;

          UPDATE public.profiles
          SET
            firebase_uid = 'fb_confidential_user_a',
            company = 'Sonatrach Engineering',
            country = 'Algeria',
            country_code = 'DZ',
            city = 'Hassi Messaoud',
            account_type = 'pro',
            subscription_plan = 'yearly',
            payment_gateway = 'slickpay_baridimob',
            currency = 'DZD',
            photo_url = 'https://example.test/secret-photo-a.png',
            login_count = 77,
            projects_count = 4,
            storage_used_kb = 16384
          WHERE id = '${USER_A_UUID}';

          UPDATE public.profiles
          SET
            firebase_uid = 'fb_confidential_user_b',
            company = 'GRTG Pipeline',
            country = 'Algeria',
            country_code = 'DZ',
            city = 'Arzew',
            account_type = 'enterprise',
            subscription_plan = 'monthly',
            payment_gateway = 'paddle',
            currency = 'USD',
            photo_url = 'https://example.test/secret-photo-b.png',
            login_count = 19,
            projects_count = 2,
            storage_used_kb = 4096
          WHERE id = '${USER_B_UUID}';
        `);

        const expected16Columns = [
          "id",
          "email",
          "name",
          "display_name",
          "company",
          "country",
          "country_code",
          "city",
          "role",
          "account_type",
          "subscription_plan",
          "status",
          "projects_count",
          "last_login_at",
          "created_at",
          "updated_at",
        ];
        const forbidden6SensitiveColumns = [
          "firebase_uid",
          "payment_gateway",
          "currency",
          "photo_url",
          "login_count",
          "storage_used_kb",
        ];

        // =====================================================================
        // 4. TESTS P0 OBLIGATOIRES : APPEL RPC DIRECT vs VUE SOUS LES 8 RÔLES
        // =====================================================================

        // Cas 1 : authenticated client A -> une seule ligne, celle de A (RPC directe ET vue)
        await db.query("SELECT set_config('request.jwt.claim.role', 'authenticated', false)");
        await db.query("SELECT set_config('request.jwt.claim.sub', $1, false)", [USER_A_UUID]);
        await db.exec("SET ROLE authenticated;");

        const clientARpcRows = await db.query<Record<string, unknown>>(
          `SELECT * FROM public.list_support_accessible_profiles()`
        );
        expect(clientARpcRows.rows).toHaveLength(1);
        expect(clientARpcRows.rows[0].id).toBe(USER_A_UUID);
        expect(Object.keys(clientARpcRows.rows[0])).toEqual(expected16Columns);

        const clientAViewRows = await db.query<Record<string, unknown>>(
          `SELECT * FROM public.support_profiles_view`
        );
        expect(clientAViewRows.rows).toHaveLength(1);
        expect(clientAViewRows.rows[0].id).toBe(USER_A_UUID);
        expect(Object.keys(clientAViewRows.rows[0])).toEqual(expected16Columns);
        await db.exec("RESET ROLE;");

        // Cas 1b : Preuve que même sans SET ROLE (session_user = postgres, current_user = postgres),
        //          ou même si un appelant sous SET ROLE authenticated tente d'usurper request.jwt.claim.role = 'service_role',
        //          Client A ne bénéficie JAMAIS du privilège du propriétaire postgres !
        await db.query("SELECT set_config('request.jwt.claim.role', 'authenticated', false)");
        await db.query("SELECT set_config('request.jwt.claim.sub', $1, false)", [USER_A_UUID]);
        const clientANoSetRoleRpc = await db.query<{ id: string }>(
          `SELECT id FROM public.list_support_accessible_profiles()`
        );
        expect(clientANoSetRoleRpc.rows).toEqual([{ id: USER_A_UUID }]);

        await db.query("SELECT set_config('request.jwt.claim.role', 'service_role', false)");
        await db.query("SELECT set_config('request.jwt.claim.sub', $1, false)", [USER_A_UUID]);
        await db.exec("SET ROLE authenticated;");
        const clientASpoofedClaimRpc = await db.query<{ id: string }>(
          `SELECT id FROM public.list_support_accessible_profiles()`
        );
        expect(clientASpoofedClaimRpc.rows).toEqual([{ id: USER_A_UUID }]);
        await db.exec("RESET ROLE;");

        // Cas 2 : authenticated client B -> une seule ligne, celle de B (RPC directe ET vue)
        await db.query("SELECT set_config('request.jwt.claim.role', 'authenticated', false)");
        await db.query("SELECT set_config('request.jwt.claim.sub', $1, false)", [USER_B_UUID]);
        await db.exec("SET ROLE authenticated;");

        const clientBRpcRows = await db.query<Record<string, unknown>>(
          `SELECT * FROM public.list_support_accessible_profiles()`
        );
        expect(clientBRpcRows.rows).toHaveLength(1);
        expect(clientBRpcRows.rows[0].id).toBe(USER_B_UUID);
        expect(clientBRpcRows.rows[0].company).toBe("GRTG Pipeline");

        const clientBViewRows = await db.query<Record<string, unknown>>(
          `SELECT * FROM public.support_profiles_view`
        );
        expect(clientBViewRows.rows).toHaveLength(1);
        expect(clientBViewRows.rows[0].id).toBe(USER_B_UUID);
        await db.exec("RESET ROLE;");

        // Cas 3 : authenticated admin actif confirmé -> profils autorisés (6 profils, 16 colonnes non sensibles)
        await db.query("SELECT set_config('request.jwt.claim.role', 'authenticated', false)");
        await db.query("SELECT set_config('request.jwt.claim.sub', $1, false)", [USER_ADMIN_UUID]);
        await db.exec("SET ROLE authenticated;");

        const activeAdminRpcRows = await db.query<Record<string, unknown>>(
          `SELECT * FROM public.list_support_accessible_profiles() ORDER BY email ASC`
        );
        expect(activeAdminRpcRows.rows).toHaveLength(6);
        expect(Object.keys(activeAdminRpcRows.rows[0])).toEqual(expected16Columns);

        const activeAdminViewRows = await db.query<Record<string, unknown>>(
          `SELECT * FROM public.support_profiles_view ORDER BY email ASC`
        );
        expect(activeAdminViewRows.rows).toHaveLength(6);
        expect(Object.keys(activeAdminViewRows.rows[0])).toEqual(expected16Columns);

        // Absence des 6 colonnes sensibles dans la fonction ET dans la vue
        for (const sensitiveCol of forbidden6SensitiveColumns) {
          expect(
            Object.prototype.hasOwnProperty.call(activeAdminRpcRows.rows[0], sensitiveCol)
          ).toBe(false);
          expect(
            Object.prototype.hasOwnProperty.call(activeAdminViewRows.rows[0], sensitiveCol)
          ).toBe(false);
          await expect(
            db.query(`SELECT ${sensitiveCol} FROM public.list_support_accessible_profiles()`)
          ).rejects.toThrow(/does not exist/i);
          await expect(
            db.query(`SELECT ${sensitiveCol} FROM public.support_profiles_view`)
          ).rejects.toThrow(/does not exist/i);
        }

        // L'admin actif confirmé ne voit toujours que sa propre ligne s'il interroge public.profiles directement
        const activeAdminDirectProfiles = await db.query<{ id: string }>(
          `SELECT id FROM public.profiles`
        );
        expect(activeAdminDirectProfiles.rows).toEqual([{ id: USER_ADMIN_UUID }]);
        await db.exec("RESET ROLE;");

        // Cas 4 : authenticated admin suspendu -> une seule ligne (RPC directe ET vue)
        await db.query("SELECT set_config('request.jwt.claim.role', 'authenticated', false)");
        await db.query("SELECT set_config('request.jwt.claim.sub', $1, false)", [
          SUSPENDED_ADMIN_UUID,
        ]);
        await db.exec("SET ROLE authenticated;");

        const suspendedAdminRpcRows = await db.query<{ id: string }>(
          `SELECT id FROM public.list_support_accessible_profiles()`
        );
        expect(suspendedAdminRpcRows.rows).toEqual([{ id: SUSPENDED_ADMIN_UUID }]);

        const suspendedAdminViewRows = await db.query<{ id: string }>(
          `SELECT id FROM public.support_profiles_view`
        );
        expect(suspendedAdminViewRows.rows).toEqual([{ id: SUSPENDED_ADMIN_UUID }]);
        await db.exec("RESET ROLE;");

        // Cas 5 : authenticated admin non confirmé -> une seule ligne (RPC directe ET vue)
        await db.query("SELECT set_config('request.jwt.claim.role', 'authenticated', false)");
        await db.query("SELECT set_config('request.jwt.claim.sub', $1, false)", [
          UNCONFIRMED_ADMIN_UUID,
        ]);
        await db.exec("SET ROLE authenticated;");

        const unconfirmedAdminRpcRows = await db.query<{ id: string }>(
          `SELECT id FROM public.list_support_accessible_profiles()`
        );
        expect(unconfirmedAdminRpcRows.rows).toEqual([{ id: UNCONFIRMED_ADMIN_UUID }]);

        const unconfirmedAdminViewRows = await db.query<{ id: string }>(
          `SELECT id FROM public.support_profiles_view`
        );
        expect(unconfirmedAdminViewRows.rows).toEqual([{ id: UNCONFIRMED_ADMIN_UUID }]);
        await db.exec("RESET ROLE;");

        // Cas 6 : authenticated Super Admin -> accès prévu conservé (RPC directe, vue ET public.profiles)
        await db.query("SELECT set_config('request.jwt.claim.role', 'authenticated', false)");
        await db.query("SELECT set_config('request.jwt.claim.sub', $1, false)", [SUPER_ADMIN_UUID]);
        await db.exec("SET ROLE authenticated;");

        const superAdminRpcRows = await db.query<{ id: string }>(
          `SELECT id FROM public.list_support_accessible_profiles()`
        );
        expect(superAdminRpcRows.rows).toHaveLength(6);

        const superAdminViewRows = await db.query<{ id: string }>(
          `SELECT id FROM public.support_profiles_view`
        );
        expect(superAdminViewRows.rows).toHaveLength(6);

        const superAdminDirectRows = await db.query<{ id: string; firebase_uid: string | null }>(
          `SELECT id, firebase_uid FROM public.profiles`
        );
        expect(superAdminDirectRows.rows).toHaveLength(6);
        await db.exec("RESET ROLE;");

        // Cas 7 : service_role -> accès serveur conservé (RPC directe, vue ET public.profiles)
        await db.query("SELECT set_config('request.jwt.claim.role', 'service_role', false)");
        await db.query("SELECT set_config('request.jwt.claim.sub', '', false)");
        await db.exec("SET ROLE service_role;");

        const serviceRoleRpcRows = await db.query<{ id: string }>(
          `SELECT id FROM public.list_support_accessible_profiles()`
        );
        expect(serviceRoleRpcRows.rows).toHaveLength(6);

        const serviceRoleViewRows = await db.query<{ id: string }>(
          `SELECT id FROM public.support_profiles_view`
        );
        expect(serviceRoleViewRows.rows).toHaveLength(6);

        const serviceRoleDirectRows = await db.query<{ id: string }>(
          `SELECT id FROM public.profiles`
        );
        expect(serviceRoleDirectRows.rows).toHaveLength(6);
        await db.exec("RESET ROLE;");

        // Cas 8 : anon -> permission denied sur l'appel RPC direct ET sur la vue
        await db.query("SELECT set_config('request.jwt.claim.role', 'anon', false)");
        await db.query("SELECT set_config('request.jwt.claim.sub', '', false)");
        await db.exec("SET ROLE anon;");

        await expect(
          db.query(`SELECT * FROM public.list_support_accessible_profiles()`)
        ).rejects.toThrow(/permission denied/i);
        await expect(db.query(`SELECT * FROM public.support_profiles_view`)).rejects.toThrow(
          /permission denied/i
        );
        await db.exec("RESET ROLE;");

        // =====================================================================
        // 5. VÉRIFICATIONS DE NON-RÉGRESSION (Section 5)
        // =====================================================================
        // - Les 4 politiques RLS de public.profiles sont strictement inchangées
        const profilesPoliciesRes = await db.query<{ polname: string }>(`
          SELECT pol.polname::text AS polname
          FROM pg_catalog.pg_policy pol
          WHERE pol.polrelid = 'public.profiles'::regclass
          ORDER BY pol.polname ASC
        `);
        expect(profilesPoliciesRes.rows.map((r) => r.polname)).toEqual([
          "profiles_insert_self_client_only",
          "profiles_select_self_or_super_admin",
          "profiles_service_role_all",
          "profiles_update_self_presentation_only",
        ]);

        // - Droits de la vue en lecture seule pour authenticated
        const viewPrivRes = await db.query<{
          auth_select: boolean;
          auth_insert: boolean;
          auth_update: boolean;
          auth_delete: boolean;
          anon_select: boolean;
        }>(`
          SELECT
            has_table_privilege('authenticated', 'public.support_profiles_view', 'SELECT') AS auth_select,
            has_table_privilege('authenticated', 'public.support_profiles_view', 'INSERT') AS auth_insert,
            has_table_privilege('authenticated', 'public.support_profiles_view', 'UPDATE') AS auth_update,
            has_table_privilege('authenticated', 'public.support_profiles_view', 'DELETE') AS auth_delete,
            has_table_privilege('anon', 'public.support_profiles_view', 'SELECT') AS anon_select
        `);
        expect(viewPrivRes.rows[0]).toEqual({
          auth_select: true,
          auth_insert: false,
          auth_update: false,
          auth_delete: false,
          anon_select: false,
        });

        // - fetchAccessibleProfilesFromSupabase() reste fonctionnel
        await db.query("SELECT set_config('request.jwt.claim.role', 'authenticated', false)");
        await db.query("SELECT set_config('request.jwt.claim.sub', $1, false)", [USER_ADMIN_UUID]);
        await db.exec("SET ROLE authenticated;");
        const viewRowsForClient = await db.query<Record<string, unknown>>(
          `SELECT * FROM public.support_profiles_view ORDER BY created_at DESC`
        );
        await db.exec("RESET ROLE;");

        const mockClient = {
          from: () => ({
            select: () => ({
              order: () => ({
                limit: async () => ({ data: viewRowsForClient.rows, error: null }),
              }),
            }),
          }),
        } as unknown as NonNullable<Parameters<typeof fetchAccessibleProfilesFromSupabase>[1]>;

        const profilesList = await fetchAccessibleProfilesFromSupabase(100, mockClient);
        expect(profilesList).toHaveLength(6);
      } finally {
        await db.close();
      }
    });
  });
});






