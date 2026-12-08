/**
 * ============================================================================
 * ORTHOGONAL PD&I STUDIO — SA-02 (WORKFLOW 4.3)
 * SUITE DE TESTS COMPLÈTE :
 *   A. Tests unitaires, UI React SSR, i18n EN/FR & isolation navigateur
 *   B. Tests d'intégration HTTP Express réels sur les 6 endpoints SA-02
 *   C. Simulation SQL locale PGlite (RLS & non-fuite inter-utilisateurs)
 * ============================================================================
 */

import fs from "node:fs";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  getAllowedProfileStatusTransitions,
  isAllowedProfileStatusTransition,
  isProtectedSuperAdminProfile,
  SA01_PROTECTED_SUPER_ADMIN_EMAIL,
  SA01_PROTECTED_SUPER_ADMIN_UUID,
  SA02_OPERATIONAL_SECTION_IDS,
  SA02_PENDING_DEVELOPMENT_SECTION_IDS,
} from "../../pdi/superadmin/supabaseSuperAdminFoundation";
import {
  DEFAULT_SUPER_ADMIN_LOCALE,
  resolveSuperAdminLocale,
  SUPER_ADMIN_TRANSLATIONS_EN,
  SUPER_ADMIN_TRANSLATIONS_FR,
  tAdmin,
} from "../../pdi/superadmin/i18n";
import { Sa02UsersAccountsSection } from "../../pdi/superadmin/Sa02UsersAccountsSection";
import { Sa02LoginJournalSection } from "../../pdi/superadmin/Sa02LoginJournalSection";
import { Sa02SubscriberUsageSection } from "../../pdi/superadmin/Sa02SubscriberUsageSection";
import { PdiSupabaseSuperAdminPanelView } from "../../pdi/superadmin/PdiSupabaseSuperAdminPanel";
import {
  createSupabaseSuperAdminSa02Service,
  sanitizeObservabilityText,
} from "../../server/supabaseSuperAdminSa02Service";
import type { SupabaseServerAuthGateway } from "../../server/supabaseAuth";
import { MIG06_MIGRATION_FILES } from "../../db/supabaseSchema";
import { startServer } from "../../../server";

const ROOT = process.cwd();
const TEST_SUPABASE_URL = "https://ffskadagffdiwsdaszxu.supabase.co";

const SUPER_ADMIN_UUID = SA01_PROTECTED_SUPER_ADMIN_UUID;
const SUPER_ADMIN_EMAIL = SA01_PROTECTED_SUPER_ADMIN_EMAIL;
const CLIENT_UUID = "11111111-1111-4111-8111-111111111111";
const ADMIN_STAFF_UUID = "22222222-2222-4222-8222-222222222222";
const REVOKED_USER_UUID = "33333333-3333-4333-8333-333333333333";
const SECOND_CLIENT_UUID = "44444444-4444-4444-8444-444444444444";
const UNCONFIRMED_SA_UUID = "55555555-5555-4555-8555-555555555555";
const SUSPENDED_SA_UUID = "66666666-6666-4666-8666-666666666666";
const MISSING_PROFILE_UUID = "77777777-7777-4777-8777-777777777777";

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
  return `${header}.${payload}.sa02_test_sig`;
}

/**
 * Mock fidèle en mémoire d'un client Supabase Admin supportant select, eq, in, gte, lte,
 * or(ilike), order, range, update, insert et count exact.
 */
