/**
 * ============================================================================
 * ORTHOGONAL PD&I STUDIO — SA-04 LOT 02 (WORKFLOW 4.3)
 * Suite de tests exhaustive : Settings Management, Country Restrictions,
 * Enforcement HTTP serveur, Fail-Closed & Portabilité Vercel -> Hostinger KVM 2
 * ============================================================================
 */

import fs from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { startServer, type StartedPdiServer } from "../../../server.ts";
import { MIG06_MIGRATION_FILES } from "../../db/supabaseSchema.ts";
import { PDI_DEFAULT_COUNTRIES } from "../../pdi/data/pdiGeoData.ts";
import {
  cloneDefaultCountryRestrictionsValue,
  isSa04ValidationFailure,
  SA04_ALLOWED_SETTINGS_KEYS,
  validateCountryRestrictionsValue,
} from "../../pdi/superadmin/sa04SettingsFoundation.ts";
import {
  ALL_SUPABASE_ADMIN_CAPABILITIES,
  getSupabaseSuperAdminSection,
  SA04_OPERATIONAL_SECTION_IDS,
  SA04_PENDING_DEVELOPMENT_SECTION_IDS,
} from "../../pdi/superadmin/supabaseSuperAdminFoundation.ts";
import { PdiSupabaseSuperAdminPanelView } from "../../pdi/superadmin/PdiSupabaseSuperAdminPanel.tsx";
import { Sa04SettingsAndCountriesSection } from "../../pdi/superadmin/Sa04SettingsAndCountriesSection.tsx";
import {
  createSupabaseSuperAdminSa04Service,
  evaluateCountryEligibility,
  getCanonicalCountryRestrictionsState,
  isCountryEligibilityFailure,
  SupabaseAdminSa04Error,
} from "../../server/supabaseSuperAdminSa04Service.ts";
import type { SupabaseServerAuthGateway } from "../../server/supabaseAuth.ts";
import type { PendingOrderRepository } from "../webhooks/pendingOrderRepository.ts";

const ROOT = process.cwd();
const TEST_SUPABASE_URL = "https://sa04-test-project.supabase.co";

const SUPER_ADMIN_UUID = "7243efe7-113d-45f2-8f2e-044799b25ff0";
const SUPER_ADMIN_EMAIL = "orthogonaleng@gmail.com";
const STAFF_ADMIN_UUID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const CLIENT_UUID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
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
  return `${header}.${payload}.sa04_test_signature`;
}

interface InMemoryAppSettingRow {
  key: string;
  value: unknown;
  is_public: boolean;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
}

