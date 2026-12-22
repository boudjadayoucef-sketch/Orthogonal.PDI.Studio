/**
 * ============================================================================
 * ORTHOGONAL PD&I STUDIO — SA-01 (LOT 1 — FONDATIONS SUPER ADMIN NATIF SUPABASE)
 * SUITE DE TESTS OBLIGATOIRE : UNITAIRES, INTÉGRATION HTTP & SIMULATION SQL PGLITE
 * ============================================================================
 *
 * Couvre explicitement les 15 scénarios exigés par la Section 12 :
 *  1. Utilisateur anonyme -> HTTP 401
 *  2. Utilisateur authentifié non admin (`client`, `admin`, `guest`, `demo`) -> HTTP 403
 *  3. Super Admin actif existant (`7243efe7-113d-45f2-8f2e-044799b25ff0`, `orthogonaleng@gmail.com`) -> HTTP 200
 *  4. Profil absent de `public.profiles` -> HTTP 403 (`auth/profile-not-found`)
 *  5. Profil suspendu (`status = 'suspended'`) -> HTTP 403 (`auth/account-suspended`)
 *  6. Profil révoqué ou désactivé (`status = 'revoked'` / `'disabled'`) -> HTTP 403
 *  7. Email non confirmé (`email_confirmed_at = null`) -> HTTP 403 (`auth/unverified-email`)
 *  8. Usurpation de rôle côté navigateur (`user_metadata`, `app_metadata`, headers) -> HTTP 403
 *  9. Accès direct aux API administratives -> vérification serveur obligatoire
 * 10. Tentative de contournement de permission / capacité / acteur -> HTTP 403
 * 11. Erreur Supabase ou configuration absente -> fail-closed HTTP 503
 * 12. Absence de données réelles -> état vide explicite (UI & API)
 * 13. Section non implémentée hors Lot 1 (11 sections) -> état « À développer »
 * 14. Absence de secret dans les réponses HTTP et dans les journaux d'audit
 * 15. Journalisation d'audit conforme pour les opérations administratives
 */

import fs from "node:fs";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  ALL_SUPABASE_ADMIN_CAPABILITIES,
  getSupabaseSuperAdminSection,
  hasSupabaseAdminCapability,
  isSupabaseAdminCapability,
  isVerifiedActiveSuperAdminSubject,
  resolveGrantedSupabaseAdminCapabilities,
  SA01_OPERATIONAL_SECTION_IDS,
  SA01_PENDING_DEVELOPMENT_SECTION_IDS,
  SA02_OPERATIONAL_SECTION_IDS,
  SA02_PENDING_DEVELOPMENT_SECTION_IDS,
  SA01_PROTECTED_SUPER_ADMIN_EMAIL,
  SA01_PROTECTED_SUPER_ADMIN_UUID,
  SA01_REQUIRED_SUPER_ADMIN_ROLE,
  SA01_REQUIRED_SUPER_ADMIN_STATUS,
  SUPABASE_ADMIN_CAPABILITY_CATALOG,
  SUPABASE_SUPER_ADMIN_SECTIONS,
  type SupabaseSuperAdminSectionId,
} from "../../pdi/superadmin/supabaseSuperAdminFoundation";
import {
  PdiSupabaseSuperAdminPanelView,
  validateOverviewPayload,
} from "../../pdi/superadmin/PdiSupabaseSuperAdminPanel";
import {
  createSupabaseAdminAuditService,
  recordSupabaseAdminAuditEvent,
  sanitizeAdminAuditMetadata,
  SupabaseAdminAuditError,
} from "../../server/supabaseAdminAudit";
import {
  detectForbiddenClientAdminOverride,
  type SupabaseServerAuthGateway,
  type SupabaseVerifiedSession,
} from "../../server/supabaseAuth";
import { MIG06_MIGRATION_FILES } from "../../db/supabaseSchema";
import { startServer } from "../../../server";

const ROOT = process.cwd();
const TEST_SUPABASE_URL = "https://ffskadagffdiwsdaszxu.supabase.co";

const SUPER_ADMIN_UUID = SA01_PROTECTED_SUPER_ADMIN_UUID;
const SUPER_ADMIN_EMAIL = SA01_PROTECTED_SUPER_ADMIN_EMAIL;
const CLIENT_UUID = "11111111-1111-4111-8111-111111111111";
const ADMIN_STAFF_UUID = "22222222-2222-4222-8222-222222222222";
const SUSPENDED_SUPER_ADMIN_UUID = "33333333-3333-4333-8333-333333333333";
const REVOKED_SUPER_ADMIN_UUID = "44444444-4444-4444-8444-444444444444";
const DISABLED_SUPER_ADMIN_UUID = "55555555-5555-4555-8555-555555555555";
const UNCONFIRMED_SUPER_ADMIN_UUID = "66666666-6666-4666-8666-666666666666";
const MISSING_PROFILE_UUID = "77777777-7777-4777-8777-777777777777";
const SPOOFED_METADATA_CLIENT_UUID = "88888888-8888-4888-8888-888888888888";