function createInMemorySupabaseSa02Client(seed: {
  profiles: Array<Record<string, any>>;
  subscriptions: Array<Record<string, any>>;
  connection_logs: Array<Record<string, any>>;
  subscriber_usage: Array<Record<string, any>>;
  audit_logs?: Array<Record<string, any>>;
  failAuditInsert?: boolean;
}) {
  const db: Record<string, Array<Record<string, any>>> = {
    profiles: seed.profiles.map((r) => ({ ...r })),
    subscriptions: seed.subscriptions.map((r) => ({ ...r })),
    connection_logs: seed.connection_logs.map((r) => ({ ...r })),
    subscriber_usage: seed.subscriber_usage.map((r) => ({ ...r })),
    audit_logs: (seed.audit_logs ?? []).map((r) => ({ ...r })),
  };

  function makeQueryBuilder(table: string) {
    let filters: Array<(row: Record<string, any>) => boolean> = [];
    let orderCol: string | null = null;
    let orderAsc = true;
    let rangeFrom: number | null = null;
    let rangeTo: number | null = null;
    let limitCount: number | null = null;
    let wantCount = false;
    let pendingUpdate: Record<string, any> | null = null;
    let wantSingle = false;

    const execute = async () => {
      const rows = db[table] ?? [];

      if (pendingUpdate) {
        const matched = rows.filter((r) => filters.every((fn) => fn(r)));
        for (const m of matched) {
          Object.assign(m, pendingUpdate);
        }
        const cloned = matched.map((m) => ({ ...m }));
        if (wantSingle) {
          return { data: cloned[0] ?? null, error: null };
        }
        return { data: cloned, error: null, count: cloned.length };
      }

      let result = rows.filter((r) => filters.every((fn) => fn(r)));
      const totalCount = result.length;

      if (orderCol) {
        const col = orderCol;
        result = [...result].sort((a, b) => {
          const av = a[col] ?? "";
          const bv = b[col] ?? "";
          if (av < bv) return orderAsc ? -1 : 1;
          if (av > bv) return orderAsc ? 1 : -1;
          return 0;
        });
      }

      if (rangeFrom !== null && rangeTo !== null) {
        result = result.slice(rangeFrom, rangeTo + 1);
      } else if (limitCount !== null) {
        result = result.slice(0, limitCount);
      }

      const cloned = result.map((r) => ({ ...r }));
      if (wantSingle) {
        return { data: cloned[0] ?? null, error: null };
      }
      return {
        data: cloned,
        error: null,
        ...(wantCount ? { count: totalCount } : {}),
      };
    };

    const builder: any = {
      select(_cols?: string, opts?: { count?: string }) {
        if (opts?.count === "exact") {
          wantCount = true;
        }
        return builder;
      },
      eq(col: string, val: unknown) {
        filters.push((row) => row[col] === val);
        return builder;
      },
      in(col: string, vals: readonly unknown[]) {
        const set = new Set(vals);
        filters.push((row) => set.has(row[col]));
        return builder;
      },
      gte(col: string, val: string) {
        filters.push((row) => String(row[col] ?? "") >= val);
        return builder;
      },
      lte(col: string, val: string) {
        filters.push((row) => String(row[col] ?? "") <= val);
        return builder;
      },
      or(expr: string) {
        const parts = expr.split(",");
        filters.push((row) =>
          parts.some((p) => {
            const match = /^([a-zA-Z0-9_]+)\.ilike\.%(.*)%$/.exec(p.trim());
            if (!match) return false;
            const [, col, needle] = match;
            return String(row[col] ?? "")
              .toLowerCase()
              .includes(needle.toLowerCase());
          })
        );
        return builder;
      },
      order(col: string, opts?: { ascending?: boolean }) {
        orderCol = col;
        orderAsc = opts?.ascending !== false;
        return builder;
      },
      range(from: number, to: number) {
        rangeFrom = from;
        rangeTo = to;
        return builder;
      },
      limit(count: number) {
        limitCount = count;
        return builder;
      },
      update(patch: Record<string, any>) {
        pendingUpdate = { ...patch };
        return builder;
      },
      insert(row: Record<string, any>) {
        const record = {
          id: row.id ?? `${table}-${(db[table]?.length ?? 0) + 1}`,
          created_at: row.created_at ?? new Date().toISOString(),
          ...row,
        };
        if (table === "audit_logs" && seed.failAuditInsert) {
          const failObj: any = {
            select: () => ({
              single: async () => ({
                data: null,
                error: { message: "simulated audit_logs write failure" },
              }),
            }),
            then: (onFulfilled: any, onRejected: any) =>
              Promise.resolve({
                data: null,
                error: { message: "simulated audit_logs write failure" },
              }).then(onFulfilled, onRejected),
          };
          return failObj;
        }
        db[table].push(record);
        const okObj: any = {
          select: () => ({
            single: async () => ({ data: { ...record }, error: null }),
          }),
          then: (onFulfilled: any, onRejected: any) =>
            Promise.resolve({ data: { ...record }, error: null }).then(
              onFulfilled,
              onRejected
            ),
        };
        return okObj;
      },
      maybeSingle() {
        wantSingle = true;
        return execute();
      },
      single() {
        wantSingle = true;
        return execute();
      },
      then(onFulfilled: any, onRejected: any) {
        return execute().then(onFulfilled, onRejected);
      },
    };

    return builder;
  }

  return {
    db,
    client: {
      from: (table: string) => makeQueryBuilder(table),
    } as any,
  };
}

// ============================================================================
// SECTION A — TESTS UNITAIRES, UI REACT SSR, I18N EN/FR & ISOLATION
// ============================================================================

