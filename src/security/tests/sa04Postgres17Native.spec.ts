/**
 * ============================================================================
 * ORTHOGONAL PD&I STUDIO — SA-04 LOT 02 FIX-01 R7-B
 * Suite de validation native sur serveur PostgreSQL 17 isolé (Tests A à G)
 *
 * Exécution :
 *   - Activée uniquement lorsque `SA04_PG17_TEST_URL` pointe vers une instance
 *     PostgreSQL 17 locale (`127.0.0.1` / `localhost`).
 *   - Si `SA04_PG17_STRICT=1`, toute absence/invalidité d'URL échoue en dur.
 *   - Utilise exclusivement des fixtures synthétiques locales (zéro donnée réelle,
 *     zéro credential Supabase/Firebase/Vercel, zéro appel réseau distant).
 * ============================================================================
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Client, Pool, type PoolClient } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { MIG06_MIGRATION_FILES } from "../../db/supabaseSchema.ts";
import { cloneDefaultCountryRestrictionsValue } from "../../pdi/superadmin/sa04SettingsFoundation.ts";

const ROOT = process.cwd();
const PG17_URL = process.env.SA04_PG17_TEST_URL?.trim() ?? "";
const STRICT_PG17_MODE = process.env.SA04_PG17_STRICT === "1";

if (STRICT_PG17_MODE && !PG17_URL) {
  throw new Error(
    "SA04_PG17_STRICT=1 requires SA04_PG17_TEST_URL pointing to a disposable local PostgreSQL 17 server."
  );
}

const EXPECTED_R6_SQL_SHA256 =
  "eb92ea9a3bdf527262f86339b35f05908b9ab37e4424a2e7af5eb883cb945b0e";

// Fixtures strictement synthétiques (aucun compte réel de production/staging)
const SYNTHETIC_SA_UUID = "11111111-1111-4111-8111-111111111111";
const SYNTHETIC_SA_EMAIL = "synthetic-sa@sa04-pg17.local";
const SYNTHETIC_STAFF_ADMIN_UUID = "22222222-2222-4222-8222-222222222222";
const SYNTHETIC_CLIENT_UUID = "33333333-3333-4333-8333-333333333333";
const SYNTHETIC_UNCONFIRMED_SA_UUID = "44444444-4444-4444-8444-444444444444";
const SYNTHETIC_SUSPENDED_SA_UUID = "55555555-5555-4555-8555-555555555555";

const MAIN_TEST_DB = "sa04_pg17_validation_main";
const NEG_TEST_DB = "sa04_pg17_validation_negative";

function sha256File(relPath: string): string {
  const bytes = fs.readFileSync(path.join(ROOT, relPath));
  return crypto.createHash("sha256").update(bytes).digest("hex");
}

function replaceDatabaseInUrl(connectionUrl: string, dbName: string): string {
  const parsed = new URL(connectionUrl);
  parsed.pathname = `/${dbName}`;
  return parsed.toString();
}

function assertIsolatedLocalTestUrl(connectionUrl: string): void {
  const parsed = new URL(connectionUrl);
  if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") {
    throw new Error(`Unsupported PostgreSQL protocol: ${parsed.protocol}`);
  }
  if (parsed.hostname !== "127.0.0.1" && parsed.hostname !== "localhost") {
    throw new Error(
      `Refusing non-local PostgreSQL host '${parsed.hostname}': native validation must run strictly on isolated localhost/127.0.0.1.`
    );
  }
}

async function setSessionContext(
  client: Pick<PoolClient, "query">,
  pgRole: "postgres" | "anon" | "authenticated" | "service_role" | "supabase_admin",
  uid: string | null,
  jwtRoleClaim: string = pgRole
): Promise<void> {
  await client.query("SELECT pg_catalog.set_config('request.jwt.claim.role', $1, false)", [
    jwtRoleClaim,
  ]);
  await client.query("SELECT pg_catalog.set_config('request.jwt.claim.sub', $1, false)", [
    uid ?? "",
  ]);
  if (pgRole === "postgres") {
    await client.query("RESET ROLE;");
  } else {
    await client.query(`SET ROLE ${pgRole};`);
  }
}

async function ensureClusterRoles(adminPool: Pool): Promise<void> {
  await adminPool.query(`
    DO $$
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'anon') THEN
        CREATE ROLE anon NOLOGIN;
      END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'authenticated') THEN
        CREATE ROLE authenticated NOLOGIN;
      END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'service_role') THEN
        CREATE ROLE service_role NOLOGIN BYPASSRLS;
      END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'authenticator') THEN
        CREATE ROLE authenticator NOINHERIT NOLOGIN;
      END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'supabase_admin') THEN
        CREATE ROLE supabase_admin NOLOGIN BYPASSRLS;
      END IF;

      GRANT anon, authenticated, service_role TO authenticator;
    END
    $$;
  `);
}

async function recreateDisposableDatabase(adminPool: Pool, dbName: string): Promise<void> {
  await adminPool.query(
    `
      SELECT pg_catalog.pg_terminate_backend(pid)
      FROM pg_catalog.pg_stat_activity
      WHERE datname = $1 AND pid <> pg_catalog.pg_backend_pid();
    `,
    [dbName]
  );
  await adminPool.query(`DROP DATABASE IF EXISTS "${dbName}";`);
  await adminPool.query(`CREATE DATABASE "${dbName}" OWNER postgres;`);
}

async function bootstrapMig06Prerequisites(pool: Pool): Promise<void> {
  // Prérequis Supabase synthétiques pour exécuter MIG06_MIGRATION_FILES sur PostgreSQL 17 standard :
  // - schémas auth + storage, table auth.users, fonctions auth.uid()/auth.role()/storage.foldername()
  // - événement trigger ensure_rls + public.rls_auto_enable() (propriétaire postgres, search_path=pg_catalog)
  await pool.query(`
    CREATE SCHEMA IF NOT EXISTS auth;
    CREATE TABLE auth.users (
      id uuid PRIMARY KEY,
      email text UNIQUE,
      email_confirmed_at timestamptz
    );
    CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
      SELECT NULLIF(pg_catalog.current_setting('request.jwt.claim.sub', true), '')::uuid;
    $$;
    CREATE OR REPLACE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$
      SELECT COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), 'anon');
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
      SELECT pg_catalog.string_to_array(name, '/');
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

  // Exécution séquentielle des 7 migrations MIG-06 dans l'ordre canonique documenté
  for (const relPath of MIG06_MIGRATION_FILES) {
    const sql = fs.readFileSync(path.join(ROOT, relPath), "utf8");
    await pool.query(sql);
  }

  // Insertion des 5 profils synthétiques sous session postgres/service_role (sans claims clients)
  const client = await pool.connect();
  try {
    await setSessionContext(client, "postgres", null, "service_role");
    await client.query(`
      INSERT INTO auth.users (id, email, email_confirmed_at) VALUES
        ('${SYNTHETIC_SA_UUID}', '${SYNTHETIC_SA_EMAIL}', now()),
        ('${SYNTHETIC_STAFF_ADMIN_UUID}', 'synthetic-staff@sa04-pg17.local', now()),
        ('${SYNTHETIC_CLIENT_UUID}', 'synthetic-client@sa04-pg17.local', now()),
        ('${SYNTHETIC_UNCONFIRMED_SA_UUID}', 'synthetic-unconfirmed@sa04-pg17.local', NULL),
        ('${SYNTHETIC_SUSPENDED_SA_UUID}', 'synthetic-suspended@sa04-pg17.local', now());

      INSERT INTO public.profiles (id, email, name, role, status, account_type, subscription_plan) VALUES
        ('${SYNTHETIC_SA_UUID}', '${SYNTHETIC_SA_EMAIL}', 'Synthetic Super Admin', 'super_admin', 'active', 'enterprise', 'lifetime'),
        ('${SYNTHETIC_STAFF_ADMIN_UUID}', 'synthetic-staff@sa04-pg17.local', 'Synthetic Staff Admin', 'admin', 'active', 'pro', 'yearly'),
        ('${SYNTHETIC_CLIENT_UUID}', 'synthetic-client@sa04-pg17.local', 'Synthetic Client', 'client', 'active', 'pro', 'yearly'),
        ('${SYNTHETIC_UNCONFIRMED_SA_UUID}', 'synthetic-unconfirmed@sa04-pg17.local', 'Synthetic Unconfirmed SA', 'super_admin', 'active', 'enterprise', 'yearly'),
        ('${SYNTHETIC_SUSPENDED_SA_UUID}', 'synthetic-suspended@sa04-pg17.local', 'Synthetic Suspended SA', 'super_admin', 'suspended', 'enterprise', 'yearly');
    `);
  } finally {
    client.release();
  }
}

function extractPostDdlVerificationSql(migrationSql: string): string {
  const marker = "-- 3. AUTO-VÉRIFICATION TRANSACTIONNELLE POST-DDL AVANT COMMIT";
  const idx = migrationSql.indexOf(marker);
  if (idx === -1) {
    throw new Error("Missing Section 3 post-DDL verification block in R6 migration SQL.");
  }
  const afterMarker = migrationSql.slice(idx);
  const commitIdx = afterMarker.lastIndexOf("COMMIT;");
  return (commitIdx === -1 ? afterMarker : afterMarker.slice(0, commitIdx)).trim();
}

describe.runIf(Boolean(PG17_URL))(
  "SA-04 LOT 02 FIX-01 — Validation native PostgreSQL 17 (Tests A à G)",
  () => {
    const MIGRATION_PATH = path.join(
      ROOT,
      "docs/migrations/SA-04_LOT02_FIX01_ATOMIC_SETTINGS_AND_CONCURRENCY.sql"
    );

    let adminPool: Pool;
    let mainPool: Pool;
    let mainDbUrl: string;
    let migrationSql: string;
    let verificationBlockSql: string;
    let pgVersionString = "";

    beforeAll(async () => {
      assertIsolatedLocalTestUrl(PG17_URL);

      // Isolation stricte : aucune variable Supabase/Vercel/Firebase distante ne doit être injectée
      expect(process.env.SUPABASE_URL ?? "").toBe("");
      expect(process.env.SUPABASE_SECRET_KEY ?? "").toBe("");
      expect(process.env.SUPABASE_SERVICE_ROLE_KEY ?? "").toBe("");
      expect(process.env.VERCEL ?? "").toBe("");
      expect(process.env.FIREBASE_SERVICE_ACCOUNT_KEY ?? "").toBe("");

      // Intégrité SHA-256 stricte du SQL R6 avant tout test (le spec R6 peut évoluer légitimement avec les lots SA-04 suivants)
      expect(
        sha256File("docs/migrations/SA-04_LOT02_FIX01_ATOMIC_SETTINGS_AND_CONCURRENCY.sql")
      ).toBe(EXPECTED_R6_SQL_SHA256);
      const r6RegressionSpec = fs.readFileSync(
        path.join(ROOT, "src/security/tests/sa04SettingsAndCountries.spec.ts"),
        "utf8"
      );
      expect(r6RegressionSpec).toContain('describe("9.6 PostgreSQL réel local (PGlite WASM 18.7)');
      expect(r6RegressionSpec).toContain("R6 FIX A");

      migrationSql = fs.readFileSync(MIGRATION_PATH, "utf8");
      verificationBlockSql = extractPostDdlVerificationSql(migrationSql);

      adminPool = new Pool({ connectionString: PG17_URL });
      const verRes = await adminPool.query<{ version: string }>("SELECT version();");
      pgVersionString = verRes.rows[0].version;
      expect(pgVersionString).toMatch(/^PostgreSQL 17\.[0-9]+/);

      await ensureClusterRoles(adminPool);
      await recreateDisposableDatabase(adminPool, MAIN_TEST_DB);

      mainDbUrl = replaceDatabaseInUrl(PG17_URL, MAIN_TEST_DB);
      mainPool = new Pool({ connectionString: mainDbUrl });
      await bootstrapMig06Prerequisites(mainPool);
    }, 60_000);

    afterAll(async () => {
      if (mainPool) {
        await mainPool.end();
      }
      if (adminPool) {
        await adminPool.query(
          `
            SELECT pg_catalog.pg_terminate_backend(pid)
            FROM pg_catalog.pg_stat_activity
            WHERE datname IN ($1, $2) AND pid <> pg_catalog.pg_backend_pid();
          `,
          [MAIN_TEST_DB, NEG_TEST_DB]
        );
        await adminPool.query(`DROP DATABASE IF EXISTS "${MAIN_TEST_DB}";`);
        await adminPool.query(`DROP DATABASE IF EXISTS "${NEG_TEST_DB}";`);
        await adminPool.end();
      }
    }, 30_000);

    // =========================================================================
    // GROUPE A — Environnement PG17, migrations MIG-06, installation R6 & idempotence
    // =========================================================================
    describe("A — Environnement PostgreSQL 17, MIG-06, installation R6 et idempotence", () => {
      it("confirme PostgreSQL 17 natif, exécute les 7 migrations MIG-06 puis SA-04 R6 deux fois avec idempotence et préservation des données", async () => {
        expect(pgVersionString).toMatch(/^PostgreSQL 17\.[0-9]+/);
        expect(MIG06_MIGRATION_FILES).toHaveLength(7);

        // Première exécution complète de la migration SA-04 Lot 02 FIX-01 R6
        await mainPool.query(migrationSql);

        // Pré-existence d'un paramètre système hors périmètre SA-04 Lot 02
        const seedClient = await mainPool.connect();
        try {
          await setSessionContext(seedClient, "postgres", null, "service_role");
          await seedClient.query(`
            INSERT INTO public.app_settings (key, value, is_public)
            VALUES ('unrelated_system_flag', '{"keepMe":true}'::jsonb, false);
          `);
        } finally {
          seedClient.release();
        }

        // Deuxième exécution contrôlée (idempotence complète)
        await mainPool.query(migrationSql);

        const fnCheck = await mainPool.query<{
          fn_count: number;
          identity_args: string;
          owner_name: string;
        }>(`
          SELECT
            count(*)::integer AS fn_count,
            min(pg_catalog.pg_get_function_identity_arguments(p.oid)) AS identity_args,
            min(pg_catalog.pg_get_userbyid(p.proowner)) AS owner_name
          FROM pg_catalog.pg_proc p
          JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
          WHERE n.nspname = 'public'
            AND p.proname = 'sa04_update_app_setting_atomic';
        `);

        expect(fnCheck.rows[0]).toEqual({
          fn_count: 1,
          identity_args:
            "p_actor_user_id uuid, p_key text, p_value jsonb, p_is_public boolean, p_reason text, p_expected_updated_at timestamp with time zone, p_expected_value jsonb, p_expected_is_public boolean, p_expect_absent boolean",
          owner_name: "postgres",
        });

        const unrelatedCheck = await mainPool.query<{
          value: { keepMe: boolean };
          is_public: boolean;
        }>("SELECT value, is_public FROM public.app_settings WHERE key = 'unrelated_system_flag';");
        expect(unrelatedCheck.rows[0]).toEqual({
          value: { keepMe: true },
          is_public: false,
        });
      });
    });

    // =========================================================================
    // GROUPE B — SECURITY DEFINER, search_path & résistance aux détournements
    // =========================================================================
    describe("B — SECURITY DEFINER, search_path minimal et résistance aux objets homonymes", () => {
      beforeEach(async () => {
        const c = await mainPool.connect();
        try {
          await setSessionContext(c, "postgres", null, "service_role");
          await c.query("DELETE FROM public.audit_logs;");
          await c.query("DELETE FROM public.app_settings WHERE key = 'country_restrictions';");
        } finally {
          c.release();
        }
      });

      it("vérifie propriétaire, SECURITY DEFINER, search_path=(pg_catalog, pg_temp), qualifications et privilèges CREATE sur public/auth", async () => {
        const procMeta = await mainPool.query<{
          owner_name: string;
          prosecdef: boolean;
          proconfig: string[];
          prosrc: string;
        }>(`
          SELECT
            pg_catalog.pg_get_userbyid(p.proowner) AS owner_name,
            p.prosecdef,
            p.proconfig,
            p.prosrc
          FROM pg_catalog.pg_proc p
          JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
          WHERE n.nspname = 'public'
            AND p.proname = 'sa04_update_app_setting_atomic';
        `);

        expect(procMeta.rows).toHaveLength(1);
        expect(procMeta.rows[0].owner_name).toBe("postgres");
        expect(procMeta.rows[0].prosecdef).toBe(true);
        expect(procMeta.rows[0].proconfig).toEqual(["search_path=pg_catalog, pg_temp"]);
        expect(procMeta.rows[0].prosrc).toContain("public.app_settings");
        expect(procMeta.rows[0].prosrc).toContain("public.audit_logs");
        expect(procMeta.rows[0].prosrc).toContain("public.profiles");
        expect(procMeta.rows[0].prosrc).toContain("auth.users");
        expect(procMeta.rows[0].prosrc).toContain("pg_catalog.pg_advisory_xact_lock");

        // Vérifier également public.rls_auto_enable() (propriétaire postgres, SECURITY DEFINER, search_path=pg_catalog)
        const rlsFn = await mainPool.query<{
          owner_name: string;
          prosecdef: boolean;
          proconfig: string[];
        }>(`
          SELECT
            pg_catalog.pg_get_userbyid(p.proowner) AS owner_name,
            p.prosecdef,
            p.proconfig
          FROM pg_catalog.pg_proc p
          JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
          WHERE n.nspname = 'public'
            AND p.proname = 'rls_auto_enable';
        `);
        expect(rlsFn.rows[0]).toEqual({
          owner_name: "postgres",
          prosecdef: true,
          proconfig: ["search_path=pg_catalog"],
        });

        // Vérifier CREATE/USAGE sur les schémas public et auth pour public/anon/authenticated/service_role
        const schemaPrivs = await mainPool.query<{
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
            expect(row.can_create).toBe(false);
          }
          if (row.schema_name === "auth") {
            expect(row.can_create).toBe(false);
            if (row.role_name !== "service_role") {
              expect(row.can_usage).toBe(false);
            }
          }
        }
      });

      it("résiste aux détournements par objets homonymes dans pg_temp et untrusted_shadow avec search_path pollué", async () => {
        const client = await mainPool.connect();
        try {
          await setSessionContext(client, "postgres", null, "service_role");
          await client.query(`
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

          await client.query("SET search_path = pg_temp, untrusted_shadow, public, auth;");

          const validVal = cloneDefaultCountryRestrictionsValue();
          const res = await client.query<{
            res: { ok: boolean; statusCode: number; setting: { updated_by: string } };
          }>(
            "SELECT public.sa04_update_app_setting_atomic($1::uuid, 'country_restrictions', $2::jsonb, true, 'pg17 search_path hijack check', NULL, NULL, NULL, true) AS res",
            [SYNTHETIC_SA_UUID, JSON.stringify(validVal)]
          );

          expect(res.rows[0].res.ok).toBe(true);
          expect(res.rows[0].res.statusCode).toBe(200);
          expect(res.rows[0].res.setting.updated_by).toBe(SYNTHETIC_SA_UUID);

          const counts = await client.query<{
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
          await client.query("RESET search_path;");
          await client.query("DROP SCHEMA IF EXISTS untrusted_shadow CASCADE;");
          client.release();
        }
      });
    });

    // =========================================================================
    // GROUPE C — ACL, rôles (service_role, postgres, supabase_admin) & refus d'accès
    // =========================================================================
    describe("C — ACL, rôles (service_role, postgres, supabase_admin) et vérifications fail-closed", () => {
      it("vérifie proacl non-null, privilèges effectifs, contrôles is_service_role() et blocage anon/authenticated/supabase_admin sur la RPC R6", async () => {
        const aclRows = await mainPool.query<{
          grantee_name: string;
          privilege_type: string;
          is_grantable: boolean;
        }>(`
          SELECT
            CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE r.rolname END AS grantee_name,
            a.privilege_type,
            a.is_grantable
          FROM pg_catalog.pg_proc p
          JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
          CROSS JOIN LATERAL pg_catalog.aclexplode(COALESCE(p.proacl, pg_catalog.acldefault('f', p.proowner))) AS a
          LEFT JOIN pg_catalog.pg_roles r ON r.oid = a.grantee
          WHERE n.nspname = 'public'
            AND p.proname = 'sa04_update_app_setting_atomic'
          ORDER BY grantee_name;
        `);

        const grantees = aclRows.rows.map((r) => r.grantee_name);
        expect(grantees).not.toContain("PUBLIC");
        expect(grantees).not.toContain("anon");
        expect(grantees).not.toContain("authenticated");
        expect(grantees).not.toContain("authenticator");
        const srEntry = aclRows.rows.find((r) => r.grantee_name === "service_role");
        expect(srEntry).toEqual({
          grantee_name: "service_role",
          privilege_type: "EXECUTE",
          is_grantable: false,
        });

        // Contrôle strict des ACL et du comportement de public.is_service_role() (MIG-02 FIX-01) :
        // REVOKE ALL FROM PUBLIC, anon ; GRANT EXECUTE TO authenticated, service_role (owner = postgres).
        const c = await mainPool.connect();
        try {
          const isServiceRolePrivs = await c.query<{ role_name: string; can_exec: boolean }>(`
            SELECT
              r AS role_name,
              pg_catalog.has_function_privilege(r, 'public.is_service_role()', 'EXECUTE') AS can_exec
            FROM unnest(ARRAY['postgres', 'service_role', 'supabase_admin', 'authenticated', 'anon']) AS r
            ORDER BY r;
          `);
          expect(Object.fromEntries(isServiceRolePrivs.rows.map((r) => [r.role_name, r.can_exec]))).toEqual({
            anon: false,
            authenticated: true,
            postgres: true,
            service_role: true,
            supabase_admin: false,
          });

          const supabaseAdminExecRes = await c.query<{ can_exec: boolean }>(
            "SELECT pg_catalog.has_function_privilege('supabase_admin', 'public.is_service_role()', 'EXECUTE') AS can_exec;"
          );
          const supabaseAdminCanExec = supabaseAdminExecRes.rows[0].can_exec;
          expect(supabaseAdminCanExec).toBe(false);

          await setSessionContext(c, "postgres", null, "postgres");
          expect((await c.query<{ ok: boolean }>("SELECT public.is_service_role() AS ok")).rows[0].ok).toBe(true);

          await setSessionContext(c, "service_role", null, "service_role");
          expect((await c.query<{ ok: boolean }>("SELECT public.is_service_role() AS ok")).rows[0].ok).toBe(true);

          // supabase_admin (rôle non-superuser sans EXECUTE sur public.is_service_role()) :
          // absence de privilège déjà prouvée ci-dessus ; aucun appel direct sous ce rôle.
          if (supabaseAdminCanExec) {
            await setSessionContext(c, "supabase_admin", null, "supabase_admin");
            expect((await c.query<{ ok: boolean }>("SELECT public.is_service_role() AS ok")).rows[0].ok).toBe(true);
          }

          await setSessionContext(c, "authenticated", SYNTHETIC_CLIENT_UUID, "authenticated");
          expect((await c.query<{ ok: boolean }>("SELECT public.is_service_role() AS ok")).rows[0].ok).toBe(false);

          // anon : EXECUTE explicitement révoqué par MIG-02 FIX-01 -> refus PostgreSQL 42501
          await setSessionContext(c, "anon", null, "anon");
          await expect(c.query("SELECT public.is_service_role() AS ok")).rejects.toThrow(
            /permission denied/i
          );

          // Session postgres avec identité JWT cliente spoofée -> is_service_role() DOIT renvoyer false
          await setSessionContext(c, "postgres", SYNTHETIC_CLIENT_UUID, "authenticated");
          expect((await c.query<{ ok: boolean }>("SELECT public.is_service_role() AS ok")).rows[0].ok).toBe(false);

          const validPayload = JSON.stringify(cloneDefaultCountryRestrictionsValue());

          // Refus d'exécution directe de la RPC R6 sous anon -> permission denied
          await setSessionContext(c, "anon", null, "anon");
          await expect(
            c.query(
              "SELECT public.sa04_update_app_setting_atomic($1::uuid, 'country_restrictions', $2::jsonb)",
              [SYNTHETIC_SA_UUID, validPayload]
            )
          ).rejects.toThrow(/permission denied/i);

          // Refus sous authenticated (même avec JWT claim spoofé 'service_role') -> permission denied
          await setSessionContext(c, "authenticated", SYNTHETIC_SA_UUID, "service_role");
          await expect(
            c.query(
              "SELECT public.sa04_update_app_setting_atomic($1::uuid, 'country_restrictions', $2::jsonb)",
              [SYNTHETIC_SA_UUID, validPayload]
            )
          ).rejects.toThrow(/permission denied/i);

          // Refus sous supabase_admin non-superuser (ACL strictement limitée à service_role + owner postgres) -> permission denied
          await setSessionContext(c, "supabase_admin", null, "service_role");
          await expect(
            c.query(
              "SELECT public.sa04_update_app_setting_atomic($1::uuid, 'country_restrictions', $2::jsonb)",
              [SYNTHETIC_SA_UUID, validPayload]
            )
          ).rejects.toThrow(/permission denied/i);

          // Refus sous postgres si claim JWT = 'authenticated' -> garde interne 42501
          await setSessionContext(c, "postgres", SYNTHETIC_SA_UUID, "authenticated");
          await expect(
            c.query(
              "SELECT public.sa04_update_app_setting_atomic($1::uuid, 'country_restrictions', $2::jsonb)",
              [SYNTHETIC_SA_UUID, validPayload]
            )
          ).rejects.toThrow(/strictly restricted to service_role/i);
        } finally {
          await c.query("RESET ROLE;");
          c.release();
        }
      });

      it("rejette en fail-closed toute altération ACL/search_path/escalation dans une base PostgreSQL 17 isolée", async () => {
        await recreateDisposableDatabase(adminPool, NEG_TEST_DB);
        const negUrl = replaceDatabaseInUrl(PG17_URL, NEG_TEST_DB);
        const negPool = new Pool({ connectionString: negUrl });

        try {
          await bootstrapMig06Prerequisites(negPool);
          await negPool.query(migrationSql);

          const scenarios: Array<{ label: string; sql: string; cleanupSql: string }> = [
            {
              label: "GRANT EXECUTE TO PUBLIC",
              sql: "GRANT EXECUTE ON FUNCTION public.sa04_update_app_setting_atomic(uuid, text, jsonb, boolean, text, timestamptz, jsonb, boolean, boolean) TO PUBLIC;",
              cleanupSql:
                "REVOKE EXECUTE ON FUNCTION public.sa04_update_app_setting_atomic(uuid, text, jsonb, boolean, text, timestamptz, jsonb, boolean, boolean) FROM PUBLIC;",
            },
            {
              label: "GRANT EXECUTE TO authenticated",
              sql: "GRANT EXECUTE ON FUNCTION public.sa04_update_app_setting_atomic(uuid, text, jsonb, boolean, text, timestamptz, jsonb, boolean, boolean) TO authenticated;",
              cleanupSql:
                "REVOKE EXECUTE ON FUNCTION public.sa04_update_app_setting_atomic(uuid, text, jsonb, boolean, text, timestamptz, jsonb, boolean, boolean) FROM authenticated;",
            },
            {
              label: "GRANT EXECUTE TO authenticator",
              sql: "GRANT EXECUTE ON FUNCTION public.sa04_update_app_setting_atomic(uuid, text, jsonb, boolean, text, timestamptz, jsonb, boolean, boolean) TO authenticator;",
              cleanupSql:
                "REVOKE EXECUTE ON FUNCTION public.sa04_update_app_setting_atomic(uuid, text, jsonb, boolean, text, timestamptz, jsonb, boolean, boolean) FROM authenticator;",
            },
            {
              label: "GRANT service_role TO authenticated WITH INHERIT FALSE, SET TRUE",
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
              label: "ALTER FUNCTION SET search_path = pg_catalog, public, auth",
              sql: "ALTER FUNCTION public.sa04_update_app_setting_atomic(uuid, text, jsonb, boolean, text, timestamptz, jsonb, boolean, boolean) SET search_path = pg_catalog, public, auth;",
              cleanupSql:
                "ALTER FUNCTION public.sa04_update_app_setting_atomic(uuid, text, jsonb, boolean, text, timestamptz, jsonb, boolean, boolean) SET search_path = pg_catalog, pg_temp;",
            },
            {
              label: "ALTER FUNCTION SET search_path = pg_temp, pg_catalog",
              sql: "ALTER FUNCTION public.sa04_update_app_setting_atomic(uuid, text, jsonb, boolean, text, timestamptz, jsonb, boolean, boolean) SET search_path = pg_temp, pg_catalog;",
              cleanupSql:
                "ALTER FUNCTION public.sa04_update_app_setting_atomic(uuid, text, jsonb, boolean, text, timestamptz, jsonb, boolean, boolean) SET search_path = pg_catalog, pg_temp;",
            },
            {
              label: "ALTER FUNCTION RESET search_path",
              sql: "ALTER FUNCTION public.sa04_update_app_setting_atomic(uuid, text, jsonb, boolean, text, timestamptz, jsonb, boolean, boolean) RESET search_path;",
              cleanupSql:
                "ALTER FUNCTION public.sa04_update_app_setting_atomic(uuid, text, jsonb, boolean, text, timestamptz, jsonb, boolean, boolean) SET search_path = pg_catalog, pg_temp;",
            },
          ];

          for (const scenario of scenarios) {
            await negPool.query(scenario.sql);
            await expect(
              negPool.query(verificationBlockSql),
              `Expected fail-closed verification error for: ${scenario.label}`
            ).rejects.toThrow(/SA-04 FIX-01 R6 VERIFICATION FAILED/i);
            await negPool.query(scenario.cleanupSql);
            await negPool.query(verificationBlockSql);
          }

          // Tester proacl IS NULL
          const fnCreateStart = migrationSql.indexOf(
            "CREATE OR REPLACE FUNCTION public.sa04_update_app_setting_atomic"
          );
          const fnCreateEnd = migrationSql.indexOf(
            "REVOKE ALL ON FUNCTION public.sa04_update_app_setting_atomic"
          );
          const fnOnlySql = migrationSql.slice(fnCreateStart, fnCreateEnd).trim();
          await negPool.query(
            "DROP FUNCTION public.sa04_update_app_setting_atomic(uuid, text, jsonb, boolean, text, timestamptz, jsonb, boolean, boolean);"
          );
          await negPool.query(fnOnlySql);
          await expect(negPool.query(verificationBlockSql)).rejects.toThrow(/proacl is NULL/i);
        } finally {
          await negPool.end();
        }
      }, 45_000);
    });

    // =========================================================================
    // GROUPE D — Validation JSONB (29 vecteurs malformés R6 + limites + canonique)
    // =========================================================================
    describe("D — Validation JSONB stricte (29 vecteurs R6, limites de longueur et payload canonique)", () => {
      beforeEach(async () => {
        const c = await mainPool.connect();
        try {
          await setSessionContext(c, "postgres", null, "service_role");
          await c.query("DELETE FROM public.audit_logs;");
          await c.query("DELETE FROM public.app_settings WHERE key = 'country_restrictions';");
        } finally {
          c.release();
        }
      });

      it("rejette les exactement 29 payloads malformés R6 avec 400 settings/invalid-payload sans exception SQL ni écriture", async () => {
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

        expect(malformedPayloads).toHaveLength(29);

        const c = await mainPool.connect();
        try {
          await setSessionContext(c, "service_role", null, "service_role");

          for (const item of malformedPayloads) {
            const res = await c.query<{ res: { ok: boolean; statusCode: number; code: string } }>(
              "SELECT public.sa04_update_app_setting_atomic($1::uuid, 'country_restrictions', $2::jsonb, true, 'pg17 jsonb test') AS res",
              [SYNTHETIC_SA_UUID, item.payload === null ? null : JSON.stringify(item.payload)]
            );
            expect(res.rows[0].res.ok, `Expected rejection for ${item.label}`).toBe(false);
            expect(res.rows[0].res.statusCode, `Expected 400 for ${item.label}`).toBe(400);
            expect(res.rows[0].res.code, `Expected settings/invalid-payload for ${item.label}`).toBe(
              "settings/invalid-payload"
            );
          }

          // Vérification des limites de longueur exactes (name > 80, flag > 16, defaultCity > 100, defaultCities > 150)
          const boundaryRejections = [
            { version: 1, countries: [{ ...validDz, name: "A".repeat(81) }] },
            { version: 1, countries: [{ ...validDz, flag: "F".repeat(17) }] },
            { version: 1, countries: [{ ...validDz, defaultCities: ["C".repeat(101)] }] },
            {
              version: 1,
              countries: [
                {
                  ...validDz,
                  defaultCities: Array.from({ length: 151 }, (_, i) => `City_${i + 1}`),
                },
              ],
            },
          ];

          for (const payload of boundaryRejections) {
            const res = await c.query<{ res: { ok: boolean; statusCode: number; code: string } }>(
              "SELECT public.sa04_update_app_setting_atomic($1::uuid, 'country_restrictions', $2::jsonb, true, 'pg17 length boundary') AS res",
              [SYNTHETIC_SA_UUID, JSON.stringify(payload)]
            );
            expect(res.rows[0].res.statusCode).toBe(400);
            expect(res.rows[0].res.code).toBe("settings/invalid-payload");
          }

          // Aucune ligne persistée suite aux rejets
          const counts = await c.query<{ settings_cnt: number; audit_cnt: number }>(`
            SELECT
              (SELECT count(*)::integer FROM public.app_settings WHERE key = 'country_restrictions') AS settings_cnt,
              (SELECT count(*)::integer FROM public.audit_logs) AS audit_cnt;
          `);
          expect(counts.rows[0]).toEqual({ settings_cnt: 0, audit_cnt: 0 });

          // Payload canonique valide -> 200 OK
          const canonical = cloneDefaultCountryRestrictionsValue();
          const okRes = await c.query<{ res: { ok: boolean; statusCode: number } }>(
            "SELECT public.sa04_update_app_setting_atomic($1::uuid, 'country_restrictions', $2::jsonb, true, 'pg17 canonical valid', NULL, NULL, NULL, true) AS res",
            [SYNTHETIC_SA_UUID, JSON.stringify(canonical)]
          );
          expect(okRes.rows[0].res.ok).toBe(true);
          expect(okRes.rows[0].res.statusCode).toBe(200);
        } finally {
          await c.query("RESET ROLE;");
          c.release();
        }
      });

      it("distingue explicitement JSONB null ('null'::jsonb) et SQL NULL (tous deux rejetés en 400 settings/invalid-payload sans écriture)", async () => {
        const c = await mainPool.connect();
        try {
          await setSessionContext(c, "service_role", null, "service_role");

          // Preuve au niveau du pilote PostgreSQL : "null" -> jsonb_typeof = 'null' (NON SQL NULL) vs JS null -> SQL NULL
          const jsonbNullMeta = await c.query<{ is_sql_null: boolean; jsonb_type: string | null }>(
            "SELECT ($1::jsonb IS NULL) AS is_sql_null, pg_catalog.jsonb_typeof($1::jsonb) AS jsonb_type;",
            ["null"]
          );
          expect(jsonbNullMeta.rows[0]).toEqual({
            is_sql_null: false,
            jsonb_type: "null",
          });

          const sqlNullMeta = await c.query<{ is_sql_null: boolean; jsonb_type: string | null }>(
            "SELECT ($1::jsonb IS NULL) AS is_sql_null, pg_catalog.jsonb_typeof($1::jsonb) AS jsonb_type;",
            [null]
          );
          expect(sqlNullMeta.rows[0]).toEqual({
            is_sql_null: true,
            jsonb_type: null,
          });

          // 1. Cas JSONB null explicite ("null" -> 'null'::jsonb)
          const jsonbNullRes = await c.query<{
            res: { ok: boolean; statusCode: number; code: string; error: string };
          }>(
            "SELECT public.sa04_update_app_setting_atomic($1::uuid, 'country_restrictions', $2::jsonb, true, 'pg17 explicit jsonb null') AS res",
            [SYNTHETIC_SA_UUID, "null"]
          );
          expect(jsonbNullRes.rows[0].res).toMatchObject({
            ok: false,
            statusCode: 400,
            code: "settings/invalid-payload",
            error: "country_restrictions value must be a JSON object.",
          });

          // 2. Cas SQL NULL explicite (JS null -> SQL NULL)
          const sqlNullRes = await c.query<{
            res: { ok: boolean; statusCode: number; code: string; error: string };
          }>(
            "SELECT public.sa04_update_app_setting_atomic($1::uuid, 'country_restrictions', $2::jsonb, true, 'pg17 explicit sql null') AS res",
            [SYNTHETIC_SA_UUID, null]
          );
          expect(sqlNullRes.rows[0].res).toMatchObject({
            ok: false,
            statusCode: 400,
            code: "settings/invalid-payload",
            error: "country_restrictions value must not be null.",
          });

          // Vérifier qu'aucune écriture n'a eu lieu dans app_settings ni audit_logs
          const counts = await c.query<{ settings_cnt: number; audit_cnt: number }>(`
            SELECT
              (SELECT count(*)::integer FROM public.app_settings WHERE key = 'country_restrictions') AS settings_cnt,
              (SELECT count(*)::integer FROM public.audit_logs) AS audit_cnt;
          `);
          expect(counts.rows[0]).toEqual({ settings_cnt: 0, audit_cnt: 0 });
        } finally {
          await c.query("RESET ROLE;");
          c.release();
        }
      });
    });

    // =========================================================================
    // GROUPE E — Atomicité, audit et rollback complet sur échec contrôlé
    // =========================================================================
    describe("E — Atomicité transactionnelle app_settings + audit_logs et rollback natif", () => {
      beforeEach(async () => {
        const c = await mainPool.connect();
        try {
          await setSessionContext(c, "postgres", null, "service_role");
          await c.query("DELETE FROM public.audit_logs;");
          await c.query("DELETE FROM public.app_settings WHERE key = 'country_restrictions';");
        } finally {
          c.release();
        }
      });

      it("rejette les acteurs invalides (403) et provoque un ROLLBACK natif complet si l'insertion audit_logs échoue", async () => {
        const c = await mainPool.connect();
        try {
          await setSessionContext(c, "service_role", null, "service_role");
          const initialVal = cloneDefaultCountryRestrictionsValue();

          for (const badActorId of [
            null,
            SYNTHETIC_CLIENT_UUID,
            SYNTHETIC_STAFF_ADMIN_UUID,
            SYNTHETIC_UNCONFIRMED_SA_UUID,
            SYNTHETIC_SUSPENDED_SA_UUID,
          ]) {
            const denied = await c.query<{ res: { ok: boolean; statusCode: number; code: string } }>(
              "SELECT public.sa04_update_app_setting_atomic($1::uuid, 'country_restrictions', $2::jsonb, true, 'actor check') AS res",
              [badActorId, JSON.stringify(initialVal)]
            );
            expect(denied.rows[0].res.ok).toBe(false);
            expect(denied.rows[0].res.statusCode).toBe(403);
            expect(denied.rows[0].res.code).toBe("admin/unverified-actor-session");
          }

          // Création initiale -> 200
          const createRes = await c.query<{
            res: {
              ok: boolean;
              statusCode: number;
              previousSourceStatus: string;
              auditEventId: string;
              setting: { updated_at: string };
            };
          }>(
            "SELECT public.sa04_update_app_setting_atomic($1::uuid, 'country_restrictions', $2::jsonb, true, 'PG17 init', NULL, NULL, NULL, true) AS res",
            [SYNTHETIC_SA_UUID, JSON.stringify(initialVal)]
          );
          expect(createRes.rows[0].res.ok).toBe(true);
          expect(createRes.rows[0].res.statusCode).toBe(200);
          expect(createRes.rows[0].res.previousSourceStatus).toBe("default_fallback");

          // Mise à jour valide FR.allowed = true -> 200
          const frEnabledVal = {
            version: 1 as const,
            countries: initialVal.countries.map((entry) =>
              entry.code === "FR" ? { ...entry, allowed: true } : entry
            ),
          };
          const updateRes = await c.query<{
            res: { ok: boolean; statusCode: number; setting: { updated_at: string } };
          }>(
            "SELECT public.sa04_update_app_setting_atomic($1::uuid, 'country_restrictions', $2::jsonb, true, 'Enable FR', $3::timestamptz, NULL, NULL, false) AS res",
            [SYNTHETIC_SA_UUID, JSON.stringify(frEnabledVal), createRes.rows[0].res.setting.updated_at]
          );
          expect(updateRes.rows[0].res.ok).toBe(true);
          expect(updateRes.rows[0].res.statusCode).toBe(200);

          const auditCountBeforeFail = (
            await c.query<{ cnt: number }>("SELECT count(*)::integer AS cnt FROM public.audit_logs;")
          ).rows[0].cnt;
          expect(auditCountBeforeFail).toBe(2);

          // Simuler un échec d'écriture dans audit_logs via trigger PostgreSQL réel
          await setSessionContext(c, "postgres", null, "service_role");
          await c.query(`
            CREATE OR REPLACE FUNCTION public.test_pg17_fail_audit_insert()
            RETURNS trigger LANGUAGE plpgsql AS $$
            BEGIN
              RAISE EXCEPTION 'Simulated PG17 audit_logs failure' USING ERRCODE = '42501';
            END;
            $$;
            CREATE TRIGGER trg_test_pg17_fail_audit_insert
            BEFORE INSERT ON public.audit_logs
            FOR EACH ROW EXECUTE FUNCTION public.test_pg17_fail_audit_insert();
          `);

          const frBlockedVal = {
            version: 1 as const,
            countries: initialVal.countries.map((entry) =>
              entry.code === "FR" ? { ...entry, allowed: false } : entry
            ),
          };

          await setSessionContext(c, "service_role", null, "service_role");
          try {
            await expect(
              c.query(
                "SELECT public.sa04_update_app_setting_atomic($1::uuid, 'country_restrictions', $2::jsonb, true, 'Must rollback', $3::timestamptz, NULL, NULL, false) AS res",
                [
                  SYNTHETIC_SA_UUID,
                  JSON.stringify(frBlockedVal),
                  updateRes.rows[0].res.setting.updated_at,
                ]
              )
            ).rejects.toThrow(/Simulated PG17 audit_logs failure/i);
          } finally {
            await setSessionContext(c, "postgres", null, "service_role");
            await c.query(`
              DROP TRIGGER IF EXISTS trg_test_pg17_fail_audit_insert ON public.audit_logs;
              DROP FUNCTION IF EXISTS public.test_pg17_fail_audit_insert();
            `);
          }

          // Rollback total prouvé : FR reste allowed=true et aucune ligne d'audit orpheline
          const persisted = await c.query<{
            value: { countries: Array<{ code: string; allowed: boolean }> };
          }>("SELECT value FROM public.app_settings WHERE key = 'country_restrictions';");
          expect(persisted.rows[0].value.countries.find((x) => x.code === "FR")?.allowed).toBe(true);

          const auditCountAfterFail = (
            await c.query<{ cnt: number }>("SELECT count(*)::integer AS cnt FROM public.audit_logs;")
          ).rows[0].cnt;
          expect(auditCountAfterFail).toBe(2);
        } finally {
          await c.query("RESET ROLE;");
          c.release();
        }
      });
    });

    // =========================================================================
    // GROUPE F — Concurrence multi-sessions native (2 connexions TCP distinctes)
    // =========================================================================
    describe("F — Concurrence multi-sessions native sur PostgreSQL 17", () => {
      beforeEach(async () => {
        const c = await mainPool.connect();
        try {
          await setSessionContext(c, "postgres", null, "service_role");
          await c.query("DELETE FROM public.audit_logs;");
          await c.query("DELETE FROM public.app_settings WHERE key = 'country_restrictions';");
        } finally {
          c.release();
        }
      });

      it("sérialise deux sessions TCP concurrentes via pg_advisory_xact_lock + FOR UPDATE et rejette la transaction perdante en 409 sans écrasement", async () => {
        const clientA = new Client({ connectionString: mainDbUrl });
        const clientB = new Client({ connectionString: mainDbUrl });
        const observer = new Client({ connectionString: mainDbUrl });

        await clientA.connect();
        await clientB.connect();
        await observer.connect();

        try {
          await setSessionContext(clientA, "service_role", null, "service_role");
          await setSessionContext(clientB, "service_role", null, "service_role");

          const initialVal = cloneDefaultCountryRestrictionsValue();

          // --- F.1 : Course concurrente à l'initialisation (p_expect_absent = true) ---
          await clientA.query("BEGIN;");
          const resA1 = await clientA.query<{ res: { ok: boolean; statusCode: number } }>(
            "SELECT public.sa04_update_app_setting_atomic($1::uuid, 'country_restrictions', $2::jsonb, true, 'Session A init', NULL, NULL, NULL, true) AS res",
            [SYNTHETIC_SA_UUID, JSON.stringify(initialVal)]
          );
          expect(resA1.rows[0].res.ok).toBe(true);
          expect(resA1.rows[0].res.statusCode).toBe(200);

          await clientB.query("BEGIN;");
          let clientBSettled = false;
          const resB1Promise = clientB
            .query<{ res: { ok: boolean; statusCode: number; code: string } }>(
              "SELECT public.sa04_update_app_setting_atomic($1::uuid, 'country_restrictions', $2::jsonb, true, 'Session B init race', NULL, NULL, NULL, true) AS res",
              [SYNTHETIC_SA_UUID, JSON.stringify(initialVal)]
            )
            .then((r) => {
              clientBSettled = true;
              return r;
            });

          // Laisser le temps à clientB d'atteindre pg_advisory_xact_lock et observer le blocage réel PG17
          await new Promise((resolve) => setTimeout(resolve, 200));
          expect(clientBSettled).toBe(false);

          const lockWaitRes = await observer.query<{ waiting_count: number }>(`
            SELECT count(*)::integer AS waiting_count
            FROM pg_catalog.pg_stat_activity
            WHERE datname = '${MAIN_TEST_DB}'
              AND wait_event_type = 'Lock'
              AND state = 'active';
          `);
          expect(lockWaitRes.rows[0].waiting_count).toBeGreaterThanOrEqual(1);

          await clientA.query("COMMIT;");
          const resB1 = await resB1Promise;
          await clientB.query("COMMIT;");

          expect(resB1.rows[0].res.ok).toBe(false);
          expect(resB1.rows[0].res.statusCode).toBe(409);
          expect(resB1.rows[0].res.code).toBe("settings/version-conflict");

          // --- F.2 : Course concurrente de mise à jour avec le même expected_updated_at ---
          const clientAPid = (
            await clientA.query<{ pid: number }>("SELECT pg_catalog.pg_backend_pid() AS pid;")
          ).rows[0].pid;
          const clientBPid = (
            await clientB.query<{ pid: number }>("SELECT pg_catalog.pg_backend_pid() AS pid;")
          ).rows[0].pid;
          expect(clientAPid).not.toBe(clientBPid);

          const currentRow = await observer.query<{ updated_at: string }>(
            "SELECT updated_at::text AS updated_at FROM public.app_settings WHERE key = 'country_restrictions';"
          );
          const baselineUpdatedAt = currentRow.rows[0].updated_at;

          const frTrueVal = {
            version: 1 as const,
            countries: initialVal.countries.map((x) =>
              x.code === "FR" ? { ...x, allowed: true } : x
            ),
          };
          const frFalseCompetingVal = {
            version: 1 as const,
            countries: initialVal.countries.map((x) =>
              x.code === "FR" ? { ...x, allowed: false } : x
            ),
          };

          await clientA.query("BEGIN;");
          const resA2 = await clientA.query<{ res: { ok: boolean; statusCode: number } }>(
            "SELECT public.sa04_update_app_setting_atomic($1::uuid, 'country_restrictions', $2::jsonb, true, 'Session A winner', $3::timestamptz, NULL, NULL, false) AS res",
            [SYNTHETIC_SA_UUID, JSON.stringify(frTrueVal), baselineUpdatedAt]
          );
          expect(resA2.rows[0].res.ok).toBe(true);
          expect(resA2.rows[0].res.statusCode).toBe(200);

          await clientB.query("BEGIN;");
          let clientB2Settled = false;
          const resB2Promise = clientB
            .query<{ res: { ok: boolean; statusCode: number; code: string } }>(
              "SELECT public.sa04_update_app_setting_atomic($1::uuid, 'country_restrictions', $2::jsonb, true, 'Session B stale loser', $3::timestamptz, NULL, NULL, false) AS res",
              [SYNTHETIC_SA_UUID, JSON.stringify(frFalseCompetingVal), baselineUpdatedAt]
            )
            .then((r) => {
              clientB2Settled = true;
              return r;
            });

          // Attente déterministe et bornée sur pg_stat_activity (session B bloquée sur un verrou par session A)
          const lockTimeoutMs = 5_000;
          const lockDeadline = Date.now() + lockTimeoutMs;
          let observedLock: {
            pid: number;
            wait_event_type: string | null;
            wait_event: string | null;
            blocked_by_a: boolean;
          } | null = null;

          while (Date.now() < lockDeadline) {
            const lockCheck = await observer.query<{
              pid: number;
              wait_event_type: string | null;
              wait_event: string | null;
              blocked_by_a: boolean;
            }>(
              `
                SELECT
                  pid,
                  wait_event_type,
                  wait_event,
                  ($3::integer = ANY(pg_catalog.pg_blocking_pids(pid))) AS blocked_by_a
                FROM pg_catalog.pg_stat_activity
                WHERE datname = $1
                  AND pid = $2
                  AND state = 'active'
                  AND wait_event_type = 'Lock';
              `,
              [MAIN_TEST_DB, clientBPid, clientAPid]
            );
            if (lockCheck.rows.length > 0 && lockCheck.rows[0].blocked_by_a) {
              observedLock = lockCheck.rows[0];
              break;
            }
            await new Promise((resolve) => setTimeout(resolve, 25));
          }

          if (!observedLock) {
            throw new Error(
              `F.2 lock proof failed: session B (pid=${clientBPid}) did not enter wait_event_type='Lock' blocked by session A (pid=${clientAPid}) within ${lockTimeoutMs}ms.`
            );
          }

          expect(observedLock).toMatchObject({
            pid: clientBPid,
            wait_event_type: "Lock",
            blocked_by_a: true,
          });
          expect(clientB2Settled).toBe(false);

          await clientA.query("COMMIT;");
          const resB2 = await resB2Promise;
          await clientB.query("COMMIT;");

          expect(resB2.rows[0].res.ok).toBe(false);
          expect(resB2.rows[0].res.statusCode).toBe(409);
          expect(resB2.rows[0].res.code).toBe("settings/version-conflict");

          // Vérification finale : FR=true (Session A gagnante) et 2 entrées d'audit uniquement (init + A2)
          const finalState = await observer.query<{
            fr_allowed: boolean;
            audit_count: number;
          }>(`
            SELECT
              (
                SELECT (elem -> 'allowed')::boolean
                FROM public.app_settings s,
                     jsonb_array_elements(s.value -> 'countries') AS elem
                WHERE s.key = 'country_restrictions'
                  AND elem ->> 'code' = 'FR'
              ) AS fr_allowed,
              (SELECT count(*)::integer FROM public.audit_logs) AS audit_count;
          `);
          expect(finalState.rows[0]).toEqual({
            fr_allowed: true,
            audit_count: 2,
          });
        } finally {
          await clientA.end();
          await clientB.end();
          await observer.end();
        }
      }, 30_000);
    });

    // =========================================================================
    // GROUPE G — RLS et politiques (app_settings=4, audit_logs=2, total=55/17 tables)
    // =========================================================================
    describe("G — RLS, politiques exactes (app_settings, audit_logs), invariant 55 politiques MIG-06 et différence Storage", () => {
      beforeEach(async () => {
        const c = await mainPool.connect();
        try {
          await setSessionContext(c, "postgres", null, "service_role");
          await c.query("DELETE FROM public.audit_logs;");
          await c.query("DELETE FROM public.app_settings WHERE key = 'country_restrictions';");
        } finally {
          c.release();
        }
      });

      it("vérifie les 4 politiques sur app_settings, les 2 politiques sur audit_logs, leurs expressions exactes et l'invariant global de 55 politiques MIG-06", async () => {
        // 1. ENABLE + FORCE ROW LEVEL SECURITY sur app_settings et audit_logs
        const rlsTables = await mainPool.query<{
          relname: string;
          relrowsecurity: boolean;
          relforcerowsecurity: boolean;
        }>(`
          SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity
          FROM pg_catalog.pg_class c
          JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public'
            AND c.relname IN ('app_settings', 'audit_logs')
          ORDER BY c.relname;
        `);
        expect(rlsTables.rows).toEqual([
          { relname: "app_settings", relrowsecurity: true, relforcerowsecurity: true },
          { relname: "audit_logs", relrowsecurity: true, relforcerowsecurity: true },
        ]);

        // 2. Noms, commandes, rôles et expressions exactes des 4 politiques sur public.app_settings
        const appSettingsPols = await mainPool.query<{
          policyname: string;
          permissive: string;
          roles: string;
          cmd: string;
          qual_norm: string | null;
          check_norm: string | null;
        }>(`
          SELECT
            pol.policyname,
            pol.permissive,
            pol.roles::text AS roles,
            pol.cmd,
            regexp_replace(lower(COALESCE(pol.qual, '')), '[\\s()]+|::text|::uuid|public\\.', '', 'g') AS qual_norm,
            regexp_replace(lower(COALESCE(pol.with_check, '')), '[\\s()]+|::text|::uuid|public\\.', '', 'g') AS check_norm
          FROM pg_catalog.pg_policies pol
          WHERE pol.schemaname = 'public'
            AND pol.tablename = 'app_settings'
          ORDER BY pol.policyname;
        `);

        expect(appSettingsPols.rows).toEqual([
          {
            policyname: "app_settings_insert_super_admin_only",
            permissive: "PERMISSIVE",
            roles: "{authenticated}",
            cmd: "INSERT",
            qual_norm: "",
            check_norm: "is_super_admin",
          },
          {
            policyname: "app_settings_select_public_or_super_admin",
            permissive: "PERMISSIVE",
            roles: "{authenticated}",
            cmd: "SELECT",
            qual_norm: "is_public=trueoris_super_admin",
            check_norm: "",
          },
          {
            policyname: "app_settings_service_role_all",
            permissive: "PERMISSIVE",
            roles: "{service_role}",
            cmd: "ALL",
            qual_norm: "true",
            check_norm: "true",
          },
          {
            policyname: "app_settings_update_super_admin_only",
            permissive: "PERMISSIVE",
            roles: "{authenticated}",
            cmd: "UPDATE",
            qual_norm: "is_super_admin",
            check_norm: "is_super_admin",
          },
        ]);

        // 3. Noms, commandes, rôles et expressions exactes des 2 politiques sur public.audit_logs
        const auditLogsPols = await mainPool.query<{
          policyname: string;
          permissive: string;
          roles: string;
          cmd: string;
          qual_norm: string | null;
          check_norm: string | null;
        }>(`
          SELECT
            pol.policyname,
            pol.permissive,
            pol.roles::text AS roles,
            pol.cmd,
            regexp_replace(lower(COALESCE(pol.qual, '')), '[\\s()]+|::text|::uuid|public\\.', '', 'g') AS qual_norm,
            regexp_replace(lower(COALESCE(pol.with_check, '')), '[\\s()]+|::text|::uuid|public\\.', '', 'g') AS check_norm
          FROM pg_catalog.pg_policies pol
          WHERE pol.schemaname = 'public'
            AND pol.tablename = 'audit_logs'
          ORDER BY pol.policyname;
        `);

        expect(auditLogsPols.rows).toEqual([
          {
            policyname: "audit_logs_select_super_admin_only",
            permissive: "PERMISSIVE",
            roles: "{authenticated}",
            cmd: "SELECT",
            qual_norm: "is_super_admin",
            check_norm: "",
          },
          {
            policyname: "audit_logs_service_role_all",
            permissive: "PERMISSIVE",
            roles: "{service_role}",
            cmd: "ALL",
            qual_norm: "true",
            check_norm: "true",
          },
        ]);

        // 4. Invariant global MIG-06 : exactement 55 politiques RLS couvrant bien les 17 tables publiques
        const expectedMig06Tables = [
          "profiles",
          "user_identity_mappings",
          "projects",
          "project_members",
          "project_files",
          "license_keys",
          "subscriptions",
          "payments",
          "connection_logs",
          "subscriber_usage",
          "audit_logs",
          "feedback",
          "payment_webhook_events",
          "app_settings",
          "commercial_visits",
          "notifications",
          "interactive_diagrams",
        ] as const;
        expect(expectedMig06Tables).toHaveLength(17);

        const totalPols = await mainPool.query<{ total: number }>(`
          SELECT count(*)::integer AS total
          FROM pg_catalog.pg_policies pol
          WHERE pol.schemaname = 'public'
            AND pol.tablename IN (
              'profiles', 'user_identity_mappings', 'projects', 'project_members',
              'project_files', 'license_keys', 'subscriptions', 'payments',
              'connection_logs', 'subscriber_usage', 'audit_logs', 'feedback',
              'payment_webhook_events', 'app_settings', 'commercial_visits',
              'notifications', 'interactive_diagrams'
            );
        `);
        expect(totalPols.rows[0].total).toBe(55);

        const distinctTablesCheck = await mainPool.query<{ distinct_tables: number }>(
          `
            SELECT count(DISTINCT pol.tablename::text)::integer AS distinct_tables
            FROM pg_catalog.pg_policies pol
            WHERE pol.schemaname = 'public'
              AND pol.tablename::text = ANY($1::text[]);
          `,
          [expectedMig06Tables]
        );
        expect(distinctTablesCheck.rows[0].distinct_tables).toBe(17);

        const perTableCoverage = await mainPool.query<{
          tablename: string;
          policy_count: number;
        }>(
          `
            SELECT
              expected.tablename,
              count(pol.policyname)::integer AS policy_count
            FROM unnest($1::text[]) AS expected(tablename)
            LEFT JOIN pg_catalog.pg_policies pol
              ON pol.schemaname = 'public'
             AND pol.tablename::text = expected.tablename
            GROUP BY expected.tablename
            ORDER BY expected.tablename;
          `,
          [expectedMig06Tables]
        );
        expect(perTableCoverage.rows).toHaveLength(17);
        for (const row of perTableCoverage.rows) {
          expect(
            row.policy_count,
            `Expected at least 1 RLS policy on public.${row.tablename}`
          ).toBeGreaterThanOrEqual(1);
        }

        // 5. Application effective de RLS sur app_settings & audit_logs selon le rôle connecté
        const c = await mainPool.connect();
        try {
          await setSessionContext(c, "postgres", null, "service_role");
          await c.query(`
            INSERT INTO public.app_settings (key, value, is_public)
            VALUES ('unrelated_system_flag', '{"keepMe":true}'::jsonb, false)
            ON CONFLICT (key) DO NOTHING;
          `);
          await setSessionContext(c, "service_role", null, "service_role");
          await c.query(
            "SELECT public.sa04_update_app_setting_atomic($1::uuid, 'country_restrictions', $2::jsonb, true, 'PG17 RLS test', NULL, NULL, NULL, true)",
            [SYNTHETIC_SA_UUID, JSON.stringify(cloneDefaultCountryRestrictionsValue())]
          );

          // anon : aucun droit direct
          await setSessionContext(c, "anon", null, "anon");
          await expect(c.query("SELECT * FROM public.app_settings;")).rejects.toThrow(
            /permission denied/i
          );
          await expect(c.query("SELECT * FROM public.audit_logs;")).rejects.toThrow(
            /permission denied/i
          );

          // authenticated (client) : lit is_public=true uniquement, bloqué sur is_public=false, écriture refusée, audit_logs vide
          await setSessionContext(c, "authenticated", SYNTHETIC_CLIENT_UUID, "authenticated");
          const clientSettings = await c.query<{ key: string }>(
            "SELECT key FROM public.app_settings ORDER BY key;"
          );
          expect(clientSettings.rows.map((r) => r.key)).toEqual(["country_restrictions"]);

          await expect(
            c.query(
              "UPDATE public.app_settings SET is_public = false WHERE key = 'country_restrictions';"
            )
          ).resolves.toMatchObject({ rowCount: 0 });
          await expect(
            c.query(
              "INSERT INTO public.app_settings (key, value, is_public) VALUES ('unauthorized_key', '{}'::jsonb, true);"
            )
          ).rejects.toThrow(/row-level security policy/i);
          await expect(
            c.query("DELETE FROM public.app_settings WHERE key = 'country_restrictions';")
          ).rejects.toThrow(/permission denied/i);

          const clientAudits = await c.query("SELECT id FROM public.audit_logs;");
          expect(clientAudits.rows).toHaveLength(0);

          // authenticated (Super Admin synthétique confirmé & actif) : lit aussi is_public=false + audit_logs
          await setSessionContext(c, "authenticated", SYNTHETIC_SA_UUID, "authenticated");
          const saSettings = await c.query<{ key: string }>(
            "SELECT key FROM public.app_settings ORDER BY key;"
          );
          expect(saSettings.rows.map((r) => r.key)).toEqual([
            "country_restrictions",
            "unrelated_system_flag",
          ]);
          const saAudits = await c.query("SELECT id FROM public.audit_logs;");
          expect(saAudits.rows.length).toBeGreaterThanOrEqual(1);
        } finally {
          await c.query("RESET ROLE;");
          c.release();
        }

        // 6. Différence documentée conteneur PG17 standard vs Supabase hébergé :
        //    Dans le conteneur PG17 isolé, storage.objects appartient à `postgres` (et non `supabase_storage_admin`).
        const storageOwner = await mainPool.query<{ owner_name: string }>(`
          SELECT pg_catalog.pg_get_userbyid(c.relowner) AS owner_name
          FROM pg_catalog.pg_class c
          JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'storage' AND c.relname = 'objects';
        `);
        expect(storageOwner.rows[0].owner_name).toBe("postgres");
      });
    });
  }
);