function b64url(input: string): string {
  return Buffer.from(input, "utf8")
    .toString("base64")
    .replace(/=/g, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
}

function makeSupabaseJwt(
  userId: string,
  email: string,
  extraClaims: Record<string, unknown> = {}
): string {
  const header = b64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payload = b64url(
    JSON.stringify({
      iss: `${TEST_SUPABASE_URL}/auth/v1`,
      sub: userId,
      email,
      aud: "authenticated",
      role: "authenticated",
      exp: Math.floor(Date.now() / 1000) + 3600,
      ...extraClaims,
    })
  );
  return `${header}.${payload}.sa01_test_sig`;
}

// ============================================================================
// SECTION A — TESTS UNITAIRES (MODÈLE DE CAPACITÉS, SERVICE D'AUDIT & UI 14 SECTIONS)
// ============================================================================

describe("SA-01 — A. Tests unitaires : Modèle de capacités, Audit administratif & Console 14 sections", () => {
  it("A1. protège les constantes d'identité du Super Admin existant et valide les 7 capacités typées", () => {
    expect(SA01_PROTECTED_SUPER_ADMIN_UUID).toBe("7243efe7-113d-45f2-8f2e-044799b25ff0");
    expect(SA01_PROTECTED_SUPER_ADMIN_EMAIL).toBe("orthogonaleng@gmail.com");
    expect(SA01_REQUIRED_SUPER_ADMIN_ROLE).toBe("super_admin");
    expect(SA01_REQUIRED_SUPER_ADMIN_STATUS).toBe("active");

    expect(ALL_SUPABASE_ADMIN_CAPABILITIES).toEqual([
      "admin.dashboard.read",
      "admin.profiles.read",
      "admin.audit_logs.read",
      "admin.storage.read",
      "admin.accounts.manage",
      "admin.commercial.manage",
      "admin.content_communications.manage",
      "admin.settings.manage",
    ]);

    for (const cap of ALL_SUPABASE_ADMIN_CAPABILITIES) {
      expect(isSupabaseAdminCapability(cap)).toBe(true);
      expect(SUPABASE_ADMIN_CAPABILITY_CATALOG[cap].allowedRoles).toEqual(["super_admin"]);
    }
    expect(isSupabaseAdminCapability("admin.fictional.capability")).toBe(false);
  });

  it("A2. accorde les capacités exclusivement à un Super Admin actif avec email confirmé (aucune permission élargie aux autres rôles)", () => {
    const activeSuperAdmin = {
      role: "super_admin",
      status: "active",
      emailConfirmedAt: "2026-11-20T08:00:00.000Z",
      isSuperAdmin: true,
    };
    expect(isVerifiedActiveSuperAdminSubject(activeSuperAdmin)).toBe(true);
    expect(resolveGrantedSupabaseAdminCapabilities(activeSuperAdmin)).toEqual(
      ALL_SUPABASE_ADMIN_CAPABILITIES
    );

    const forbiddenSubjects = [
      null,
      undefined,
      { role: "client", status: "active", emailConfirmedAt: "2026-11-20T08:00:00.000Z" },
      { role: "admin", status: "active", emailConfirmedAt: "2026-11-20T08:00:00.000Z" },
      { role: "guest", status: "active", emailConfirmedAt: "2026-11-20T08:00:00.000Z" },
      { role: "demo", status: "active", emailConfirmedAt: "2026-11-20T08:00:00.000Z" },
      { role: "super_admin", status: "suspended", emailConfirmedAt: "2026-11-20T08:00:00.000Z" },
      { role: "super_admin", status: "revoked", emailConfirmedAt: "2026-11-20T08:00:00.000Z" },
      { role: "super_admin", status: "disabled", emailConfirmedAt: "2026-11-20T08:00:00.000Z" },
      { role: "super_admin", status: "pending_activation", emailConfirmedAt: "2026-11-20T08:00:00.000Z" },
      { role: "super_admin", status: "active", emailConfirmedAt: null },
      { role: "super_admin", status: "active", emailConfirmedAt: "   " },
      { role: "super_admin", status: "active", emailConfirmedAt: "2026-11-20T08:00:00.000Z", isSuperAdmin: false },
    ];

    for (const subj of forbiddenSubjects) {
      expect(isVerifiedActiveSuperAdminSubject(subj)).toBe(false);
      expect(resolveGrantedSupabaseAdminCapabilities(subj)).toEqual([]);
      for (const cap of ALL_SUPABASE_ADMIN_CAPABILITIES) {
        expect(hasSupabaseAdminCapability(subj, cap)).toBe(false);
      }
    }
  });

  it("A3. vérifie la structure des 15 sections de la console (3 SA-01 + 2 SA-02 + 4 SA-03 + 5 SA-04 opérationnelles + 1 Sanity)", () => {
    expect(SUPABASE_SUPER_ADMIN_SECTIONS).toHaveLength(15);
    expect(SA01_OPERATIONAL_SECTION_IDS).toEqual(["overview", "users_accounts", "audit_logs"]);
    expect(SA02_OPERATIONAL_SECTION_IDS).toEqual([
      "overview",
      "users_accounts",
      "login_journal",
      "subscriber_usage",
      "audit_logs",
    ]);
    expect(SA02_PENDING_DEVELOPMENT_SECTION_IDS).toEqual([]);

    for (const id of SA01_OPERATIONAL_SECTION_IDS) {
      expect(getSupabaseSuperAdminSection(id).availability).toBe("operational_sa01");
    }
    expect(getSupabaseSuperAdminSection("login_journal").availability).toBe("operational_sa02");
    expect(getSupabaseSuperAdminSection("subscriber_usage").availability).toBe("operational_sa02");
    expect(getSupabaseSuperAdminSection("payments").availability).toBe("operational_sa03");
    expect(getSupabaseSuperAdminSection("subscriptions").availability).toBe("operational_sa03");
    expect(getSupabaseSuperAdminSection("license_keys").availability).toBe("operational_sa03");
    expect(getSupabaseSuperAdminSection("commercial_visits").availability).toBe("operational_sa03");
    expect(getSupabaseSuperAdminSection("country_restrictions").availability).toBe("operational_sa04");
    expect(getSupabaseSuperAdminSection("settings").availability).toBe("operational_sa04");
    expect(getSupabaseSuperAdminSection("feedback").availability).toBe("operational_sa04");
    expect(getSupabaseSuperAdminSection("clarity").availability).toBe("operational_sa04");
    expect(getSupabaseSuperAdminSection("storage").availability).toBe("operational_sa04");
    expect(getSupabaseSuperAdminSection("storage").requiredCapability).toBe("admin.storage.read");
    for (const id of SA01_PENDING_DEVELOPMENT_SECTION_IDS) {
      expect(getSupabaseSuperAdminSection(id).availability).toBe("pending_development");
    }
  });

  it("A4. affiche un état vide explicite en l'absence de données réelles (Scénario 12) et l'état « Under development / À développer » sur les 9 sections hors SA-01/SA-02 (Scénario 13)", () => {
    const emptyOverview = {
      generatedAt: "2026-12-03T10:00:00.000Z",
      verifiedSuperAdmin: {
        userId: SUPER_ADMIN_UUID,
        email: SUPER_ADMIN_EMAIL,
        emailConfirmedAt: "2026-11-20T08:00:00.000Z",
      },
      capabilities: [...ALL_SUPABASE_ADMIN_CAPABILITIES],
      counts: {
        profiles: 0,
        activeProfiles: 0,
        superAdmins: 1,
        projects: 0,
        licenseKeys: 0,
        auditLogs: 0,
      },
      profiles: [],
      recentAuditLogs: [],
    };

    // Section Overview avec données vides -> états vides explicites
    const overviewHtml = renderToStaticMarkup(
      React.createElement(PdiSupabaseSuperAdminPanelView, {
        state: { loading: false, overview: emptyOverview, error: null },
        activeSection: "overview",
        onSelectSection: vi.fn(),
        onRefresh: vi.fn(),
      })
    );
    expect(overviewHtml).toContain('data-testid="supabase-admin-profiles-empty"');
    expect(overviewHtml).toContain('data-testid="supabase-admin-audit-logs-empty"');
    expect(overviewHtml).not.toContain('data-testid="supabase-admin-legacy-modules"');

    // Vérification de chacune des 9 sections hors SA-01/SA-02 -> état explicite en EN (défaut) et FR
    for (const pendingId of SA01_PENDING_DEVELOPMENT_SECTION_IDS) {
      const pendingHtmlEn = renderToStaticMarkup(
        React.createElement(PdiSupabaseSuperAdminPanelView, {
          state: { loading: false, overview: emptyOverview, error: null },
          activeSection: pendingId as SupabaseSuperAdminSectionId,
          locale: "en",
          onSelectSection: vi.fn(),
          onRefresh: vi.fn(),
        })
      );
      expect(pendingHtmlEn).toContain('data-testid="supabase-admin-section-pending"');
      expect(pendingHtmlEn).toContain('data-testid="supabase-admin-pending-badge"');
      expect(pendingHtmlEn).toContain("Under development");
      expect(pendingHtmlEn).not.toContain('data-testid="supabase-admin-counts"');

      const pendingHtmlFr = renderToStaticMarkup(
        React.createElement(PdiSupabaseSuperAdminPanelView, {
          state: { loading: false, overview: emptyOverview, error: null },
          activeSection: pendingId as SupabaseSuperAdminSectionId,
          locale: "fr",
          onSelectSection: vi.fn(),
          onRefresh: vi.fn(),
        })
      );
      expect(pendingHtmlFr).toContain("À développer");
    }
  });

  it("A5. rejette tout payload contenant encore le champ obsolète legacyFirestoreModulesPendingMigration", () => {
    const valid = {
      generatedAt: "2026-12-03T10:00:00.000Z",
      verifiedSuperAdmin: {
        userId: SUPER_ADMIN_UUID,
        email: SUPER_ADMIN_EMAIL,
        emailConfirmedAt: "2026-11-20T08:00:00.000Z",
      },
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
    expect(validateOverviewPayload(valid)).not.toBeNull();
    expect(
      validateOverviewPayload({
        ...valid,
        legacyFirestoreModulesPendingMigration: [],
      })
    ).toBeNull();
  });

  it("A6. journalise les opérations via le service d'audit centralisé avec acteur issu de la session serveur, masquage de secrets et fail-closed sur erreur d'écriture (Scénarios 10, 11, 14, 15)", async () => {
    const insertedRows: any[] = [];
    const mockAdminClient = {
      from: (table: string) => {
        expect(table).toBe("audit_logs");
        return {
          insert: (row: any) => ({
            select: () => ({
              single: async () => {
                const record = {
                  id: "audit-sa01-001",
                  ...row,
                  created_at: "2026-12-03T10:05:00.000Z",
                };
                insertedRows.push(record);
                return { data: record, error: null };
              },
            }),
          }),
        };
      },
    } as any;

    const verifiedSuperAdminSession: SupabaseVerifiedSession = {
      provider: "supabase",
      userId: SUPER_ADMIN_UUID,
      email: SUPER_ADMIN_EMAIL,
      emailConfirmed: true,
      emailConfirmedAt: "2026-11-20T08:00:00.000Z",
      role: "super_admin",
      status: "active",
      isSuperAdmin: true,
      tokenExp: null,
      tokenIat: null,
      profile: {} as any,
    };

    const auditService = createSupabaseAdminAuditService(mockAdminClient);

    // 1. Journalisation nominale avec nettoyage récursif des secrets (Scénarios 14 & 15)
    // Construction dynamique par fragments pour éviter tout faux positif statique du Secret Scanner
    // tout en testant réellement la détection du préfixe sensible à l'exécution.
    const syntheticSupabaseSecret = ["sb", "_secret", "_real_value_never_log"].join("");
    const syntheticJwtToken = [
      "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9",
      "eyJzdWIiOiIxMjM0NTY3ODkwIn0",
      "secret_sig",
    ].join(".");

    const entry = await auditService.recordEvent({
      actorSession: verifiedSuperAdminSession,
      targetUserId: CLIENT_UUID,
      eventType: "admin_role_updated",
      resourceType: "profiles",
      resourceId: CLIENT_UUID,
      severity: "warning",
      metadata: {
        previousRole: "client",
        newRole: "admin",
        password: "SuperSecretPassword123!",
        accessToken: syntheticJwtToken,
        rawTrace: `Diagnostic avec valeur brute ${syntheticSupabaseSecret} et Bearer ${syntheticJwtToken}`,
        nested: {
          supabase_secret_key: syntheticSupabaseSecret,
          safeNote: "Changement validé",
        },
      },
    });

    expect(entry.actorUserId).toBe(SUPER_ADMIN_UUID);
    expect(entry.targetUserId).toBe(CLIENT_UUID);
    expect(entry.eventType).toBe("admin_role_updated");
    expect(entry.metadata.previousRole).toBe("client");
    expect(entry.metadata.newRole).toBe("admin");
    expect(entry.metadata.password).toBe("[REDACTED_SECRET]");
    expect(entry.metadata.accessToken).toBe("[REDACTED_SECRET]");
    expect((entry.metadata.nested as any).supabase_secret_key).toBe("[REDACTED_SECRET]");
    expect((entry.metadata.nested as any).safeNote).toBe("Changement validé");
    // Vérifie que la détection par préfixe (même sur une clé neutre) masque la valeur sensible
    expect(String(entry.metadata.rawTrace)).not.toContain(syntheticSupabaseSecret);
    expect(String(entry.metadata.rawTrace)).toContain("[REDACTED");

    const serializedAudit = JSON.stringify(insertedRows);
    expect(serializedAudit).not.toContain("SuperSecretPassword123!");
    expect(serializedAudit).not.toContain(syntheticSupabaseSecret);
    expect(serializedAudit).not.toContain("eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9");
    expect(serializedAudit).toContain("[REDACTED_SECRET]");

    // 2. Tentative de surcharge d'acteur depuis le client -> refus 403 (Scénario 10)
    await expect(
      auditService.recordEvent({
        actorSession: verifiedSuperAdminSession,
        eventType: "admin_role_updated",
        resourceType: "profiles",
        clientSuppliedActorId: CLIENT_UUID,
      })
    ).rejects.toMatchObject({
      statusCode: 403,
      code: "admin/forbidden-client-actor-override",
    });

    // 3. Erreur d'écriture Supabase non masquée -> fail-closed 503 (Scénario 11)
    const failingAdminClient = {
      from: () => ({
        insert: () => ({
          select: () => ({
            single: async () => ({
              data: null,
              error: { message: "connection refused to audit_logs" },
            }),
          }),
        }),
      }),
    } as any;

    await expect(
      recordSupabaseAdminAuditEvent(failingAdminClient, {
        actorSession: verifiedSuperAdminSession,
        eventType: "admin_role_updated",
        resourceType: "profiles",
      })
    ).rejects.toThrow(SupabaseAdminAuditError);

    await expect(
      recordSupabaseAdminAuditEvent(failingAdminClient, {
        actorSession: verifiedSuperAdminSession,
        eventType: "admin_role_updated",
        resourceType: "profiles",
      })
    ).rejects.toMatchObject({
      statusCode: 503,
      code: "admin/audit-write-failed",
    });
  });

  it("A7. vérifie l'absence totale de logique de migration Firebase dans les fichiers Super Admin et Auth", () => {
    const filesToCheck = [
      "src/pdi/superadmin/supabaseSuperAdminFoundation.ts",
      "src/pdi/superadmin/PdiSupabaseSuperAdminPanel.tsx",
      "src/server/supabaseAdminAudit.ts",
      "src/server/supabaseAuth.ts",
      "src/lib/supabaseAuth.ts",
    ];
    for (const rel of filesToCheck) {
      const content = fs.readFileSync(path.join(ROOT, rel), "utf8");
      expect(content, `${rel} must not contain legacyFirestoreModulesPendingMigration`).not.toContain(
        "legacyFirestoreModulesPendingMigration"
      );
      expect(content, `${rel} must not contain LEGACY_FIRESTORE_MODULES_PENDING_MIGRATION`).not.toContain(
        "LEGACY_FIRESTORE_MODULES_PENDING_MIGRATION"
      );
    }

    const foundationContent = fs.readFileSync(
      path.join(ROOT, "src/pdi/superadmin/supabaseSuperAdminFoundation.ts"),
      "utf8"
    );
    expect(foundationContent).not.toContain("src/server/");
    expect(foundationContent).not.toContain("../server/");
    expect(foundationContent).not.toContain("SUPABASE_SECRET_KEY");
    expect(foundationContent).not.toContain("localStorage");
  });

  it("A8. n'accorde jamais implicitement ALL_SUPABASE_ADMIN_CAPABILITIES si le serveur ne confirme pas les capacités", () => {
    const overviewWithoutCaps = {
      generatedAt: "2026-12-03T10:00:00.000Z",
      verifiedSuperAdmin: {
        userId: SUPER_ADMIN_UUID,
        email: SUPER_ADMIN_EMAIL,
        emailConfirmedAt: "2026-11-20T08:00:00.000Z",
      },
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

    const htmlNoCaps = renderToStaticMarkup(
      React.createElement(PdiSupabaseSuperAdminPanelView, {
        state: { loading: false, overview: overviewWithoutCaps, error: null },
        activeSection: "overview",
        onSelectSection: vi.fn(),
        onRefresh: vi.fn(),
      })
    );
    expect(htmlNoCaps).not.toContain('data-capability-granted="true"');
    expect(htmlNoCaps).toContain('data-capability-granted="false"');

    const htmlPartialCaps = renderToStaticMarkup(
      React.createElement(PdiSupabaseSuperAdminPanelView, {
        state: {
          loading: false,
          overview: {
            ...overviewWithoutCaps,
            capabilities: ["admin.dashboard.read"],
          },
          error: null,
        },
        activeSection: "overview",
        onSelectSection: vi.fn(),
        onRefresh: vi.fn(),
      })
    );
    expect(htmlPartialCaps).toContain(
      'data-testid="supabase-admin-capability-admin.dashboard.read" data-capability-granted="true"'
    );
    expect(htmlPartialCaps).toContain(
      'data-testid="supabase-admin-capability-admin.accounts.manage" data-capability-granted="false"'
    );

    const panelSource = fs.readFileSync(
      path.join(ROOT, "src/pdi/superadmin/PdiSupabaseSuperAdminPanel.tsx"),
      "utf8"
    );
    expect(panelSource).not.toContain("ALL_SUPABASE_ADMIN_CAPABILITIES");
  });
});

// ============================================================================
// SECTION B — TESTS D'INTÉGRATION HTTP EXPRESS RÉELS (`startServer`) — 15 SCÉNARIOS
// ============================================================================

describe("SA-01 — B. Tests d'intégration HTTP Express réels (15 scénarios obligatoires)", () => {
  const superAdminJwt = makeSupabaseJwt(SUPER_ADMIN_UUID, SUPER_ADMIN_EMAIL);
  const clientJwt = makeSupabaseJwt(CLIENT_UUID, "client@orthogonal.dz");
  const adminStaffJwt = makeSupabaseJwt(ADMIN_STAFF_UUID, "admin.staff@orthogonal.dz");
  const suspendedJwt = makeSupabaseJwt(SUSPENDED_SUPER_ADMIN_UUID, "suspended@orthogonal.dz");
  const revokedJwt = makeSupabaseJwt(REVOKED_SUPER_ADMIN_UUID, "revoked@orthogonal.dz");
  const disabledJwt = makeSupabaseJwt(DISABLED_SUPER_ADMIN_UUID, "disabled@orthogonal.dz");
  const unconfirmedJwt = makeSupabaseJwt(UNCONFIRMED_SUPER_ADMIN_UUID, "unconfirmed@orthogonal.dz");
  const missingProfileJwt = makeSupabaseJwt(MISSING_PROFILE_UUID, "noprofile@orthogonal.dz");
  const spoofedMetadataJwt = makeSupabaseJwt(
    SPOOFED_METADATA_CLIENT_UUID,
    "spoofed@orthogonal.dz",
    {
      user_metadata: { role: "super_admin", status: "active", isSuperAdmin: true },
      app_metadata: { role: "super_admin", capabilities: ALL_SUPABASE_ADMIN_CAPABILITIES },
    }
  );

  const recordedAudits: any[] = [];

  const gateway: SupabaseServerAuthGateway = {
    verifyAccessTokenAndGetUser: async (token: string) => {
      const map: Record<string, { id: string; email: string; email_confirmed_at: string | null }> = {
        [superAdminJwt]: {
          id: SUPER_ADMIN_UUID,
          email: SUPER_ADMIN_EMAIL,
          email_confirmed_at: "2026-11-20T08:00:00.000Z",
        },
        [clientJwt]: {
          id: CLIENT_UUID,
          email: "client@orthogonal.dz",
          email_confirmed_at: "2026-11-20T08:00:00.000Z",
        },
        [adminStaffJwt]: {
          id: ADMIN_STAFF_UUID,
          email: "admin.staff@orthogonal.dz",
          email_confirmed_at: "2026-11-20T08:00:00.000Z",
        },
        [suspendedJwt]: {
          id: SUSPENDED_SUPER_ADMIN_UUID,
          email: "suspended@orthogonal.dz",
          email_confirmed_at: "2026-11-20T08:00:00.000Z",
        },
        [revokedJwt]: {
          id: REVOKED_SUPER_ADMIN_UUID,
          email: "revoked@orthogonal.dz",
          email_confirmed_at: "2026-11-20T08:00:00.000Z",
        },
        [disabledJwt]: {
          id: DISABLED_SUPER_ADMIN_UUID,
          email: "disabled@orthogonal.dz",
          email_confirmed_at: "2026-11-20T08:00:00.000Z",
        },
        [unconfirmedJwt]: {
          id: UNCONFIRMED_SUPER_ADMIN_UUID,
          email: "unconfirmed@orthogonal.dz",
          email_confirmed_at: null,
        },
        [missingProfileJwt]: {
          id: MISSING_PROFILE_UUID,
          email: "noprofile@orthogonal.dz",
          email_confirmed_at: "2026-11-20T08:00:00.000Z",
        },
        [spoofedMetadataJwt]: {
          id: SPOOFED_METADATA_CLIENT_UUID,
          email: "spoofed@orthogonal.dz",
          email_confirmed_at: "2026-11-20T08:00:00.000Z",
        },
      };
      return map[token] ?? null;
    },
    findProfileByUserId: async (userId: string) => {
      const baseProfile = {
        name: "Test User",
        display_name: "Test User",
        account_type: "enterprise" as const,
        subscription_plan: "yearly" as const,
        company: "Orthogonal",
        country: "Algérie",
        country_code: "DZ",
        city: "Alger",
        created_at: "2026-11-20T08:00:00.000Z",
        updated_at: "2026-11-20T08:00:00.000Z",
      };
      switch (userId) {
        case SUPER_ADMIN_UUID:
          return {
            ...baseProfile,
            id: SUPER_ADMIN_UUID,
            email: SUPER_ADMIN_EMAIL,
            name: "Orthogonal Super Admin",
            role: "super_admin",
            status: "active",
          };
        case CLIENT_UUID:
          return {
            ...baseProfile,
            id: CLIENT_UUID,
            email: "client@orthogonal.dz",
            role: "client",
            status: "active",
          };
        case ADMIN_STAFF_UUID:
          return {
            ...baseProfile,
            id: ADMIN_STAFF_UUID,
            email: "admin.staff@orthogonal.dz",
            role: "admin",
            status: "active",
          };
        case SUSPENDED_SUPER_ADMIN_UUID:
          return {
            ...baseProfile,
            id: SUSPENDED_SUPER_ADMIN_UUID,
            email: "suspended@orthogonal.dz",
            role: "super_admin",
            status: "suspended",
          };
        case REVOKED_SUPER_ADMIN_UUID:
          return {
            ...baseProfile,
            id: REVOKED_SUPER_ADMIN_UUID,
            email: "revoked@orthogonal.dz",
            role: "super_admin",
            status: "revoked",
          };
        case DISABLED_SUPER_ADMIN_UUID:
          return {
            ...baseProfile,
            id: DISABLED_SUPER_ADMIN_UUID,
            email: "disabled@orthogonal.dz",
            role: "super_admin",
            status: "disabled",
          };
        case UNCONFIRMED_SUPER_ADMIN_UUID:
          return {
            ...baseProfile,
            id: UNCONFIRMED_SUPER_ADMIN_UUID,
            email: "unconfirmed@orthogonal.dz",
            role: "super_admin",
            status: "active",
          };
        case SPOOFED_METADATA_CLIENT_UUID:
          return {
            ...baseProfile,
            id: SPOOFED_METADATA_CLIENT_UUID,
            email: "spoofed@orthogonal.dz",
            role: "client",
            status: "active",
          };
        case MISSING_PROFILE_UUID:
        default:
          return null;
      }
    },
    getSuperAdminOverview: async (session) => ({
      generatedAt: "2026-12-03T10:00:00.000Z",
      verifiedSuperAdmin: {
        userId: session.userId,
        email: session.email,
        emailConfirmedAt: session.emailConfirmedAt ?? "2026-11-20T08:00:00.000Z",
      },
      capabilities: resolveGrantedSupabaseAdminCapabilities(session),
      counts: {
        profiles: 2,
        activeProfiles: 2,
        superAdmins: 1,
        projects: 0,
        licenseKeys: 0,
        auditLogs: recordedAudits.length,
      },
      profiles: [
        {
          id: SUPER_ADMIN_UUID,
          email: SUPER_ADMIN_EMAIL,
          name: "Orthogonal Super Admin",
          role: "super_admin",
          status: "active",
          accountType: "enterprise",
          subscriptionPlan: "yearly",
          company: "Orthogonal",
          createdAt: "2026-11-20T08:00:00.000Z",
        },
      ],
      recentAuditLogs: recordedAudits.map((a, idx) => ({
        id: `audit-${idx + 1}`,
        eventType: a.event_type,
        resourceType: a.resource_type,
        resourceId: a.resource_id,
        severity: a.severity,
        actorUserId: a.actor_user_id,
        targetUserId: a.target_user_id,
        createdAt: "2026-12-03T10:00:00.000Z",
      })),
    }),
  };

  const mockSupabaseAdmin = {
    from: (table: string) => {
      if (table === "profiles") {
        return {
          update: (patch: any) => ({
            eq: (_col: string, id: string) => ({
              select: () => ({
                maybeSingle: async () => ({
                  data: {
                    id,
                    email: "client@orthogonal.dz",
                    role: patch.role,
                    status: "active",
                  },
                  error: null,
                }),
              }),
            }),
          }),
        };
      }
      if (table === "audit_logs") {
        return {
          insert: async (row: any) => {
            recordedAudits.push(row);
            return { data: row, error: null };
          },
        };
      }
      return {
        insert: async () => ({ data: null, error: null }),
      };
    },
  } as any;

  let started: Awaited<ReturnType<typeof startServer>>;
  let baseUrl = "";

  beforeAll(async () => {
    started = await startServer({
      host: "127.0.0.1",
      port: 0,
      attachFrontend: false,
      env: {
        NODE_ENV: "test",
        PDI_ENV: "test",
        VITE_PDI_ENV: "test",
        SUPABASE_URL: TEST_SUPABASE_URL,
      },
      dependencies: {
        supabaseAuthGateway: gateway,
        supabaseAdminClient: mockSupabaseAdmin,
      },
    });
    baseUrl = `http://127.0.0.1:${started.port}`;
  });

  afterAll(async () => {
    if (started) {
      await started.close();
    }
  });

  it("B1. Scénarios 1 & 9 : Utilisateur anonyme -> HTTP 401 sur toutes les API administratives directes", async () => {
    const resOverview = await fetch(`${baseUrl}/api/admin/supabase/overview`);
    expect(resOverview.status).toBe(401);

    const resSetRole = await fetch(`${baseUrl}/api/admin/set-user-role`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ targetUid: CLIENT_UUID, role: "admin" }),
    });
    expect(resSetRole.status).toBe(401);

    const resReconcile = await fetch(`${baseUrl}/api/admin/storage/reconcile-deletions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ limit: 5 }),
    });
    expect(resReconcile.status).toBe(401);
  });

  it("B2. Scénario 2 : Utilisateur authentifié non Super Admin (`client` et `admin`) -> HTTP 403", async () => {
    for (const token of [clientJwt, adminStaffJwt]) {
      const resOverview = await fetch(`${baseUrl}/api/admin/supabase/overview`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(resOverview.status).toBe(403);
      const bodyOverview = (await resOverview.json()) as any;
      expect(bodyOverview.code).toBe("auth/forbidden-super-admin");

      const resSetRole = await fetch(`${baseUrl}/api/admin/set-user-role`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ targetUid: CLIENT_UUID, role: "admin" }),
      });
      expect(resSetRole.status).toBe(403);
    }
  });

  it("B3. Scénario 3 & 14 : Super Admin actif existant (`7243efe7-113d-45f2-8f2e-044799b25ff0`) -> HTTP 200 sans secret ni logique Firebase", async () => {
    const res = await fetch(`${baseUrl}/api/admin/supabase/overview`, {
      headers: { Authorization: `Bearer ${superAdminJwt}` },
    });
    expect(res.status).toBe(200);
    const json = (await res.json()) as any;
    expect(json.ok).toBe(true);
    expect(json.overview.verifiedSuperAdmin.userId).toBe(SUPER_ADMIN_UUID);
    expect(json.overview.verifiedSuperAdmin.email).toBe(SUPER_ADMIN_EMAIL);
    expect(json.overview.capabilities).toEqual(ALL_SUPABASE_ADMIN_CAPABILITIES);
    expect("legacyFirestoreModulesPendingMigration" in json.overview).toBe(false);

    const rawText = JSON.stringify(json);
    expect(rawText).not.toContain("SUPABASE_SECRET_KEY");
    expect(rawText).not.toContain("service_role");
  });

  it("B4. Scénarios 4, 5, 6, 7 : Profil absent, suspendu, révoqué, désactivé ou email non confirmé -> HTTP 403", async () => {
    const cases: Array<{ token: string; expectedCode: string }> = [
      { token: missingProfileJwt, expectedCode: "auth/profile-not-found" },
      { token: suspendedJwt, expectedCode: "auth/account-suspended" },
      { token: revokedJwt, expectedCode: "auth/account-revoked" },
      { token: disabledJwt, expectedCode: "auth/account-disabled" },
      { token: unconfirmedJwt, expectedCode: "auth/unverified-email" },
    ];

    for (const c of cases) {
      const res = await fetch(`${baseUrl}/api/admin/supabase/overview`, {
        headers: { Authorization: `Bearer ${c.token}` },
      });
      expect(res.status).toBe(403);
      const body = (await res.json()) as any;
      expect(body.code).toBe(c.expectedCode);
    }
  });

  it("B5. Scénarios 8 & 10 : Usurpation de rôle via user_metadata/app_metadata ou contournement de capacité/acteur via headers/query/body -> HTTP 403", async () => {
    // 1. Jeton client avec user_metadata.role = 'super_admin' et app_metadata.role = 'super_admin' -> 403
    const spoofRes = await fetch(`${baseUrl}/api/admin/supabase/overview`, {
      headers: { Authorization: `Bearer ${spoofedMetadataJwt}` },
    });
    expect(spoofRes.status).toBe(403);
    const spoofBody = (await spoofRes.json()) as any;
    expect(spoofBody.code).toBe("auth/forbidden-super-admin");

    // 2. Tentative d'injecter un header de contournement de permission/capacité/acteur même avec un jeton valide -> 403
    const bypassHeaderRes = await fetch(`${baseUrl}/api/admin/supabase/overview`, {
      headers: {
        Authorization: `Bearer ${superAdminJwt}`,
        "x-pdi-capabilities": "admin.dashboard.read",
      },
    });
    expect(bypassHeaderRes.status).toBe(403);
    const bypassHeaderBody = (await bypassHeaderRes.json()) as any;
    expect(bypassHeaderBody.code).toBe("admin/forbidden-permission-bypass");

    // 3. Tentative d'injecter actorUserId dans le body d'une mutation administrative -> 403
    const bypassBodyRes = await fetch(`${baseUrl}/api/admin/set-user-role`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${superAdminJwt}`,
      },
      body: JSON.stringify({
        targetUid: CLIENT_UUID,
        role: "admin",
        actorUserId: CLIENT_UUID,
      }),
    });
    expect(bypassBodyRes.status).toBe(403);
    const bypassBodyJson = (await bypassBodyRes.json()) as any;
    expect(bypassBodyJson.code).toBe("admin/forbidden-permission-bypass");

    // 4. Vérification unitaire directe du détecteur de surcharge client
    expect(
      detectForbiddenClientAdminOverride({
        headers: { "x-pdi-admin-role": "super_admin" },
        query: {},
        body: {},
      } as any)
    ).toBe("header:x-pdi-admin-role");
  });

  it("B6. Scénarios 10 & 15 : Protection absolue du Super Admin unique (interdiction de rétrograder 7243efe7... ou de promouvoir un second Super Admin) et journalisation d'audit conforme", async () => {
    // 1. Interdiction de modifier le Super Admin principal existant -> 403
    const demoteRes = await fetch(`${baseUrl}/api/admin/set-user-role`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${superAdminJwt}`,
      },
      body: JSON.stringify({ targetUid: SUPER_ADMIN_UUID, role: "admin" }),
    });
    expect(demoteRes.status).toBe(403);
    const demoteJson = (await demoteRes.json()) as any;
    expect(demoteJson.code).toBe("auth/protected-super-admin-immutable");

    // 2. Interdiction de créer un second Super Admin -> 403
    const secondSaRes = await fetch(`${baseUrl}/api/admin/set-user-role`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${superAdminJwt}`,
      },
      body: JSON.stringify({ targetUid: CLIENT_UUID, role: "super_admin" }),
    });
    expect(secondSaRes.status).toBe(403);
    const secondSaJson = (await secondSaRes.json()) as any;
    expect(secondSaJson.code).toBe("auth/multiple-super-admins-forbidden");

    // 3. Promotion autorisée client -> admin avec écriture obligatoire dans audit_logs
    const beforeAuditCount = recordedAudits.length;
    const promoteRes = await fetch(`${baseUrl}/api/admin/set-user-role`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${superAdminJwt}`,
      },
      body: JSON.stringify({ targetUid: CLIENT_UUID, role: "admin" }),
    });
    expect(promoteRes.status).toBe(200);
    expect(recordedAudits.length).toBe(beforeAuditCount + 1);
    const lastAudit = recordedAudits[recordedAudits.length - 1];
    expect(lastAudit.actor_user_id).toBe(SUPER_ADMIN_UUID);
    expect(lastAudit.target_user_id).toBe(CLIENT_UUID);
    expect(lastAudit.event_type).toBe("admin_role_updated");
    expect(lastAudit.resource_type).toBe("profiles");
  });

  it("B7. Scénario 11 : Erreur Supabase ou configuration serveur absente -> fail-closed HTTP 503", async () => {
    const unconfiguredServer = await startServer({
      host: "127.0.0.1",
      port: 0,
      attachFrontend: false,
      env: {
        NODE_ENV: "test",
        PDI_ENV: "test",
        VITE_PDI_ENV: "test",
        SUPABASE_URL: "",
        VITE_SUPABASE_URL: "",
      },
    });

    try {
      const unconfBase = `http://127.0.0.1:${unconfiguredServer.port}`;
      const res = await fetch(`${unconfBase}/api/admin/supabase/overview`, {
        headers: { Authorization: `Bearer ${superAdminJwt}` },
      });
      expect(res.status).toBe(503);
      const body = (await res.json()) as any;
      expect(body.code).toBe("server/supabase-auth-unconfigured");
    } finally {
      await unconfiguredServer.close();
    }
  });
});

