/**
 * ============================================================================
 * ORTHOGONAL PD&I STUDIO — SA-04 LOT 03 — FIX-02
 * Suite de validation native sur serveur PostgreSQL 17 isolé (Scénarios A à F)
 *
 * Exécution :
 *   - Activée lorsque `SA04_PG17_TEST_URL` pointe vers une instance PostgreSQL 17
 *     locale isolée (`127.0.0.1` ou `localhost`).
 *   - En mode strict (`SA04_PG17_STRICT=1`, obligatoire en CI GitHub Actions),
 *     toute absence d'URL, hôte non local ou moteur hors PostgreSQL 17 échoue en dur.
 *   - Applique verbatim les migrations `MIG02_MIGRATION_FILES` de
 *     `src/db/supabaseSchema.ts` sans simplifier `public.feedback`.
 *   - Utilise uniquement des identités synthétiques locales (zéro donnée réelle,
 *     zéro compte de production, zéro connexion distante).
 * ============================================================================
 */

import { readFile } from "node:fs/promises";
import path from "node:path";
import { Pool, type PoolClient } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { MIG02_MIGRATION_FILES } from "../../db/supabaseSchema.ts";

const ROOT = process.cwd();
const PG17_URL = process.env.SA04_PG17_TEST_URL?.trim() ?? "";
const STRICT_PG17_MODE = process.env.SA04_PG17_STRICT === "1";

if (STRICT_PG17_MODE && !PG17_URL) {
  throw new Error(
    "SA04_PG17_STRICT=1 requires SA04_PG17_TEST_URL pointing to an isolated local PostgreSQL 17 server."
  );
}

const ISOLATED_TEST_DB = "sa04_feedback_pg17_validation";

// Identités 100 % synthétiques (aucun compte réel ni donnée de production)
const SYNTHETIC_SUPER_ADMIN_ID = "10000000-0000-4000-8000-000000000001";
const SYNTHETIC_SUPER_ADMIN_EMAIL = "synthetic-superadmin@sa04-feedback-pg17.local";

const SYNTHETIC_STAFF_ADMIN_ID = "10000000-0000-4000-8000-000000000002";
const SYNTHETIC_STAFF_ADMIN_EMAIL = "synthetic-admin@sa04-feedback-pg17.local";

const SYNTHETIC_CLIENT_A_ID = "10000000-0000-4000-8000-000000000003";
const SYNTHETIC_CLIENT_A_EMAIL = "synthetic-client-a@sa04-feedback-pg17.local";

const SYNTHETIC_CLIENT_B_ID = "10000000-0000-4000-8000-000000000004";
const SYNTHETIC_CLIENT_B_EMAIL = "synthetic-client-b@sa04-feedback-pg17.local";

const SYNTHETIC_UNCONFIRMED_SA_ID = "10000000-0000-4000-8000-000000000005";
const SYNTHETIC_UNCONFIRMED_SA_EMAIL =
  "synthetic-unconfirmed-sa@sa04-feedback-pg17.local";

const SYNTHETIC_SUSPENDED_SA_ID = "10000000-0000-4000-8000-000000000006";
const SYNTHETIC_SUSPENDED_SA_EMAIL =
  "synthetic-suspended-sa@sa04-feedback-pg17.local";

const SYNTHETIC_CASCADE_USER_ID = "10000000-0000-4000-8000-000000000007";
const SYNTHETIC_CASCADE_USER_EMAIL =
  "synthetic-cascade@sa04-feedback-pg17.local";

type PgRoleName = "postgres" | "anon" | "authenticated" | "service_role";

interface FeedbackRowVersion {
  id: string;
  status: string;
  admin_notes: string | null;
  updated_at: string;
}

function assertIsolatedLocalTestUrl(connectionUrl: string): void {
  const parsed = new URL(connectionUrl);
  if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") {
    throw new Error(`Unsupported PostgreSQL protocol: ${parsed.protocol}`);
  }
  if (parsed.hostname !== "127.0.0.1" && parsed.hostname !== "localhost") {
    throw new Error(
      `Refusing non-local PostgreSQL host '${parsed.hostname}': native validation must run strictly on isolated 127.0.0.1/localhost.`
    );
  }
}

function replaceDatabaseInUrl(connectionUrl: string, dbName: string): string {
  const parsed = new URL(connectionUrl);
  parsed.pathname = `/${dbName}`;
  return parsed.toString();
}

async function expectPgError(
  promise: Promise<unknown>,
  expectedCode: string,
  messageRegex?: RegExp
): Promise<void> {
  let caught: unknown = null;
  try {
    await promise;
  } catch (err) {
    caught = err;
  }
  expect(caught, `Expected PostgreSQL error ${expectedCode}`).toBeTruthy();
  const pgErr = caught as { code?: string; message?: string };
  expect(pgErr.code).toBe(expectedCode);
  if (messageRegex) {
    expect(pgErr.message ?? "").toMatch(messageRegex);
  }
}

async function setSessionContext(
  client: PoolClient,
  pgRole: PgRoleName,
  uid: string | null,
  jwtRoleClaim: string = pgRole === "postgres" ? "service_role" : pgRole
): Promise<void> {
  await client.query("RESET ROLE;");
  await client.query(
    "SELECT pg_catalog.set_config('request.jwt.claim.role', $1, false)",
    [jwtRoleClaim]
  );
  await client.query(
    "SELECT pg_catalog.set_config('request.jwt.claim.sub', $1, false)",
    [uid ?? ""]
  );
  if (pgRole !== "postgres") {
    await client.query(`SET ROLE ${pgRole};`);
  }
}

async function resetSessionContext(client: PoolClient): Promise<void> {
  await client.query("RESET ROLE;");
  await client.query(
    "SELECT pg_catalog.set_config('request.jwt.claim.role', 'service_role', false)"
  );
  await client.query(
    "SELECT pg_catalog.set_config('request.jwt.claim.sub', '', false)"
  );
}

async function withSessionRole<T>(
  pool: Pool,
  pgRole: PgRoleName,
  uid: string | null,
  fn: (client: PoolClient) => Promise<T>,
  jwtRoleClaim?: string
): Promise<T> {
  const client = await pool.connect();
  try {
    await setSessionContext(client, pgRole, uid, jwtRoleClaim);
    return await fn(client);
  } finally {
    await resetSessionContext(client).catch(() => undefined);
    client.release();
  }
}

async function ensureClusterRoles(adminPool: Pool): Promise<void> {
  await adminPool.query(`
    DO $$
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'anon') THEN
        CREATE ROLE anon NOLOGIN NOINHERIT;
      END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'authenticated') THEN
        CREATE ROLE authenticated NOLOGIN NOINHERIT;
      END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'service_role') THEN
        CREATE ROLE service_role NOLOGIN NOINHERIT BYPASSRLS;
      END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'authenticator') THEN
        CREATE ROLE authenticator NOLOGIN NOINHERIT;
      END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'supabase_admin') THEN
        CREATE ROLE supabase_admin NOLOGIN NOINHERIT BYPASSRLS;
      END IF;

      GRANT anon, authenticated, service_role TO authenticator;
    END
    $$;
  `);
}