describe("SA-02 — A. Contrats, Assainissement, UI SSR & Internationalisation EN/FR", () => {
  it("A1. vérifie la machine d'états des statuts, la protection du Super Admin et les sections SA-02", () => {
    expect(isAllowedProfileStatusTransition("active", "suspended")).toBe(true);
    expect(isAllowedProfileStatusTransition("suspended", "active")).toBe(true);
    expect(isAllowedProfileStatusTransition("active", "disabled")).toBe(true);
    expect(isAllowedProfileStatusTransition("disabled", "active")).toBe(true);
    expect(isAllowedProfileStatusTransition("active", "revoked")).toBe(true);
    expect(isAllowedProfileStatusTransition("pending_activation", "active")).toBe(true);

    // Transitions interdites ou terminales
    expect(isAllowedProfileStatusTransition("revoked", "active")).toBe(false);
    expect(isAllowedProfileStatusTransition("revoked", "suspended")).toBe(false);
    expect(getAllowedProfileStatusTransitions("revoked")).toEqual([]);
    expect(isAllowedProfileStatusTransition("active", "active")).toBe(false);

    // Protection Super Admin
    expect(isProtectedSuperAdminProfile({ id: SUPER_ADMIN_UUID })).toBe(true);
    expect(isProtectedSuperAdminProfile({ email: SUPER_ADMIN_EMAIL })).toBe(true);
    expect(isProtectedSuperAdminProfile({ role: "super_admin" })).toBe(true);
    expect(
      isProtectedSuperAdminProfile({
        id: CLIENT_UUID,
        email: "client@orthogonal.dz",
        role: "client",
      })
    ).toBe(false);

    // 5 sections SA-01/SA-02 + 4 SA-03 + 2 SA-04 opérationnelles et 3 sections restantes en attente
    expect(SA02_OPERATIONAL_SECTION_IDS).toEqual([
      "overview",
      "users_accounts",
      "login_journal",
      "subscriber_usage",
      "audit_logs",
    ]);
    expect(SA02_PENDING_DEVELOPMENT_SECTION_IDS).toHaveLength(2);
  });

  it("A2. assainit strictement tout secret, Bearer, JWT ou token dans les traces d'observabilité", () => {
    const dynamicSbSecret = ["sb", "_secret", "_sensitive_test_value_123456"].join("");
    const dynamicJwt = [
      "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9",
      "eyJzdWIiOiJ0ZXN0In0",
      "sig12345",
    ].join(".");
    const rawAgent = `Mozilla/5.0 Bearer ${dynamicJwt} token=abc987 ${dynamicSbSecret} password=myPass!`;
    const cleaned = sanitizeObservabilityText(rawAgent, 500);

    expect(cleaned).not.toBeNull();
    expect(cleaned).not.toContain(dynamicJwt);
    expect(cleaned).not.toContain(dynamicSbSecret);
    expect(cleaned).not.toContain("abc987");
    expect(cleaned).not.toContain("myPass!");
    expect(cleaned).toContain("[REDACTED");
  });

  it("A3. vérifie l'internationalisation EN par défaut, le basculement FR et le fallback anglais", () => {
    expect(DEFAULT_SUPER_ADMIN_LOCALE).toBe("en");
    expect(resolveSuperAdminLocale(undefined)).toBe("en");
    expect(resolveSuperAdminLocale("fr-FR")).toBe("fr");
    expect(resolveSuperAdminLocale("de")).toBe("en");

    // Toutes les clés EN existent dans FR
    const enKeys = Object.keys(SUPER_ADMIN_TRANSLATIONS_EN) as Array<
      keyof typeof SUPER_ADMIN_TRANSLATIONS_EN
    >;
    for (const k of enKeys) {
      expect(SUPER_ADMIN_TRANSLATIONS_FR[k]).toBeTruthy();
    }

    // Fallback anglais lorsqu'une clé manque dans un dictionnaire FR partiel
    const partialDicts = {
      en: SUPER_ADMIN_TRANSLATIONS_EN,
      fr: { "users.title": "Titre FR partiel" },
    };
    expect(tAdmin("fr", "users.title", undefined, partialDicts)).toBe("Titre FR partiel");
    expect(tAdmin("fr", "loginJournal.empty", undefined, partialDicts)).toBe(
      SUPER_ADMIN_TRANSLATIONS_EN["loginJournal.empty"]
    );
  });

  it("A4. rend les vues UI SA-02 (Users, Login Journal, Subscriber Usage) en états vide, erreur, données réelles et EN/FR sans métriques fictives", () => {
    // 1. Users & Accounts : protection Super Admin + bouton d'action absent pour le Super Admin protégé
    const usersHtml = renderToStaticMarkup(
      React.createElement(Sa02UsersAccountsSection, {
        locale: "en",
        canManageAccounts: true,
        initialLoading: false,
        initialData: {
          items: [
            {
              id: SUPER_ADMIN_UUID,
              email: SUPER_ADMIN_EMAIL,
              name: "Orthogonal Super Admin",
              displayName: null,
              company: "Orthogonal",
              country: "Algeria",
              countryCode: "DZ",
              city: "Algiers",
              role: "super_admin",
              accountType: "enterprise",
              subscriptionPlan: "lifetime",
              status: "active",
              loginCount: 12,
              projectsCount: 3,
              storageUsedKb: 512,
              lastLoginAt: "2026-12-03T09:00:00.000Z",
              createdAt: "2026-11-20T08:00:00.000Z",
              updatedAt: "2026-12-03T09:00:00.000Z",
              isProtectedSuperAdmin: true,
              allowedStatusTransitions: [],
              subscription: null,
            },
            {
              id: CLIENT_UUID,
              email: "client@orthogonal.dz",
              name: "Client User",
              displayName: null,
              company: "EPC Algiers",
              country: "Algeria",
              countryCode: "DZ",
              city: "Algiers",
              role: "client",
              accountType: "pro",
              subscriptionPlan: "yearly",
              status: "active",
              loginCount: 4,
              projectsCount: 2,
              storageUsedKb: 120,
              lastLoginAt: null,
              createdAt: "2026-11-21T08:00:00.000Z",
              updatedAt: "2026-11-21T08:00:00.000Z",
              isProtectedSuperAdmin: false,
              allowedStatusTransitions: ["suspended", "disabled", "revoked"],
              subscription: {
                id: "sub-1",
                plan: "pro",
                billingCycle: "yearly",
                status: "active",
                provider: "paddle",
                currentPeriodStart: null,
                currentPeriodEnd: null,
                canceledAt: null,
                updatedAt: null,
              },
            },
          ],
          total: 2,
          page: 1,
          pageSize: 20,
          totalPages: 1,
        },
      })
    );
    expect(usersHtml).toContain(`data-testid="sa02-user-protected-${SUPER_ADMIN_UUID}"`);
    expect(usersHtml).not.toContain(`data-testid="sa02-user-suspend-${SUPER_ADMIN_UUID}"`);
    expect(usersHtml).toContain(`data-testid="sa02-user-suspend-${CLIENT_UUID}"`);
    expect(usersHtml).toContain("paddle");

    // 2. Subscriber Usage vide -> AUCUNE carte KPI faussement à 0
    const emptyUsageHtml = renderToStaticMarkup(
      React.createElement(Sa02SubscriberUsageSection, {
        locale: "en",
        initialLoading: false,
        initialData: {
          hasData: false,
          items: [],
          total: 0,
          page: 1,
          pageSize: 20,
          totalPages: 0,
          aggregations: null,
        },
      })
    );
    expect(emptyUsageHtml).toContain('data-testid="sa02-usage-empty"');
    expect(emptyUsageHtml).not.toContain('data-testid="sa02-usage-aggregations"');

    // 3. Login Journal état d'erreur & changement de langue FR
    const errorJournalHtml = renderToStaticMarkup(
      React.createElement(Sa02LoginJournalSection, {
        locale: "fr",
        initialLoading: false,
        initialError: "Service indisponible (503)",
      })
    );
    expect(errorJournalHtml).toContain('data-testid="sa02-login-journal-error"');
    expect(errorJournalHtml).toContain("Impossible de charger le journal des connexions");

    // 4. Console principale : sélecteur EN/FR et badge SA-02 sur login_journal & subscriber_usage
    const panelHtml = renderToStaticMarkup(
      React.createElement(PdiSupabaseSuperAdminPanelView, {
        state: {
          loading: false,
          error: null,
          overview: {
            generatedAt: "2026-12-03T10:00:00.000Z",
            verifiedSuperAdmin: {
              userId: SUPER_ADMIN_UUID,
              email: SUPER_ADMIN_EMAIL,
              emailConfirmedAt: "2026-11-20T08:00:00.000Z",
            },
            capabilities: ["admin.dashboard.read", "admin.profiles.read"],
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
          },
        },
        activeSection: "overview",
        locale: "en",
        onRefresh: () => {},
      })
    );
    expect(panelHtml).toContain('data-testid="supabase-admin-language-switcher"');
    expect(panelHtml).toContain('data-testid="supabase-admin-nav-login_journal"');
    expect(panelHtml).toContain('data-section-availability="operational_sa02"');
  });

  it("A5. garantit l'isolation stricte navigateur des modules SA-02 (aucun secret, localStorage ni import serveur)", () => {
    const clientFiles = [
      "src/lib/supabaseSuperAdminSa02Api.ts",
      "src/pdi/superadmin/Sa02UsersAccountsSection.tsx",
      "src/pdi/superadmin/Sa02LoginJournalSection.tsx",
      "src/pdi/superadmin/Sa02SubscriberUsageSection.tsx",
      "src/pdi/superadmin/PdiSupabaseSuperAdminPanel.tsx",
      "src/pdi/superadmin/i18n/index.ts",
    ];
    for (const rel of clientFiles) {
      const src = fs.readFileSync(path.join(ROOT, rel), "utf8");
      expect(src).not.toContain("src/server/");
      expect(src).not.toContain("../server/");
      expect(src).not.toContain("SUPABASE_SECRET_KEY");
      expect(src).not.toContain("localStorage");
      expect(src).not.toContain("user_metadata");
      expect(src).not.toContain("app_metadata");
    }
  });
});

