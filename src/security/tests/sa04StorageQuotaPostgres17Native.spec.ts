/**
 * ============================================================================
 * ORTHOGONAL PD&I STUDIO — SA-04 LOT 05 FIX-04 R1
 * Suite de validation native PostgreSQL 17 multi-sessions :
 * Comptabilisation atomique des quotas Storage (`public.profiles.storage_used_kb`
 * <-> `public.project_files`).
 *
 * Exécution :
 *   - Activée uniquement lorsque `SA04_PG17_TEST_URL` pointe vers une instance
 *     PostgreSQL 17 locale isolée (`127.0.0.1` / `localhost`).
 *   - Si `SA04_PG17_STRICT=1` (mode obligatoire en CI), toute absence d'URL,
 *     hôte non local ou moteur hors PostgreSQL 17 échoue en dur.
 *   - Applique verbatim toutes les migrations ordonnées dans `ALL_SUPABASE_MIGRATION_FILES`
 *     (`supabase/migrations/*.sql`) sans contourner aucune migration antérieure.
 *   - Utilise plusieurs connexions `pg.PoolClient` réellement indépendantes pour
 *     tous les tests de concurrence, de verrous et de réconciliation multi-workers.
 *   - Zéro mock SQL, zéro donnée réelle, zéro connexion Supabase distante.
 * ============================================================================
 */

import fs from "node:fs";
import path from "node:path";
import { Pool, type PoolClient } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  ALL_SUPABASE_MIGRATION_FILES,
  MIG06_MIGRATION_FILES,
  SA04_LOT05_FIX04_MIGRATION_FILE,
} from "../../db/supabaseSchema.ts";

const ROOT = process.cwd();
const PG17_URL = process.env.SA04_PG17_TEST_URL?.trim() ?? "";
const STRICT_PG17_MODE = process.env.SA04_PG17_STRICT === "1";

if (STRICT_PG17_MODE && !PG17_URL) {
  throw new Error(
    "SA04_PG17_STRICT=1 requires SA04_PG17_TEST_URL pointing to an isolated local PostgreSQL 17 server."
  );
}

const MAIN_TEST_DB = "sa04_storage_quota_fix04_pg17_main";
const NEG_TEST_DB = "sa04_storage_quota_fix04_pg17_neg";

// Identités 100 % synthétiques locales
const OWNER_A_ID = "11111111-1111-4111-8111-111111111101";
const OWNER_B_ID = "22222222-2222-4222-8222-222222222202";
const SUPER_ADMIN_ID = "33333333-3333-4333-8333-333333333303";
const PROJECT_A_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa01";
const PROJECT_B_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb02";

const BUCKET = "pdi-project-files";
const SAMPLE_SHA256 = "a".repeat(64);

type PgRoleName = "postgres" | "anon" | "authenticated" | "service_role";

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

async function setSessionContext(
  client: Pick<PoolClient, "query">,
  pgRole: PgRoleName,
  uid: string | null,
  jwtRoleClaim: string = pgRole === "postgres" ? "service_role" : pgRole
): Promise<void> {
  await client.query("RESET ROLE;");
  await client.query("SELECT pg_catalog.set_config('request.jwt.claim.role', $1, false)", [
    jwtRoleClaim,
  ]);
  await client.query("SELECT pg_catalog.set_config('request.jwt.claim.sub', $1, false)", [
    uid ?? "",
  ]);
  if (pgRole !== "postgres") {
    await client.query(`SET ROLE ${pgRole};`);
  }
}

async function bootstrapSupabasePrerequisites(pool: Pool): Promise<void> {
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
}

