import { readFile } from "node:fs/promises";
import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

const connectionString = process.env.COM04_PG17_TEST_URL;
const migrationPath = "supabase/migrations/20261216000100_com04_announcement_notification_receipts.sql";
let pool: Pool;

async function ensureRoles() {
  for (const role of ["anon", "authenticated", "service_role"]) {
    await pool.query(`DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${role}') THEN CREATE ROLE ${role}; END IF; END $$;`);
  }
}

async function resetSchema() {
  await pool.query("DROP TABLE IF EXISTS public.announcement_notification_receipts CASCADE");
  await pool.query("DROP TABLE IF EXISTS public.profiles CASCADE");
  await pool.query("CREATE TABLE public.profiles (id uuid PRIMARY KEY)");
  await ensureRoles();
}

async function applyMigration() {
  await pool.query(await readFile(migrationPath, "utf8"));
}

describe.sequential("COM-04 — validation native PostgreSQL 17", () => {
  beforeAll(async () => {
    if (!connectionString) throw new Error("COM04_PG17_TEST_URL is required; native PostgreSQL validation must not silently skip.");
    pool = new Pool({ connectionString, max: 1, connectionTimeoutMillis: 5000 });
    const version = await pool.query<{ version: string }>("SELECT version() AS version");
    expect(version.rows[0]?.version).toMatch(/^PostgreSQL 17\./);
    await ensureRoles();
  });

  beforeEach(resetSchema);

  afterAll(async () => {
    if (pool) {
      await pool.query("DROP TABLE IF EXISTS public.announcement_notification_receipts CASCADE").catch(() => undefined);
      await pool.query("DROP TABLE IF EXISTS public.profiles CASCADE").catch(() => undefined);
      await pool.end();
    }
  });

  it("installe la table, sa clé primaire composite et l'index attendu", async () => {
    await applyMigration();
    const table = await pool.query(
      "SELECT c.relrowsecurity, c.relforcerowsecurity FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relname='announcement_notification_receipts'",
    );
    expect(table.rows).toEqual([{ relrowsecurity: true, relforcerowsecurity: true }]);
    const primaryKey = await pool.query(
      "SELECT array_agg(a.attname ORDER BY k.ordinality) AS columns FROM pg_constraint c CROSS JOIN LATERAL unnest(c.conkey) WITH ORDINALITY k(attnum, ordinality) JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=k.attnum WHERE c.conrelid='public.announcement_notification_receipts'::regclass AND c.contype='p' GROUP BY c.oid",
    );
    expect(primaryKey.rows[0]?.columns).toEqual(["user_id", "announcement_id"]);
    const index = await pool.query("SELECT to_regclass('public.idx_announcement_notification_receipts_user_created') AS name");
    expect(index.rows[0]?.name).toBe("idx_announcement_notification_receipts_user_created");
  });

  it("applique les contraintes CHECK et la clé étrangère vers profiles", async () => {
    await applyMigration();
    const userId = "11111111-1111-4111-8111-111111111111";
    await expect(pool.query(
      "INSERT INTO public.announcement_notification_receipts(user_id, announcement_id, announcement_slug) VALUES ($1, '', 'slug')", [userId],
    )).rejects.toThrow();
    await expect(pool.query(
      "INSERT INTO public.announcement_notification_receipts(user_id, announcement_id, announcement_slug) VALUES ($1, 'notice', '')", [userId],
    )).rejects.toThrow();
    await expect(pool.query(
      "INSERT INTO public.announcement_notification_receipts(user_id, announcement_id, announcement_slug) VALUES ($1, 'notice', 'slug')", [userId],
    )).rejects.toThrow(/foreign key|violates/i);
  });

  it("accepte un reçu valide et cascade la suppression du profil", async () => {
    await applyMigration();
    const userId = "22222222-2222-4222-8222-222222222222";
    await pool.query("INSERT INTO public.profiles(id) VALUES ($1)", [userId]);
    await pool.query(
      "INSERT INTO public.announcement_notification_receipts(user_id, announcement_id, announcement_slug) VALUES ($1, 'notice-1', 'notice-one')", [userId],
    );
    const created = await pool.query("SELECT created_at, read_at FROM public.announcement_notification_receipts WHERE user_id=$1", [userId]);
    expect(created.rows).toHaveLength(1);
    expect(created.rows[0]?.created_at).toBeTruthy();
    expect(created.rows[0]?.read_at).toBeNull();
    await pool.query("DELETE FROM public.profiles WHERE id=$1", [userId]);
    const remaining = await pool.query("SELECT count(*)::int AS count FROM public.announcement_notification_receipts");
    expect(remaining.rows[0]?.count).toBe(0);
  });

  it("active FORCE RLS et réserve les privilèges de table à service_role", async () => {
    await applyMigration();
    const privileges = await pool.query(
      "SELECT has_table_privilege('anon', 'public.announcement_notification_receipts', 'SELECT') AS anon_select, has_table_privilege('authenticated', 'public.announcement_notification_receipts', 'SELECT') AS authenticated_select, has_table_privilege('service_role', 'public.announcement_notification_receipts', 'SELECT') AS service_select, has_table_privilege('service_role', 'public.announcement_notification_receipts', 'INSERT') AS service_insert",
    );
    expect(privileges.rows[0]).toEqual({ anon_select: false, authenticated_select: false, service_select: true, service_insert: true });
    const policies = await pool.query("SELECT count(*)::int AS count FROM pg_policies WHERE schemaname='public' AND tablename='announcement_notification_receipts'");
    expect(policies.rows[0]?.count).toBe(0);
  });

  it("refuse d'écraser une table préexistante et préserve son contenu", async () => {
    await pool.query("CREATE TABLE public.announcement_notification_receipts (sentinel text NOT NULL)");
    await pool.query("INSERT INTO public.announcement_notification_receipts VALUES ('keep-me')");
    await expect(applyMigration()).rejects.toThrow(/refuses to overwrite/i);
    const preserved = await pool.query("SELECT sentinel FROM public.announcement_notification_receipts");
    expect(preserved.rows).toEqual([{ sentinel: "keep-me" }]);
  });

  it("échoue proprement si public.profiles est absent sans créer la table cible", async () => {
    await pool.query("DROP TABLE public.profiles");
    await expect(applyMigration()).rejects.toThrow(/profiles is missing/i);
    const target = await pool.query("SELECT to_regclass('public.announcement_notification_receipts') AS name");
    expect(target.rows[0]?.name).toBeNull();
  });
});