// ============================================================================
// SECTION B — TESTS D'INTÉGRATION HTTP EXPRESS RÉELS (`startServer`)
// ============================================================================

describe("SA-02 — B. Intégration HTTP Express réelle sur les 6 endpoints SA-02", () => {
  const superAdminJwt = makeSupabaseJwt(SUPER_ADMIN_UUID, SUPER_ADMIN_EMAIL);
  const clientJwt = makeSupabaseJwt(CLIENT_UUID, "client@orthogonal.dz");
  const adminStaffJwt = makeSupabaseJwt(ADMIN_STAFF_UUID, "admin.staff@orthogonal.dz");
  const unconfirmedSaJwt = makeSupabaseJwt(UNCONFIRMED_SA_UUID, "unconfirmed.sa@orthogonal.dz");
  const suspendedSaJwt = makeSupabaseJwt(SUSPENDED_SA_UUID, "suspended.sa@orthogonal.dz");
  const missingProfileJwt = makeSupabaseJwt(MISSING_PROFILE_UUID, "missing@orthogonal.dz");
  const spoofedClientJwt = makeSupabaseJwt(CLIENT_UUID, "client@orthogonal.dz", {
    user_metadata: { role: "super_admin", status: "active" },
    app_metadata: { role: "super_admin", status: "active" },
  });

  const dynamicLeakToken = [
    "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9",
    "eyJzdWIiOiJsZWFrIn0",
    "secretLeakSig",
  ].join(".");

  const store = createInMemorySupabaseSa02Client({
    profiles: [
      {
        id: SUPER_ADMIN_UUID,
        email: SUPER_ADMIN_EMAIL,
        name: "Orthogonal Super Admin",
        display_name: "Orthogonal Super Admin",
        company: "ORTHOGONAL - ENG",
        country: "Algeria",
        country_code: "DZ",
        city: "Algiers",
        role: "super_admin",
        account_type: "enterprise",
        subscription_plan: "lifetime",
        status: "active",
        login_count: 15,
        projects_count: 4,
        storage_used_kb: 1024,
        last_login_at: "2026-12-03T08:00:00.000Z",
        created_at: "2026-11-01T08:00:00.000Z",
        updated_at: "2026-12-03T08:00:00.000Z",
      },
      {
        id: ADMIN_STAFF_UUID,
        email: "admin.staff@orthogonal.dz",
        name: "Support Admin",
        display_name: "Support Admin",
        company: "Orthogonal Support",
        country: "France",
        country_code: "FR",
        city: "Paris",
        role: "admin",
        account_type: "team",
        subscription_plan: "yearly",
        status: "active",
        login_count: 6,
        projects_count: 1,
        storage_used_kb: 200,
        last_login_at: "2026-12-02T09:00:00.000Z",
        created_at: "2026-11-05T08:00:00.000Z",
        updated_at: "2026-12-02T09:00:00.000Z",
      },
      {
        id: CLIENT_UUID,
        email: "client@orthogonal.dz",
        name: "EPC Client Alpha",
        display_name: "EPC Client Alpha",
        company: "Sonatrach Piping EPC",
        country: "Algeria",
        country_code: "DZ",
        city: "Oran",
        role: "client",
        account_type: "pro",
        subscription_plan: "yearly",
        status: "active",
        login_count: 9,
        projects_count: 5,
        storage_used_kb: 2048,
        last_login_at: "2026-12-02T14:00:00.000Z",
        created_at: "2026-11-10T08:00:00.000Z",
        updated_at: "2026-12-02T14:00:00.000Z",
      },
      {
        id: SECOND_CLIENT_UUID,
        email: "demo.user@orthogonal.dz",
        name: "Demo Guest",
        display_name: "Demo Guest",
        company: "Beta Engineering",
        country: "Morocco",
        country_code: "MA",
        city: "Casablanca",
        role: "demo",
        account_type: "basic",
        subscription_plan: "trial",
        status: "pending_activation",
        login_count: 1,
        projects_count: 0,
        storage_used_kb: 0,
        last_login_at: null,
        created_at: "2026-11-15T08:00:00.000Z",
        updated_at: "2026-11-15T08:00:00.000Z",
      },
      {
        id: REVOKED_USER_UUID,
        email: "revoked.client@orthogonal.dz",
        name: "Revoked Account",
        display_name: "Revoked Account",
        company: "Legacy Co",
        country: "Tunisia",
        country_code: "TN",
        city: "Tunis",
        role: "client",
        account_type: "basic",
        subscription_plan: "monthly",
        status: "revoked",
        login_count: 2,
        projects_count: 0,
        storage_used_kb: 0,
        last_login_at: "2026-11-12T08:00:00.000Z",
        created_at: "2026-11-12T08:00:00.000Z",
        updated_at: "2026-11-18T08:00:00.000Z",
      },
    ],
    subscriptions: [
      {
        id: "sub-client-1",
        user_id: CLIENT_UUID,
        plan: "pro",
        billing_cycle: "yearly",
        status: "active",
        provider: "paddle",
        current_period_start: "2026-01-01T00:00:00.000Z",
        current_period_end: "2027-01-01T00:00:00.000Z",
        canceled_at: null,
        updated_at: "2026-11-10T09:00:00.000Z",
      },
    ],
    connection_logs: [
      {
        id: "conn-1",
        user_id: CLIENT_UUID,
        user_email: "client@orthogonal.dz",
        user_name: "EPC Client Alpha",
        user_role: "client",
        account_type: "pro",
        ip_address: "41.100.12.34",
        user_agent: `Chrome/130 Bearer ${dynamicLeakToken}`,
        device: `Desktop token=${dynamicLeakToken}`,
        status: "success",
        occurred_at: "2026-12-02T14:00:00.000Z",
        created_at: "2026-12-02T14:00:00.000Z",
      },
      {
        id: "conn-2",
        user_id: SECOND_CLIENT_UUID,
        user_email: "demo.user@orthogonal.dz",
        user_name: "Demo Guest",
        user_role: "demo",
        account_type: "basic",
        ip_address: "105.99.10.20",
        user_agent: "Firefox/131",
        device: "Laptop",
        status: "failed",
        occurred_at: "2026-12-01T10:30:00.000Z",
        created_at: "2026-12-01T10:30:00.000Z",
      },
    ],
    subscriber_usage: [
      {
        id: "use-1",
        user_id: CLIENT_UUID,
        user_email: "client@orthogonal.dz",
        action: "generate_isometric",
        module: "isometric",
        details: "Generated ISO sheet LINE-101",
        occurred_at: "2026-12-02T14:15:00.000Z",
        created_at: "2026-12-02T14:15:00.000Z",
      },
      {
        id: "use-2",
        user_id: CLIENT_UUID,
        user_email: "client@orthogonal.dz",
        action: "export_dxf",
        module: "isometric",
        details: "Exported DXF package",
        occurred_at: "2026-12-02T15:00:00.000Z",
        created_at: "2026-12-02T15:00:00.000Z",
      },
      {
        id: "use-3",
        user_id: ADMIN_STAFF_UUID,
        user_email: "admin.staff@orthogonal.dz",
        action: "route_pipe",
        module: "piping_3d",
        details: "Validated routing check",
        occurred_at: "2026-12-01T11:00:00.000Z",
        created_at: "2026-12-01T11:00:00.000Z",
      },
    ],
  });

  const gateway: SupabaseServerAuthGateway = {
    verifyAccessTokenAndGetUser: async (token: string) => {
      const map: Record<string, { id: string; email: string; email_confirmed_at: string | null }> = {
        [superAdminJwt]: {
          id: SUPER_ADMIN_UUID,
          email: SUPER_ADMIN_EMAIL,
          email_confirmed_at: "2026-11-01T08:00:00.000Z",
        },
        [clientJwt]: {
          id: CLIENT_UUID,
          email: "client@orthogonal.dz",
          email_confirmed_at: "2026-11-10T08:00:00.000Z",
        },
        [spoofedClientJwt]: {
          id: CLIENT_UUID,
          email: "client@orthogonal.dz",
          email_confirmed_at: "2026-11-10T08:00:00.000Z",
        },
        [adminStaffJwt]: {
          id: ADMIN_STAFF_UUID,
          email: "admin.staff@orthogonal.dz",
          email_confirmed_at: "2026-11-05T08:00:00.000Z",
        },
        [unconfirmedSaJwt]: {
          id: UNCONFIRMED_SA_UUID,
          email: "unconfirmed.sa@orthogonal.dz",
          email_confirmed_at: null,
        },
        [suspendedSaJwt]: {
          id: SUSPENDED_SA_UUID,
          email: "suspended.sa@orthogonal.dz",
          email_confirmed_at: "2026-11-05T08:00:00.000Z",
        },
        [missingProfileJwt]: {
          id: MISSING_PROFILE_UUID,
          email: "missing@orthogonal.dz",
          email_confirmed_at: "2026-11-05T08:00:00.000Z",
        },
      };
      return map[token] ?? null;
    },
    findProfileByUserId: async (userId: string) => {
      if (userId === UNCONFIRMED_SA_UUID) {
        return {
          id: UNCONFIRMED_SA_UUID,
          email: "unconfirmed.sa@orthogonal.dz",
          name: "Unconfirmed SA",
          role: "super_admin",
          status: "active",
          account_type: "enterprise",
          subscription_plan: "yearly",
        };
      }
      if (userId === SUSPENDED_SA_UUID) {
        return {
          id: SUSPENDED_SA_UUID,
          email: "suspended.sa@orthogonal.dz",
          name: "Suspended SA",
          role: "super_admin",
          status: "suspended",
          account_type: "enterprise",
          subscription_plan: "yearly",
        };
      }
      const found = store.db.profiles.find((p) => p.id === userId);
      return (found as any) ?? null;
    },
  };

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
        supabaseAdminClient: store.client,
      },
    });
    baseUrl = `http://127.0.0.1:${started.port}`;
  });

  afterAll(async () => {
    if (started) {
      await started.close();
    }
  });

  it("B1. bloque anonyme (401) et comptes non-Super Admin / non confirmés / suspendus / usurpés (403) sur tous les endpoints SA-02", async () => {
    const endpoints: Array<{ method: "GET" | "POST"; path: string; body?: any }> = [
      { method: "GET", path: "/api/admin/supabase/users" },
      { method: "GET", path: `/api/admin/supabase/users/${CLIENT_UUID}` },
      {
        method: "POST",
        path: `/api/admin/supabase/users/${CLIENT_UUID}/status`,
        body: { status: "suspended" },
      },
      {
        method: "POST",
        path: `/api/admin/supabase/users/${CLIENT_UUID}/role`,
        body: { role: "admin" },
      },
      { method: "GET", path: "/api/admin/supabase/connection-logs" },
      { method: "GET", path: "/api/admin/supabase/subscriber-usage" },
    ];

    for (const ep of endpoints) {
      const anonRes = await fetch(`${baseUrl}${ep.path}`, {
        method: ep.method,
        ...(ep.body
          ? {
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(ep.body),
            }
          : {}),
      });
      expect(anonRes.status).toBe(401);

      for (const badToken of [
        clientJwt,
        adminStaffJwt,
        spoofedClientJwt,
        unconfirmedSaJwt,
        suspendedSaJwt,
        missingProfileJwt,
      ]) {
        const badRes = await fetch(`${baseUrl}${ep.path}`, {
          method: ep.method,
          headers: {
            Authorization: `Bearer ${badToken}`,
            ...(ep.body ? { "Content-Type": "application/json" } : {}),
          },
          ...(ep.body ? { body: JSON.stringify(ep.body) } : {}),
        });
        expect(badRes.status).toBe(403);
      }
    }

    // Tentative de surcharge de capacité / acteur côté client -> 403
    const overrideRes = await fetch(`${baseUrl}/api/admin/supabase/users`, {
      headers: {
        Authorization: `Bearer ${superAdminJwt}`,
        "x-pdi-capabilities": "admin.accounts.manage",
      },
    });
    expect(overrideRes.status).toBe(403);
    const overrideJson = (await overrideRes.json()) as any;
    expect(overrideJson.code).toBe("admin/forbidden-permission-bypass");
  });

  it("B2. Users & Accounts : recherche, filtres rôle/statut, tri, pagination, détail & enrichissement abonnement en lecture seule", async () => {
    // 1. Page paginée (pageSize=2, page=1)
    const page1Res = await fetch(
      `${baseUrl}/api/admin/supabase/users?page=1&pageSize=2&sortBy=email&sortDir=asc`,
      { headers: { Authorization: `Bearer ${superAdminJwt}` } }
    );
    expect(page1Res.status).toBe(200);
    const page1 = (await page1Res.json()) as any;
    expect(page1.total).toBe(5);
    expect(page1.totalPages).toBe(3);
    expect(page1.items).toHaveLength(2);

    // 2. Filtre recherche + rôle + statut + enrichissement abonnement
    const clientSearchRes = await fetch(
      `${baseUrl}/api/admin/supabase/users?search=Sonatrach&role=client&status=active`,
      { headers: { Authorization: `Bearer ${superAdminJwt}` } }
    );
    expect(clientSearchRes.status).toBe(200);
    const clientSearch = (await clientSearchRes.json()) as any;
    expect(clientSearch.items).toHaveLength(1);
    expect(clientSearch.items[0].id).toBe(CLIENT_UUID);
    expect(clientSearch.items[0].subscription).toMatchObject({
      plan: "pro",
      status: "active",
      provider: "paddle",
    });

    // 3. Détail complet d'un compte
    const detailRes = await fetch(`${baseUrl}/api/admin/supabase/users/${CLIENT_UUID}`, {
      headers: { Authorization: `Bearer ${superAdminJwt}` },
    });
    expect(detailRes.status).toBe(200);
    const detail = (await detailRes.json()) as any;
    expect(detail.user.id).toBe(CLIENT_UUID);
    expect(detail.subscriptions).toHaveLength(1);
    expect(detail.connectionLogsTotal).toBe(1);
    expect(detail.usageEventsTotal).toBe(2);
    expect(JSON.stringify(detail)).not.toContain(dynamicLeakToken);
  });

  it("B3. Protège le Super Admin principal (7243efe7...), bloque un 2nd super_admin, rejette revoked->active, vérifie post-écriture et journalise chaque mutation", async () => {
    // 1. Refus de suspension/révocation/rétrogradation du Super Admin protégé -> 403
    const suspendSaRes = await fetch(
      `${baseUrl}/api/admin/supabase/users/${SUPER_ADMIN_UUID}/status`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${superAdminJwt}`,
        },
        body: JSON.stringify({ status: "suspended" }),
      }
    );
    expect(suspendSaRes.status).toBe(403);
    expect(((await suspendSaRes.json()) as any).code).toBe(
      "auth/protected-super-admin-immutable"
    );

    const demoteSaRes = await fetch(
      `${baseUrl}/api/admin/supabase/users/${SUPER_ADMIN_UUID}/role`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${superAdminJwt}`,
        },
        body: JSON.stringify({ role: "admin" }),
      }
    );
    expect(demoteSaRes.status).toBe(403);
    expect(((await demoteSaRes.json()) as any).code).toBe(
      "auth/protected-super-admin-immutable"
    );

    // 2. Refus de promotion d'un second super_admin -> 403
    const promoteSaRes = await fetch(
      `${baseUrl}/api/admin/supabase/users/${CLIENT_UUID}/role`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${superAdminJwt}`,
        },
        body: JSON.stringify({ role: "super_admin" }),
      }
    );
    expect(promoteSaRes.status).toBe(403);
    expect(((await promoteSaRes.json()) as any).code).toBe(
      "auth/multiple-super-admins-forbidden"
    );

    // 3. Refus de réactivation d'un compte révoqué (état terminal) -> 400
    const reactivateRevokedRes = await fetch(
      `${baseUrl}/api/admin/supabase/users/${REVOKED_USER_UUID}/status`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${superAdminJwt}`,
        },
        body: JSON.stringify({ status: "active" }),
      }
    );
    expect(reactivateRevokedRes.status).toBe(400);
    expect(((await reactivateRevokedRes.json()) as any).code).toBe(
      "admin/invalid-status-transition"
    );

    // 4. Transition valide : suspension puis réactivation de CLIENT_UUID avec audit obligatoire
    const auditBefore = store.db.audit_logs.length;
    const suspendRes = await fetch(
      `${baseUrl}/api/admin/supabase/users/${CLIENT_UUID}/status`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${superAdminJwt}`,
        },
        body: JSON.stringify({ status: "suspended", reason: "Billing review" }),
      }
    );
    expect(suspendRes.status).toBe(200);
    const suspendJson = (await suspendRes.json()) as any;
    expect(suspendJson.previousStatus).toBe("active");
    expect(suspendJson.newStatus).toBe("suspended");
    expect(suspendJson.user.status).toBe("suspended");
    expect(store.db.audit_logs.length).toBe(auditBefore + 1);
    expect(store.db.audit_logs[store.db.audit_logs.length - 1]).toMatchObject({
      actor_user_id: SUPER_ADMIN_UUID,
      target_user_id: CLIENT_UUID,
      event_type: "admin_account_status_updated",
      resource_type: "profiles",
    });

    const reactivateRes = await fetch(
      `${baseUrl}/api/admin/supabase/users/${CLIENT_UUID}/status`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${superAdminJwt}`,
        },
        body: JSON.stringify({ status: "active", reason: "Review cleared" }),
      }
    );
    expect(reactivateRes.status).toBe(200);
    expect(((await reactivateRes.json()) as any).user.status).toBe("active");

    // 5. Changement de rôle autorisé client -> admin -> client avec audit obligatoire
    const roleRes = await fetch(
      `${baseUrl}/api/admin/supabase/users/${CLIENT_UUID}/role`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${superAdminJwt}`,
        },
        body: JSON.stringify({ role: "admin", reason: "Promote to support" }),
      }
    );
    expect(roleRes.status).toBe(200);
    expect(((await roleRes.json()) as any).user.role).toBe("admin");
    expect(store.db.audit_logs[store.db.audit_logs.length - 1].event_type).toBe(
      "admin_role_updated"
    );

    // Remise à client pour garder l'état cohérent
    await fetch(`${baseUrl}/api/admin/supabase/users/${CLIENT_UUID}/role`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${superAdminJwt}`,
      },
      body: JSON.stringify({ role: "client" }),
    });
  });

  it("B4. annule la mutation (rollback compensatoire) et échoue en fail-closed HTTP 503 si audit_logs échoue", async () => {
    const isolatedStore = createInMemorySupabaseSa02Client({
      profiles: [
        {
          id: CLIENT_UUID,
          email: "client@orthogonal.dz",
          name: "Client",
          role: "client",
          account_type: "pro",
          subscription_plan: "yearly",
          status: "active",
          login_count: 1,
          projects_count: 0,
          storage_used_kb: 0,
        },
      ],
      subscriptions: [],
      connection_logs: [],
      subscriber_usage: [],
      failAuditInsert: true,
    });
    const service = createSupabaseSuperAdminSa02Service(isolatedStore.client);
    const verifiedSession: any = {
      provider: "supabase",
      userId: SUPER_ADMIN_UUID,
      email: SUPER_ADMIN_EMAIL,
      emailConfirmed: true,
      emailConfirmedAt: "2026-11-01T08:00:00.000Z",
      role: "super_admin",
      status: "active",
      isSuperAdmin: true,
      tokenExp: null,
      tokenIat: null,
      profile: {},
    };

    await expect(
      service.updateUserStatus({
        actorSession: verifiedSession,
        targetUserId: CLIENT_UUID,
        nextStatus: "suspended",
      })
    ).rejects.toMatchObject({
      statusCode: 503,
      code: "admin/audit-write-failed",
    });

    // Rollback vérifié : le profil reste 'active'
    expect(isolatedStore.db.profiles[0].status).toBe("active");
  });

  it("B5. Login Journal : filtres, pagination, état vide et assainissement strict des en-têtes/tokens", async () => {
    const resAll = await fetch(`${baseUrl}/api/admin/supabase/connection-logs`, {
      headers: { Authorization: `Bearer ${superAdminJwt}` },
    });
    expect(resAll.status).toBe(200);
    const jsonAll = (await resAll.json()) as any;
    expect(jsonAll.total).toBe(2);
    expect(JSON.stringify(jsonAll)).not.toContain(dynamicLeakToken);
    expect(jsonAll.items[0].userAgent).toContain("[REDACTED");
    expect(jsonAll.items[0].device).toContain("[REDACTED]");

    // Filtre status=failed
    const resFailed = await fetch(
      `${baseUrl}/api/admin/supabase/connection-logs?status=failed`,
      { headers: { Authorization: `Bearer ${superAdminJwt}` } }
    );
    const jsonFailed = (await resFailed.json()) as any;
    expect(jsonFailed.total).toBe(1);
    expect(jsonFailed.items[0].userEmail).toBe("demo.user@orthogonal.dz");

    // Filtre vide -> état vide explicite
    const resEmpty = await fetch(
      `${baseUrl}/api/admin/supabase/connection-logs?search=nonexistent_user`,
      { headers: { Authorization: `Bearer ${superAdminJwt}` } }
    );
    const jsonEmpty = (await resEmpty.json()) as any;
    expect(jsonEmpty.total).toBe(0);
    expect(jsonEmpty.items).toEqual([]);
  });

  it("B6. Subscriber Usage : agrégations vérifiables uniquement sur données réelles et état vide strict sans KPI fictif", async () => {
    const resUsage = await fetch(`${baseUrl}/api/admin/supabase/subscriber-usage`, {
      headers: { Authorization: `Bearer ${superAdminJwt}` },
    });
    expect(resUsage.status).toBe(200);
    const jsonUsage = (await resUsage.json()) as any;
    expect(jsonUsage.hasData).toBe(true);
    expect(jsonUsage.total).toBe(3);
    expect(jsonUsage.aggregations).toMatchObject({
      totalEvents: 3,
      distinctUsers: 2,
      distinctModules: 2,
    });
    expect(jsonUsage.aggregations.moduleBreakdown).toEqual([
      { module: "isometric", eventsCount: 2 },
      { module: "piping_3d", eventsCount: 1 },
    ]);
    expect(jsonUsage.items[0].accountType).toBe("pro");

    // Filtre sur module sans données -> hasData: false, aggregations: null
    const resEmpty = await fetch(
      `${baseUrl}/api/admin/supabase/subscriber-usage?module=nonexistent_module`,
      { headers: { Authorization: `Bearer ${superAdminJwt}` } }
    );
    const jsonEmpty = (await resEmpty.json()) as any;
    expect(jsonEmpty.hasData).toBe(false);
    expect(jsonEmpty.items).toEqual([]);
    expect(jsonEmpty.aggregations).toBeNull();
  });

  it("B7. retourne HTTP 503 fail-closed si la configuration serveur Supabase est absente", async () => {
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
      const res = await fetch(`http://127.0.0.1:${unconfiguredServer.port}/api/admin/supabase/users`, {
        headers: { Authorization: `Bearer ${superAdminJwt}` },
      });
      expect(res.status).toBe(503);
      expect(((await res.json()) as any).code).toBe("server/supabase-auth-unconfigured");
    } finally {
      await unconfiguredServer.close();
    }
  });
});