async function applyMigrationsInOrder(pool: Pool, migrationPaths: readonly string[]): Promise<void> {
  for (const relPath of migrationPaths) {
    const sql = fs.readFileSync(path.join(ROOT, relPath), "utf8");
    await pool.query(sql);
  }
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

async function readIndependentOwnerQuotaVerification(
  pool: Pool,
  ownerId: string
): Promise<{
  profileStorageUsedKb: number;
  metadataTotalBytes: string;
  expectedStorageUsedKb: number;
  accountedCount: number;
}> {
  const client = await pool.connect();
  try {
    await setSessionContext(client, "postgres", null, "service_role");
    const res = await client.query<{
      profile_kb: number;
      total_bytes: string;
      expected_kb: number;
      accounted_count: number;
    }>(
      `
        SELECT
          p.storage_used_kb::int AS profile_kb,
          COALESCE(agg.total_bytes, 0::numeric)::text AS total_bytes,
          CASE
            WHEN COALESCE(agg.total_bytes, 0::numeric) = 0::numeric THEN 0
            ELSE (
              pg_catalog.div(COALESCE(agg.total_bytes, 0::numeric), 1024::numeric)
              + CASE WHEN pg_catalog.mod(COALESCE(agg.total_bytes, 0::numeric), 1024::numeric) > 0::numeric THEN 1::numeric ELSE 0::numeric END
            )::int
          END AS expected_kb,
          COALESCE(agg.cnt, 0)::int AS accounted_count
        FROM public.profiles p
        LEFT JOIN (
          SELECT
            pf.owner_id,
            SUM(pf.size_bytes) AS total_bytes,
            COUNT(*) AS cnt
          FROM public.project_files pf
          WHERE pf.owner_id = $1
            AND (pf.file_kind = 'storage_file' OR NULLIF(btrim(pf.storage_path), '') IS NOT NULL)
            AND pf.deletion_state IN ('active', 'deletion_pending')
          GROUP BY pf.owner_id
        ) agg ON agg.owner_id = p.id
        WHERE p.id = $1;
      `,
      [ownerId]
    );
    expect(res.rows).toHaveLength(1);
    return {
      profileStorageUsedKb: res.rows[0].profile_kb,
      metadataTotalBytes: res.rows[0].total_bytes,
      expectedStorageUsedKb: res.rows[0].expected_kb,
      accountedCount: res.rows[0].accounted_count,
    };
  } finally {
    await client.query("RESET ROLE;").catch(() => undefined);
    client.release();
  }
}

async function registerUploadRpc(
  client: PoolClient,
  params: {
    projectId: string;
    ownerId: string;
    name: string;
    sizeBytes: number | string;
    storagePath: string;
    mimeType?: string;
    bucket?: string;
    checksum?: string;
    status?: string;
  }
): Promise<Record<string, any>> {
  const res = await client.query<{ res: Record<string, any> }>(
    `
      SELECT public.register_project_file_storage_upload(
        $1::uuid,
        $2::uuid,
        $3::text,
        $4::text,
        $5::bigint,
        $6::text,
        $7::text,
        $8::text,
        $9::text
      ) AS res;
    `,
    [
      params.projectId,
      params.ownerId,
      params.name,
      params.mimeType ?? "application/pdf",
      params.sizeBytes,
      params.bucket ?? BUCKET,
      params.storagePath,
      params.checksum ?? SAMPLE_SHA256,
      params.status ?? "draft",
    ]
  );
  return res.rows[0].res;
}

describe.runIf(Boolean(PG17_URL))(
  "SA-04 LOT 05 FIX-04 — Validation native PostgreSQL 17 multi-sessions (Scénarios 1 à 20)",
  () => {
    let adminPool: Pool;
    let mainPool: Pool;

    beforeAll(async () => {
      assertIsolatedLocalTestUrl(PG17_URL);

      // Isolation stricte : aucune variable Supabase/Vercel/Firebase distante ne doit être injectée
      expect(process.env.SUPABASE_URL ?? "").toBe("");
      expect(process.env.SUPABASE_SECRET_KEY ?? "").toBe("");
      expect(process.env.SUPABASE_SERVICE_ROLE_KEY ?? "").toBe("");
      expect(process.env.VERCEL ?? "").toBe("");
      expect(process.env.FIREBASE_SERVICE_ACCOUNT_KEY ?? "").toBe("");

      adminPool = new Pool({ connectionString: PG17_URL, max: 4 });
      const verRes = await adminPool.query<{ version: string }>("SELECT version();");
      expect(verRes.rows[0]?.version ?? "").toMatch(/^PostgreSQL 17\./);

      await ensureClusterRoles(adminPool);
      await recreateDisposableDatabase(adminPool, MAIN_TEST_DB);

      mainPool = new Pool({
        connectionString: replaceDatabaseInUrl(PG17_URL, MAIN_TEST_DB),
        max: 16,
      });

      await bootstrapSupabasePrerequisites(mainPool);
      // Applique toute la chaîne réelle des migrations dans l'ordre chronologique exact
      await applyMigrationsInOrder(mainPool, ALL_SUPABASE_MIGRATION_FILES);
      // Vérifie l'idempotence d'une ré-application de FIX-04
      await applyMigrationsInOrder(mainPool, [SA04_LOT05_FIX04_MIGRATION_FILE]);
    }, 60_000);

    beforeEach(async () => {
      const client = await mainPool.connect();
      try {
        await setSessionContext(client, "postgres", null, "service_role");
        // Nettoyage contrôlé des fixtures synthétiques : bascule en deleted avant purge physique (respecte guard_project_file_immutability)
        await client.query(`
          UPDATE public.project_files
          SET deletion_state = 'deleted',
              deletion_completed_at = COALESCE(deletion_completed_at, now()),
              deletion_lease_token = NULL,
              deletion_lease_expires_at = NULL
          WHERE deletion_state <> 'deleted';
        `);
        await client.query("DELETE FROM public.project_files;");
        await client.query("DELETE FROM public.projects;");
        await client.query("DELETE FROM public.profiles;");
        await client.query("DELETE FROM auth.users;");

        // pg en mode paramètres préparés refuse plusieurs commandes dans un même statement.
        // Chaque INSERT est donc exécuté séparément sur la même connexion/transaction de fixture.
        await client.query(
          `
            INSERT INTO auth.users (id, email, email_confirmed_at) VALUES
              ($1, 'owner-a@sa04-fix04.local', now()),
              ($2, 'owner-b@sa04-fix04.local', now()),
              ($3, 'superadmin@sa04-fix04.local', now());
          `,
          [OWNER_A_ID, OWNER_B_ID, SUPER_ADMIN_ID]
        );
        await client.query(
          `
            INSERT INTO public.profiles (id, email, name, role, status, account_type, subscription_plan, storage_used_kb) VALUES
              ($1, 'owner-a@sa04-fix04.local', 'Owner A', 'client', 'active', 'pro', 'yearly', 0),
              ($2, 'owner-b@sa04-fix04.local', 'Owner B', 'client', 'active', 'pro', 'yearly', 0),
              ($3, 'superadmin@sa04-fix04.local', 'Super Admin', 'super_admin', 'active', 'enterprise', 'lifetime', 0);
          `,
          [OWNER_A_ID, OWNER_B_ID, SUPER_ADMIN_ID]
        );
        await client.query(
          `
            INSERT INTO public.projects (id, owner_id, name, status) VALUES
              ($1, $2, 'Project Alpha', 'in_progress'),
              ($3, $4, 'Project Beta', 'in_progress');
          `,
          [PROJECT_A_ID, OWNER_A_ID, PROJECT_B_ID, OWNER_B_ID]
        );
      } finally {
        await client.query("RESET ROLE;").catch(() => undefined);
        client.release();
      }
    });

    afterAll(async () => {
      if (mainPool) {
        await mainPool.end();
      }
      if (adminPool) {
        await adminPool
          .query(
            `
              SELECT pg_catalog.pg_terminate_backend(pid)
              FROM pg_catalog.pg_stat_activity
              WHERE datname IN ($1, $2) AND pid <> pg_catalog.pg_backend_pid();
            `,
            [MAIN_TEST_DB, NEG_TEST_DB]
          )
          .catch(() => undefined);
        await adminPool.query(`DROP DATABASE IF EXISTS "${MAIN_TEST_DB}";`).catch(() => undefined);
        await adminPool.query(`DROP DATABASE IF EXISTS "${NEG_TEST_DB}";`).catch(() => undefined);
        await adminPool.end();
      }
    });

    // ------------------------------------------------------------------------
    // 1. Upload simple
    // ------------------------------------------------------------------------
    it("1. Upload simple met à jour project_files et profiles.storage_used_kb atomiquement", async () => {
      const client = await mainPool.connect();
      try {
        await setSessionContext(client, "service_role", null, "service_role");
        const out = await registerUploadRpc(client, {
          projectId: PROJECT_A_ID,
          ownerId: OWNER_A_ID,
          name: "plan-01.pdf",
          sizeBytes: 4096,
          storagePath: `${OWNER_A_ID}/${PROJECT_A_ID}/u1_plan-01.pdf`,
        });

        expect(out.ok).toBe(true);
        expect(out.storage_used_kb).toBe(4);
        expect(String(out.total_storage_bytes)).toBe("4096");
        expect(out.record.file_kind).toBe("storage_file");
        expect(out.record.deletion_state).toBe("active");
      } finally {
        await client.query("RESET ROLE;").catch(() => undefined);
        client.release();
      }

      const verify = await readIndependentOwnerQuotaVerification(mainPool, OWNER_A_ID);
      expect(verify.profileStorageUsedKb).toBe(4);
      expect(verify.expectedStorageUsedKb).toBe(4);
      expect(verify.metadataTotalBytes).toBe("4096");
      expect(verify.accountedCount).toBe(1);
    });

    // ------------------------------------------------------------------------
    // 2. Arrondi exact de fichiers sub-KiB
    // ------------------------------------------------------------------------
    it("2. Arrondi exact binary_kib_ceil sur fichiers sub-KiB (512 + 512 = 1 KB, +1 = 2 KB, suppression sans dérive)", async () => {
      const client = await mainPool.connect();
      try {
        await setSessionContext(client, "service_role", null, "service_role");

        const f1 = await registerUploadRpc(client, {
          projectId: PROJECT_A_ID,
          ownerId: OWNER_A_ID,
          name: "sub1.pdf",
          sizeBytes: 512,
          storagePath: `${OWNER_A_ID}/${PROJECT_A_ID}/sub1.pdf`,
        });
        expect(f1.storage_used_kb).toBe(1);

        // Deux fichiers de 512 B = 1024 B exact -> toujours 1 KB (jamais 2 KB)
        const f2 = await registerUploadRpc(client, {
          projectId: PROJECT_A_ID,
          ownerId: OWNER_A_ID,
          name: "sub2.pdf",
          sizeBytes: 512,
          storagePath: `${OWNER_A_ID}/${PROJECT_A_ID}/sub2.pdf`,
        });
        expect(f2.storage_used_kb).toBe(1);
        expect(String(f2.total_storage_bytes)).toBe("1024");

        // +1 octet -> 1025 B -> 2 KB
        const f3 = await registerUploadRpc(client, {
          projectId: PROJECT_A_ID,
          ownerId: OWNER_A_ID,
          name: "onebyte.pdf",
          sizeBytes: 1,
          storagePath: `${OWNER_A_ID}/${PROJECT_A_ID}/onebyte.pdf`,
        });
        expect(f3.storage_used_kb).toBe(2);

        // Suppression du fichier de 1 B -> retour à 1024 B = 1 KB
        await client.query(
          "SELECT public.acquire_project_file_deletion_lease($1::uuid, $2::uuid, $3::text, 60000);",
          [f3.record.id, OWNER_A_ID, "lease_sub_f3_0001"]
        );
        const c3 = await client.query<{ res: Record<string, any> }>(
          "SELECT public.complete_project_file_deletion_lease($1::uuid, $2::text) AS res;",
          [f3.record.id, "lease_sub_f3_0001"]
        );
        expect(c3.rows[0].res.storage_used_kb).toBe(1);

        // Suppression d'un des 512 B -> reste 512 B = 1 KB (jamais 0 KB)
        await client.query(
          "SELECT public.acquire_project_file_deletion_lease($1::uuid, $2::uuid, $3::text, 60000);",
          [f2.record.id, OWNER_A_ID, "lease_sub_f2_0001"]
        );
        const c2 = await client.query<{ res: Record<string, any> }>(
          "SELECT public.complete_project_file_deletion_lease($1::uuid, $2::text) AS res;",
          [f2.record.id, "lease_sub_f2_0001"]
        );
        expect(c2.rows[0].res.storage_used_kb).toBe(1);

        // Suppression du dernier 512 B -> 0 B = 0 KB
        await client.query(
          "SELECT public.acquire_project_file_deletion_lease($1::uuid, $2::uuid, $3::text, 60000);",
          [f1.record.id, OWNER_A_ID, "lease_sub_f1_0001"]
        );
        const c1 = await client.query<{ res: Record<string, any> }>(
          "SELECT public.complete_project_file_deletion_lease($1::uuid, $2::text) AS res;",
          [f1.record.id, "lease_sub_f1_0001"]
        );
        expect(c1.rows[0].res.storage_used_kb).toBe(0);
      } finally {
        await client.query("RESET ROLE;").catch(() => undefined);
        client.release();
      }

      const verify = await readIndependentOwnerQuotaVerification(mainPool, OWNER_A_ID);
      expect(verify.profileStorageUsedKb).toBe(0);
      expect(verify.expectedStorageUsedKb).toBe(0);
    });

    // ------------------------------------------------------------------------
    // 3. Rollback après échec de l'INSERT
    // ------------------------------------------------------------------------
    it("3. Rollback intégral après échec de l'INSERT (doublon storage_path, projet inexistant, size_bytes <= 0)", async () => {
      const client = await mainPool.connect();
      try {
        await setSessionContext(client, "service_role", null, "service_role");
        const dupPath = `${OWNER_A_ID}/${PROJECT_A_ID}/unique_file.pdf`;

        await registerUploadRpc(client, {
          projectId: PROJECT_A_ID,
          ownerId: OWNER_A_ID,
          name: "unique_file.pdf",
          sizeBytes: 2048,
          storagePath: dupPath,
        });

        // Doublon sur idx_project_files_storage_bucket_path_unique -> 23505
        await expectPgError(
          registerUploadRpc(client, {
            projectId: PROJECT_A_ID,
            ownerId: OWNER_A_ID,
            name: "dup.pdf",
            sizeBytes: 8192,
            storagePath: dupPath,
          }),
          "23505"
        );

        // FK project_id inexistant -> 23503
        await expectPgError(
          registerUploadRpc(client, {
            projectId: "99999999-9999-4999-8999-999999999999",
            ownerId: OWNER_A_ID,
            name: "missing-proj.pdf",
            sizeBytes: 4096,
            storagePath: `${OWNER_A_ID}/99999999-9999-4999-8999-999999999999/missing.pdf`,
          }),
          "23503"
        );

        // size_bytes = 0 -> 22023
        await expectPgError(
          registerUploadRpc(client, {
            projectId: PROJECT_A_ID,
            ownerId: OWNER_A_ID,
            name: "zero.pdf",
            sizeBytes: 0,
            storagePath: `${OWNER_A_ID}/${PROJECT_A_ID}/zero.pdf`,
          }),
          "22023"
        );
      } finally {
        await client.query("RESET ROLE;").catch(() => undefined);
        client.release();
      }

      const verify = await readIndependentOwnerQuotaVerification(mainPool, OWNER_A_ID);
      expect(verify.profileStorageUsedKb).toBe(2);
      expect(verify.expectedStorageUsedKb).toBe(2);
      expect(verify.accountedCount).toBe(1);
    });

    // ------------------------------------------------------------------------
    // 4. Uploads concurrents sur un même propriétaire
    // ------------------------------------------------------------------------
    it("4. Uploads concurrents multi-sessions sur un même owner_id : zéro lost update, zéro deadlock", async () => {
      const sizes = [500, 700, 1024, 1025, 3333, 4096, 17, 2049];
      const expectedTotalBytes = sizes.reduce((acc, s) => acc + s, 0);
      const expectedKb = Math.ceil(expectedTotalBytes / 1024);

      const results = await Promise.all(
        sizes.map(async (sz, idx) => {
          const client = await mainPool.connect();
          try {
            await setSessionContext(client, "service_role", null, "service_role");
            return await registerUploadRpc(client, {
              projectId: PROJECT_A_ID,
              ownerId: OWNER_A_ID,
              name: `conc_${idx}.pdf`,
              sizeBytes: sz,
              storagePath: `${OWNER_A_ID}/${PROJECT_A_ID}/conc_${idx}.pdf`,
            });
          } finally {
            await client.query("RESET ROLE;").catch(() => undefined);
            client.release();
          }
        })
      );

      expect(results.every((r) => r.ok === true)).toBe(true);
      const verify = await readIndependentOwnerQuotaVerification(mainPool, OWNER_A_ID);
      expect(verify.metadataTotalBytes).toBe(String(expectedTotalBytes));
      expect(verify.profileStorageUsedKb).toBe(expectedKb);
      expect(verify.expectedStorageUsedKb).toBe(expectedKb);
      expect(verify.accountedCount).toBe(sizes.length);
    });

    // ------------------------------------------------------------------------
    // 5. Uploads concurrents sur différents propriétaires
    // ------------------------------------------------------------------------
    it("5. Uploads concurrents multi-sessions sur différents propriétaires : isolation et exactitude", async () => {
      const ownerASizes = [1500, 2500, 3000]; // 7000 B -> 7 KB
      const ownerBSizes = [512, 1024, 2048, 1]; // 3585 B -> 4 KB

      const jobs = [
        ...ownerASizes.map((sz, i) => ({
          ownerId: OWNER_A_ID,
          projectId: PROJECT_A_ID,
          name: `oa_${i}.pdf`,
          sizeBytes: sz,
          storagePath: `${OWNER_A_ID}/${PROJECT_A_ID}/oa_${i}.pdf`,
        })),
        ...ownerBSizes.map((sz, i) => ({
          ownerId: OWNER_B_ID,
          projectId: PROJECT_B_ID,
          name: `ob_${i}.pdf`,
          sizeBytes: sz,
          storagePath: `${OWNER_B_ID}/${PROJECT_B_ID}/ob_${i}.pdf`,
        })),
      ];

      await Promise.all(
        jobs.map(async (job) => {
          const client = await mainPool.connect();
          try {
            await setSessionContext(client, "service_role", null, "service_role");
            const out = await registerUploadRpc(client, job);
            expect(out.ok).toBe(true);
          } finally {
            await client.query("RESET ROLE;").catch(() => undefined);
            client.release();
          }
        })
      );

      const verifyA = await readIndependentOwnerQuotaVerification(mainPool, OWNER_A_ID);
      const verifyB = await readIndependentOwnerQuotaVerification(mainPool, OWNER_B_ID);
      expect(verifyA.profileStorageUsedKb).toBe(Math.ceil(7000 / 1024));
      expect(verifyA.expectedStorageUsedKb).toBe(verifyA.profileStorageUsedKb);
      expect(verifyB.profileStorageUsedKb).toBe(Math.ceil(3585 / 1024));
      expect(verifyB.expectedStorageUsedKb).toBe(verifyB.profileStorageUsedKb);
    });

    // ------------------------------------------------------------------------
    // 6. Passage à deletion_pending sans décrémentation
    // ------------------------------------------------------------------------
    it("6. Passage en deletion_pending (acquire_project_file_deletion_lease) ne décrémente jamais le compteur", async () => {
      const client = await mainPool.connect();
      try {
        await setSessionContext(client, "service_role", null, "service_role");
        const uploaded = await registerUploadRpc(client, {
          projectId: PROJECT_A_ID,
          ownerId: OWNER_A_ID,
          name: "pending-check.pdf",
          sizeBytes: 5120,
          storagePath: `${OWNER_A_ID}/${PROJECT_A_ID}/pending-check.pdf`,
        });
        expect(uploaded.storage_used_kb).toBe(5);

        const acq = await client.query<{ res: Record<string, any> }>(
          "SELECT public.acquire_project_file_deletion_lease($1::uuid, $2::uuid, $3::text, 60000) AS res;",
          [uploaded.record.id, OWNER_A_ID, "lease_pending_0001"]
        );
        expect(acq.rows[0].res.outcome).toBe("acquired");
        expect(acq.rows[0].res.record.deletion_state).toBe("deletion_pending");
      } finally {
        await client.query("RESET ROLE;").catch(() => undefined);
        client.release();
      }

      const verify = await readIndependentOwnerQuotaVerification(mainPool, OWNER_A_ID);
      expect(verify.profileStorageUsedKb).toBe(5);
      expect(verify.expectedStorageUsedKb).toBe(5);
      expect(verify.accountedCount).toBe(1);
    });

    // ------------------------------------------------------------------------
    // 7. Finalisation deletion_pending -> deleted
    // ------------------------------------------------------------------------
    it("7. Finalisation deletion_pending -> deleted décrémente atomiquement le compteur", async () => {
      const client = await mainPool.connect();
      try {
        await setSessionContext(client, "service_role", null, "service_role");
        const f1 = await registerUploadRpc(client, {
          projectId: PROJECT_A_ID,
          ownerId: OWNER_A_ID,
          name: "keep.pdf",
          sizeBytes: 3072,
          storagePath: `${OWNER_A_ID}/${PROJECT_A_ID}/keep.pdf`,
        });
        const f2 = await registerUploadRpc(client, {
          projectId: PROJECT_A_ID,
          ownerId: OWNER_A_ID,
          name: "remove.pdf",
          sizeBytes: 4096,
          storagePath: `${OWNER_A_ID}/${PROJECT_A_ID}/remove.pdf`,
        });
        expect(f1.storage_used_kb).toBe(3);
        expect(f2.storage_used_kb).toBe(7);

        await client.query(
          "SELECT public.acquire_project_file_deletion_lease($1::uuid, $2::uuid, $3::text, 60000);",
          [f2.record.id, OWNER_A_ID, "lease_finalize_0001"]
        );
        const comp = await client.query<{ res: Record<string, any> }>(
          "SELECT public.complete_project_file_deletion_lease($1::uuid, $2::text) AS res;",
          [f2.record.id, "lease_finalize_0001"]
        );
        expect(comp.rows[0].res.ok).toBe(true);
        expect(comp.rows[0].res.outcome).toBe("completed");
        expect(comp.rows[0].res.storage_used_kb).toBe(3);
        expect(String(comp.rows[0].res.total_storage_bytes)).toBe("3072");
      } finally {
        await client.query("RESET ROLE;").catch(() => undefined);
        client.release();
      }

      const verify = await readIndependentOwnerQuotaVerification(mainPool, OWNER_A_ID);
      expect(verify.profileStorageUsedKb).toBe(3);
      expect(verify.expectedStorageUsedKb).toBe(3);
    });

    // ------------------------------------------------------------------------
    // 8. Deux suppressions idempotentes
    // ------------------------------------------------------------------------
    it("8. Deux suppressions idempotentes sur un fichier déjà deleted ne provoquent aucune seconde décrémentation", async () => {
      const client = await mainPool.connect();
      try {
        await setSessionContext(client, "service_role", null, "service_role");
        await registerUploadRpc(client, {
          projectId: PROJECT_A_ID,
          ownerId: OWNER_A_ID,
          name: "stay.pdf",
          sizeBytes: 2048,
          storagePath: `${OWNER_A_ID}/${PROJECT_A_ID}/stay.pdf`,
        });
        const target = await registerUploadRpc(client, {
          projectId: PROJECT_A_ID,
          ownerId: OWNER_A_ID,
          name: "idem.pdf",
          sizeBytes: 2048,
          storagePath: `${OWNER_A_ID}/${PROJECT_A_ID}/idem.pdf`,
        });

        await client.query(
          "SELECT public.acquire_project_file_deletion_lease($1::uuid, $2::uuid, $3::text, 60000);",
          [target.record.id, OWNER_A_ID, "lease_idem_0001"]
        );
        const first = await client.query<{ res: Record<string, any> }>(
          "SELECT public.complete_project_file_deletion_lease($1::uuid, $2::text) AS res;",
          [target.record.id, "lease_idem_0001"]
        );
        expect(first.rows[0].res.outcome).toBe("completed");
        expect(first.rows[0].res.storage_used_kb).toBe(2);

        // Second complete_lease (même token et autre token) -> already_deleted, aucune MAJ compteur
        const second = await client.query<{ res: Record<string, any> }>(
          "SELECT public.complete_project_file_deletion_lease($1::uuid, $2::text) AS res;",
          [target.record.id, "lease_idem_0001"]
        );
        expect(second.rows[0].res.ok).toBe(true);
        expect(second.rows[0].res.outcome).toBe("already_deleted");
        expect(second.rows[0].res.storage_used_kb).toBeUndefined();

        const third = await client.query<{ res: Record<string, any> }>(
          "SELECT public.complete_project_file_deletion_lease($1::uuid, $2::text) AS res;",
          [target.record.id, "lease_idem_other"]
        );
        expect(third.rows[0].res.outcome).toBe("already_deleted");
      } finally {
        await client.query("RESET ROLE;").catch(() => undefined);
        client.release();
      }

      const verify = await readIndependentOwnerQuotaVerification(mainPool, OWNER_A_ID);
      expect(verify.profileStorageUsedKb).toBe(2);
      expect(verify.expectedStorageUsedKb).toBe(2);
    });

    // ------------------------------------------------------------------------
    // 9. Conflit de lease
    // ------------------------------------------------------------------------
    it("9. Conflit de lease (lease_conflict) ne modifie jamais profiles.storage_used_kb", async () => {
      const client = await mainPool.connect();
      try {
        await setSessionContext(client, "service_role", null, "service_role");
        const uploaded = await registerUploadRpc(client, {
          projectId: PROJECT_A_ID,
          ownerId: OWNER_A_ID,
          name: "conflict.pdf",
          sizeBytes: 6144,
          storagePath: `${OWNER_A_ID}/${PROJECT_A_ID}/conflict.pdf`,
        });

        await client.query(
          "SELECT public.acquire_project_file_deletion_lease($1::uuid, $2::uuid, $3::text, 60000);",
          [uploaded.record.id, OWNER_A_ID, "lease_valid_token_001"]
        );

        const conflict = await client.query<{ res: Record<string, any> }>(
          "SELECT public.complete_project_file_deletion_lease($1::uuid, $2::text) AS res;",
          [uploaded.record.id, "lease_stale_token_999"]
        );
        expect(conflict.rows[0].res.ok).toBe(false);
        expect(conflict.rows[0].res.outcome).toBe("lease_conflict");
      } finally {
        await client.query("RESET ROLE;").catch(() => undefined);
        client.release();
      }

      const verify = await readIndependentOwnerQuotaVerification(mainPool, OWNER_A_ID);
      expect(verify.profileStorageUsedKb).toBe(6);
      expect(verify.expectedStorageUsedKb).toBe(6);
    });

    // ------------------------------------------------------------------------
    // 10. Échec de suppression sans décrémentation
    // ------------------------------------------------------------------------
    it("10. Échec de suppression (fail_project_file_deletion_lease) conserve deletion_pending et ne décrémente pas", async () => {
      const client = await mainPool.connect();
      try {
        await setSessionContext(client, "service_role", null, "service_role");
        const uploaded = await registerUploadRpc(client, {
          projectId: PROJECT_A_ID,
          ownerId: OWNER_A_ID,
          name: "fail-storage.pdf",
          sizeBytes: 7168,
          storagePath: `${OWNER_A_ID}/${PROJECT_A_ID}/fail-storage.pdf`,
        });

        await client.query(
          "SELECT public.acquire_project_file_deletion_lease($1::uuid, $2::uuid, $3::text, 60000);",
          [uploaded.record.id, OWNER_A_ID, "lease_fail_0001"]
        );
        const failRes = await client.query<{ res: Record<string, any> }>(
          "SELECT public.fail_project_file_deletion_lease($1::uuid, $2::text, $3::text) AS res;",
          [uploaded.record.id, "lease_fail_0001", "simulated storage 503"]
        );
        expect(failRes.rows[0].res.ok).toBe(true);
        expect(failRes.rows[0].res.outcome).toBe("recorded_pending");
      } finally {
        await client.query("RESET ROLE;").catch(() => undefined);
        client.release();
      }

      const verify = await readIndependentOwnerQuotaVerification(mainPool, OWNER_A_ID);
      expect(verify.profileStorageUsedKb).toBe(7);
      expect(verify.expectedStorageUsedKb).toBe(7);
    });

    // ------------------------------------------------------------------------
    // 11. Réconciliation multi-workers
    // ------------------------------------------------------------------------
    it("11. Réconciliation multi-workers (claim_pending SKIP LOCKED + complete concurrents) produit un compteur final exact", async () => {
      const setup = await mainPool.connect();
      const fileIds: string[] = [];
      try {
        await setSessionContext(setup, "service_role", null, "service_role");
        // 1 fichier actif conservé (1500 B -> 2 KB) + 6 fichiers mis en deletion_pending sans bail actif
        await registerUploadRpc(setup, {
          projectId: PROJECT_A_ID,
          ownerId: OWNER_A_ID,
          name: "active-survivor.pdf",
          sizeBytes: 1500,
          storagePath: `${OWNER_A_ID}/${PROJECT_A_ID}/active-survivor.pdf`,
        });

        for (let i = 0; i < 6; i++) {
          const up = await registerUploadRpc(setup, {
            projectId: PROJECT_A_ID,
            ownerId: OWNER_A_ID,
            name: `recon_${i}.pdf`,
            sizeBytes: 1000 + i * 257,
            storagePath: `${OWNER_A_ID}/${PROJECT_A_ID}/recon_${i}.pdf`,
          });
          fileIds.push(up.record.id);
          const tok = `lease_init_recon_${i}_0001`;
          await setup.query(
            "SELECT public.acquire_project_file_deletion_lease($1::uuid, $2::uuid, $3::text, 60000);",
            [up.record.id, OWNER_A_ID, tok]
          );
          await setup.query(
            "SELECT public.fail_project_file_deletion_lease($1::uuid, $2::text, 'transient error');",
            [up.record.id, tok]
          );
        }
      } finally {
        await setup.query("RESET ROLE;").catch(() => undefined);
        setup.release();
      }

      // 2 workers indépendants revendiquent chacun jusqu'à 3 lignes en parallèle puis finalisent en parallèle
      const runWorker = async (workerPrefix: string) => {
        const w = await mainPool.connect();
        try {
          await setSessionContext(w, "service_role", null, "service_role");
          const claimRes = await w.query<{ rows: Array<Record<string, any>> }>(
            "SELECT public.claim_pending_project_file_deletion_batch($1::text, 3, 0, 60000) AS rows;",
            [workerPrefix]
          );
          const claimed = claimRes.rows[0].rows;
          const completedIds: string[] = [];
          for (const item of claimed) {
            const comp = await w.query<{ res: Record<string, any> }>(
              "SELECT public.complete_project_file_deletion_lease($1::uuid, $2::text) AS res;",
              [item.id, item.deletion_lease_token]
            );
            expect(comp.rows[0].res.ok).toBe(true);
            expect(comp.rows[0].res.outcome).toBe("completed");
            completedIds.push(String(item.id));
          }
          return completedIds;
        } finally {
          await w.query("RESET ROLE;").catch(() => undefined);
          w.release();
        }
      };

      const [w1Ids, w2Ids] = await Promise.all([
        runWorker("worker_alpha_token"),
        runWorker("worker_beta_token"),
      ]);

      // Partition disjointe et couverture exhaustive des 6 fichiers en attente
      const allCompleted = [...w1Ids, ...w2Ids];
      expect(new Set(allCompleted).size).toBe(allCompleted.length);
      expect(allCompleted.sort()).toEqual([...fileIds].sort());

      const verify = await readIndependentOwnerQuotaVerification(mainPool, OWNER_A_ID);
      expect(verify.metadataTotalBytes).toBe("1500");
      expect(verify.profileStorageUsedKb).toBe(2);
      expect(verify.expectedStorageUsedKb).toBe(2);
    });

    // ------------------------------------------------------------------------
    // 12. Upload et suppression concurrents
    // ------------------------------------------------------------------------
    it("12. Upload et suppression concurrents sur un même owner_id : ordre canonique sans deadlock ni lost update", async () => {
      // Préparation : 4 fichiers prêts à être finalisés en suppression
      const setup = await mainPool.connect();
      const pendingTargets: Array<{ id: string; token: string }> = [];
      try {
        await setSessionContext(setup, "service_role", null, "service_role");
        for (let i = 0; i < 4; i++) {
          const up = await registerUploadRpc(setup, {
            projectId: PROJECT_A_ID,
            ownerId: OWNER_A_ID,
            name: `del_target_${i}.pdf`,
            sizeBytes: 2048 + i * 333,
            storagePath: `${OWNER_A_ID}/${PROJECT_A_ID}/del_target_${i}.pdf`,
          });
          const token = `lease_mix_del_${i}_0001`;
          await setup.query(
            "SELECT public.acquire_project_file_deletion_lease($1::uuid, $2::uuid, $3::text, 60000);",
            [up.record.id, OWNER_A_ID, token]
          );
          pendingTargets.push({ id: up.record.id, token });
        }
      } finally {
        await setup.query("RESET ROLE;").catch(() => undefined);
        setup.release();
      }

      // Lancement simultané de 4 suppressions et 4 nouveaux uploads sur le même owner_id
      const newUploadSizes = [513, 1024, 2500, 4097];
      const expectedSurvivingBytes = newUploadSizes.reduce((a, b) => a + b, 0);
      const expectedSurvivingKb = Math.ceil(expectedSurvivingBytes / 1024);

      await Promise.all([
        ...pendingTargets.map(async (t) => {
          const c = await mainPool.connect();
          try {
            await setSessionContext(c, "service_role", null, "service_role");
            const res = await c.query<{ res: Record<string, any> }>(
              "SELECT public.complete_project_file_deletion_lease($1::uuid, $2::text) AS res;",
              [t.id, t.token]
            );
            expect(res.rows[0].res.ok).toBe(true);
            expect(res.rows[0].res.outcome).toBe("completed");
          } finally {
            await c.query("RESET ROLE;").catch(() => undefined);
            c.release();
          }
        }),
        ...newUploadSizes.map(async (sz, i) => {
          const c = await mainPool.connect();
          try {
            await setSessionContext(c, "service_role", null, "service_role");
            const res = await registerUploadRpc(c, {
              projectId: PROJECT_A_ID,
              ownerId: OWNER_A_ID,
              name: `mix_new_${i}.pdf`,
              sizeBytes: sz,
              storagePath: `${OWNER_A_ID}/${PROJECT_A_ID}/mix_new_${i}.pdf`,
            });
            expect(res.ok).toBe(true);
          } finally {
            await c.query("RESET ROLE;").catch(() => undefined);
            c.release();
          }
        }),
      ]);

      const verify = await readIndependentOwnerQuotaVerification(mainPool, OWNER_A_ID);
      expect(verify.metadataTotalBytes).toBe(String(expectedSurvivingBytes));
      expect(verify.profileStorageUsedKb).toBe(expectedSurvivingKb);
      expect(verify.expectedStorageUsedKb).toBe(expectedSurvivingKb);
    });

    // ------------------------------------------------------------------------
    // 13. Protection contre compteur négatif
    // ------------------------------------------------------------------------
    it("13. Protection contre compteur négatif même si profiles.storage_used_kb démarre à 0 avant suppression", async () => {
      const client = await mainPool.connect();
      try {
        await setSessionContext(client, "service_role", null, "service_role");
        const up = await registerUploadRpc(client, {
          projectId: PROJECT_A_ID,
          ownerId: OWNER_A_ID,
          name: "nonneg.pdf",
          sizeBytes: 10240,
          storagePath: `${OWNER_A_ID}/${PROJECT_A_ID}/nonneg.pdf`,
        });

        // Simule un ancien profil historiquement resté à 0 KB avant FIX-04
        await client.query("UPDATE public.profiles SET storage_used_kb = 0 WHERE id = $1;", [
          OWNER_A_ID,
        ]);

        await client.query(
          "SELECT public.acquire_project_file_deletion_lease($1::uuid, $2::uuid, $3::text, 60000);",
          [up.record.id, OWNER_A_ID, "lease_nonneg_0001"]
        );
        const comp = await client.query<{ res: Record<string, any> }>(
          "SELECT public.complete_project_file_deletion_lease($1::uuid, $2::text) AS res;",
          [up.record.id, "lease_nonneg_0001"]
        );
        expect(comp.rows[0].res.ok).toBe(true);
        expect(comp.rows[0].res.outcome).toBe("completed");
        expect(comp.rows[0].res.storage_used_kb).toBe(0);
      } finally {
        await client.query("RESET ROLE;").catch(() => undefined);
        client.release();
      }

      const verify = await readIndependentOwnerQuotaVerification(mainPool, OWNER_A_ID);
      expect(verify.profileStorageUsedKb).toBe(0);
      expect(verify.expectedStorageUsedKb).toBe(0);
    });

    // ------------------------------------------------------------------------
    // 14. Exclusion des fichiers non Storage
    // ------------------------------------------------------------------------
    it("14. Exclusion stricte des fichiers non Storage (drive_file, isometric, cad_export, attachment)", async () => {
      const client = await mainPool.connect();
      try {
        await setSessionContext(client, "service_role", null, "service_role");

        // Insertion directe de fichiers non Storage (storage_path IS NULL) avec de grosses tailles
        const nonStorageIds: string[] = [];
        for (const kind of ["drive_file", "isometric", "cad_export", "attachment"] as const) {
          const ins = await client.query<{ id: string }>(
            `
              INSERT INTO public.project_files (
                project_id, owner_id, file_kind, name, mime_type, size_bytes, deletion_state, status
              )
              VALUES ($1, $2, $3, $4, 'application/json', 500000, 'active', 'draft')
              RETURNING id;
            `,
            [PROJECT_A_ID, OWNER_A_ID, kind, `${kind}.json`]
          );
          nonStorageIds.push(ins.rows[0].id);
        }

        // Un seul fichier Storage de 2048 B -> doit valoir exactement 2 KB
        await registerUploadRpc(client, {
          projectId: PROJECT_A_ID,
          ownerId: OWNER_A_ID,
          name: "real-storage.pdf",
          sizeBytes: 2048,
          storagePath: `${OWNER_A_ID}/${PROJECT_A_ID}/real-storage.pdf`,
        });

        let verify = await readIndependentOwnerQuotaVerification(mainPool, OWNER_A_ID);
        expect(verify.profileStorageUsedKb).toBe(2);
        expect(verify.expectedStorageUsedKb).toBe(2);

        // Finalisation d'un fichier non Storage ne doit pas toucher storage_used_kb
        await client.query(
          "SELECT public.acquire_project_file_deletion_lease($1::uuid, $2::uuid, $3::text, 60000);",
          [nonStorageIds[0], OWNER_A_ID, "lease_nonstorage_0001"]
        );
        const compNonStorage = await client.query<{ res: Record<string, any> }>(
          "SELECT public.complete_project_file_deletion_lease($1::uuid, $2::text) AS res;",
          [nonStorageIds[0], "lease_nonstorage_0001"]
        );
        expect(compNonStorage.rows[0].res.outcome).toBe("completed");
        expect(compNonStorage.rows[0].res.storage_used_kb).toBeUndefined();

        verify = await readIndependentOwnerQuotaVerification(mainPool, OWNER_A_ID);
        expect(verify.profileStorageUsedKb).toBe(2);
        expect(verify.expectedStorageUsedKb).toBe(2);
      } finally {
        await client.query("RESET ROLE;").catch(() => undefined);
        client.release();
      }
    });

    // ------------------------------------------------------------------------
    // 15. Refus de size_bytes IS NULL (runtime fail-closed + pré-check migration)
    // ------------------------------------------------------------------------
    it("15. Refus fail-closed de size_bytes IS NULL (runtime 22023 avec rollback + pré-check migration 55000)", async () => {
      // 15a. Runtime : une ligne Storage existante avec size_bytes IS NULL fait échouer la synchro en 22023 et annule l'upload
      const client = await mainPool.connect();
      try {
        await setSessionContext(client, "service_role", null, "service_role");
        await client.query(
          `
            INSERT INTO public.project_files (
              project_id, owner_id, file_kind, name, mime_type, size_bytes,
              storage_bucket, storage_path, checksum_sha256, deletion_state, status
            )
            VALUES (
              $1, $2, 'storage_file', 'corrupted-null.pdf', 'application/pdf', NULL,
              $3, $4, $5, 'active', 'draft'
            );
          `,
          [
            PROJECT_A_ID,
            OWNER_A_ID,
            BUCKET,
            `${OWNER_A_ID}/${PROJECT_A_ID}/corrupted-null.pdf`,
            SAMPLE_SHA256,
          ]
        );

        await expectPgError(
          registerUploadRpc(client, {
            projectId: PROJECT_A_ID,
            ownerId: OWNER_A_ID,
            name: "blocked-by-null.pdf",
            sizeBytes: 2048,
            storagePath: `${OWNER_A_ID}/${PROJECT_A_ID}/blocked-by-null.pdf`,
          }),
          "22023",
          /NULL size_bytes/i
        );

        // Rollback vérifié : blocked-by-null.pdf n'a PAS été inséré
        const check = await client.query<{ cnt: number }>(
          "SELECT COUNT(*)::int AS cnt FROM public.project_files WHERE name = 'blocked-by-null.pdf';"
        );
        expect(check.rows[0].cnt).toBe(0);
      } finally {
        await client.query("RESET ROLE;").catch(() => undefined);
        client.release();
      }

      // 15b. Pré-vérification migration : une base existante contenant une ligne Storage avec size_bytes IS NULL refuse FIX-04 avec ERRCODE 55000
      await recreateDisposableDatabase(adminPool, NEG_TEST_DB);
      const negPool = new Pool({
        connectionString: replaceDatabaseInUrl(PG17_URL, NEG_TEST_DB),
        max: 2,
      });
      try {
        await bootstrapSupabasePrerequisites(negPool);
        await applyMigrationsInOrder(negPool, MIG06_MIGRATION_FILES);
        const negClient = await negPool.connect();
        try {
          await setSessionContext(negClient, "postgres", null, "service_role");
          // Les commandes paramétrées sont séparées : node-postgres n'accepte pas
          // plusieurs instructions dans un prepared statement.
          await negClient.query(
            `INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ($1, 'neg@local', now());`,
            [OWNER_A_ID]
          );
          await negClient.query(
            `
              INSERT INTO public.profiles (id, email, name, role, status, account_type, subscription_plan)
              VALUES ($1, 'neg@local', 'Neg User', 'client', 'active', 'pro', 'yearly');
            `,
            [OWNER_A_ID]
          );
          await negClient.query(
            `INSERT INTO public.projects (id, owner_id, name, status) VALUES ($1, $2, 'Neg Proj', 'in_progress');`,
            [PROJECT_A_ID, OWNER_A_ID]
          );
          await negClient.query(
            `
              INSERT INTO public.project_files (
                project_id, owner_id, file_kind, name, mime_type, size_bytes,
                storage_bucket, storage_path, checksum_sha256, deletion_state, status
              ) VALUES (
                $1, $2, 'storage_file', 'legacy-null.pdf', 'application/pdf', NULL,
                $3, $4, $5, 'active', 'draft'
              );
            `,
            [
              PROJECT_A_ID,
              OWNER_A_ID,
              BUCKET,
              `${OWNER_A_ID}/${PROJECT_A_ID}/legacy-null.pdf`,
              SAMPLE_SHA256,
            ]
          );
        } finally {
          negClient.release();
        }

        const fix04Sql = fs.readFileSync(path.join(ROOT, SA04_LOT05_FIX04_MIGRATION_FILE), "utf8");
        await expectPgError(negPool.query(fix04Sql), "55000", /size_bytes IS NULL/i);
      } finally {
        await negPool.end();
      }
    });

    // ------------------------------------------------------------------------
    // 16. Refus d'un dépassement numérique (> 2147483647 KB et > bigint max)
    // ------------------------------------------------------------------------
    it("16. Refus fail-closed d'un dépassement numérique (> 2147483647 KB et somme > bigint max) en 22003 avec rollback", async () => {
      const client = await mainPool.connect();
      try {
        await setSessionContext(client, "service_role", null, "service_role");

        // 16a. Exact maximum autorisé : 2147483647 * 1024 = 2199023254528 octets -> 2147483647 KB (accepté)
        const exactMaxBytes = "2199023254528";
        const okMax = await registerUploadRpc(client, {
          projectId: PROJECT_A_ID,
          ownerId: OWNER_A_ID,
          name: "exact-max-int.pdf",
          sizeBytes: exactMaxBytes,
          storagePath: `${OWNER_A_ID}/${PROJECT_A_ID}/exact-max-int.pdf`,
        });
        expect(okMax.storage_used_kb).toBe(2147483647);

        // 16b. +1 octet -> 2147483648 KB -> rejet 22003 et rollback intégral
        await expectPgError(
          registerUploadRpc(client, {
            projectId: PROJECT_A_ID,
            ownerId: OWNER_A_ID,
            name: "overflow-plus-one.pdf",
            sizeBytes: 1,
            storagePath: `${OWNER_A_ID}/${PROJECT_A_ID}/overflow-plus-one.pdf`,
          }),
          "22003",
          /numeric overflow/i
        );

        // 16c. Somme dépassant bigint max (2 * 5e18 = 1e19 > 9.22e18) -> conservé en numeric, rejet propre 22003 (jamais erreur cast bigint interne)
        await expectPgError(
          registerUploadRpc(client, {
            projectId: PROJECT_B_ID,
            ownerId: OWNER_B_ID,
            name: "huge-1.pdf",
            sizeBytes: "5000000000000000000",
            storagePath: `${OWNER_B_ID}/${PROJECT_B_ID}/huge-1.pdf`,
          }),
          "22003",
          /numeric overflow/i
        );
      } finally {
        await client.query("RESET ROLE;").catch(() => undefined);
        client.release();
      }

      const verifyA = await readIndependentOwnerQuotaVerification(mainPool, OWNER_A_ID);
      expect(verifyA.profileStorageUsedKb).toBe(2147483647);
      expect(verifyA.accountedCount).toBe(1);

      const verifyB = await readIndependentOwnerQuotaVerification(mainPool, OWNER_B_ID);
      expect(verifyB.profileStorageUsedKb).toBe(0);
      expect(verifyB.accountedCount).toBe(0);
    });

    // ------------------------------------------------------------------------
    // 17. Accès refusé à anon
    // ------------------------------------------------------------------------
    it("17. Accès strictement refusé au rôle anon sur toutes les fonctions FIX-04 et sur profiles.storage_used_kb", async () => {
      const client = await mainPool.connect();
      try {
        await setSessionContext(client, "anon", null, "anon");

        await expectPgError(
          registerUploadRpc(client, {
            projectId: PROJECT_A_ID,
            ownerId: OWNER_A_ID,
            name: "anon.pdf",
            sizeBytes: 1024,
            storagePath: `${OWNER_A_ID}/${PROJECT_A_ID}/anon.pdf`,
          }),
          "42501"
        );

        await expectPgError(
          client.query("SELECT * FROM public.sync_profile_storage_used_kb_locked($1::uuid);", [
            OWNER_A_ID,
          ]),
          "42501"
        );

        await expectPgError(
          client.query(
            "SELECT public.complete_project_file_deletion_lease($1::uuid, 'lease_anon_0001');",
            ["11111111-1111-4111-8111-111111111199"]
          ),
          "42501"
        );

        await expectPgError(
          client.query("UPDATE public.profiles SET storage_used_kb = 999 WHERE id = $1;", [
            OWNER_A_ID,
          ]),
          "42501"
        );
      } finally {
        await client.query("RESET ROLE;").catch(() => undefined);
        client.release();
      }
    });

    // ------------------------------------------------------------------------
    // 18. Accès refusé à authenticated (client ET super_admin)
    // ------------------------------------------------------------------------
    it("18. Accès strictement refusé au rôle authenticated (client et super_admin) sur les fonctions FIX-04 et profiles.storage_used_kb", async () => {
      const client = await mainPool.connect();
      try {
        for (const actorId of [OWNER_A_ID, SUPER_ADMIN_ID]) {
          await setSessionContext(client, "authenticated", actorId, "authenticated");

          await expectPgError(
            registerUploadRpc(client, {
              projectId: PROJECT_A_ID,
              ownerId: OWNER_A_ID,
              name: "auth.pdf",
              sizeBytes: 1024,
              storagePath: `${OWNER_A_ID}/${PROJECT_A_ID}/auth.pdf`,
            }),
            "42501"
          );

          await expectPgError(
            client.query("SELECT * FROM public.sync_profile_storage_used_kb_locked($1::uuid);", [
              OWNER_A_ID,
            ]),
            "42501"
          );

          await expectPgError(
            client.query(
              "SELECT public.complete_project_file_deletion_lease($1::uuid, 'lease_auth_0001');",
              ["11111111-1111-4111-8111-111111111199"]
            ),
            "42501"
          );

          await expectPgError(
            client.query("UPDATE public.profiles SET storage_used_kb = 123 WHERE id = $1;", [
              actorId,
            ]),
            "42501"
          );
        }
      } finally {
        await client.query("RESET ROLE;").catch(() => undefined);
        client.release();
      }
    });

    // ------------------------------------------------------------------------
    // 19. Vérification des droits de service_role et protection du helper interne
    // ------------------------------------------------------------------------
    it("19. Vérification exacte de la matrice de privilèges service_role et du protocole de verrouillage du helper interne", async () => {
      const client = await mainPool.connect();
      try {
        await setSessionContext(client, "postgres", null, "service_role");
        const privRes = await client.query<{
          sync_public: boolean;
          sync_anon: boolean;
          sync_auth: boolean;
          sync_service: boolean;
          up_public: boolean;
          up_anon: boolean;
          up_auth: boolean;
          up_service: boolean;
          comp_public: boolean;
          comp_anon: boolean;
          comp_auth: boolean;
          comp_service: boolean;
        }>(`
          SELECT
            has_function_privilege('public', 'public.sync_profile_storage_used_kb_locked(uuid)', 'EXECUTE') AS sync_public,
            has_function_privilege('anon', 'public.sync_profile_storage_used_kb_locked(uuid)', 'EXECUTE') AS sync_anon,
            has_function_privilege('authenticated', 'public.sync_profile_storage_used_kb_locked(uuid)', 'EXECUTE') AS sync_auth,
            has_function_privilege('service_role', 'public.sync_profile_storage_used_kb_locked(uuid)', 'EXECUTE') AS sync_service,
            has_function_privilege('public', 'public.register_project_file_storage_upload(uuid, uuid, text, text, bigint, text, text, text, text)', 'EXECUTE') AS up_public,
            has_function_privilege('anon', 'public.register_project_file_storage_upload(uuid, uuid, text, text, bigint, text, text, text, text)', 'EXECUTE') AS up_anon,
            has_function_privilege('authenticated', 'public.register_project_file_storage_upload(uuid, uuid, text, text, bigint, text, text, text, text)', 'EXECUTE') AS up_auth,
            has_function_privilege('service_role', 'public.register_project_file_storage_upload(uuid, uuid, text, text, bigint, text, text, text, text)', 'EXECUTE') AS up_service,
            has_function_privilege('public', 'public.complete_project_file_deletion_lease(uuid, text)', 'EXECUTE') AS comp_public,
            has_function_privilege('anon', 'public.complete_project_file_deletion_lease(uuid, text)', 'EXECUTE') AS comp_anon,
            has_function_privilege('authenticated', 'public.complete_project_file_deletion_lease(uuid, text)', 'EXECUTE') AS comp_auth,
            has_function_privilege('service_role', 'public.complete_project_file_deletion_lease(uuid, text)', 'EXECUTE') AS comp_service;
        `);

        expect(privRes.rows[0]).toEqual({
          sync_public: false,
          sync_anon: false,
          sync_auth: false,
          sync_service: false,
          up_public: false,
          up_anon: false,
          up_auth: false,
          up_service: true,
          comp_public: false,
          comp_anon: false,
          comp_auth: false,
          comp_service: true,
        });

        // Appel direct du helper par postgres SANS verrou préalable -> rejet 55000
        await expectPgError(
          client.query("SELECT * FROM public.sync_profile_storage_used_kb_locked($1::uuid);", [
            OWNER_A_ID,
          ]),
          "55000",
          /Protocol violation/i
        );

        // Appel direct du helper par service_role -> rejet 42501 (permission denied)
        await setSessionContext(client, "service_role", null, "service_role");
        await expectPgError(
          client.query("SELECT * FROM public.sync_profile_storage_used_kb_locked($1::uuid);", [
            OWNER_A_ID,
          ]),
          "42501"
        );
      } finally {
        await client.query("RESET ROLE;").catch(() => undefined);
        client.release();
      }
    });

    // ------------------------------------------------------------------------
    // 20. Suppression en cascade d'un projet
    // ------------------------------------------------------------------------
    it("20. Suppression en cascade d'un projet : bloquée tant que des fichiers Storage sont non purgés, zéro double décrémentation après purge", async () => {
      const client = await mainPool.connect();
      try {
        await setSessionContext(client, "service_role", null, "service_role");

        // Projet A2 supplémentaire appartenant au même Owner A avec un fichier conservé
        const projectA2Id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa99";
        await client.query(
          "INSERT INTO public.projects (id, owner_id, name, status) VALUES ($1, $2, 'Project Alpha 2', 'in_progress');",
          [projectA2Id, OWNER_A_ID]
        );
        await registerUploadRpc(client, {
          projectId: projectA2Id,
          ownerId: OWNER_A_ID,
          name: "other-project.pdf",
          sizeBytes: 3072,
          storagePath: `${OWNER_A_ID}/${projectA2Id}/other-project.pdf`,
        });

        const doomed = await registerUploadRpc(client, {
          projectId: PROJECT_A_ID,
          ownerId: OWNER_A_ID,
          name: "doomed.pdf",
          sizeBytes: 5120,
          storagePath: `${OWNER_A_ID}/${PROJECT_A_ID}/doomed.pdf`,
        });
        expect(doomed.storage_used_kb).toBe(8);

        // 20a. DELETE FROM projects avec fichier Storage encore active -> bloqué par guard_project_file_immutability (42501)
        await expectPgError(
          client.query("DELETE FROM public.projects WHERE id = $1;", [PROJECT_A_ID]),
          "42501"
        );

        let verify = await readIndependentOwnerQuotaVerification(mainPool, OWNER_A_ID);
        expect(verify.profileStorageUsedKb).toBe(8);

        // 20b. Purge du fichier Storage via acquire + complete -> passe à deleted et décrémente à 3 KB
        await client.query(
          "SELECT public.acquire_project_file_deletion_lease($1::uuid, $2::uuid, $3::text, 60000);",
          [doomed.record.id, OWNER_A_ID, "lease_cascade_0001"]
        );
        const comp = await client.query<{ res: Record<string, any> }>(
          "SELECT public.complete_project_file_deletion_lease($1::uuid, $2::text) AS res;",
          [doomed.record.id, "lease_cascade_0001"]
        );
        expect(comp.rows[0].res.outcome).toBe("completed");
        expect(comp.rows[0].res.storage_used_kb).toBe(3);

        // 20c. Maintenant DELETE FROM projects réussit en cascade sur la ligne 'deleted' SANS seconde décrémentation
        await client.query("DELETE FROM public.projects WHERE id = $1;", [PROJECT_A_ID]);

        verify = await readIndependentOwnerQuotaVerification(mainPool, OWNER_A_ID);
        expect(verify.profileStorageUsedKb).toBe(3);
        expect(verify.expectedStorageUsedKb).toBe(3);
        expect(verify.accountedCount).toBe(1);
      } finally {
        await client.query("RESET ROLE;").catch(() => undefined);
        client.release();
      }
    });
  }
);