function createSa04InMemoryEnv() {
  const appSettings = new Map<string, InMemoryAppSettingRow>();
  const auditLogs: Array<Record<string, unknown>> = [];
  const profiles = new Map<string, Record<string, unknown>>([
    [
      SUPER_ADMIN_UUID,
      {
        id: SUPER_ADMIN_UUID,
        email: SUPER_ADMIN_EMAIL,
        name: "Primary Super Admin",
        role: "super_admin",
        status: "active",
      },
    ],
    [
      STAFF_ADMIN_UUID,
      {
        id: STAFF_ADMIN_UUID,
        email: "staff@orthogonal.dz",
        name: "Staff Admin",
        role: "admin",
        status: "active",
      },
    ],
    [
      CLIENT_UUID,
      {
        id: CLIENT_UUID,
        email: "client@orthogonal.fr",
        name: "Client User",
        role: "client",
        status: "active",
      },
    ],
    [
      UNCONFIRMED_SUPER_ADMIN_UUID,
      {
        id: UNCONFIRMED_SUPER_ADMIN_UUID,
        email: "unconfirmed@orthogonal.dz",
        name: "Unconfirmed SA",
        role: "super_admin",
        status: "active",
      },
    ],
    [
      SUSPENDED_SUPER_ADMIN_UUID,
      {
        id: SUSPENDED_SUPER_ADMIN_UUID,
        email: "suspended@orthogonal.dz",
        name: "Suspended SA",
        role: "super_admin",
        status: "suspended",
      },
    ],
  ]);

  const createdAuthUsers: Array<{ id: string; email: string }> = [];
  const createdOrders: Array<Record<string, unknown>> = [];

  let failAppSettingsRead = false;
  let failAuditInsert = false;

  const reset = () => {
    appSettings.clear();
    auditLogs.length = 0;
    createdAuthUsers.length = 0;
    createdOrders.length = 0;
    failAppSettingsRead = false;
    failAuditInsert = false;
  };

  const adminClient = {
    auth: {
      admin: {
        createUser: vi.fn(async (params: { email: string }) => {
          const newId = `99999999-0000-4000-8000-${String(createdAuthUsers.length + 1).padStart(
            12,
            "0"
          )}`;
          createdAuthUsers.push({ id: newId, email: params.email });
          return {
            data: {
              user: { id: newId, email: params.email, email_confirmed_at: null },
            },
            error: null,
          };
        }),
        deleteUser: vi.fn(async () => ({ data: {}, error: null })),
      },
      resend: vi.fn(async () => ({ data: {}, error: null })),
    },
    from: (table: string) => {
      if (table === "app_settings") {
        return {
          select: (_cols: string) => ({
            eq: (_col: string, keyVal: string) => ({
              maybeSingle: async () => {
                if (failAppSettingsRead) {
                  return {
                    data: null,
                    error: { message: "connection timeout", code: "57014" },
                  };
                }
                const row = appSettings.get(keyVal) ?? null;
                return { data: row ? { ...row } : null, error: null };
              },
            }),
          }),
          upsert: (
            payload: {
              key: string;
              value: unknown;
              is_public: boolean;
              updated_by: string | null;
              updated_at: string;
            },
            _opts?: unknown
          ) => {
            const existing = appSettings.get(payload.key);
            const nextRow: InMemoryAppSettingRow = {
              key: payload.key,
              value: structuredClone(payload.value),
              is_public: payload.is_public,
              updated_by: payload.updated_by,
              created_at: existing?.created_at ?? payload.updated_at,
              updated_at: payload.updated_at,
            };
            appSettings.set(payload.key, nextRow);
            const result = {
              select: (_cols: string) => ({
                single: async () => ({ data: { ...nextRow }, error: null }),
              }),
              then: (resolve: (v: unknown) => void) =>
                Promise.resolve({ data: nextRow, error: null }).then(resolve),
            };
            return result;
          },
          delete: () => ({
            eq: async (_col: string, keyVal: string) => {
              appSettings.delete(keyVal);
              return { data: null, error: null };
            },
          }),
        };
      }

      if (table === "audit_logs") {
        return {
          insert: (payload: Record<string, unknown>) => ({
            select: () => ({
              single: async () => {
                if (failAuditInsert) {
                  return {
                    data: null,
                    error: { message: "audit_logs write blocked", code: "42501" },
                  };
                }
                const row = {
                  id: `audit-${auditLogs.length + 1}`,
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
          select: (_cols: string) => ({
            in: async (_col: string, ids: string[]) => ({
              data: ids
                .map((id) => profiles.get(id))
                .filter((p): p is Record<string, unknown> => Boolean(p))
                .map((p) => ({ id: p.id, email: p.email })),
              error: null,
            }),
          }),
          upsert: (payload: Record<string, unknown>) => {
            const id = String(payload.id);
            profiles.set(id, { ...payload });
            return {
              select: () => ({
                single: async () => ({ data: { ...payload }, error: null }),
              }),
            };
          },
        };
      }

      return {
        insert: async () => ({ data: null, error: null }),
      };
    },
    rpc: vi.fn(async (fnName: string, params: Record<string, any>) => {
      if (fnName === "sa04_update_app_setting_atomic") {
        if (failAppSettingsRead) {
          return {
            data: {
              ok: false,
              statusCode: 503,
              code: "settings/country-restrictions-unavailable",
              error: "Database error",
            },
            error: null,
          };
        }
        const key = params.p_key;
        const existing = appSettings.get(key) ?? null;
        const expectAbsent = Boolean(params.p_expect_absent);
        const expectedUpdatedAt = params.p_expected_updated_at;

        if (expectAbsent && existing !== null) {
          return {
            data: {
              ok: false,
              statusCode: 409,
              code: "settings/version-conflict",
              error: `Setting '${key}' already exists, expected absent.`,
            },
            error: null,
          };
        }

        if (!expectAbsent && existing !== null && expectedUpdatedAt) {
          if (existing.updated_at !== expectedUpdatedAt) {
            return {
              data: {
                ok: false,
                statusCode: 409,
                code: "settings/version-conflict",
                error: `Version conflict: expected updated_at '${expectedUpdatedAt}', found '${existing.updated_at}'.`,
              },
              error: null,
            };
          }
        }

        if (failAuditInsert) {
          return {
            data: {
              ok: false,
              statusCode: 503,
              code: "admin/audit-write-failed",
              error: "audit_logs write blocked (transaction rolled back)",
            },
            error: null,
          };
        }

        const now = new Date().toISOString();
        const nextRow: InMemoryAppSettingRow = {
          key,
          value: structuredClone(params.p_value),
          is_public: Boolean(params.p_is_public),
          updated_by: params.p_actor_user_id,
          created_at: existing?.created_at ?? now,
          updated_at: now,
        };
        appSettings.set(key, nextRow);

        const auditId = `audit-${auditLogs.length + 1}`;
        auditLogs.push({
          id: auditId,
          actor_user_id: params.p_actor_user_id,
          event_type: "admin.settings.update",
          resource_type: "app_settings",
          resource_id: key,
          severity: "info",
          metadata: { reason: params.p_reason, settingKey: key },
          created_at: now,
        });

        return {
          data: {
            ok: true,
            setting: { ...nextRow },
            auditEventId: auditId,
          },
          error: null,
        };
      }
      return { data: null, error: { message: `Unknown RPC function ${fnName}` } };
    }),
  } as any;

  const tokenDirectory = new Map<
    string,
    {
      id: string;
      email: string;
      emailConfirmedAt: string | null;
      profile: {
        id: string;
        email: string;
        name: string;
        role: "super_admin" | "admin" | "client" | "guest" | "demo";
        status: "active" | "suspended";
        accountType: "enterprise" | "basic" | "pro" | "team";
        subscriptionPlan: "lifetime" | "monthly" | "yearly" | "trial";
      };
    }
  >();

  const registerToken = (
    sub: string,
    email: string,
    role: "super_admin" | "admin" | "client",
    status: "active" | "suspended",
    emailConfirmedAt: string | null
  ) => {
    const token = makeFakeSupabaseJwt(sub, email);
    tokenDirectory.set(token, {
      id: sub,
      email,
      emailConfirmedAt,
      profile: {
        id: sub,
        email,
        name: email,
        role,
        status,
        accountType: role === "super_admin" ? "enterprise" : "pro",
        subscriptionPlan: role === "super_admin" ? "lifetime" : "yearly",
      },
    });
    return token;
  };

  const superAdminToken = registerToken(
    SUPER_ADMIN_UUID,
    SUPER_ADMIN_EMAIL,
    "super_admin",
    "active",
    "2026-11-20T08:00:00.000Z"
  );
  const staffAdminToken = registerToken(
    STAFF_ADMIN_UUID,
    "staff@orthogonal.dz",
    "admin",
    "active",
    "2026-11-20T08:00:00.000Z"
  );
  const clientToken = registerToken(
    CLIENT_UUID,
    "client@orthogonal.fr",
    "client",
    "active",
    "2026-11-20T08:00:00.000Z"
  );
  const unconfirmedSaToken = registerToken(
    UNCONFIRMED_SUPER_ADMIN_UUID,
    "unconfirmed@orthogonal.dz",
    "super_admin",
    "active",
    null
  );
  const suspendedSaToken = registerToken(
    SUSPENDED_SUPER_ADMIN_UUID,
    "suspended@orthogonal.dz",
    "super_admin",
    "suspended",
    "2026-11-20T08:00:00.000Z"
  );

  const authGateway: SupabaseServerAuthGateway = {
    verifyAccessTokenAndGetUser: async (accessToken: string) => {
      const entry = tokenDirectory.get(accessToken);
      if (!entry) return null;
      return {
        id: entry.id,
        email: entry.email,
        email_confirmed_at: entry.emailConfirmedAt,
      };
    },
    findProfileByUserId: async (userId: string) => {
      for (const entry of tokenDirectory.values()) {
        if (entry.id === userId) {
          return {
            id: entry.profile.id,
            email: entry.profile.email,
            name: entry.profile.name,
            role: entry.profile.role,
            status: entry.profile.status,
            account_type: entry.profile.accountType,
            subscription_plan: entry.profile.subscriptionPlan,
          };
        }
      }
      return null;
    },
  };

  const pendingOrderRepository: PendingOrderRepository = {
    createPendingOrder: vi.fn(async (input) => {
      const orderId = `ORD_${
        input.provider === "slickpay_baridimob" ? "SLICKPAY" : "PADDLE"
      }_${String(createdOrders.length + 1).padStart(32, "0")}`;
      const order = {
        id: orderId,
        orderId,
        userId: input.verifiedUserUid,
        userUid: input.verifiedUserUid,
        userEmail: input.verifiedUserEmail,
        userName: input.userName ?? "",
        company: input.company ?? "",
        country: input.country ?? "",
        countryCode: input.countryCode,
        city: input.city ?? "",
        plan: input.plan,
        accountType: input.plan,
        billingCycle: input.billingCycle,
        amount: input.amount,
        currency: input.currency,
        provider: input.provider,
        status: "pending" as const,
        associationStatus: "unassociated" as const,
        createdAt: new Date().toISOString(),
      };
      createdOrders.push(order);
      return order;
    }),
    getOrderById: async () => null,
    findOrderByProviderTransactionId: async () => null,
    associateOrderWithLeaseFencing: async () => ({
      ok: false as const,
      statusCode: 409 as const,
      code: "LEASE_CONFLICT" as const,
      error: "Not used in SA-04 tests",
    }),
    recordOrderTransactionAssociation: async () => null,
  };

  return {
    appSettings,
    auditLogs,
    createdAuthUsers,
    createdOrders,
    adminClient,
    authGateway,
    pendingOrderRepository,
    superAdminToken,
    staffAdminToken,
    clientToken,
    unconfirmedSaToken,
    suspendedSaToken,
    setFailAppSettingsRead: (flag: boolean) => {
      failAppSettingsRead = flag;
    },
    setFailAuditInsert: (flag: boolean) => {
      failAuditInsert = flag;
    },
    reset,
  };
}

describe("SA-04 LOT 02 — Settings Management, Country Restrictions & Portability", () => {
  const env = createSa04InMemoryEnv();
  let startedServer: StartedPdiServer;
  let baseUrl: string;

  beforeAll(async () => {
    startedServer = await startServer({
      host: "127.0.0.1",
      port: 0,
      attachFrontend: false,
      env: {
        NODE_ENV: "development",
        PDI_ENV: "development",
        VITE_PDI_ENV: "development",
        SUPABASE_URL: TEST_SUPABASE_URL,
        SUPABASE_SECRET_KEY: ["sb", "_secret", "_sa04_test_suite_key"].join(""),
      },
      dependencies: {
        supabaseAdminClient: env.adminClient,
        supabaseAuthGateway: env.authGateway,
        pendingOrderRepository: env.pendingOrderRepository,
      },
    });
    baseUrl = `http://127.0.0.1:${startedServer.port}`;
  });

  afterAll(async () => {
    await startedServer.close();
  });

  beforeEach(() => {
    env.reset();
    vi.clearAllMocks();
  });

  // =========================================================================
  // 1. AUTORISATION STRICTE DES ROUTES SETTINGS ADMIN
  // =========================================================================
  describe("9.1 Autorisation stricte GET/PUT /api/admin/supabase/settings", () => {
    it("refuse tout appel non authentifié (401), non-super_admin (403) et super_admin non confirmé/suspendu (403)", async () => {
      const validPayload = {
        value: cloneDefaultCountryRestrictionsValue(),
        isPublic: true,
      };

      // Non authentifié -> 401
      const unauthGet = await fetch(`${baseUrl}/api/admin/supabase/settings`);
      expect(unauthGet.status).toBe(401);

      const unauthPut = await fetch(
        `${baseUrl}/api/admin/supabase/settings/country_restrictions`,
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(validPayload),
        }
      );
      expect(unauthPut.status).toBe(401);

      // Rôles non autorisés + super_admin non confirmé / suspendu -> 403
      for (const token of [
        env.clientToken,
        env.staffAdminToken,
        env.unconfirmedSaToken,
        env.suspendedSaToken,
      ]) {
        const resGet = await fetch(`${baseUrl}/api/admin/supabase/settings`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        expect(resGet.status).toBe(403);

        const resPut = await fetch(
          `${baseUrl}/api/admin/supabase/settings/country_restrictions`,
          {
            method: "PUT",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify(validPayload),
          }
        );
        expect(resPut.status).toBe(403);
      }
      expect(env.appSettings.size).toBe(0);
    });

    it("refuse toute surcharge client de l'acteur (actorUserId, x-pdi-actor-id) avec HTTP 403", async () => {
      const resBodyOverride = await fetch(
        `${baseUrl}/api/admin/supabase/settings/country_restrictions`,
        {
          method: "PUT",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${env.superAdminToken}`,
          },
          body: JSON.stringify({
            actorUserId: CLIENT_UUID,
            value: cloneDefaultCountryRestrictionsValue(),
          }),
        }
      );
      expect(resBodyOverride.status).toBe(403);
      const bodyJson = (await resBodyOverride.json()) as { code?: string };
      expect([
        "admin/forbidden-permission-bypass",
        "admin/forbidden-client-actor-override",
      ]).toContain(bodyJson.code);

      const resHeaderOverride = await fetch(
        `${baseUrl}/api/admin/supabase/settings/country_restrictions`,
        {
          method: "PUT",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${env.superAdminToken}`,
            "x-pdi-actor-id": CLIENT_UUID,
          },
          body: JSON.stringify({
            value: cloneDefaultCountryRestrictionsValue(),
          }),
        }
      );
      expect(resHeaderOverride.status).toBe(403);
      expect(env.appSettings.size).toBe(0);
    });
  });

  // =========================================================================
  // 2. GESTION SETTINGS (WHITELIST, VALIDATION STRICTE, SECRETS, AUDIT FAIL-CLOSED)
  // =========================================================================
  describe("9.2 Whitelist Settings, validation stricte, rejet secrets & audit fail-closed", () => {
    it("autorise uniquement les clés whitelistées et refuse toute clé inconnue ou champ géré par le serveur", async () => {
      expect(SA04_ALLOWED_SETTINGS_KEYS).toEqual(["country_restrictions"]);

      const unknownKeyRes = await fetch(
        `${baseUrl}/api/admin/supabase/settings/arbitrary_secret_key`,
        {
          method: "PUT",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${env.superAdminToken}`,
          },
          body: JSON.stringify({
            value: cloneDefaultCountryRestrictionsValue(),
          }),
        }
      );
      expect(unknownKeyRes.status).toBe(400);
      expect(((await unknownKeyRes.json()) as { code: string }).code).toBe(
        "settings/unsupported-setting-key"
      );

      // Rejet des champs gérés côté serveur (updatedBy, updatedAt, createdAt)
      for (const forbiddenField of ["updatedBy", "updated_by", "createdAt", "updatedAt"]) {
        const res = await fetch(
          `${baseUrl}/api/admin/supabase/settings/country_restrictions`,
          {
            method: "PUT",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${env.superAdminToken}`,
            },
            body: JSON.stringify({
              [forbiddenField]: CLIENT_UUID,
              value: cloneDefaultCountryRestrictionsValue(),
            }),
          }
        );
        expect(res.status).toBe(400);
        expect(((await res.json()) as { code: string }).code).toBe(
          "settings/forbidden-server-managed-field"
        );
      }
    });

    it("rejette les propriétés inconnues, coercitions silencieuses, doublons ISO et incohérences passerelle/devise", () => {
      const baseCountries = cloneDefaultCountryRestrictionsValue().countries;

      // Propriété inconnue au niveau racine
      const unknownRoot = validateCountryRestrictionsValue({
        version: 1,
        countries: baseCountries,
        extraDangerousFlag: true,
      });
      expect(unknownRoot.ok).toBe(false);

      // Coercition silencieuse sur allowed ("true" au lieu de boolean)
      const coercedAllowed = validateCountryRestrictionsValue({
        version: 1,
        countries: [{ ...baseCountries[0], allowed: "true" as unknown as boolean }],
      });
      expect(coercedAllowed.ok).toBe(false);

      // Doublon ISO insensible à la casse ("fr" + "FR")
      const duplicateIso = validateCountryRestrictionsValue({
        version: 1,
        countries: [
          baseCountries[1],
          { ...baseCountries[1], code: "fr" },
        ],
      });
      expect(duplicateIso.ok).toBe(false);
      if (isSa04ValidationFailure(duplicateIso)) {
        expect(duplicateIso.code).toBe("settings/duplicate-country-code");
      }

      // Incohérence slickpay_baridimob + EUR
      const badGatewayCurrency = validateCountryRestrictionsValue({
        version: 1,
        countries: [
          {
            ...baseCountries[1],
            paymentGateway: "slickpay_baridimob",
            currency: "EUR",
            currencySymbol: "€",
          },
        ],
      });
      expect(badGatewayCurrency.ok).toBe(false);
    });

    it("rejette récursivement tout secret, mot de passe, JWT ou clé sb_secret dans Settings", async () => {
      const dynamicSecret = ["sb", "_secret", "_1234567890abcdef"].join("");
      const base = cloneDefaultCountryRestrictionsValue();

      const resSecretValue = await fetch(
        `${baseUrl}/api/admin/supabase/settings/country_restrictions`,
        {
          method: "PUT",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${env.superAdminToken}`,
          },
          body: JSON.stringify({
            value: {
              version: 1,
              countries: [
                {
                  ...base.countries[0],
                  name: `Algeria ${dynamicSecret}`,
                },
              ],
            },
          }),
        }
      );
      expect(resSecretValue.status).toBe(400);
      expect(((await resSecretValue.json()) as { code: string }).code).toBe(
        "settings/forbidden-sensitive-content"
      );

      const resSecretKey = await fetch(
        `${baseUrl}/api/admin/supabase/settings/country_restrictions`,
        {
          method: "PUT",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${env.superAdminToken}`,
          },
          body: JSON.stringify({
            value: {
              version: 1,
              apiKey: "should-be-blocked",
              countries: base.countries,
            },
          }),
        }
      );
      expect(resSecretKey.status).toBe(400);
      expect(env.appSettings.size).toBe(0);
    });

    it("journalise fail-closed dans public.audit_logs et annule la mutation en cas d'échec d'audit", async () => {
      const initialValue = cloneDefaultCountryRestrictionsValue();

      // 1. Succès initial avec écriture audit_logs
      const okRes = await fetch(
        `${baseUrl}/api/admin/supabase/settings/country_restrictions`,
        {
          method: "PUT",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${env.superAdminToken}`,
          },
          body: JSON.stringify({
            value: initialValue,
            isPublic: true,
            reason: "Initial SA-04 persistence",
          }),
        }
      );
      expect(okRes.status).toBe(200);
      const okBody = (await okRes.json()) as {
        ok: boolean;
        auditRecorded: boolean;
        setting: { sourceStatus: string; updatedBy: string };
      };
      expect(okBody.ok).toBe(true);
      expect(okBody.auditRecorded).toBe(true);
      expect(okBody.setting.sourceStatus).toBe("database");
      expect(okBody.setting.updatedBy).toBe(SUPER_ADMIN_UUID);
      expect(env.auditLogs).toHaveLength(1);
      expect(env.auditLogs[0].event_type).toBe("admin.settings.update");
      expect(env.auditLogs[0].actor_user_id).toBe(SUPER_ADMIN_UUID);

      // 2. Tentative de modification avec panne simulée d'audit_logs -> 503 + rollback compensatoire
      env.setFailAuditInsert(true);
      const modified = {
        version: 1 as const,
        countries: initialValue.countries.map((c) =>
          c.code === "FR" ? { ...c, allowed: false } : c
        ),
      };

      const failRes = await fetch(
        `${baseUrl}/api/admin/supabase/settings/country_restrictions`,
        {
          method: "PUT",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${env.superAdminToken}`,
          },
          body: JSON.stringify({
            value: modified,
            isPublic: true,
          }),
        }
      );
      expect(failRes.status).toBe(503);
      const failBody = (await failRes.json()) as { code: string };
      expect(failBody.code).toBe("admin/audit-write-failed");

      // Rollback vérifié : FR reste allowed=true en base !
      const persistedAfterRollback = env.appSettings.get("country_restrictions")
        ?.value as { countries: Array<{ code: string; allowed: boolean }> };
      const frRow = persistedAfterRollback.countries.find((c) => c.code === "FR");
      expect(frRow?.allowed).toBe(true);
    });
  });

  // =========================================================================
  // 3. DISTINCTION EXPLICITE DES 4 ÉTATS DE COUNTRY RESTRICTIONS
  // =========================================================================
  describe("9.3 Distinction des 4 états (database, default_fallback, invalid_config, source_unavailable)", () => {
    it("distingue explicitement absent (default_fallback), valide (database), invalide (fail-closed) et indisponible (fail-closed)", async () => {
      // État 1 : Absent en base -> default_fallback déterministe
      const absentState = await getCanonicalCountryRestrictionsState(env.adminClient);
      expect(absentState.status).toBe("default_fallback");
      expect(absentState.value?.countries).toHaveLength(PDI_DEFAULT_COUNTRIES.length);
      const blockedKp = await evaluateCountryEligibility(env.adminClient, "KP");
      expect(blockedKp.ok).toBe(false);
      if (isCountryEligibilityFailure(blockedKp)) expect(blockedKp.statusCode).toBe(403);

      // État 2 : Valide en base -> database
      env.appSettings.set("country_restrictions", {
        key: "country_restrictions",
        value: {
          version: 1,
          countries: [
            {
              ...PDI_DEFAULT_COUNTRIES[0],
              allowed: true,
            },
          ],
        },
        is_public: true,
        updated_by: SUPER_ADMIN_UUID,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      });
      const dbState = await getCanonicalCountryRestrictionsState(env.adminClient);
      expect(dbState.status).toBe("database");

      // État 3 : Invalide en base -> invalid_config -> fail-closed 503 (zéro fallback permissif!)
      env.appSettings.set("country_restrictions", {
        key: "country_restrictions",
        value: { version: 1, countries: [{ code: "INVALID_CODE", allowed: "yes" }] },
        is_public: true,
        updated_by: SUPER_ADMIN_UUID,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      });
      const invalidState = await getCanonicalCountryRestrictionsState(env.adminClient);
      expect(invalidState.status).toBe("invalid_config");

      const invalidEligibility = await evaluateCountryEligibility(env.adminClient, "DZ");
      expect(invalidEligibility.ok).toBe(false);
      if (isCountryEligibilityFailure(invalidEligibility)) {
        expect(invalidEligibility.statusCode).toBe(503);
        expect(invalidEligibility.code).toBe("settings/country-restrictions-invalid");
      }

      // État 4 : Indisponible -> source_unavailable -> fail-closed 503
      env.setFailAppSettingsRead(true);
      const unavailableState = await getCanonicalCountryRestrictionsState(env.adminClient);
      expect(unavailableState.status).toBe("source_unavailable");

      const service = createSupabaseSuperAdminSa04Service(env.adminClient);
      await expect(service.listSettings()).rejects.toBeInstanceOf(SupabaseAdminSa04Error);
    });
  });

  // =========================================================================
  // 4. ENFORCEMENT HTTP CONTRE BYPASS CLIENT (REGISTER, ORDERS, PUBLIC COUNTRIES)
  // =========================================================================
  describe("9.4 Enforcement HTTP serveur sur register, orders et /api/public/countries", () => {
    it("applique dynamiquement les changements admin sur /api/public/countries, /api/auth/supabase/register et /api/payments/orders", async () => {
      // 1. Avant sauvegarde admin -> GET /api/public/countries renvoie default_fallback
      const initialPublic = await fetch(`${baseUrl}/api/public/countries`);
      expect(initialPublic.status).toBe(200);
      const initialPublicJson = (await initialPublic.json()) as {
        sourceStatus: string;
        countries: Array<{ code: string; allowed: boolean }>;
      };
      expect(initialPublicJson.sourceStatus).toBe("default_fallback");

      // 2. L'admin bloque FR et ajoute NL (Pays-Bas, paddle, EUR, allowed=true) via PUT
      const baseValue = cloneDefaultCountryRestrictionsValue();
      const updatedCountries = baseValue.countries.map((c) =>
        c.code === "FR" ? { ...c, allowed: false } : c
      );
      updatedCountries.push({
        code: "NL",
        name: "Pays-Bas",
        flag: "🇳🇱",
        phoneCode: "+31",
        currency: "EUR",
        currencySymbol: "€",
        paymentGateway: "paddle",
        allowed: true,
        defaultCities: ["Amsterdam", "Rotterdam"],
      });

      const putRes = await fetch(
        `${baseUrl}/api/admin/supabase/settings/country_restrictions`,
        {
          method: "PUT",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${env.superAdminToken}`,
          },
          body: JSON.stringify({
            value: { version: 1, countries: updatedCountries },
            isPublic: true,
            reason: "Restrict FR and enable NL",
          }),
        }
      );
      expect(putRes.status).toBe(200);

      // 3. GET /api/public/countries reflète immédiatement sourceStatus=database + FR=false + NL=true
      const livePublic = await fetch(`${baseUrl}/api/public/countries`);
      expect(livePublic.status).toBe(200);
      const livePublicJson = (await livePublic.json()) as {
        sourceStatus: string;
        countries: Array<{ code: string; allowed: boolean }>;
      };
      expect(livePublicJson.sourceStatus).toBe("database");
      expect(livePublicJson.countries.find((c) => c.code === "FR")?.allowed).toBe(false);
      expect(livePublicJson.countries.find((c) => c.code === "NL")?.allowed).toBe(true);

      // 4. Bypass client POST /api/auth/supabase/register avec FR (désormais bloqué) -> 403 sans createUser
      const blockedReg = await fetch(`${baseUrl}/api/auth/supabase/register`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: "bypass-fr@orthogonal.fr",
          password: "StrongPassword2026!",
          name: "Bypass User",
          countryCode: "FR",
        }),
      });
      expect(blockedReg.status).toBe(403);
      expect(((await blockedReg.json()) as { code: string }).code).toBe(
        "auth/country-not-allowed"
      );
      expect(env.createdAuthUsers).toHaveLength(0);

      // 5. Inscription valide avec NL -> 201 avec payment_gateway='paddle' et currency='EUR'
      const allowedReg = await fetch(`${baseUrl}/api/auth/supabase/register`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: "engineer-nl@orthogonal.nl",
          password: "StrongPassword2026!",
          name: "Dutch Engineer",
          countryCode: "NL",
          requestedPlan: "pro",
        }),
      });
      expect(allowedReg.status).toBe(201);
      const allowedRegJson = (await allowedReg.json()) as {
        profile: { country_code: string; payment_gateway: string; currency: string };
      };
      expect(allowedRegJson.profile.country_code).toBe("NL");
      expect(allowedRegJson.profile.payment_gateway).toBe("paddle");
      expect(allowedRegJson.profile.currency).toBe("EUR");

      // 6. Bypass client POST /api/payments/orders avec FR (bloqué) -> 403 sans création de commande
      const blockedOrder = await fetch(`${baseUrl}/api/payments/orders`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${env.clientToken}`,
        },
        body: JSON.stringify({
          plan: "pro",
          billingCycle: "yearly",
          countryCode: "FR",
        }),
      });
      expect(blockedOrder.status).toBe(403);
      expect(((await blockedOrder.json()) as { code: string }).code).toBe(
        "payments/country-not-allowed"
      );
      expect(env.createdOrders).toHaveLength(0);

      // 7. Tampering provider/currency sur NL -> 422 rejeté
      const tamperedOrder = await fetch(`${baseUrl}/api/payments/orders`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${env.clientToken}`,
        },
        body: JSON.stringify({
          plan: "pro",
          billingCycle: "yearly",
          countryCode: "NL",
          provider: "slickpay_baridimob",
        }),
      });
      expect(tamperedOrder.status).toBe(422);
      expect(env.createdOrders).toHaveLength(0);

      // 8. Commande valide sur NL -> 201 EUR / paddle, et sur DZ -> 201 DZD / slickpay_baridimob
      const nlOrder = await fetch(`${baseUrl}/api/payments/orders`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${env.clientToken}`,
        },
        body: JSON.stringify({
          plan: "pro",
          billingCycle: "yearly",
          countryCode: "NL",
        }),
      });
      expect(nlOrder.status).toBe(201);
      const nlOrderJson = (await nlOrder.json()) as {
        order: { provider: string; currency: string; amount: number; countryCode: string };
      };
      expect(nlOrderJson.order).toMatchObject({
        countryCode: "NL",
        provider: "paddle",
        currency: "EUR",
        amount: 490,
      });

      const dzOrder = await fetch(`${baseUrl}/api/payments/orders`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${env.clientToken}`,
        },
        body: JSON.stringify({
          plan: "pro",
          billingCycle: "yearly",
          countryCode: "DZ",
        }),
      });
      expect(dzOrder.status).toBe(201);
      const dzOrderJson = (await dzOrder.json()) as {
        order: { provider: string; currency: string; amount: number; countryCode: string };
      };
      expect(dzOrderJson.order).toMatchObject({
        countryCode: "DZ",
        provider: "slickpay_baridimob",
        currency: "DZD",
        amount: 49000,
      });
    });

    it("refuse en fail-closed (503) /api/public/countries, register et orders si app_settings est corrompue ou indisponible", async () => {
      // Config corrompue en base
      env.appSettings.set("country_restrictions", {
        key: "country_restrictions",
        value: { broken: true },
        is_public: true,
        updated_by: SUPER_ADMIN_UUID,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      });

      const pubRes = await fetch(`${baseUrl}/api/public/countries`);
      expect(pubRes.status).toBe(503);

      const regRes = await fetch(`${baseUrl}/api/auth/supabase/register`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: "failclosed@orthogonal.dz",
          password: "StrongPassword2026!",
          name: "Fail Closed",
          countryCode: "DZ",
        }),
      });
      expect(regRes.status).toBe(503);

      const orderRes = await fetch(`${baseUrl}/api/payments/orders`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${env.clientToken}`,
        },
        body: JSON.stringify({
          plan: "pro",
          billingCycle: "yearly",
          countryCode: "DZ",
        }),
      });
      expect(orderRes.status).toBe(503);
      expect(env.createdAuthUsers).toHaveLength(0);
      expect(env.createdOrders).toHaveLength(0);
    });
  });

  // =========================================================================
  // 5. INTERFACE SUPER ADMIN (7 ÉTATS), ISOLATION NAVIGATEUR & PORTABILITÉ
  // =========================================================================
  describe("9.5 États UI SA-04, isolation navigateur & portabilité Vercel -> Hostinger KVM 2", () => {
    it("couvre tous les états UI (loading, empty, loaded, forbidden, error) et badges SA-04 sans déborder sur Feedback/Sanity/Clarity", () => {
      expect(SA04_OPERATIONAL_SECTION_IDS).toContain("country_restrictions");
      expect(SA04_OPERATIONAL_SECTION_IDS).toContain("settings");
      expect(SA04_PENDING_DEVELOPMENT_SECTION_IDS).toEqual([
        "feedback",
        "sanity_cms",
        "clarity",
      ]);
      expect(getSupabaseSuperAdminSection("country_restrictions").availability).toBe(
        "operational_sa04"
      );
      expect(getSupabaseSuperAdminSection("settings").availability).toBe(
        "operational_sa04"
      );

      // 1. Loading state
      const loadingHtml = renderToStaticMarkup(
        React.createElement(Sa04SettingsAndCountriesSection, {
          mode: "country_restrictions",
          locale: "en",
          initialLoading: true,
        })
      );
      expect(loadingHtml).toContain('data-testid="sa04-settings-loading"');

      // 2. Empty / absent DB state + loaded
      const defaultData = {
        ok: true as const,
        allowedKeys: ["country_restrictions"] as const,
        hasInvalidConfig: false,
        items: [
          {
            key: "country_restrictions" as const,
            titleEn: "Country Restrictions",
            titleFr: "Restrictions géographiques",
            descriptionEn: "Desc EN",
            descriptionFr: "Desc FR",
            value: cloneDefaultCountryRestrictionsValue(),
            isPublic: true,
            updatedBy: null,
            updatedByEmail: null,
            createdAt: null,
            updatedAt: null,
            sourceStatus: "default_fallback" as const,
            validationError: null,
            schemaVersion: 1 as const,
          },
        ],
      };
      const loadedEmptyHtml = renderToStaticMarkup(
        React.createElement(Sa04SettingsAndCountriesSection, {
          mode: "country_restrictions",
          locale: "fr",
          initialData: defaultData,
        })
      );
      expect(loadedEmptyHtml).toContain('data-testid="sa04-settings-empty"');
      expect(loadedEmptyHtml).toContain('data-testid="sa04-settings-loaded"');
      expect(loadedEmptyHtml).toContain('data-testid="sa04-country-row-DZ"');

      // 3. Server error state
      const errHtml = renderToStaticMarkup(
        React.createElement(Sa04SettingsAndCountriesSection, {
          mode: "settings",
          locale: "en",
          initialError: "Database unavailable (503)",
        })
      );
      expect(errHtml).toContain('data-testid="sa04-settings-server-error"');
      expect(errHtml).toContain("Database unavailable (503)");

      // 4. Forbidden state
      const forbiddenHtml = renderToStaticMarkup(
        React.createElement(Sa04SettingsAndCountriesSection, {
          mode: "settings",
          locale: "en",
          canManageSettings: false,
          initialForbidden: true,
        })
      );
      expect(forbiddenHtml).toContain('data-testid="sa04-settings-forbidden"');

      // 5. Panel navigation badge SA-04
      const panelHtml = renderToStaticMarkup(
        React.createElement(PdiSupabaseSuperAdminPanelView, {
          state: {
            loading: false,
            overview: {
              generatedAt: "2026-12-06T03:00:00.000Z",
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
            },
            error: null,
          },
          activeSection: "overview",
          locale: "en",
          onRefresh: () => {},
        })
      );
      expect(panelHtml).toContain('data-section-availability="operational_sa04"');
      expect(panelHtml).toContain("SA-04");
    });

    it("garantit l'isolation navigateur stricte et l'absence de dépendance Vercel dans la logique métier serveur", () => {
      const browserFiles = [
        path.join(ROOT, "src/pdi/superadmin/sa04SettingsFoundation.ts"),
        path.join(ROOT, "src/lib/supabaseSuperAdminSa04Api.ts"),
        path.join(ROOT, "src/pdi/superadmin/Sa04SettingsAndCountriesSection.tsx"),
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

      const portableServerFiles = [
        path.join(ROOT, "src/server/supabaseSuperAdminSa04Service.ts"),
        path.join(ROOT, "src/server/supabaseSuperAdminSa03Service.ts"),
        path.join(ROOT, "src/server/supabaseRepositories.ts"),
        path.join(ROOT, "src/security/payments/pendingOrderRoute.ts"),
      ];

      for (const filePath of portableServerFiles) {
        const src = fs.readFileSync(filePath, "utf8");
        expect(src).not.toContain("@vercel");
        expect(src).not.toContain("process.env.VERCEL");
        expect(src).not.toContain("vercelHandler");
        expect(src).not.toContain("firebase-admin");
      }
    });
  });

  // =========================================================================
  // 6. TESTS D'INTÉGRATION POSTGRESQL RÉELS (PGLITE WASM 18.7) — SA-04 FIX-01 R6
  // Note : preuve locale complémentaire ; ne remplace pas PostgreSQL 17 natif.
  // =========================================================================
  describe("9.6 PostgreSQL réel local (PGlite WASM 18.7) — Migration R6, search_path minimal, ACL Fail-Closed, JSONB & Atomicité", () => {
    const MIGRATION_PATH = path.join(
      ROOT,
      "docs/migrations/SA-04_LOT02_FIX01_ATOMIC_SETTINGS_AND_CONCURRENCY.sql"
    );

    async function createBootstrappedSa04Pg(): Promise<PGlite> {
      const db = new PGlite();
      await db.exec(`
        CREATE ROLE anon NOLOGIN;
        CREATE ROLE authenticated NOLOGIN;
        CREATE ROLE service_role NOLOGIN BYPASSRLS;
        CREATE ROLE authenticator NOINHERIT NOLOGIN;
        GRANT anon, authenticated, service_role TO authenticator;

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
        await db.exec(sql);
      }

      await setPgSession(db, "service_role", null);
      await db.exec(`
        INSERT INTO auth.users (id, email, email_confirmed_at) VALUES
          ('${SUPER_ADMIN_UUID}', '${SUPER_ADMIN_EMAIL}', now()),
          ('${STAFF_ADMIN_UUID}', 'staff@orthogonal.dz', now()),
          ('${CLIENT_UUID}', 'client@orthogonal.fr', now()),
          ('${UNCONFIRMED_SUPER_ADMIN_UUID}', 'unconfirmed@orthogonal.dz', NULL),
          ('${SUSPENDED_SUPER_ADMIN_UUID}', 'suspended@orthogonal.dz', now());

        INSERT INTO public.profiles (id, email, name, role, status, account_type, subscription_plan) VALUES
          ('${SUPER_ADMIN_UUID}', '${SUPER_ADMIN_EMAIL}', 'Primary Super Admin', 'super_admin', 'active', 'enterprise', 'lifetime'),
          ('${STAFF_ADMIN_UUID}', 'staff@orthogonal.dz', 'Staff Admin', 'admin', 'active', 'pro', 'yearly'),
          ('${CLIENT_UUID}', 'client@orthogonal.fr', 'Client User', 'client', 'active', 'pro', 'yearly'),
          ('${UNCONFIRMED_SUPER_ADMIN_UUID}', 'unconfirmed@orthogonal.dz', 'Unconfirmed SA', 'super_admin', 'active', 'enterprise', 'yearly'),
          ('${SUSPENDED_SUPER_ADMIN_UUID}', 'suspended@orthogonal.dz', 'Suspended SA', 'super_admin', 'suspended', 'enterprise', 'yearly');
      `);

      return db;
    }

    async function setPgSession(
      db: PGlite,
      role: "anon" | "authenticated" | "service_role",
      uid: string | null,
      jwtRoleClaim: string = role
    ) {
      await db.query("SELECT set_config('request.jwt.claim.role', $1, false)", [jwtRoleClaim]);
      await db.query("SELECT set_config('request.jwt.claim.sub', $1, false)", [uid ?? ""]);
      if (role === "service_role") {
        await db.exec("RESET ROLE;");
      } else if (role === "authenticated") {
        await db.exec("SET ROLE authenticated;");
      } else {
        await db.exec("SET ROLE anon;");
      }
    }

    function extractPostDdlVerificationSql(migrationSql: string): string {
      const marker = "-- 3. AUTO-VÉRIFICATION TRANSACTIONNELLE POST-DDL AVANT COMMIT";
      const idx = migrationSql.indexOf(marker);
      if (idx === -1) {
        throw new Error("Missing Section 3 verification block in migration SQL");
      }
      const afterMarker = migrationSql.slice(idx);
      const commitIdx = afterMarker.lastIndexOf("COMMIT;");
      return (commitIdx === -1 ? afterMarker : afterMarker.slice(0, commitIdx)).trim();
    }

    let db: PGlite;
    let migrationSql: string;
    let verificationBlockSql: string;

    beforeAll(async () => {
      migrationSql = fs.readFileSync(MIGRATION_PATH, "utf8");
      verificationBlockSql = extractPostDdlVerificationSql(migrationSql);
      db = await createBootstrappedSa04Pg();
      // Exécution initiale + ré-exécution idempotente de SA-04_LOT02_FIX01 R5
      await db.exec(migrationSql);
      await db.exec(migrationSql);
    }, 30_000);

    afterAll(async () => {
      if (db) {
        await db.close();
      }
    });

    beforeEach(async () => {
      await setPgSession(db, "service_role", null);
      await db.exec("DELETE FROM public.audit_logs;");
      await db.exec("DELETE FROM public.app_settings;");
    });

    it("vérifie les attributs PostgreSQL (SECURITY DEFINER, search_path, proacl non-null, RLS inchangé) et interdit PUBLIC/anon/authenticated", async () => {
      expect(migrationSql).not.toMatch(/EXCEPTION\s+WHEN\s+OTHERS\s+THEN\s+NULL/i);

      const procRes = await db.query<{
        prosecdef: boolean;
        proconfig: string[];
        proacl: string | null;
        identity_args: string;
      }>(`
        SELECT
          p.prosecdef,
          p.proconfig,
          p.proacl::text AS proacl,
          pg_catalog.pg_get_function_identity_arguments(p.oid) AS identity_args
        FROM pg_catalog.pg_proc p
        JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public'
          AND p.proname = 'sa04_update_app_setting_atomic';
      `);
      expect(procRes.rows).toHaveLength(1);
      expect(procRes.rows[0].prosecdef).toBe(true);
      expect(procRes.rows[0].proconfig).toEqual(["search_path=pg_catalog, pg_temp"]);
      expect(procRes.rows[0].proacl).not.toBeNull();

      const aclRes = await db.query<{
        grantee_oid: number;
        grantee_name: string | null;
        privilege_type: string;
        is_grantable: boolean;
      }>(`
        SELECT
          a.grantee::integer AS grantee_oid,
          CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE r.rolname END AS grantee_name,
          a.privilege_type,
          a.is_grantable
        FROM pg_catalog.pg_proc p
        JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
        CROSS JOIN LATERAL pg_catalog.aclexplode(COALESCE(p.proacl, pg_catalog.acldefault('f', p.proowner))) AS a
        LEFT JOIN pg_catalog.pg_roles r ON r.oid = a.grantee
        WHERE n.nspname = 'public'
          AND p.proname = 'sa04_update_app_setting_atomic'
        ORDER BY grantee_oid;
      `);

      const grantees = aclRes.rows.map((r) => r.grantee_name);
      expect(grantees).not.toContain("PUBLIC");
      expect(grantees).not.toContain("anon");
      expect(grantees).not.toContain("authenticated");
      expect(grantees).not.toContain("authenticator");
      const serviceAcl = aclRes.rows.find((r) => r.grantee_name === "service_role");
      expect(serviceAcl).toBeDefined();
      expect(serviceAcl?.privilege_type).toBe("EXECUTE");
      expect(serviceAcl?.is_grantable).toBe(false);

      const effRes = await db.query<{
        anon_exec: boolean;
        auth_exec: boolean;
        service_exec: boolean;
      }>(`
        SELECT
          pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_exec,
          pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth_exec,
          pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') AS service_exec
        FROM pg_catalog.pg_proc p
        JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public' AND p.proname = 'sa04_update_app_setting_atomic';
      `);
      expect(effRes.rows[0]).toEqual({
        anon_exec: false,
        auth_exec: false,
        service_exec: true,
      });

      const validPayload = JSON.stringify(cloneDefaultCountryRestrictionsValue());

      // Exécution réelle sous anon -> permission denied
      await setPgSession(db, "anon", null);
      await expect(
        db.query(
          "SELECT public.sa04_update_app_setting_atomic($1::uuid, 'country_restrictions', $2::jsonb)",
          [SUPER_ADMIN_UUID, validPayload]
        )
      ).rejects.toThrow(/permission denied/i);

      // Exécution réelle sous authenticated (même avec claim JWT spoofé 'service_role') -> permission denied
      await setPgSession(db, "authenticated", SUPER_ADMIN_UUID, "service_role");
      await expect(
        db.query(
          "SELECT public.sa04_update_app_setting_atomic($1::uuid, 'country_restrictions', $2::jsonb)",
          [SUPER_ADMIN_UUID, validPayload]
        )
      ).rejects.toThrow(/permission denied/i);

      // Exécution sans rôle PG restreint mais claim JWT 'authenticated' -> erreur 42501 interne
      await setPgSession(db, "service_role", SUPER_ADMIN_UUID, "authenticated");
      await expect(
        db.query(
          "SELECT public.sa04_update_app_setting_atomic($1::uuid, 'country_restrictions', $2::jsonb)",
          [SUPER_ADMIN_UUID, validPayload]
        )
      ).rejects.toThrow(/strictly restricted to service_role/i);
    });

    it("échoue en fail-closed si PUBLIC/anon/authenticated/role-inattendu/WITH GRANT OPTION ou escalade NOINHERIT/INHERIT est présent", async () => {
      const isoDb = await createBootstrappedSa04Pg();
      try {
        await isoDb.exec(migrationSql);

        const scenarios: Array<{ label: string; sql: string; cleanupSql: string }> = [
          {
            label: "GRANT EXECUTE TO PUBLIC",
            sql: "GRANT EXECUTE ON FUNCTION public.sa04_update_app_setting_atomic(uuid, text, jsonb, boolean, text, timestamptz, jsonb, boolean, boolean) TO PUBLIC;",
            cleanupSql: "REVOKE EXECUTE ON FUNCTION public.sa04_update_app_setting_atomic(uuid, text, jsonb, boolean, text, timestamptz, jsonb, boolean, boolean) FROM PUBLIC;",
          },
          {
            label: "GRANT EXECUTE TO authenticated",
            sql: "GRANT EXECUTE ON FUNCTION public.sa04_update_app_setting_atomic(uuid, text, jsonb, boolean, text, timestamptz, jsonb, boolean, boolean) TO authenticated;",
            cleanupSql: "REVOKE EXECUTE ON FUNCTION public.sa04_update_app_setting_atomic(uuid, text, jsonb, boolean, text, timestamptz, jsonb, boolean, boolean) FROM authenticated;",
          },
          {
            label: "GRANT EXECUTE TO authenticator (unexpected grantee)",
            sql: "GRANT EXECUTE ON FUNCTION public.sa04_update_app_setting_atomic(uuid, text, jsonb, boolean, text, timestamptz, jsonb, boolean, boolean) TO authenticator;",
            cleanupSql: "REVOKE EXECUTE ON FUNCTION public.sa04_update_app_setting_atomic(uuid, text, jsonb, boolean, text, timestamptz, jsonb, boolean, boolean) FROM authenticator;",
          },
          {
            label: "GRANT service_role TO authenticated WITH INHERIT FALSE (SET ROLE escalation)",
            sql: "GRANT service_role TO authenticated WITH INHERIT FALSE, SET TRUE;",
            cleanupSql: "REVOKE service_role FROM authenticated;",
          },
          {
            label: "GRANT service_role TO anon WITH INHERIT TRUE",
            sql: "GRANT service_role TO anon WITH INHERIT TRUE;",
            cleanupSql: "REVOKE service_role FROM anon;",
          },
          {
            label: "GRANT EXECUTE TO service_role WITH GRANT OPTION",
            sql: "GRANT EXECUTE ON FUNCTION public.sa04_update_app_setting_atomic(uuid, text, jsonb, boolean, text, timestamptz, jsonb, boolean, boolean) TO service_role WITH GRANT OPTION;",
            cleanupSql:
              "REVOKE GRANT OPTION FOR EXECUTE ON FUNCTION public.sa04_update_app_setting_atomic(uuid, text, jsonb, boolean, text, timestamptz, jsonb, boolean, boolean) FROM service_role;",
          },
          {
            label: "ALTER FUNCTION SET search_path = pg_catalog, public, auth (widened search_path)",
            sql: "ALTER FUNCTION public.sa04_update_app_setting_atomic(uuid, text, jsonb, boolean, text, timestamptz, jsonb, boolean, boolean) SET search_path = pg_catalog, public, auth;",
            cleanupSql:
              "ALTER FUNCTION public.sa04_update_app_setting_atomic(uuid, text, jsonb, boolean, text, timestamptz, jsonb, boolean, boolean) SET search_path = pg_catalog, pg_temp;",
          },
          {
            label: "ALTER FUNCTION SET search_path = pg_temp, pg_catalog (pg_temp before pg_catalog)",
            sql: "ALTER FUNCTION public.sa04_update_app_setting_atomic(uuid, text, jsonb, boolean, text, timestamptz, jsonb, boolean, boolean) SET search_path = pg_temp, pg_catalog;",
            cleanupSql:
              "ALTER FUNCTION public.sa04_update_app_setting_atomic(uuid, text, jsonb, boolean, text, timestamptz, jsonb, boolean, boolean) SET search_path = pg_catalog, pg_temp;",
          },
          {
            label: "ALTER FUNCTION RESET search_path (unpinned search_path)",
            sql: "ALTER FUNCTION public.sa04_update_app_setting_atomic(uuid, text, jsonb, boolean, text, timestamptz, jsonb, boolean, boolean) RESET search_path;",
            cleanupSql:
              "ALTER FUNCTION public.sa04_update_app_setting_atomic(uuid, text, jsonb, boolean, text, timestamptz, jsonb, boolean, boolean) SET search_path = pg_catalog, pg_temp;",
          },
        ];

        for (const scenario of scenarios) {
          await isoDb.exec(scenario.sql);
          await expect(
            isoDb.exec(verificationBlockSql),
            `Expected fail-closed verification error for: ${scenario.label}`
          ).rejects.toThrow(/SA-04 FIX-01 R6 VERIFICATION FAILED/i);
          await isoDb.exec(scenario.cleanupSql);
          // Confirmer que la vérification repasse après nettoyage
          await isoDb.exec(verificationBlockSql);
        }

        // Tester proacl IS NULL (ACL par défaut PostgreSQL = EXECUTE pour PUBLIC)
        const fnCreateStart = migrationSql.indexOf(
          "CREATE OR REPLACE FUNCTION public.sa04_update_app_setting_atomic"
        );
        const fnCreateEnd = migrationSql.indexOf(
          "REVOKE ALL ON FUNCTION public.sa04_update_app_setting_atomic"
        );
        const fnOnlySql = migrationSql.slice(fnCreateStart, fnCreateEnd).trim();
        await isoDb.exec(
          "DROP FUNCTION public.sa04_update_app_setting_atomic(uuid, text, jsonb, boolean, text, timestamptz, jsonb, boolean, boolean);"
        );
        await isoDb.exec(fnOnlySql);
        await expect(
          isoDb.exec(verificationBlockSql),
          "Expected fail-closed verification error when proacl IS NULL"
        ).rejects.toThrow(/proacl is NULL/i);
      } finally {
        await isoDb.close();
      }
    }, 30_000);

    it("valide séquentiellement tout payload JSONB malformé sans lever d'exception SQL brute (FIX B)", async () => {
      await setPgSession(db, "service_role", null);
      const baseCountries = cloneDefaultCountryRestrictionsValue().countries;
      const validDz = baseCountries[0];

      const malformedPayloads: Array<{ label: string; payload: unknown }> = [
        { label: "null payload", payload: null },
        { label: "array root", payload: [validDz] },
        { label: "scalar root", payload: "bad" },
        { label: "unknown root key", payload: { version: 1, countries: [validDz], extra: true } },
        { label: "missing version", payload: { countries: [validDz] } },
        { label: "string version", payload: { version: "1", countries: [validDz] } },
        { label: "decimal version", payload: { version: 1.5, countries: [validDz] } },
        { label: "boolean version", payload: { version: true, countries: [validDz] } },
        { label: "null version", payload: { version: null, countries: [validDz] } },
        { label: "countries object", payload: { version: 1, countries: {} } },
        { label: "countries empty", payload: { version: 1, countries: [] } },
        { label: "country scalar element", payload: { version: 1, countries: [123] } },
        { label: "unknown country key", payload: { version: 1, countries: [{ ...validDz, hack: 1 }] } },
        { label: "lowercase code", payload: { version: 1, countries: [{ ...validDz, code: "dz" }] } },
        { label: "duplicate code", payload: { version: 1, countries: [validDz, validDz] } },
        { label: "numeric name", payload: { version: 1, countries: [{ ...validDz, name: 123 }] } },
        { label: "empty name", payload: { version: 1, countries: [{ ...validDz, name: "   " }] } },
        { label: "numeric phoneCode", payload: { version: 1, countries: [{ ...validDz, phoneCode: 213 }] } },
        { label: "invalid currency", payload: { version: 1, countries: [{ ...validDz, currency: 978 }] } },
        { label: "mismatched currencySymbol", payload: { version: 1, countries: [{ ...validDz, currencySymbol: "€" }] } },
        { label: "inconsistent gateway/currency", payload: { version: 1, countries: [{ ...validDz, paymentGateway: "paddle" }] } },
        { label: "coerced string allowed", payload: { version: 1, countries: [{ ...validDz, allowed: "true" }] } },
        { label: "defaultCities number", payload: { version: 1, countries: [{ ...validDz, defaultCities: 123 }] } },
        { label: "defaultCities null", payload: { version: 1, countries: [{ ...validDz, defaultCities: null }] } },
        { label: "defaultCities empty array", payload: { version: 1, countries: [{ ...validDz, defaultCities: [] }] } },
        { label: "defaultCities numeric element", payload: { version: 1, countries: [{ ...validDz, defaultCities: [123] }] } },
        { label: "defaultCities null element", payload: { version: 1, countries: [{ ...validDz, defaultCities: [null] }] } },
        { label: "defaultCities empty string", payload: { version: 1, countries: [{ ...validDz, defaultCities: ["  "] }] } },
        { label: "defaultCities case-insensitive duplicate", payload: { version: 1, countries: [{ ...validDz, defaultCities: ["Algiers", "algiers"] }] } },
      ];

      for (const item of malformedPayloads) {
        const res = await db.query<{ res: { ok: boolean; statusCode: number; code: string } }>(
          "SELECT public.sa04_update_app_setting_atomic($1::uuid, 'country_restrictions', $2::jsonb, true, 'bad payload test') AS res",
          [SUPER_ADMIN_UUID, item.payload === null ? null : JSON.stringify(item.payload)]
        );
        expect(res.rows[0].res.ok, `Expected rejection for ${item.label}`).toBe(false);
        expect(res.rows[0].res.statusCode, `Expected 400 for ${item.label}`).toBe(400);
        expect(res.rows[0].res.code, `Expected settings/invalid-payload for ${item.label}`).toBe(
          "settings/invalid-payload"
        );
      }

      const counts = await db.query<{ settings_cnt: number; audit_cnt: number }>(`
        SELECT
          (SELECT count(*)::integer FROM public.app_settings) AS settings_cnt,
          (SELECT count(*)::integer FROM public.audit_logs) AS audit_cnt;
      `);
      expect(counts.rows[0]).toEqual({ settings_cnt: 0, audit_cnt: 0 });
    });

    it("garantit l'atomicité PostgreSQL app_settings + audit_logs, le contrôle de concurrence optimiste (409) et le ROLLBACK réel si audit_logs échoue", async () => {
      await setPgSession(db, "service_role", null);
      const initialVal = cloneDefaultCountryRestrictionsValue();

      // 1. Acteurs non autorisés rejetés (403) sans aucune écriture
      for (const badActorId of [
        null,
        CLIENT_UUID,
        STAFF_ADMIN_UUID,
        UNCONFIRMED_SUPER_ADMIN_UUID,
        SUSPENDED_SUPER_ADMIN_UUID,
      ]) {
        const deniedRes = await db.query<{ res: { ok: boolean; statusCode: number; code: string } }>(
          "SELECT public.sa04_update_app_setting_atomic($1::uuid, 'country_restrictions', $2::jsonb, true, 'actor check') AS res",
          [badActorId, JSON.stringify(initialVal)]
        );
        expect(deniedRes.rows[0].res.ok).toBe(false);
        expect(deniedRes.rows[0].res.statusCode).toBe(403);
        expect(deniedRes.rows[0].res.code).toBe("admin/unverified-actor-session");
      }

      // 2. Création initiale (default_fallback -> database)
      const createRes = await db.query<{
        res: {
          ok: boolean;
          statusCode: number;
          previousSourceStatus: string;
          auditEventId: string;
          setting: { key: string; updated_at: string; is_public: boolean; updated_by: string };
        };
      }>(
        "SELECT public.sa04_update_app_setting_atomic($1::uuid, 'country_restrictions', $2::jsonb, true, 'Initial SA-04 R5 write', NULL, NULL, NULL, true) AS res",
        [SUPER_ADMIN_UUID, JSON.stringify(initialVal)]
      );
      expect(createRes.rows[0].res.ok).toBe(true);
      expect(createRes.rows[0].res.statusCode).toBe(200);
      expect(createRes.rows[0].res.previousSourceStatus).toBe("default_fallback");
      expect(createRes.rows[0].res.setting.updated_by).toBe(SUPER_ADMIN_UUID);

      const firstUpdatedAt = createRes.rows[0].res.setting.updated_at;

      // 3. Conflit de concurrence si p_expect_absent=true ou expected_updated_at obsolète -> 409
      const conflictAbsent = await db.query<{ res: { ok: boolean; statusCode: number; code: string } }>(
        "SELECT public.sa04_update_app_setting_atomic($1::uuid, 'country_restrictions', $2::jsonb, true, 'race', NULL, NULL, NULL, true) AS res",
        [SUPER_ADMIN_UUID, JSON.stringify(initialVal)]
      );
      expect(conflictAbsent.rows[0].res.statusCode).toBe(409);
      expect(conflictAbsent.rows[0].res.code).toBe("settings/version-conflict");

      const conflictStale = await db.query<{ res: { ok: boolean; statusCode: number; code: string } }>(
        "SELECT public.sa04_update_app_setting_atomic($1::uuid, 'country_restrictions', $2::jsonb, true, 'stale', '2020-01-01T00:00:00Z'::timestamptz, NULL, NULL, false) AS res",
        [SUPER_ADMIN_UUID, JSON.stringify(initialVal)]
      );
      expect(conflictStale.rows[0].res.statusCode).toBe(409);
      expect(conflictStale.rows[0].res.code).toBe("settings/version-conflict");

      // 4. Mise à jour valide avec expected_updated_at exact
      const updatedVal = {
        version: 1 as const,
        countries: initialVal.countries.map((c) =>
          c.code === "FR" ? { ...c, allowed: true } : c
        ),
      };
      const updateRes = await db.query<{
        res: { ok: boolean; statusCode: number; previousSourceStatus: string; setting: { updated_at: string } };
      }>(
        "SELECT public.sa04_update_app_setting_atomic($1::uuid, 'country_restrictions', $2::jsonb, true, 'Enable FR', $3::timestamptz, NULL, NULL, false) AS res",
        [SUPER_ADMIN_UUID, JSON.stringify(updatedVal), firstUpdatedAt]
      );
      expect(updateRes.rows[0].res.ok).toBe(true);
      expect(updateRes.rows[0].res.previousSourceStatus).toBe("database");

      // 5. Simulation d'échec d'écriture dans `public.audit_logs` via trigger PostgreSQL réel -> ROLLBACK total
      await db.exec(`
        CREATE OR REPLACE FUNCTION public.test_fail_audit_insert()
        RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          RAISE EXCEPTION 'Simulated audit_logs failure' USING ERRCODE = '42501';
        END;
        $$;
        CREATE TRIGGER trg_test_fail_audit_insert
        BEFORE INSERT ON public.audit_logs
        FOR EACH ROW EXECUTE FUNCTION public.test_fail_audit_insert();
      `);

      const blockedFrVal = {
        version: 1 as const,
        countries: initialVal.countries.map((c) =>
          c.code === "FR" ? { ...c, allowed: false } : c
        ),
      };

      try {
        await expect(
          db.query(
            "SELECT public.sa04_update_app_setting_atomic($1::uuid, 'country_restrictions', $2::jsonb, true, 'Should rollback', $3::timestamptz, NULL, NULL, false) AS res",
            [SUPER_ADMIN_UUID, JSON.stringify(blockedFrVal), updateRes.rows[0].res.setting.updated_at]
          )
        ).rejects.toThrow(/Simulated audit_logs failure/i);
      } finally {
        await db.exec(`
          DROP TRIGGER IF EXISTS trg_test_fail_audit_insert ON public.audit_logs;
          DROP FUNCTION IF EXISTS public.test_fail_audit_insert();
        `);
      }

      // Vérifier que app_settings est revenu à l'état FR.allowed = true (ROLLBACK atomique réel)
      const persisted = await db.query<{ value: { countries: Array<{ code: string; allowed: boolean }> } }>(
        "SELECT value FROM public.app_settings WHERE key = 'country_restrictions'"
      );
      const frEntry = persisted.rows[0].value.countries.find((c) => c.code === "FR");
      expect(frEntry?.allowed).toBe(true);

      // Le Super Admin principal est intact
      const saRow = await db.query<{ id: string; email: string; role: string; status: string }>(
        "SELECT id, email, role, status FROM public.profiles WHERE id = $1",
        [SUPER_ADMIN_UUID]
      );
      expect(saRow.rows[0]).toEqual({
        id: SUPER_ADMIN_UUID,
        email: SUPER_ADMIN_EMAIL,
        role: "super_admin",
        status: "active",
      });
    });

    it("résiste aux détournements search_path / pg_temp / schémas homonymes, vérifie CREATE sur public/auth et préserve les données préexistantes (R6 FIX A)", async () => {
      await setPgSession(db, "service_role", null);

      // 1. Audit des privilèges CREATE/USAGE sur les schémas `public` et `auth`
      const schemaPrivs = await db.query<{
        schema_name: string;
        role_name: string;
        can_create: boolean;
        can_usage: boolean;
      }>(`
        SELECT
          s AS schema_name,
          r AS role_name,
          pg_catalog.has_schema_privilege(r, s, 'CREATE') AS can_create,
          pg_catalog.has_schema_privilege(r, s, 'USAGE') AS can_usage
        FROM unnest(ARRAY['public', 'auth']) AS s
        CROSS JOIN unnest(ARRAY['public', 'anon', 'authenticated', 'service_role']) AS r
        ORDER BY s, r;
      `);

      for (const row of schemaPrivs.rows) {
        if (row.role_name !== "service_role") {
          expect(
            row.can_create,
            `Unexpected CREATE privilege for ${row.role_name} on schema ${row.schema_name}`
          ).toBe(false);
        }
        if (row.schema_name === "auth") {
          expect(
            row.can_create,
            `Unexpected CREATE privilege for ${row.role_name} on auth schema`
          ).toBe(false);
          if (row.role_name !== "service_role") {
            expect(row.can_usage).toBe(false);
          }
        }
      }

      // 2. Pré-existance d'un autre paramètre hors périmètre SA-04 Lot 02
      await db.exec(`
        INSERT INTO public.app_settings (key, value, is_public)
        VALUES ('unrelated_system_flag', '{"keepMe":true}'::jsonb, false);
      `);

      // 3. Création d'objets homonymes dans `pg_temp` et un schéma non fiable `untrusted_shadow`
      await db.exec(`
        CREATE SCHEMA IF NOT EXISTS untrusted_shadow;
        CREATE TABLE untrusted_shadow.app_settings (
          key text PRIMARY KEY,
          value jsonb,
          is_public boolean,
          updated_by uuid,
          created_at timestamptz DEFAULT now(),
          updated_at timestamptz DEFAULT now()
        );
        CREATE TABLE untrusted_shadow.audit_logs (
          id uuid DEFAULT gen_random_uuid(),
          actor_user_id uuid,
          target_user_id uuid,
          event_type text,
          resource_type text,
          resource_id text,
          severity text,
          metadata jsonb,
          created_at timestamptz DEFAULT now()
        );
        CREATE TABLE untrusted_shadow.profiles AS SELECT * FROM public.profiles WITH NO DATA;
        CREATE TABLE untrusted_shadow.users AS SELECT * FROM auth.users WITH NO DATA;

        CREATE OR REPLACE FUNCTION untrusted_shadow.role() RETURNS text LANGUAGE sql AS $$
          SELECT 'anon'::text;
        $$;

        CREATE TEMP TABLE app_settings (
          key text PRIMARY KEY,
          value jsonb,
          is_public boolean,
          updated_by uuid,
          created_at timestamptz DEFAULT now(),
          updated_at timestamptz DEFAULT now()
        );
        CREATE TEMP TABLE audit_logs (
          id uuid DEFAULT gen_random_uuid(),
          actor_user_id uuid,
          target_user_id uuid,
          event_type text,
          resource_type text,
          resource_id text,
          severity text,
          metadata jsonb,
          created_at timestamptz DEFAULT now()
        );
        CREATE TEMP TABLE profiles (id uuid, email text, role text, status text);
        CREATE TEMP TABLE users (id uuid, email text, email_confirmed_at timestamptz);

        CREATE OR REPLACE FUNCTION pg_temp.role() RETURNS text LANGUAGE sql AS $$
          SELECT 'anon'::text;
        $$;
        CREATE OR REPLACE FUNCTION pg_temp.btrim(input_val text) RETURNS text LANGUAGE plpgsql AS $$
        BEGIN
          RAISE EXCEPTION 'HIJACKED via pg_temp.btrim!';
        END;
        $$;
        CREATE OR REPLACE FUNCTION pg_temp.jsonb_typeof(input_val jsonb) RETURNS text LANGUAGE plpgsql AS $$
        BEGIN
          RAISE EXCEPTION 'HIJACKED via pg_temp.jsonb_typeof!';
        END;
        $$;
        CREATE OR REPLACE FUNCTION pg_temp.hashtext(input_val text) RETURNS integer LANGUAGE plpgsql AS $$
        BEGIN
          RAISE EXCEPTION 'HIJACKED via pg_temp.hashtext!';
        END;
        $$;
      `);

      try {
        // Polluons le search_path de l'appelant avec pg_temp et untrusted_shadow en tête
        await db.exec("SET search_path = pg_temp, untrusted_shadow, public, auth;");

        const validVal = cloneDefaultCountryRestrictionsValue();
        const res = await db.query<{
          res: { ok: boolean; statusCode: number; setting: { key: string; updated_by: string } };
        }>(
          "SELECT public.sa04_update_app_setting_atomic($1::uuid, 'country_restrictions', $2::jsonb, true, 'search_path hijack check', NULL, NULL, NULL, true) AS res",
          [SUPER_ADMIN_UUID, JSON.stringify(validVal)]
        );
        expect(res.rows[0].res.ok).toBe(true);
        expect(res.rows[0].res.statusCode).toBe(200);
        expect(res.rows[0].res.setting.updated_by).toBe(SUPER_ADMIN_UUID);

        // Vérifier que les écritures sont bien allées dans public.* et NON dans pg_temp.* ni untrusted_shadow.*
        const counts = await db.query<{
          pub_settings: number;
          pub_audit: number;
          temp_settings: number;
          temp_audit: number;
          shadow_settings: number;
          shadow_audit: number;
          unrelated_kept: boolean;
        }>(`
          SELECT
            (SELECT count(*)::integer FROM public.app_settings WHERE key = 'country_restrictions') AS pub_settings,
            (SELECT count(*)::integer FROM public.audit_logs WHERE resource_id = 'country_restrictions') AS pub_audit,
            (SELECT count(*)::integer FROM pg_temp.app_settings) AS temp_settings,
            (SELECT count(*)::integer FROM pg_temp.audit_logs) AS temp_audit,
            (SELECT count(*)::integer FROM untrusted_shadow.app_settings) AS shadow_settings,
            (SELECT count(*)::integer FROM untrusted_shadow.audit_logs) AS shadow_audit,
            EXISTS(
              SELECT 1 FROM public.app_settings
              WHERE key = 'unrelated_system_flag' AND value = '{"keepMe":true}'::jsonb AND is_public = false
            ) AS unrelated_kept;
        `);
        expect(counts.rows[0]).toEqual({
          pub_settings: 1,
          pub_audit: 1,
          temp_settings: 0,
          temp_audit: 0,
          shadow_settings: 0,
          shadow_audit: 0,
          unrelated_kept: true,
        });
      } finally {
        await db.exec("RESET search_path;");
        await db.exec(`
          DROP TABLE IF EXISTS pg_temp.app_settings;
          DROP TABLE IF EXISTS pg_temp.audit_logs;
          DROP TABLE IF EXISTS pg_temp.profiles;
          DROP TABLE IF EXISTS pg_temp.users;
          DROP FUNCTION IF EXISTS pg_temp.role();
          DROP FUNCTION IF EXISTS pg_temp.btrim(text);
          DROP FUNCTION IF EXISTS pg_temp.jsonb_typeof(jsonb);
          DROP FUNCTION IF EXISTS pg_temp.hashtext(text);
          DROP SCHEMA IF EXISTS untrusted_shadow CASCADE;
        `);
      }
    });
  });
});