async function recreateDisposableDatabase(
  adminPool: Pool,
  dbName: string
): Promise<void> {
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

async function executeConditionalRollback(
  client: PoolClient,
  params: {
    id: string;
    prevStatus: string;
    prevAdminNotes: string | null;
    prevUpdatedAt: string;
    writtenStatus: string;
    writtenAdminNotes: string | null;
    writtenUpdatedAt: string;
  }
): Promise<FeedbackRowVersion[]> {
  if (params.writtenAdminNotes === null) {
    const res = await client.query<FeedbackRowVersion>(
      `
        UPDATE public.feedback
        SET status = $1, admin_notes = $2, updated_at = $3::timestamptz
        WHERE id = $4
          AND status = $5
          AND updated_at = $6::timestamptz
          AND admin_notes IS NULL
        RETURNING id, status, admin_notes, updated_at::text AS updated_at
      `,
      [
        params.prevStatus,
        params.prevAdminNotes,
        params.prevUpdatedAt,
        params.id,
        params.writtenStatus,
        params.writtenUpdatedAt,
      ]
    );
    return res.rows;
  }

  const res = await client.query<FeedbackRowVersion>(
    `
      UPDATE public.feedback
      SET status = $1, admin_notes = $2, updated_at = $3::timestamptz
      WHERE id = $4
        AND status = $5
        AND updated_at = $6::timestamptz
        AND admin_notes = $7
      RETURNING id, status, admin_notes, updated_at::text AS updated_at
    `,
    [
      params.prevStatus,
      params.prevAdminNotes,
      params.prevUpdatedAt,
      params.id,
      params.writtenStatus,
      params.writtenUpdatedAt,
      params.writtenAdminNotes,
    ]
  );
  return res.rows;
}

describe.skipIf(!PG17_URL)(
  "SA-04 Lot 03 FIX-02 — Validation PostgreSQL 17 native (public.feedback & rollback FIX-01)",
  () => {
    let adminPool: Pool;
    let testPool: Pool;
    let migrationSqlCache: readonly { relPath: string; sql: string }[] = [];

    async function rebuildMig02SchemaAndSyntheticUsers(): Promise<void> {
      const client = await testPool.connect();
      try {
        await resetSessionContext(client);
        await client.query(`
          DROP SCHEMA IF EXISTS public CASCADE;
          CREATE SCHEMA public;
          DROP SCHEMA IF EXISTS auth CASCADE;
          CREATE SCHEMA auth;

          CREATE TABLE auth.users (
            id uuid PRIMARY KEY,
            email text UNIQUE NOT NULL,
            email_confirmed_at timestamptz,
            created_at timestamptz NOT NULL DEFAULT now()
          );

          CREATE OR REPLACE FUNCTION auth.uid()
          RETURNS uuid
          LANGUAGE sql
          STABLE
          AS $$
            SELECT NULLIF(pg_catalog.current_setting('request.jwt.claim.sub', true), '')::uuid;
          $$;

          CREATE OR REPLACE FUNCTION auth.role()
          RETURNS text
          LANGUAGE sql
          STABLE
          AS $$
            SELECT COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), 'anon');
          $$;

          GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
          GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;
          GRANT EXECUTE ON FUNCTION auth.uid() TO anon, authenticated, service_role;
          GRANT EXECUTE ON FUNCTION auth.role() TO anon, authenticated, service_role;
        `);

        for (const migration of migrationSqlCache) {
          await client.query(migration.sql);
        }

        const syntheticIdentityParams = [
          SYNTHETIC_SUPER_ADMIN_ID,
          SYNTHETIC_SUPER_ADMIN_EMAIL,
          SYNTHETIC_STAFF_ADMIN_ID,
          SYNTHETIC_STAFF_ADMIN_EMAIL,
          SYNTHETIC_CLIENT_A_ID,
          SYNTHETIC_CLIENT_A_EMAIL,
          SYNTHETIC_CLIENT_B_ID,
          SYNTHETIC_CLIENT_B_EMAIL,
          SYNTHETIC_UNCONFIRMED_SA_ID,
          SYNTHETIC_UNCONFIRMED_SA_EMAIL,
          SYNTHETIC_SUSPENDED_SA_ID,
          SYNTHETIC_SUSPENDED_SA_EMAIL,
          SYNTHETIC_CASCADE_USER_ID,
          SYNTHETIC_CASCADE_USER_EMAIL,
        ];

        await client.query(
          `
            INSERT INTO auth.users (id, email, email_confirmed_at) VALUES
              ($1, $2, now()),
              ($3, $4, now()),
              ($5, $6, now()),
              ($7, $8, now()),
              ($9, $10, NULL),
              ($11, $12, now()),
              ($13, $14, now())
          `,
          syntheticIdentityParams
        );

        await client.query(
          `
            INSERT INTO public.profiles (id, email, name, role, status) VALUES
              ($1, $2, 'Synthetic Super Admin', 'super_admin', 'active'),
              ($3, $4, 'Synthetic Staff Admin', 'admin', 'active'),
              ($5, $6, 'Synthetic Client A', 'client', 'active'),
              ($7, $8, 'Synthetic Client B', 'client', 'active'),
              ($9, $10, 'Synthetic Unconfirmed SA', 'super_admin', 'active'),
              ($11, $12, 'Synthetic Suspended SA', 'super_admin', 'suspended'),
              ($13, $14, 'Synthetic Cascade User', 'client', 'active')
          `,
          syntheticIdentityParams
        );
      } finally {
        await resetSessionContext(client).catch(() => undefined);
        client.release();
      }
    }

    async function seedFeedbackAsServiceRole(overrides?: {
      userId?: string;
      userEmail?: string;
      userName?: string | null;
      category?: string;
      rating?: number;
      title?: string;
      message?: string;
      status?: string;
      adminNotes?: string | null;
    }): Promise<FeedbackRowVersion> {
      return withSessionRole(testPool, "service_role", null, async (client) => {
        const res = await client.query<FeedbackRowVersion>(
          `
            INSERT INTO public.feedback (
              user_id,
              user_email,
              user_name,
              category,
              rating,
              title,
              message,
              status,
              admin_notes
            )
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
            RETURNING id, status, admin_notes, updated_at::text AS updated_at
          `,
          [
            overrides?.userId ?? SYNTHETIC_CLIENT_A_ID,
            overrides?.userEmail ?? SYNTHETIC_CLIENT_A_EMAIL,
            overrides?.userName === undefined
              ? "Synthetic Client A"
              : overrides.userName,
            overrides?.category ?? "bug_report",
            overrides?.rating ?? 4,
            overrides?.title ?? "Synthetic Feedback Title",
            overrides?.message ?? "Synthetic feedback message body for PG17 test.",
            overrides?.status ?? "new",
            overrides?.adminNotes === undefined ? null : overrides.adminNotes,
          ]
        );
        return res.rows[0];
      });
    }

    beforeAll(async () => {
      assertIsolatedLocalTestUrl(PG17_URL);

      migrationSqlCache = await Promise.all(
        MIG02_MIGRATION_FILES.map(async (relPath) => ({
          relPath,
          sql: await readFile(path.join(ROOT, relPath), "utf8"),
        }))
      );

      adminPool = new Pool({
        connectionString: PG17_URL,
        max: 2,
        connectionTimeoutMillis: 5000,
      });

      const versionRes = await adminPool.query<{
        version: string;
        server_version_num: number;
      }>(
        "SELECT version() AS version, current_setting('server_version_num')::int AS server_version_num"
      );
      const pgVersion = versionRes.rows[0]?.version ?? "";
      const pgVersionNum = versionRes.rows[0]?.server_version_num ?? 0;

      expect(pgVersion).toMatch(/^PostgreSQL 17\./);
      expect(pgVersionNum).toBeGreaterThanOrEqual(170000);
      expect(pgVersionNum).toBeLessThan(180000);

      await ensureClusterRoles(adminPool);
      await recreateDisposableDatabase(adminPool, ISOLATED_TEST_DB);

      testPool = new Pool({
        connectionString: replaceDatabaseInUrl(PG17_URL, ISOLATED_TEST_DB),
        max: 4,
        connectionTimeoutMillis: 5000,
      });
    }, 30_000);

    beforeEach(async () => {
      await rebuildMig02SchemaAndSyntheticUsers();
    }, 20_000);

    afterAll(async () => {
      if (testPool) {
        await testPool.end().catch(() => undefined);
      }
      if (adminPool) {
        await adminPool
          .query(
            `
              SELECT pg_catalog.pg_terminate_backend(pid)
              FROM pg_catalog.pg_stat_activity
              WHERE datname = $1 AND pid <> pg_catalog.pg_backend_pid();
            `,
            [ISOLATED_TEST_DB]
          )
          .catch(() => undefined);
        await adminPool
          .query(`DROP DATABASE IF EXISTS "${ISOLATED_TEST_DB}";`)
          .catch(() => undefined);
        await adminPool.end().catch(() => undefined);
      }
    });

    // =========================================================================
    // SCÉNARIO A — MIGRATION ET STRUCTURE
    // =========================================================================
    it("Scénario A — applique MIG02_MIGRATION_FILES verbatim et vérifie la structure complète de public.feedback", async () => {
      expect(MIG02_MIGRATION_FILES).toEqual([
        "supabase/migrations/20261123000100_mig02_supabase_core_schema.sql",
        "supabase/migrations/20261123000200_mig02_supabase_rls_and_security.sql",
        "supabase/migrations/20261123000300_mig02_fix01_security_definer_service_role_guard.sql",
      ]);

      // 1. Existence exacte de public.feedback et absence de doublon / table alternative
      const regRes = await testPool.query<{ oid: string | null }>(
        "SELECT to_regclass('public.feedback')::text AS oid"
      );
      expect(regRes.rows[0]?.oid).toBe("feedback");

      const feedbackTablesRes = await testPool.query<{ tablename: string }>(
        `
          SELECT tablename
          FROM pg_catalog.pg_tables
          WHERE schemaname = 'public' AND tablename ILIKE '%feedback%'
          ORDER BY tablename
        `
      );
      expect(feedbackTablesRes.rows.map((r) => r.tablename)).toEqual([
        "feedback",
      ]);

      // 2. Colonnes, types, nullabilité et valeurs par défaut attendus par le service Feedback
      const colsRes = await testPool.query<{
        column_name: string;
        data_type: string;
        is_nullable: string;
        column_default: string | null;
      }>(
        `
          SELECT column_name, data_type, is_nullable, column_default
          FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'feedback'
          ORDER BY ordinal_position
        `
      );

      expect(
        colsRes.rows.map((c) => ({
          name: c.column_name,
          type: c.data_type,
          nullable: c.is_nullable,
        }))
      ).toEqual([
        { name: "id", type: "uuid", nullable: "NO" },
        { name: "user_id", type: "uuid", nullable: "NO" },
        { name: "user_email", type: "text", nullable: "NO" },
        { name: "user_name", type: "text", nullable: "YES" },
        { name: "category", type: "text", nullable: "NO" },
        { name: "rating", type: "smallint", nullable: "NO" },
        { name: "title", type: "text", nullable: "NO" },
        { name: "message", type: "text", nullable: "NO" },
        { name: "status", type: "text", nullable: "NO" },
        { name: "admin_notes", type: "text", nullable: "YES" },
        { name: "created_at", type: "timestamp with time zone", nullable: "NO" },
        { name: "updated_at", type: "timestamp with time zone", nullable: "NO" },
      ]);

      const defaultsByCol = new Map(
        colsRes.rows.map((c) => [c.column_name, c.column_default ?? ""])
      );
      expect(defaultsByCol.get("id")).toContain("gen_random_uuid()");
      expect(defaultsByCol.get("status")).toContain("'new'");
      expect(defaultsByCol.get("created_at")).toContain("now()");
      expect(defaultsByCol.get("updated_at")).toContain("now()");

      // 3. Clé primaire et clé étrangère vers public.profiles(id) ON DELETE CASCADE
      const pkRes = await testPool.query<{ cols: string[] }>(
        `
          SELECT array_agg(a.attname::text ORDER BY k.ordinality)::text[] AS cols
          FROM pg_catalog.pg_constraint c
          CROSS JOIN LATERAL unnest(c.conkey) WITH ORDINALITY k(attnum, ordinality)
          JOIN pg_catalog.pg_attribute a
            ON a.attrelid = c.conrelid AND a.attnum = k.attnum
          WHERE c.conrelid = 'public.feedback'::regclass AND c.contype = 'p'
          GROUP BY c.oid
        `
      );
      expect(pkRes.rows[0]?.cols).toEqual(["id"]);

      const fkRes = await testPool.query<{
        column_name: string;
        target_table: string;
        target_column: string;
        delete_action: string;
      }>(
        `
          SELECT
            src_att.attname AS column_name,
            c.confrelid::regclass::text AS target_table,
            dst_att.attname AS target_column,
            c.confdeltype::text AS delete_action
          FROM pg_catalog.pg_constraint c
          JOIN pg_catalog.pg_attribute src_att
            ON src_att.attrelid = c.conrelid AND src_att.attnum = c.conkey[1]
          JOIN pg_catalog.pg_attribute dst_att
            ON dst_att.attrelid = c.confrelid AND dst_att.attnum = c.confkey[1]
          WHERE c.conrelid = 'public.feedback'::regclass AND c.contype = 'f'
        `
      );
      expect(fkRes.rows).toEqual([
        {
          column_name: "user_id",
          target_table: "profiles",
          target_column: "id",
          delete_action: "c", // ON DELETE CASCADE
        },
      ]);

      // 4. Contraintes CHECK réellement installées
      const checksRes = await testPool.query<{ definition: string }>(
        `
          SELECT pg_catalog.pg_get_constraintdef(c.oid) AS definition
          FROM pg_catalog.pg_constraint c
          WHERE c.conrelid = 'public.feedback'::regclass AND c.contype = 'c'
          ORDER BY c.conname
        `
      );
      const checkDefs = checksRes.rows.map((r) => r.definition).join("\n");
      expect(checksRes.rows.length).toBeGreaterThanOrEqual(8);
      expect(checkDefs).toContain("feature_request");
      expect(checkDefs).toContain("bug_report");
      expect(checkDefs).toContain("general_feedback");
      expect(checkDefs).toContain("satisfaction");
      expect(checkDefs).toContain("rating");
      expect(checkDefs).toContain("in_progress");
      expect(checkDefs).toContain("user_name");
      expect(checkDefs).toContain("100");
      expect(checkDefs).toContain("admin_notes");
      expect(checkDefs).toContain("2000");

      // 5. Index attendus
      const indexesRes = await testPool.query<{ indexname: string }>(
        `
          SELECT indexname
          FROM pg_catalog.pg_indexes
          WHERE schemaname = 'public' AND tablename = 'feedback'
          ORDER BY indexname
        `
      );
      expect(indexesRes.rows.map((r) => r.indexname)).toEqual(
        expect.arrayContaining([
          "feedback_pkey",
          "idx_feedback_status_created",
          "idx_feedback_user_created",
        ])
      );

      // 6. Triggers réellement installés sur public.feedback
      const triggersRes = await testPool.query<{
        tgname: string;
        fn_name: string;
      }>(
        `
          SELECT t.tgname, p.proname AS fn_name
          FROM pg_catalog.pg_trigger t
          JOIN pg_catalog.pg_proc p ON p.oid = t.tgfoid
          WHERE t.tgrelid = 'public.feedback'::regclass
            AND NOT t.tgisinternal
          ORDER BY t.tgname
        `
      );
      expect(triggersRes.rows).toEqual([
        { tgname: "trg_feedback_guard_fields", fn_name: "guard_feedback_fields" },
        {
          tgname: "trg_feedback_set_updated_at",
          fn_name: "set_current_timestamp_updated_at",
        },
      ]);
    });

    // =========================================================================
    // SCÉNARIO B — CONTRAINTES MÉTIER SQL RÉELLES
    // =========================================================================
    it("Scénario B — applique les contraintes SQL réelles (catégories, rating, statut, longueurs, NOT NULL, NULL et FK cascade)", async () => {
      await withSessionRole(testPool, "service_role", null, async (client) => {
        // 1. Toutes les catégories autorisées passent ; une catégorie inconnue échoue (23514)
        for (const cat of [
          "feature_request",
          "bug_report",
          "general_feedback",
          "satisfaction",
        ]) {
          const ok = await client.query<{ status: string }>(
            `
              INSERT INTO public.feedback (user_id, user_email, category, rating, title, message)
              VALUES ($1, $2, $3, 5, 'Valid category', 'Valid message')
              RETURNING status
            `,
            [SYNTHETIC_CLIENT_A_ID, SYNTHETIC_CLIENT_A_EMAIL, cat]
          );
          expect(ok.rows[0]?.status).toBe("new");
        }

        await expectPgError(
          client.query(
            `
              INSERT INTO public.feedback (user_id, user_email, category, rating, title, message)
              VALUES ($1, $2, 'invalid_category', 4, 'Bad cat', 'Body')
            `,
            [SYNTHETIC_CLIENT_A_ID, SYNTHETIC_CLIENT_A_EMAIL]
          ),
          "23514"
        );

        // 2. Rating : 1 et 5 acceptés ; 0, 6 et NULL rejetés
        for (const validRating of [1, 5]) {
          const r = await client.query<{ rating: number }>(
            `
              INSERT INTO public.feedback (user_id, user_email, category, rating, title, message)
              VALUES ($1, $2, 'satisfaction', $3, 'Rating boundary', 'Body')
              RETURNING rating
            `,
            [SYNTHETIC_CLIENT_A_ID, SYNTHETIC_CLIENT_A_EMAIL, validRating]
          );
          expect(r.rows[0]?.rating).toBe(validRating);
        }

        for (const invalidRating of [0, 6]) {
          await expectPgError(
            client.query(
              `
                INSERT INTO public.feedback (user_id, user_email, category, rating, title, message)
                VALUES ($1, $2, 'satisfaction', $3, 'Bad rating', 'Body')
              `,
              [SYNTHETIC_CLIENT_A_ID, SYNTHETIC_CLIENT_A_EMAIL, invalidRating]
            ),
            "23514"
          );
        }

        await expectPgError(
          client.query(
            `
              INSERT INTO public.feedback (user_id, user_email, category, rating, title, message)
              VALUES ($1, $2, 'satisfaction', NULL, 'Null rating', 'Body')
            `,
            [SYNTHETIC_CLIENT_A_ID, SYNTHETIC_CLIENT_A_EMAIL]
          ),
          "23502"
        );

        // 3. Statut : 4 valeurs autorisées acceptées ; statut invalide rejeté ; NULL rejeté
        for (const st of ["new", "reviewed", "in_progress", "resolved"]) {
          const r = await client.query<{ status: string }>(
            `
              INSERT INTO public.feedback (user_id, user_email, category, rating, title, message, status)
              VALUES ($1, $2, 'general_feedback', 3, 'Status check', 'Body', $3)
              RETURNING status
            `,
            [SYNTHETIC_CLIENT_A_ID, SYNTHETIC_CLIENT_A_EMAIL, st]
          );
          expect(r.rows[0]?.status).toBe(st);
        }

        await expectPgError(
          client.query(
            `
              INSERT INTO public.feedback (user_id, user_email, category, rating, title, message, status)
              VALUES ($1, $2, 'general_feedback', 3, 'Invalid status', 'Body', 'closed')
            `,
            [SYNTHETIC_CLIENT_A_ID, SYNTHETIC_CLIENT_A_EMAIL]
          ),
          "23514"
        );

        await expectPgError(
          client.query(
            `
              INSERT INTO public.feedback (user_id, user_email, category, rating, title, message, status)
              VALUES ($1, $2, 'general_feedback', 3, 'Null status', 'Body', NULL)
            `,
            [SYNTHETIC_CLIENT_A_ID, SYNTHETIC_CLIENT_A_EMAIL]
          ),
          "23502"
        );

        // 4. user_name : NULL accepté, 100 car. accepté, 101 car. rejeté
        const nullUserName = await client.query<{ user_name: string | null }>(
          `
            INSERT INTO public.feedback (user_id, user_email, user_name, category, rating, title, message)
            VALUES ($1, $2, NULL, 'bug_report', 4, 'Null name', 'Body')
            RETURNING user_name
          `,
          [SYNTHETIC_CLIENT_A_ID, SYNTHETIC_CLIENT_A_EMAIL]
        );
        expect(nullUserName.rows[0]?.user_name).toBeNull();

        const maxUserName = "U".repeat(100);
        const okUserName = await client.query<{ user_name: string }>(
          `
            INSERT INTO public.feedback (user_id, user_email, user_name, category, rating, title, message)
            VALUES ($1, $2, $3, 'bug_report', 4, '100 char name', 'Body')
            RETURNING user_name
          `,
          [SYNTHETIC_CLIENT_A_ID, SYNTHETIC_CLIENT_A_EMAIL, maxUserName]
        );
        expect(okUserName.rows[0]?.user_name.length).toBe(100);

        await expectPgError(
          client.query(
            `
              INSERT INTO public.feedback (user_id, user_email, user_name, category, rating, title, message)
              VALUES ($1, $2, $3, 'bug_report', 4, '101 char name', 'Body')
            `,
            [SYNTHETIC_CLIENT_A_ID, SYNTHETIC_CLIENT_A_EMAIL, "U".repeat(101)]
          ),
          "23514"
        );

        // 5. admin_notes : NULL accepté, 2000 car. accepté, 2001 car. rejeté
        const nullNotes = await client.query<{ admin_notes: string | null }>(
          `
            INSERT INTO public.feedback (user_id, user_email, category, rating, title, message, admin_notes)
            VALUES ($1, $2, 'bug_report', 4, 'Null notes', 'Body', NULL)
            RETURNING admin_notes
          `,
          [SYNTHETIC_CLIENT_A_ID, SYNTHETIC_CLIENT_A_EMAIL]
        );
        expect(nullNotes.rows[0]?.admin_notes).toBeNull();

        const maxNotes = "N".repeat(2000);
        const okNotes = await client.query<{ admin_notes: string }>(
          `
            INSERT INTO public.feedback (user_id, user_email, category, rating, title, message, admin_notes)
            VALUES ($1, $2, 'bug_report', 4, '2000 char notes', 'Body', $3)
            RETURNING admin_notes
          `,
          [SYNTHETIC_CLIENT_A_ID, SYNTHETIC_CLIENT_A_EMAIL, maxNotes]
        );
        expect(okNotes.rows[0]?.admin_notes.length).toBe(2000);

        await expectPgError(
          client.query(
            `
              INSERT INTO public.feedback (user_id, user_email, category, rating, title, message, admin_notes)
              VALUES ($1, $2, 'bug_report', 4, '2001 char notes', 'Body', $3)
            `,
            [SYNTHETIC_CLIENT_A_ID, SYNTHETIC_CLIENT_A_EMAIL, "N".repeat(2001)]
          ),
          "23514"
        );

        // 6. Champs obligatoires (NOT NULL + btrim non vide + bornes email/title/message + FK profiles)
        await expectPgError(
          client.query(
            `
              INSERT INTO public.feedback (user_id, user_email, category, rating, title, message)
              VALUES (NULL, $1, 'bug_report', 4, 'No user', 'Body')
            `,
            [SYNTHETIC_CLIENT_A_EMAIL]
          ),
          "23502"
        );

        await expectPgError(
          client.query(
            `
              INSERT INTO public.feedback (user_id, user_email, category, rating, title, message)
              VALUES ($1, 'ab', 'bug_report', 4, 'Short email', 'Body')
            `,
            [SYNTHETIC_CLIENT_A_ID]
          ),
          "23514"
        );

        await expectPgError(
          client.query(
            `
              INSERT INTO public.feedback (user_id, user_email, category, rating, title, message)
              VALUES ($1, $2, 'bug_report', 4, '   ', 'Body')
            `,
            [SYNTHETIC_CLIENT_A_ID, SYNTHETIC_CLIENT_A_EMAIL]
          ),
          "23514"
        );

        await expectPgError(
          client.query(
            `
              INSERT INTO public.feedback (user_id, user_email, category, rating, title, message)
              VALUES ($1, $2, 'bug_report', 4, $3, 'Body')
            `,
            [SYNTHETIC_CLIENT_A_ID, SYNTHETIC_CLIENT_A_EMAIL, "T".repeat(201)]
          ),
          "23514"
        );

        await expectPgError(
          client.query(
            `
              INSERT INTO public.feedback (user_id, user_email, category, rating, title, message)
              VALUES ($1, $2, 'bug_report', 4, 'Empty msg', '   ')
            `,
            [SYNTHETIC_CLIENT_A_ID, SYNTHETIC_CLIENT_A_EMAIL]
          ),
          "23514"
        );

        await expectPgError(
          client.query(
            `
              INSERT INTO public.feedback (user_id, user_email, category, rating, title, message)
              VALUES ($1, $2, 'bug_report', 4, 'Long msg', $3)
            `,
            [SYNTHETIC_CLIENT_A_ID, SYNTHETIC_CLIENT_A_EMAIL, "M".repeat(4001)]
          ),
          "23514"
        );

        // FK vers public.profiles : UUID inconnu rejeté (23503)
        await expectPgError(
          client.query(
            `
              INSERT INTO public.feedback (user_id, user_email, category, rating, title, message)
              VALUES ('99999999-9999-4999-8999-999999999999', 'ghost@sa04-feedback-pg17.local', 'bug_report', 4, 'Ghost FK', 'Body')
            `
          ),
          "23503"
        );

        // ON DELETE CASCADE depuis public.profiles
        const cascadeFb = await client.query<{ id: string }>(
          `
            INSERT INTO public.feedback (user_id, user_email, category, rating, title, message)
            VALUES ($1, $2, 'bug_report', 4, 'Cascade check', 'Body')
            RETURNING id
          `,
          [SYNTHETIC_CASCADE_USER_ID, SYNTHETIC_CASCADE_USER_EMAIL]
        );
        await client.query("DELETE FROM public.profiles WHERE id = $1", [
          SYNTHETIC_CASCADE_USER_ID,
        ]);
        const afterCascade = await client.query<{ cnt: number }>(
          "SELECT count(*)::int AS cnt FROM public.feedback WHERE id = $1",
          [cascadeFb.rows[0]?.id]
        );
        expect(afterCascade.rows[0]?.cnt).toBe(0);
      });
    });

    // =========================================================================
    // SCÉNARIO C — RLS ET PRIVILÈGES
    // =========================================================================
    it("Scénario C — vérifie ENABLE + FORCE RLS, les 4 policies MIG-02, les privilèges effectifs et l'isolation par rôle", async () => {
      // 1. ENABLE ROW LEVEL SECURITY + FORCE ROW LEVEL SECURITY
      const rlsFlags = await testPool.query<{
        relrowsecurity: boolean;
        relforcerowsecurity: boolean;
      }>(
        `
          SELECT c.relrowsecurity, c.relforcerowsecurity
          FROM pg_catalog.pg_class c
          JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND c.relname = 'feedback'
        `
      );
      expect(rlsFlags.rows).toEqual([
        { relrowsecurity: true, relforcerowsecurity: true },
      ]);

      // 2. Présence et définition des 4 policies MIG-02 attendues
      const policiesRes = await testPool.query<{
        policyname: string;
        cmd: string;
        roles: string[];
        qual: string | null;
        with_check: string | null;
      }>(
        `
          SELECT policyname, cmd, roles::text[] AS roles, qual, with_check
          FROM pg_catalog.pg_policies
          WHERE schemaname = 'public' AND tablename = 'feedback'
          ORDER BY policyname
        `
      );

      expect(
        policiesRes.rows.map((p) => ({
          name: p.policyname,
          cmd: p.cmd,
          roles: p.roles,
        }))
      ).toEqual([
        {
          name: "feedback_insert_self_only",
          cmd: "INSERT",
          roles: ["authenticated"],
        },
        {
          name: "feedback_select_self_or_super_admin",
          cmd: "SELECT",
          roles: ["authenticated"],
        },
        {
          name: "feedback_service_role_all",
          cmd: "ALL",
          roles: ["service_role"],
        },
        {
          name: "feedback_update_super_admin_only",
          cmd: "UPDATE",
          roles: ["authenticated"],
        },
      ]);

      const byPolicy = new Map(policiesRes.rows.map((p) => [p.policyname, p]));
      expect(byPolicy.get("feedback_insert_self_only")?.with_check).toContain(
        "auth.uid()"
      );
      expect(byPolicy.get("feedback_insert_self_only")?.with_check).toContain(
        "current_user_matches_profile_email"
      );
      expect(
        byPolicy.get("feedback_select_self_or_super_admin")?.qual
      ).toContain("is_super_admin");
      expect(byPolicy.get("feedback_update_super_admin_only")?.qual).toContain(
        "is_super_admin"
      );
      expect(
        byPolicy.get("feedback_update_super_admin_only")?.with_check
      ).toContain("is_super_admin");

      // 3. Privilèges effectifs des rôles anon, authenticated et service_role
      const privRes = await testPool.query<{
        anon_select: boolean;
        anon_insert: boolean;
        anon_update: boolean;
        anon_delete: boolean;
        auth_select: boolean;
        auth_insert: boolean;
        auth_update: boolean;
        auth_delete: boolean;
        srv_select: boolean;
        srv_insert: boolean;
        srv_update: boolean;
        srv_delete: boolean;
      }>(`
        SELECT
          has_table_privilege('anon', 'public.feedback', 'SELECT') AS anon_select,
          has_table_privilege('anon', 'public.feedback', 'INSERT') AS anon_insert,
          has_table_privilege('anon', 'public.feedback', 'UPDATE') AS anon_update,
          has_table_privilege('anon', 'public.feedback', 'DELETE') AS anon_delete,
          has_table_privilege('authenticated', 'public.feedback', 'SELECT') AS auth_select,
          has_table_privilege('authenticated', 'public.feedback', 'INSERT') AS auth_insert,
          has_table_privilege('authenticated', 'public.feedback', 'UPDATE') AS auth_update,
          has_table_privilege('authenticated', 'public.feedback', 'DELETE') AS auth_delete,
          has_table_privilege('service_role', 'public.feedback', 'SELECT') AS srv_select,
          has_table_privilege('service_role', 'public.feedback', 'INSERT') AS srv_insert,
          has_table_privilege('service_role', 'public.feedback', 'UPDATE') AS srv_update,
          has_table_privilege('service_role', 'public.feedback', 'DELETE') AS srv_delete
      `);
      expect(privRes.rows[0]).toEqual({
        anon_select: false,
        anon_insert: false,
        anon_update: false,
        anon_delete: false,
        auth_select: true,
        auth_insert: true,
        auth_update: true,
        auth_delete: false,
        srv_select: true,
        srv_insert: true,
        srv_update: true,
        srv_delete: true,
      });

      // Seed deux lignes : une pour Client A, une pour Client B
      const fbA = await seedFeedbackAsServiceRole({
        userId: SYNTHETIC_CLIENT_A_ID,
        userEmail: SYNTHETIC_CLIENT_A_EMAIL,
        title: "Client A feedback",
      });
      const fbB = await seedFeedbackAsServiceRole({
        userId: SYNTHETIC_CLIENT_B_ID,
        userEmail: SYNTHETIC_CLIENT_B_EMAIL,
        title: "Client B feedback",
      });

      // 4. Rôle anon : totalement bloqué (42501)
      await withSessionRole(testPool, "anon", null, async (client) => {
        await expectPgError(
          client.query("SELECT id FROM public.feedback"),
          "42501"
        );
        await expectPgError(
          client.query(
            `
              INSERT INTO public.feedback (user_id, user_email, category, rating, title, message)
              VALUES ($1, $2, 'bug_report', 4, 'Anon insert', 'Denied')
            `,
            [SYNTHETIC_CLIENT_A_ID, SYNTHETIC_CLIENT_A_EMAIL]
          ),
          "42501"
        );
      });

      // 5. Client A authentifié : lecture propre uniquement, insertion propre autorisée,
      //    usurpation/mutation admin/suppression impossibles
      await withSessionRole(
        testPool,
        "authenticated",
        SYNTHETIC_CLIENT_A_ID,
        async (client) => {
          const visible = await client.query<{ id: string }>(
            "SELECT id FROM public.feedback ORDER BY created_at"
          );
          expect(visible.rows.map((r) => r.id)).toEqual([fbA.id]);

          // Soumission légitime de son propre feedback (status='new', admin_notes NULL)
          const inserted = await client.query<{ id: string }>(
            `
              INSERT INTO public.feedback (user_id, user_email, category, rating, title, message)
              VALUES ($1, $2, 'feature_request', 5, 'Client A own submit', 'Legitimate')
              RETURNING id
            `,
            [SYNTHETIC_CLIENT_A_ID, SYNTHETIC_CLIENT_A_EMAIL]
          );
          expect(inserted.rows).toHaveLength(1);

          // Impossible d'insérer pour un autre utilisateur ou avec un email usurpé
          await expectPgError(
            client.query(
              `
                INSERT INTO public.feedback (user_id, user_email, category, rating, title, message)
                VALUES ($1, $2, 'feature_request', 5, 'Spoofed user_id', 'Denied')
              `,
              [SYNTHETIC_CLIENT_B_ID, SYNTHETIC_CLIENT_B_EMAIL]
            ),
            "42501"
          );
          await expectPgError(
            client.query(
              `
                INSERT INTO public.feedback (user_id, user_email, category, rating, title, message)
                VALUES ($1, $2, 'feature_request', 5, 'Spoofed email', 'Denied')
              `,
              [SYNTHETIC_CLIENT_A_ID, SYNTHETIC_CLIENT_B_EMAIL]
            ),
            "42501"
          );

          // Impossible pour un client de mettre à jour status ou admin_notes (RLS USING is_super_admin())
          const clientUpdate = await client.query(
            "UPDATE public.feedback SET status = 'resolved', admin_notes = 'hacked' WHERE id = $1 RETURNING id",
            [fbA.id]
          );
          expect(clientUpdate.rows).toHaveLength(0);

          // Impossible de supprimer (DELETE révoqué sur authenticated)
          await expectPgError(
            client.query("DELETE FROM public.feedback WHERE id = $1", [fbA.id]),
            "42501"
          );
        }
      );

      // 6. Rôles non habilités (admin staff, super_admin non confirmé, super_admin suspendu) :
      //    aucune lecture globale ni mutation sur les feedbacks d'autrui
      for (const unauthorizedId of [
        SYNTHETIC_STAFF_ADMIN_ID,
        SYNTHETIC_UNCONFIRMED_SA_ID,
        SYNTHETIC_SUSPENDED_SA_ID,
      ]) {
        await withSessionRole(
          testPool,
          "authenticated",
          unauthorizedId,
          async (client) => {
            const seen = await client.query("SELECT id FROM public.feedback");
            expect(seen.rows).toHaveLength(0);

            const upd = await client.query(
              "UPDATE public.feedback SET status = 'reviewed' WHERE id = $1 RETURNING id",
              [fbA.id]
            );
            expect(upd.rows).toHaveLength(0);
          }
        );
      }

      // 7. Super Admin actif + email confirmé : lecture globale + triage autorisés, DELETE interdit
      await withSessionRole(
        testPool,
        "authenticated",
        SYNTHETIC_SUPER_ADMIN_ID,
        async (client) => {
          const all = await client.query<{ id: string }>(
            "SELECT id FROM public.feedback"
          );
          expect(all.rows.map((r) => r.id)).toEqual(
            expect.arrayContaining([fbA.id, fbB.id])
          );

          const triaged = await client.query<{
            id: string;
            status: string;
            admin_notes: string | null;
          }>(
            "UPDATE public.feedback SET status = 'reviewed', admin_notes = 'SA triaged' WHERE id = $1 RETURNING id, status, admin_notes",
            [fbB.id]
          );
          expect(triaged.rows).toEqual([
            { id: fbB.id, status: "reviewed", admin_notes: "SA triaged" },
          ]);

          await expectPgError(
            client.query("DELETE FROM public.feedback WHERE id = $1", [fbB.id]),
            "42501"
          );
        }
      );

      // 8. service_role : pleine autorité serveur (y compris DELETE)
      await withSessionRole(testPool, "service_role", null, async (client) => {
        const del = await client.query<{ id: string }>(
          "DELETE FROM public.feedback WHERE id = $1 RETURNING id",
          [fbB.id]
        );
        expect(del.rows).toEqual([{ id: fbB.id }]);
      });
    });

    // =========================================================================
    // SCÉNARIO D — PROTECTION DES CHAMPS (`trg_feedback_guard_fields`)
    // =========================================================================
    it("Scénario D — vérifie le trigger guard_feedback_fields et trg_feedback_set_updated_at sous PostgreSQL 17", async () => {
      const fb = await seedFeedbackAsServiceRole({
        userId: SYNTHETIC_CLIENT_A_ID,
        userEmail: SYNTHETIC_CLIENT_A_EMAIL,
        userName: "Original User Name",
        category: "bug_report",
        rating: 4,
        title: "Original immutable title",
        message: "Original immutable user message",
      });

      // 1. À l'insertion cliente : impossible de forcer un status != 'new' ou admin_notes != NULL
      await withSessionRole(
        testPool,
        "authenticated",
        SYNTHETIC_CLIENT_A_ID,
        async (client) => {
          await expectPgError(
            client.query(
              `
                INSERT INTO public.feedback (user_id, user_email, category, rating, title, message, status)
                VALUES ($1, $2, 'bug_report', 4, 'Force status', 'Body', 'resolved')
              `,
              [SYNTHETIC_CLIENT_A_ID, SYNTHETIC_CLIENT_A_EMAIL]
            ),
            "42501",
            /status=new and null admin_notes/i
          );

          await expectPgError(
            client.query(
              `
                INSERT INTO public.feedback (user_id, user_email, category, rating, title, message, admin_notes)
                VALUES ($1, $2, 'bug_report', 4, 'Force notes', 'Body', 'Injected admin note')
              `,
              [SYNTHETIC_CLIENT_A_ID, SYNTHETIC_CLIENT_A_EMAIL]
            ),
            "42501",
            /status=new and null admin_notes/i
          );
        }
      );

      // 2. À la mise à jour par Super Admin authentifié :
      //    tous les champs utilisateur immuables sont strictement verrouillés par guard_feedback_fields
      await withSessionRole(
        testPool,
        "authenticated",
        SYNTHETIC_SUPER_ADMIN_ID,
        async (client) => {
          const immutableMutations: ReadonlyArray<{
            label: string;
            sql: string;
            params: unknown[];
          }> = [
            {
              label: "id",
              sql: "UPDATE public.feedback SET id = '20000000-0000-4000-8000-000000000099' WHERE id = $1",
              params: [fb.id],
            },
            {
              label: "user_id",
              sql: "UPDATE public.feedback SET user_id = $2 WHERE id = $1",
              params: [fb.id, SYNTHETIC_CLIENT_B_ID],
            },
            {
              label: "user_email",
              sql: "UPDATE public.feedback SET user_email = 'tampered@sa04-feedback-pg17.local' WHERE id = $1",
              params: [fb.id],
            },
            {
              label: "user_name",
              sql: "UPDATE public.feedback SET user_name = 'Tampered Name' WHERE id = $1",
              params: [fb.id],
            },
            {
              label: "category",
              sql: "UPDATE public.feedback SET category = 'satisfaction' WHERE id = $1",
              params: [fb.id],
            },
            {
              label: "rating",
              sql: "UPDATE public.feedback SET rating = 1 WHERE id = $1",
              params: [fb.id],
            },
            {
              label: "title",
              sql: "UPDATE public.feedback SET title = 'Tampered Title' WHERE id = $1",
              params: [fb.id],
            },
            {
              label: "message",
              sql: "UPDATE public.feedback SET message = 'Tampered Message' WHERE id = $1",
              params: [fb.id],
            },
            {
              label: "created_at",
              sql: "UPDATE public.feedback SET created_at = '2020-01-01T00:00:00Z'::timestamptz WHERE id = $1",
              params: [fb.id],
            },
          ];

          for (const attempt of immutableMutations) {
            await expectPgError(
              client.query(attempt.sql, attempt.params),
              "42501",
              /only status and admin_notes may be updated on feedback/i
            );
          }

          // Mutation administrative autorisée (status + admin_notes) : acceptée et updated_at avancé par trigger
          await client.query("SELECT pg_catalog.pg_sleep(0.01);");
          const allowed = await client.query<{
            status: string;
            admin_notes: string | null;
            updated_at: string;
            advanced: boolean;
          }>(
            `
              UPDATE public.feedback
              SET status = 'in_progress', admin_notes = 'Validated administrative update'
              WHERE id = $1
              RETURNING
                status,
                admin_notes,
                updated_at::text AS updated_at,
                (updated_at > $2::timestamptz) AS advanced
            `,
            [fb.id, fb.updated_at]
          );
          expect(allowed.rows).toHaveLength(1);
          expect(allowed.rows[0]?.status).toBe("in_progress");
          expect(allowed.rows[0]?.admin_notes).toBe(
            "Validated administrative update"
          );
          expect(allowed.rows[0]?.advanced).toBe(true);
        }
      );

      // 3. service_role : reconnu par public.is_service_role() (MIG-02-FIX-01) et autorisé pour les écritures serveur
      await withSessionRole(testPool, "service_role", null, async (client) => {
        const isSrv = await client.query<{ is_srv: boolean }>(
          "SELECT public.is_service_role() AS is_srv"
        );
        expect(isSrv.rows[0]?.is_srv).toBe(true);

        const srvUpdate = await client.query<{ status: string }>(
          "UPDATE public.feedback SET status = 'resolved', admin_notes = 'Server resolved' WHERE id = $1 RETURNING status",
          [fb.id]
        );
        expect(srvUpdate.rows[0]?.status).toBe("resolved");
      });
    });

    // =========================================================================
    // SCÉNARIO E — ROLLBACK CONDITIONNEL FIX-01 SUR POSTGRESQL 17 NATIF
    // =========================================================================
    it("Scénario E — prouve l'intégrité du rollback conditionnel FIX-01 face aux mutations concurrentes, NULL et suppression", async () => {
      await withSessionRole(testPool, "service_role", null, async (client) => {
        // ---------------------------------------------------------------------
        // E1. Concurrence complète (status + admin_notes + updated_at) :
        //     mutation A -> mutation concurrente B -> rollback conditionnel A => 0 ligne, B intact
        // ---------------------------------------------------------------------
        const initialE1 = await seedFeedbackAsServiceRole({
          status: "new",
          adminNotes: null,
        });

        await client.query("SELECT pg_catalog.pg_sleep(0.005);");
        const mutA1 = await client.query<FeedbackRowVersion>(
          `
            UPDATE public.feedback
            SET status = 'reviewed', admin_notes = 'Write A'
            WHERE id = $1 AND status = $2 AND updated_at = $3::timestamptz
            RETURNING id, status, admin_notes, updated_at::text AS updated_at
          `,
          [initialE1.id, initialE1.status, initialE1.updated_at]
        );
        expect(mutA1.rows).toHaveLength(1);
        const writtenA1 = mutA1.rows[0];

        await client.query("SELECT pg_catalog.pg_sleep(0.005);");
        const mutB1 = await client.query<FeedbackRowVersion>(
          `
            UPDATE public.feedback
            SET status = 'in_progress', admin_notes = 'Concurrent B'
            WHERE id = $1
            RETURNING id, status, admin_notes, updated_at::text AS updated_at
          `,
          [initialE1.id]
        );
        expect(mutB1.rows).toHaveLength(1);
        const writtenB1 = mutB1.rows[0];

        const rbA1 = await executeConditionalRollback(client, {
          id: initialE1.id,
          prevStatus: initialE1.status,
          prevAdminNotes: initialE1.admin_notes,
          prevUpdatedAt: initialE1.updated_at,
          writtenStatus: writtenA1.status,
          writtenAdminNotes: writtenA1.admin_notes,
          writtenUpdatedAt: writtenA1.updated_at,
        });
        expect(rbA1).toHaveLength(0);

        const persistedE1 = await client.query<FeedbackRowVersion>(
          "SELECT id, status, admin_notes, updated_at::text AS updated_at FROM public.feedback WHERE id = $1",
          [initialE1.id]
        );
        expect(persistedE1.rows[0]).toEqual(writtenB1);

        // ---------------------------------------------------------------------
        // E2. Rollback sans concurrence : restaure exactement prevStatus et prevAdminNotes
        // ---------------------------------------------------------------------
        const initialE2 = await seedFeedbackAsServiceRole({
          status: "new",
          adminNotes: "Previous note E2",
        });

        await client.query("SELECT pg_catalog.pg_sleep(0.005);");
        const mutA2 = await client.query<FeedbackRowVersion>(
          `
            UPDATE public.feedback
            SET status = 'reviewed', admin_notes = 'Temporary note E2'
            WHERE id = $1 AND status = $2 AND updated_at = $3::timestamptz
            RETURNING id, status, admin_notes, updated_at::text AS updated_at
          `,
          [initialE2.id, initialE2.status, initialE2.updated_at]
        );
        expect(mutA2.rows).toHaveLength(1);
        const writtenA2 = mutA2.rows[0];

        const rbA2 = await executeConditionalRollback(client, {
          id: initialE2.id,
          prevStatus: initialE2.status,
          prevAdminNotes: initialE2.admin_notes,
          prevUpdatedAt: initialE2.updated_at,
          writtenStatus: writtenA2.status,
          writtenAdminNotes: writtenA2.admin_notes,
          writtenUpdatedAt: writtenA2.updated_at,
        });
        expect(rbA2).toHaveLength(1);
        expect(rbA2[0]?.status).toBe("new");
        expect(rbA2[0]?.admin_notes).toBe("Previous note E2");

        // ---------------------------------------------------------------------
        // E3. admin_notes IS NULL :
        //     (a) sans concurrence -> restaure la note antérieure ;
        //     (b) avec concurrence remplissant admin_notes -> 0 ligne, B intact
        // ---------------------------------------------------------------------
        const initialE3a = await seedFeedbackAsServiceRole({
          status: "reviewed",
          adminNotes: "Keep me on null rollback",
        });
        await client.query("SELECT pg_catalog.pg_sleep(0.005);");
        const mutA3a = await client.query<FeedbackRowVersion>(
          `
            UPDATE public.feedback
            SET status = 'in_progress', admin_notes = NULL
            WHERE id = $1 AND status = $2 AND updated_at = $3::timestamptz
            RETURNING id, status, admin_notes, updated_at::text AS updated_at
          `,
          [initialE3a.id, initialE3a.status, initialE3a.updated_at]
        );
        const writtenA3a = mutA3a.rows[0];
        expect(writtenA3a.admin_notes).toBeNull();

        const rbA3a = await executeConditionalRollback(client, {
          id: initialE3a.id,
          prevStatus: initialE3a.status,
          prevAdminNotes: initialE3a.admin_notes,
          prevUpdatedAt: initialE3a.updated_at,
          writtenStatus: writtenA3a.status,
          writtenAdminNotes: null,
          writtenUpdatedAt: writtenA3a.updated_at,
        });
        expect(rbA3a).toHaveLength(1);
        expect(rbA3a[0]?.status).toBe("reviewed");
        expect(rbA3a[0]?.admin_notes).toBe("Keep me on null rollback");

        const initialE3b = await seedFeedbackAsServiceRole({
          status: "reviewed",
          adminNotes: "Before null write",
        });
        await client.query("SELECT pg_catalog.pg_sleep(0.005);");
        const mutA3b = await client.query<FeedbackRowVersion>(
          `
            UPDATE public.feedback
            SET status = 'in_progress', admin_notes = NULL
            WHERE id = $1 AND status = $2 AND updated_at = $3::timestamptz
            RETURNING id, status, admin_notes, updated_at::text AS updated_at
          `,
          [initialE3b.id, initialE3b.status, initialE3b.updated_at]
        );
        const writtenA3b = mutA3b.rows[0];

        await client.query("SELECT pg_catalog.pg_sleep(0.005);");
        const mutB3b = await client.query<FeedbackRowVersion>(
          `
            UPDATE public.feedback
            SET admin_notes = 'Concurrent non-null note'
            WHERE id = $1
            RETURNING id, status, admin_notes, updated_at::text AS updated_at
          `,
          [initialE3b.id]
        );
        const rbA3b = await executeConditionalRollback(client, {
          id: initialE3b.id,
          prevStatus: initialE3b.status,
          prevAdminNotes: initialE3b.admin_notes,
          prevUpdatedAt: initialE3b.updated_at,
          writtenStatus: writtenA3b.status,
          writtenAdminNotes: null,
          writtenUpdatedAt: writtenA3b.updated_at,
        });
        expect(rbA3b).toHaveLength(0);
        const persistedE3b = await client.query<FeedbackRowVersion>(
          "SELECT id, status, admin_notes, updated_at::text AS updated_at FROM public.feedback WHERE id = $1",
          [initialE3b.id]
        );
        expect(persistedE3b.rows[0]).toEqual(mutB3b.rows[0]);

        // ---------------------------------------------------------------------
        // E4. Modification concurrente du statut uniquement (admin_notes identique)
        // ---------------------------------------------------------------------
        const initialE4 = await seedFeedbackAsServiceRole({
          status: "new",
          adminNotes: "Shared note",
        });
        await client.query("SELECT pg_catalog.pg_sleep(0.005);");
        const mutA4 = await client.query<FeedbackRowVersion>(
          `
            UPDATE public.feedback
            SET status = 'reviewed'
            WHERE id = $1 AND status = $2 AND updated_at = $3::timestamptz
            RETURNING id, status, admin_notes, updated_at::text AS updated_at
          `,
          [initialE4.id, initialE4.status, initialE4.updated_at]
        );
        const writtenA4 = mutA4.rows[0];

        await client.query("SELECT pg_catalog.pg_sleep(0.005);");
        const mutB4 = await client.query<FeedbackRowVersion>(
          `
            UPDATE public.feedback
            SET status = 'in_progress'
            WHERE id = $1
            RETURNING id, status, admin_notes, updated_at::text AS updated_at
          `,
          [initialE4.id]
        );

        const rbA4 = await executeConditionalRollback(client, {
          id: initialE4.id,
          prevStatus: initialE4.status,
          prevAdminNotes: initialE4.admin_notes,
          prevUpdatedAt: initialE4.updated_at,
          writtenStatus: writtenA4.status,
          writtenAdminNotes: writtenA4.admin_notes,
          writtenUpdatedAt: writtenA4.updated_at,
        });
        expect(rbA4).toHaveLength(0);
        const persistedE4 = await client.query<FeedbackRowVersion>(
          "SELECT id, status, admin_notes, updated_at::text AS updated_at FROM public.feedback WHERE id = $1",
          [initialE4.id]
        );
        expect(persistedE4.rows[0]).toEqual(mutB4.rows[0]);

        // ---------------------------------------------------------------------
        // E5. Modification concurrente des notes uniquement (statut identique)
        // ---------------------------------------------------------------------
        const initialE5 = await seedFeedbackAsServiceRole({
          status: "new",
          adminNotes: "Old note E5",
        });
        await client.query("SELECT pg_catalog.pg_sleep(0.005);");
        const mutA5 = await client.query<FeedbackRowVersion>(
          `
            UPDATE public.feedback
            SET status = 'reviewed', admin_notes = 'Note A5'
            WHERE id = $1 AND status = $2 AND updated_at = $3::timestamptz
            RETURNING id, status, admin_notes, updated_at::text AS updated_at
          `,
          [initialE5.id, initialE5.status, initialE5.updated_at]
        );
        const writtenA5 = mutA5.rows[0];

        await client.query("SELECT pg_catalog.pg_sleep(0.005);");
        const mutB5 = await client.query<FeedbackRowVersion>(
          `
            UPDATE public.feedback
            SET admin_notes = 'Concurrent Note B5'
            WHERE id = $1
            RETURNING id, status, admin_notes, updated_at::text AS updated_at
          `,
          [initialE5.id]
        );

        const rbA5 = await executeConditionalRollback(client, {
          id: initialE5.id,
          prevStatus: initialE5.status,
          prevAdminNotes: initialE5.admin_notes,
          prevUpdatedAt: initialE5.updated_at,
          writtenStatus: writtenA5.status,
          writtenAdminNotes: writtenA5.admin_notes,
          writtenUpdatedAt: writtenA5.updated_at,
        });
        expect(rbA5).toHaveLength(0);
        const persistedE5 = await client.query<FeedbackRowVersion>(
          "SELECT id, status, admin_notes, updated_at::text AS updated_at FROM public.feedback WHERE id = $1",
          [initialE5.id]
        );
        expect(persistedE5.rows[0]).toEqual(mutB5.rows[0]);

        // ---------------------------------------------------------------------
        // E6. Ligne supprimée avant compensation -> 0 ligne restaurée
        // ---------------------------------------------------------------------
        const initialE6 = await seedFeedbackAsServiceRole({
          status: "new",
          adminNotes: null,
        });
        await client.query("SELECT pg_catalog.pg_sleep(0.005);");
        const mutA6 = await client.query<FeedbackRowVersion>(
          `
            UPDATE public.feedback
            SET status = 'reviewed', admin_notes = 'Will be deleted before rollback'
            WHERE id = $1 AND status = $2 AND updated_at = $3::timestamptz
            RETURNING id, status, admin_notes, updated_at::text AS updated_at
          `,
          [initialE6.id, initialE6.status, initialE6.updated_at]
        );
        const writtenA6 = mutA6.rows[0];

        await client.query("DELETE FROM public.feedback WHERE id = $1", [
          initialE6.id,
        ]);

        const rbA6 = await executeConditionalRollback(client, {
          id: initialE6.id,
          prevStatus: initialE6.status,
          prevAdminNotes: initialE6.admin_notes,
          prevUpdatedAt: initialE6.updated_at,
          writtenStatus: writtenA6.status,
          writtenAdminNotes: writtenA6.admin_notes,
          writtenUpdatedAt: writtenA6.updated_at,
        });
        expect(rbA6).toHaveLength(0);
        const persistedE6 = await client.query(
          "SELECT id FROM public.feedback WHERE id = $1",
          [initialE6.id]
        );
        expect(persistedE6.rows).toHaveLength(0);
      });
    });

    // =========================================================================
    // SCÉNARIO F — ISOLATION ET RÉPÉTABILITÉ
    // =========================================================================
    it("Scénario F — garantit l'isolation complète, la répétabilité sans collision et l'absence de données réelles", async () => {
      // 1. Aucune fuite d'état depuis les scénarios précédents (base vierge à chaque test)
      const initialCount = await testPool.query<{ cnt: number }>(
        "SELECT count(*)::int AS cnt FROM public.feedback"
      );
      expect(initialCount.rows[0]?.cnt).toBe(0);

      // 2. Zéro compte réel / production dans auth.users et public.profiles
      const emailsRes = await testPool.query<{ email: string }>(
        "SELECT email FROM public.profiles ORDER BY email"
      );
      expect(emailsRes.rows.length).toBeGreaterThan(0);
      for (const row of emailsRes.rows) {
        expect(row.email).toMatch(/@sa04-feedback-pg17\.local$/);
        expect(row.email).not.toContain("orthogonaleng@gmail.com");
      }

      // 3. Deux cycles complets de reconstruction déterministe + écriture + rollback sans collision
      for (let cycle = 1; cycle <= 2; cycle += 1) {
        await rebuildMig02SchemaAndSyntheticUsers();
        const seeded = await seedFeedbackAsServiceRole({
          title: `Repeatability cycle #${cycle}`,
          status: "new",
          adminNotes: null,
        });

        await withSessionRole(testPool, "service_role", null, async (client) => {
          const mut = await client.query<FeedbackRowVersion>(
            `
              UPDATE public.feedback
              SET status = 'reviewed', admin_notes = $2
              WHERE id = $1 AND status = 'new' AND updated_at = $3::timestamptz
              RETURNING id, status, admin_notes, updated_at::text AS updated_at
            `,
            [seeded.id, `Cycle ${cycle} note`, seeded.updated_at]
          );
          expect(mut.rows).toHaveLength(1);

          const rb = await executeConditionalRollback(client, {
            id: seeded.id,
            prevStatus: seeded.status,
            prevAdminNotes: seeded.admin_notes,
            prevUpdatedAt: seeded.updated_at,
            writtenStatus: mut.rows[0].status,
            writtenAdminNotes: mut.rows[0].admin_notes,
            writtenUpdatedAt: mut.rows[0].updated_at,
          });
          expect(rb).toHaveLength(1);
          expect(rb[0]?.status).toBe("new");
          expect(rb[0]?.admin_notes).toBeNull();
        });

        const countAfterCycle = await testPool.query<{ cnt: number }>(
          "SELECT count(*)::int AS cnt FROM public.feedback"
        );
        expect(countAfterCycle.rows[0]?.cnt).toBe(1);
      }
    });
  }
);