// ============================================================================
// SECTION C — SIMULATION SQL PGLITE : RLS & NON-FUITE INTER-UTILISATEURS
// ============================================================================

describe("SA-02 — C. Simulation SQL locale PGlite (RLS profiles, subscriptions, connection_logs, subscriber_usage)", () => {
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
        ('${SECOND_CLIENT_UUID}', 'other@orthogonal.dz', now());

      INSERT INTO public.profiles (id, email, name, role, status, account_type, subscription_plan) VALUES
        ('${SUPER_ADMIN_UUID}', '${SUPER_ADMIN_EMAIL}', 'Orthogonal Super Admin', 'super_admin', 'active', 'enterprise', 'yearly'),
        ('${CLIENT_UUID}', 'client@orthogonal.dz', 'Client Alpha', 'client', 'active', 'pro', 'yearly'),
        ('${SECOND_CLIENT_UUID}', 'other@orthogonal.dz', 'Client Beta', 'client', 'active', 'basic', 'monthly');

      INSERT INTO public.subscriptions (user_id, plan, billing_cycle, status, provider) VALUES
        ('${CLIENT_UUID}', 'pro', 'yearly', 'active', 'paddle'),
        ('${SECOND_CLIENT_UUID}', 'basic', 'monthly', 'active', 'slickpay_baridimob');

      INSERT INTO public.connection_logs (user_id, user_email, user_name, user_role, account_type, ip_address, status) VALUES
        ('${CLIENT_UUID}', 'client@orthogonal.dz', 'Client Alpha', 'client', 'pro', '41.100.1.1', 'success'),
        ('${SECOND_CLIENT_UUID}', 'other@orthogonal.dz', 'Client Beta', 'client', 'basic', '41.100.2.2', 'failed');

      INSERT INTO public.subscriber_usage (user_id, user_email, action, module, details) VALUES
        ('${CLIENT_UUID}', 'client@orthogonal.dz', 'open_iso', 'isometric', 'Sheet 1'),
        ('${SECOND_CLIENT_UUID}', 'other@orthogonal.dz', 'open_p3d', 'piping_3d', 'Sheet 2');
    `);
  }, 30_000);

  afterAll(async () => {
    if (pg) {
      await pg.close();
    }
  });

  it("C1. isole strictement connection_logs, subscriber_usage et subscriptions par utilisateur sans fuite inter-abonnés", async () => {
    await setSession("anon", null);
    await expect(pg.query("SELECT * FROM public.connection_logs")).rejects.toThrow(
      /permission denied/i
    );
    await expect(pg.query("SELECT * FROM public.subscriber_usage")).rejects.toThrow(
      /permission denied/i
    );

    // CLIENT_UUID ne voit que ses propres lignes (0 fuite sur SECOND_CLIENT_UUID)
    await setSession("authenticated", CLIENT_UUID);
    const connRows = await pg.query<{ user_id: string }>(
      "SELECT user_id FROM public.connection_logs"
    );
    expect(connRows.rows).toEqual([{ user_id: CLIENT_UUID }]);

    const usageRows = await pg.query<{ user_id: string }>(
      "SELECT user_id FROM public.subscriber_usage"
    );
    expect(usageRows.rows).toEqual([{ user_id: CLIENT_UUID }]);

    const subRows = await pg.query<{ user_id: string }>(
      "SELECT user_id FROM public.subscriptions"
    );
    expect(subRows.rows).toEqual([{ user_id: CLIENT_UUID }]);

    // CLIENT_UUID ne peut pas forger une insertion subscriber_usage ou connection_logs pour autrui
    await expect(
      pg.query(
        `INSERT INTO public.subscriber_usage (user_id, user_email, action, module)
         VALUES ($1, 'other@orthogonal.dz', 'spoof', 'isometric')`,
        [SECOND_CLIENT_UUID]
      )
    ).rejects.toThrow(/row-level security/i);

    await expect(
      pg.query(
        `INSERT INTO public.connection_logs (user_id, user_email, status)
         VALUES ($1, 'client@orthogonal.dz', 'success')`,
        [CLIENT_UUID]
      )
    ).rejects.toThrow(/permission denied/i);

    // Super Admin vérifié conserve la lecture globale
    await setSession("authenticated", SUPER_ADMIN_UUID);
    const saConn = await pg.query("SELECT id FROM public.connection_logs");
    expect(saConn.rows).toHaveLength(2);
    const saUsage = await pg.query("SELECT id FROM public.subscriber_usage");
    expect(saUsage.rows).toHaveLength(2);
  });
});