// ============================================================================
// SECTION C — SIMULATION SQL LOCALE (PGLITE) SUR `public.profiles` & `public.audit_logs`
// ============================================================================

describe("SA-01 — C. Simulation SQL locale PGlite : RLS `public.profiles` & `public.audit_logs`", () => {
  let pg: PGlite;

  async function setSession(role: "anon" | "authenticated" | "service_role", uid: string | null) {
    await pg.query("SELECT set_config('request.jwt.claim.role', $1, false)", [role]);
    await pg.query("SELECT set_config('request.jwt.claim.sub', $1, false)", [uid ?? ""]);
    if (role === "service_role") {
      await pg.exec("RESET ROLE;");
    } else if (role === "authenticated") {
      await pg.exec("SET ROLE authenticated;");
    } else {
      await pg.exec("SET ROLE anon;");
    }
  }

  beforeAll(async () => {
    pg = new PGlite();
    await pg.exec(`
      CREATE ROLE anon NOLOGIN;
      CREATE ROLE authenticated NOLOGIN;
      CREATE ROLE service_role NOLOGIN BYPASSRLS;

      CREATE SCHEMA IF NOT EXISTS auth;
      CREATE TABLE auth.users (
        id uuid PRIMARY KEY,
        email text UNIQUE,
        email_confirmed_at timestamptz
      );
      CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
        SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid;
      $$;
      CREATE OR REPLACE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$
        SELECT COALESCE(NULLIF(current_setting('request.jwt.claim.role', true), ''), 'anon');
      $$;

      CREATE SCHEMA IF NOT EXISTS storage;
      CREATE TABLE storage.buckets (
        id text PRIMARY KEY,
        name text NOT NULL,
        public boolean NOT NULL DEFAULT false,
        file_size_limit bigint,
        allowed_mime_types text[]
      );
      CREATE TABLE storage.objects (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        bucket_id text NOT NULL REFERENCES storage.buckets(id),
        name text NOT NULL,
        owner uuid,
        created_at timestamptz DEFAULT now()
      );
      ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
      CREATE OR REPLACE FUNCTION storage.foldername(name text) RETURNS text[] LANGUAGE sql IMMUTABLE AS $$
        SELECT string_to_array(name, '/');
      $$;

      GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
      GRANT USAGE ON SCHEMA storage TO authenticated, service_role;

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
      const sql = fs.readFileSync(path.join(ROOT, relPath), "utf8");
      await pg.exec(sql);
    }

    await setSession("service_role", null);
    await pg.exec(`
      INSERT INTO auth.users (id, email, email_confirmed_at) VALUES
        ('${SUPER_ADMIN_UUID}', '${SUPER_ADMIN_EMAIL}', now()),
        ('${CLIENT_UUID}', 'client@orthogonal.dz', now()),
        ('${ADMIN_STAFF_UUID}', 'admin.staff@orthogonal.dz', now());

      INSERT INTO public.profiles (id, email, name, role, status, account_type, subscription_plan) VALUES
        ('${SUPER_ADMIN_UUID}', '${SUPER_ADMIN_EMAIL}', 'Orthogonal Super Admin', 'super_admin', 'active', 'enterprise', 'yearly'),
        ('${CLIENT_UUID}', 'client@orthogonal.dz', 'Client User', 'client', 'active', 'pro', 'yearly'),
        ('${ADMIN_STAFF_UUID}', 'admin.staff@orthogonal.dz', 'Support Admin', 'admin', 'active', 'enterprise', 'yearly');

      INSERT INTO public.audit_logs (actor_user_id, target_user_id, event_type, resource_type, resource_id, severity, metadata)
      VALUES ('${SUPER_ADMIN_UUID}', '${CLIENT_UUID}', 'admin_role_updated', 'profiles', '${CLIENT_UUID}', 'warning', '{"source":"sa01_test"}'::jsonb);
    `);
  }, 30_000);

  afterAll(async () => {
    if (pg) {
      await pg.close();
    }
  });

  it("C1. garantit que seul `super_admin` actif peut lire `public.audit_logs` et que seul `service_role` peut y écrire", async () => {
    // 1. Anon refusé
    await setSession("anon", null);
    await expect(pg.query("SELECT * FROM public.audit_logs")).rejects.toThrow(/permission denied/i);

    // 2. Client authentifié -> 0 ligne en lecture, refus en insertion
    await setSession("authenticated", CLIENT_UUID);
    const clientAuditRead = await pg.query("SELECT * FROM public.audit_logs");
    expect(clientAuditRead.rows).toHaveLength(0);
    await expect(
      pg.query(
        `INSERT INTO public.audit_logs (actor_user_id, event_type, resource_type, severity)
         VALUES ($1, 'forged_event', 'profiles', 'info')`,
        [CLIENT_UUID]
      )
    ).rejects.toThrow(/permission denied/i);

    // 3. Support Admin (`role = 'admin'`) -> 0 ligne dans `public.audit_logs` (réservé exclusivement à `super_admin`)
    await setSession("authenticated", ADMIN_STAFF_UUID);
    const adminStaffAuditRead = await pg.query("SELECT * FROM public.audit_logs");
    expect(adminStaffAuditRead.rows).toHaveLength(0);

    // 4. Super Admin actif (`7243efe7-113d-45f2-8f2e-044799b25ff0`) -> lecture autorisée, mais écriture directe refusée côté client (doit passer par service_role serveur)
    await setSession("authenticated", SUPER_ADMIN_UUID);
    const superAdminAuditRead = await pg.query<{ event_type: string }>(
      "SELECT event_type FROM public.audit_logs"
    );
    expect(superAdminAuditRead.rows).toEqual([{ event_type: "admin_role_updated" }]);
    await expect(
      pg.query(
        `INSERT INTO public.audit_logs (actor_user_id, event_type, resource_type, severity)
         VALUES ($1, 'direct_client_insert', 'profiles', 'info')`,
        [SUPER_ADMIN_UUID]
      )
    ).rejects.toThrow(/permission denied/i);
  });

  it("C2. empêche toute auto-élévation de privilège dans `public.profiles` par un utilisateur `client` ou `admin`", async () => {
    await setSession("authenticated", CLIENT_UUID);
    await expect(
      pg.query("UPDATE public.profiles SET role = 'super_admin' WHERE id = $1", [CLIENT_UUID])
    ).rejects.toThrow(/permission denied|Forbidden: privileged or server-managed profile fields/i);

    await setSession("authenticated", ADMIN_STAFF_UUID);
    await expect(
      pg.query("UPDATE public.profiles SET role = 'super_admin' WHERE id = $1", [ADMIN_STAFF_UUID])
    ).rejects.toThrow(/permission denied|Forbidden: privileged or server-managed profile fields/i);
  });
});
