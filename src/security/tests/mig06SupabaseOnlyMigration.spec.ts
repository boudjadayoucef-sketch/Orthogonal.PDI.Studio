/**
 * ============================================================================
 * ORTHOGONAL PD&I STUDIO — MIG-06
 * SUITE DE VALIDATION COMPLÈTE : ARCHITECTURE 100 % SUPABASE (ZÉRO FIREBASE)
 * ============================================================================
 *
 * Couvre :
 * 1. Audit statique du dépôt : ZÉRO dépendance npm ou import source Firebase/Firestore.
 * 2. PostgreSQL réel local (PGlite) : exécution des 5 migrations (MIG-02 + MIG-06),
 *    vérification ENABLE + FORCE ROW LEVEL SECURITY sur les 17 tables, séparation
 *    stricte anon / client / admin / super_admin / service_role, RPC atomiques
 *    webhooks & licences, bucket privé Storage `pdi-project-files` & anti-path-traversal.
 * 3. Serveur Express HTTP réel (`startServer`) : protection absolue Super Admin
 *    (`7243efe7-113d-45f2-8f2e-044799b25ff0` / `orthogonaleng@gmail.com`), rejet
 *    strict de tout jeton non-Supabase, commandes paiement, webhooks Paddle,
 *    inscription, licences, feedback, pays publics, fichiers Storage, fail-closed 503.
 * 4. Bundle serverless Vercel (`api/_vercelHandler.cjs`) : chargement isolé Node
 *    avec `VERCEL=1` et vérification des routes API.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  MIG06_ALL_RLS_PROTECTED_TABLES,
  MIG06_MIGRATION_FILES,
} from "../../db/supabaseSchema";
import {
  buildSafeUserStoragePath,
  PDI_STORAGE_BUCKET,
  PROTECTED_PRIMARY_SUPER_ADMIN_UUID,
} from "../../server/supabaseRepositories";
import {
  type SupabaseServerAuthGateway,
} from "../../server/supabaseAuth";
import { startServer } from "../../../server";

const execFileAsync = promisify(execFile);
const ROOT = process.cwd();

const SUPER_ADMIN_UUID = PROTECTED_PRIMARY_SUPER_ADMIN_UUID;
const SUPER_ADMIN_EMAIL = "orthogonaleng@gmail.com";
const CLIENT_A_UUID = "11111111-1111-4111-8111-111111111111";
const CLIENT_B_UUID = "22222222-2222-4222-8222-222222222222";
const TEST_SUPABASE_URL = "https://mig06-verified-test.supabase.co";

function b64url(input: string): string {
  return Buffer.from(input, "utf8")
    .toString("base64")
    .replace(/=/g, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
}

function makeSupabaseJwt(userId: string, email: string): string {
  const header = b64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payload = b64url(
    JSON.stringify({
      iss: `${TEST_SUPABASE_URL}/auth/v1`,
      sub: userId,
      email,
      aud: "authenticated",
      role: "authenticated",
      exp: Math.floor(Date.now() / 1000) + 3600,
    })
  );
  return `${header}.${payload}.mig06_test_sig`;
}

function walkSourceFiles(dir: string, acc: string[] = []): string[] {
  if (!fs.existsSync(dir)) return acc;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "dist") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkSourceFiles(full, acc);
    } else if (/\.(ts|tsx|js|mjs|cjs)$/.test(entry.name)) {
      acc.push(full);
    }
  }
  return acc;
}

describe("MIG-06 — 1. Audit statique : Élimination complète de Firebase & Firestore", () => {
  it("package.json ne contient plus aucune dépendance Firebase/Firestore et cible pgNativeStub.ts", () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
    const allDeps = {
      ...(pkg.dependencies || {}),
      ...(pkg.devDependencies || {}),
    };
    const forbiddenPackages = [
      "firebase",
      "firebase-admin",
      "@google-cloud/firestore",
      "@firebase/rules-unit-testing",
      "firebase-tools",
    ];
    for (const dep of forbiddenPackages) {
      expect(allDeps[dep], `Forbidden package still in package.json: ${dep}`).toBeUndefined();
    }
    expect(pkg.scripts["build:vercel-api"]).toContain("pgNativeStub.ts");
    expect(pkg.scripts["build:vercel-api"]).not.toContain("vercelFirebaseStub");
    expect(pkg.scripts["test:rules"]).toBeUndefined();
  });

  it("tous les fichiers Firebase/Firestore obsolètes ont été supprimés du dépôt", () => {
    const deletedFiles = [
      "src/lib/firebase.ts",
      "src/lib/firebase-admin.ts",
      "src/server/vercelFirebaseStub.ts",
      "scripts/bootstrapSuperAdmin.ts",
      "firestore.rules",
      "firebase.json",
      "firebase-blueprint.json",
    ];
    for (const rel of deletedFiles) {
      expect(fs.existsSync(path.join(ROOT, rel)), `Obsolete file still exists: ${rel}`).toBe(false);
    }
  });

  it("aucun fichier source applicatif (frontend, serveur, api, scripts) n'importe Firebase, Firestore ou vercelFirebaseStub", () => {
    const files = [
      path.join(ROOT, "server.ts"),
      ...walkSourceFiles(path.join(ROOT, "src")),
      ...walkSourceFiles(path.join(ROOT, "api")),
      ...walkSourceFiles(path.join(ROOT, "scripts")),
    ].filter(
      (f) =>
        !f.endsWith("_vercelHandler.cjs") &&
        !f.includes(`${path.sep}tests${path.sep}`)
    );

    const forbiddenImportRegex =
      /(?:from\s+["'][^"']*(?:firebase|@google-cloud\/firestore|vercelFirebaseStub)[^"']*["']|import\s*\(\s*["'][^"']*firebase[^"']*["']\s*\)|require\s*\(\s*["'][^"']*(?:firebase|firestore)[^"']*["']\s*\))/;

    const offenders: string[] = [];
    for (const file of files) {
      const content = fs.readFileSync(file, "utf8");
      if (forbiddenImportRegex.test(content)) {
        offenders.push(path.relative(ROOT, file));
      }
    }
    expect(offenders).toEqual([]);
  });

  it("Google Drive reste fonctionnel et indépendant de Firebase (OAuth2 Google Identity Services)", () => {
    const googleAuthSrc = fs.readFileSync(path.join(ROOT, "src/lib/googleAuth.ts"), "utf8");
    expect(googleAuthSrc).toContain("VITE_GOOGLE_CLIENT_ID");
    expect(googleAuthSrc).toContain("accounts.google.com");
    expect(googleAuthSrc).not.toContain("firebase");
  });

  it("buildSafeUserStoragePath confine strictement les chemins sous {userId}/ et bloque tout path traversal", () => {
    const valid = buildSafeUserStoragePath(
      SUPER_ADMIN_UUID,
      "Ligne 12-P-101.json",
      CLIENT_A_UUID
    );
    expect(valid.storagePath.startsWith(`${SUPER_ADMIN_UUID}/${CLIENT_A_UUID}/`)).toBe(true);
    expect(valid.safeFileName).toBe("Ligne_12-P-101.json");

    expect(() => buildSafeUserStoragePath(SUPER_ADMIN_UUID, "../etc/passwd")).toThrow();
    expect(() => buildSafeUserStoragePath(SUPER_ADMIN_UUID, "subdir/file.json")).toThrow();
    expect(() => buildSafeUserStoragePath(SUPER_ADMIN_UUID, "a\\b.json")).toThrow();
    expect(() => buildSafeUserStoragePath("not-a-uuid", "file.json")).toThrow();
  });
});

describe("MIG-06 — 2. PostgreSQL réel local (PGlite) : Migrations SQL, RLS strict & RPC atomiques", () => {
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

    // Bootstrap minimal Supabase auth & storage schemas for real PostgreSQL execution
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

    // Exécution réelle des 5 fichiers de migration SQL dans l'ordre exact
    for (const relPath of MIG06_MIGRATION_FILES) {
      const sql = fs.readFileSync(path.join(ROOT, relPath), "utf8");
      await pg.exec(sql);
    }

    // Seed auth.users & public.profiles en contexte service_role (Super Admin immuable + 2 clients)
    await setSession("service_role", null);
    await pg.exec(`
      INSERT INTO auth.users (id, email, email_confirmed_at) VALUES
        ('${SUPER_ADMIN_UUID}', '${SUPER_ADMIN_EMAIL}', now()),
        ('${CLIENT_A_UUID}', 'client-a@orthogonal.dz', now()),
        ('${CLIENT_B_UUID}', 'client-b@orthogonal.dz', now());

      INSERT INTO public.profiles (id, email, name, role, status, account_type, subscription_plan) VALUES
        ('${SUPER_ADMIN_UUID}', '${SUPER_ADMIN_EMAIL}', 'Super Admin Orthogonal', 'super_admin', 'active', 'enterprise', 'yearly'),
        ('${CLIENT_A_UUID}', 'client-a@orthogonal.dz', 'Client A', 'client', 'pending_activation', 'basic', 'monthly'),
        ('${CLIENT_B_UUID}', 'client-b@orthogonal.dz', 'Client B', 'client', 'active', 'pro', 'yearly');
    `);
  }, 30_000);

  afterAll(async () => {
    if (pg) {
      await pg.close();
    }
  });

  it("active ENABLE + FORCE ROW LEVEL SECURITY sur les 17 tables public.* et provisionne le bucket privé pdi-project-files", async () => {
    await setSession("service_role", null);

    const res = await pg.query<{
      relname: string;
      relrowsecurity: boolean;
      relforcerowsecurity: boolean;
    }>(`
      SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind = 'r'
      ORDER BY c.relname;
    `);

    const byName = new Map(res.rows.map((r) => [r.relname, r]));
    for (const table of MIG06_ALL_RLS_PROTECTED_TABLES) {
      const row = byName.get(table);
      expect(row, `Missing table public.${table}`).toBeDefined();
      expect(row?.relrowsecurity, `RLS not enabled on public.${table}`).toBe(true);
      expect(row?.relforcerowsecurity, `FORCE RLS not enabled on public.${table}`).toBe(true);
    }

    const bucketRes = await pg.query<{ id: string; public: boolean }>(
      "SELECT id, public FROM storage.buckets WHERE id = $1",
      [PDI_STORAGE_BUCKET]
    );
    expect(bucketRes.rows).toHaveLength(1);
    expect(bucketRes.rows[0].public).toBe(false);
  });

  it("isole strictement anon, client A, client B et super_admin via RLS sur les nouvelles tables", async () => {
    await setSession("service_role", null);
    await pg.exec(`
      INSERT INTO public.app_settings (key, value, is_public) VALUES
        ('country_restrictions', '{"countries":[{"code":"DZ","name":"Algérie"}]}'::jsonb, true),
        ('internal_billing_secret_meta', '{"internal":true}'::jsonb, false)
      ON CONFLICT (key) DO NOTHING;

      INSERT INTO public.notifications (recipient_user_id, title, message, severity) VALUES
        ('${CLIENT_A_UUID}', 'Notif Client A', 'Message privé A', 'info'),
        ('${CLIENT_B_UUID}', 'Notif Client B', 'Message privé B', 'info');

      INSERT INTO public.interactive_diagrams (id, owner_id, title, category) VALUES
        ('diag-a-001', '${CLIENT_A_UUID}', 'PID A', 'pid'),
        ('diag-b-001', '${CLIENT_B_UUID}', 'PID B', 'pid');
    `);

    // 1. Anon : refus SQL direct par défaut sur toutes les tables (les pays publics passent par GET /api/public/countries)
    await setSession("anon", null);
    await expect(pg.query("SELECT key FROM public.app_settings")).rejects.toThrow(/permission denied/i);
    await expect(pg.query("SELECT * FROM public.notifications")).rejects.toThrow(/permission denied/i);
    await expect(pg.query("SELECT * FROM public.payment_webhook_events")).rejects.toThrow(/permission denied/i);

    // 2. Client A : voit uniquement app_settings.is_public = true, ses propres notifications et ses propres diagrammes (jamais ceux de B)
    await setSession("authenticated", CLIENT_A_UUID);
    const clientASettings = await pg.query<{ key: string }>("SELECT key FROM public.app_settings");
    expect(clientASettings.rows.map((r) => r.key)).toEqual(["country_restrictions"]);
    const clientANotifs = await pg.query<{ title: string }>("SELECT title FROM public.notifications");
    expect(clientANotifs.rows.map((r) => r.title)).toEqual(["Notif Client A"]);

    const clientADiags = await pg.query<{ title: string }>(
      "SELECT title FROM public.interactive_diagrams"
    );
    expect(clientADiags.rows.map((r) => r.title)).toEqual(["PID A"]);

    // Client A ne peut voir AUCUN événement webhook (RLS super_admin uniquement -> 0 lignes)
    // et ne peut PAS modifier app_settings (RLS super_admin uniquement -> 0 lignes modifiées)
    const clientAWebhooks = await pg.query("SELECT * FROM public.payment_webhook_events");
    expect(clientAWebhooks.rows).toEqual([]);
    const clientAUpdateSettings = await pg.query(
      "UPDATE public.app_settings SET is_public = true WHERE key = 'internal_billing_secret_meta' RETURNING key"
    );
    expect(clientAUpdateSettings.rows).toEqual([]);

    // 3. Super Admin : voit tous les paramètres et notifications
    await setSession("authenticated", SUPER_ADMIN_UUID);
    const adminSettings = await pg.query<{ key: string }>(
      "SELECT key FROM public.app_settings ORDER BY key"
    );
    expect(adminSettings.rows.map((r) => r.key)).toEqual([
      "country_restrictions",
      "internal_billing_secret_meta",
    ]);

    await setSession("service_role", null);
  });

  it("exécute le cycle complet atomique de lease fencing webhook & interdit l'appel RPC au rôle authenticated", async () => {
    await setSession("service_role", null);

    const orderId = "ORD_PADDLE_AABBCCDDEEFF00112233445566778899";
    await pg.query(
      `INSERT INTO public.payments
        (order_id, user_id, user_email, plan, billing_cycle, amount, currency, provider, status, association_status)
       VALUES ($1, $2, 'client-a@orthogonal.dz', 'pro', 'yearly', 490, 'EUR', 'paddle', 'pending', 'unassociated')`,
      [orderId, CLIENT_A_UUID]
    );

    // 1. Un client authentifié est STRICTEMENT refusé sur les RPCs SECURITY DEFINER
    await setSession("authenticated", CLIENT_A_UUID);
    await expect(
      pg.query(
        "SELECT public.acquire_webhook_event_lease('paddle_bad', 'paddle', 'evt_1', 'transaction.completed', 'tok', 60000)"
      )
    ).rejects.toThrow(/permission denied|Forbidden/i);

    // 2. Service role : acquisition du bail -> acquired
    await setSession("service_role", null);
    const docId = "paddle_evt_mig06_001";
    const leaseRes1 = await pg.query<{ res: any }>(
      "SELECT public.acquire_webhook_event_lease($1, 'paddle', 'evt_mig06_001', 'transaction.completed', 'lease_tok_1', 60000) AS res",
      [docId]
    );
    expect(leaseRes1.rows[0].res.outcome).toBe("acquired");
    expect(leaseRes1.rows[0].res.attemptCount).toBe(1);

    // 3. Appel concurrent tant que le bail est actif -> in_progress
    const leaseResConcurrent = await pg.query<{ res: any }>(
      "SELECT public.acquire_webhook_event_lease($1, 'paddle', 'evt_mig06_001', 'transaction.completed', 'lease_tok_2', 60000) AS res",
      [docId]
    );
    expect(leaseResConcurrent.rows[0].res.outcome).toBe("in_progress");

    // 4. Association avec un MAUVAIS leaseToken -> 409 LEASE_CONFLICT
    const badAssoc = await pg.query<{ res: any }>(
      `SELECT public.associate_paddle_order_atomic(
        $1, 'paddle', 'evt_mig06_001', 'wrong_token', $2, $3, 'txn_pdl_001', 'transaction.completed', NULL, '{}'::jsonb
      ) AS res`,
      [docId, orderId, CLIENT_A_UUID]
    );
    expect(badAssoc.rows[0].res.ok).toBe(false);
    expect(badAssoc.rows[0].res.code).toBe("LEASE_CONFLICT");

    // 5. Association avec le BON leaseToken -> ok: true, association_status = 'associated', status = 'pending'
    const okAssoc = await pg.query<{ res: any }>(
      `SELECT public.associate_paddle_order_atomic(
        $1, 'paddle', 'evt_mig06_001', 'lease_tok_1', $2, $3, 'txn_pdl_001', 'transaction.completed', NULL, '{"checkoutId":"chk_1"}'::jsonb
      ) AS res`,
      [docId, orderId, CLIENT_A_UUID]
    );
    expect(okAssoc.rows[0].res.ok).toBe(true);
    expect(okAssoc.rows[0].res.order.association_status).toBe("associated");
    expect(okAssoc.rows[0].res.order.status).toBe("pending");
    expect(okAssoc.rows[0].res.order.provider_transaction_id).toBe("txn_pdl_001");

    // 6. Clôture du bail -> completed
    const completeRes = await pg.query<{ res: any }>(
      "SELECT public.complete_webhook_event_lease($1, 'lease_tok_1') AS res",
      [docId]
    );
    expect(completeRes.rows[0].res.ok).toBe(true);
    expect(completeRes.rows[0].res.record.status).toBe("completed");

    // 7. Rejeu ultérieur -> already_processed
    const replayRes = await pg.query<{ res: any }>(
      "SELECT public.acquire_webhook_event_lease($1, 'paddle', 'evt_mig06_001', 'transaction.completed', 'lease_tok_3', 60000) AS res",
      [docId]
    );
    expect(replayRes.rows[0].res.outcome).toBe("already_processed");
  });

  it("exécute activate_license_key_atomic de manière idempotente et sécurisée (succès, double usage 409, mauvais email 403, expirée 410)", async () => {
    await setSession("service_role", null);

    await pg.exec(`
      INSERT INTO public.license_keys (code, type, plan, status, assigned_to_email, expires_at) VALUES
        ('PDI-PRO-VALID-001', 'yearly', 'pro', 'generated', 'client-a@orthogonal.dz', now() + interval '1 year'),
        ('PDI-PRO-OTHER-002', 'yearly', 'pro', 'generated', 'other@orthogonal.dz', now() + interval '1 year'),
        ('PDI-PRO-EXPIR-003', 'yearly', 'pro', 'generated', NULL, now() - interval '1 day');
    `);

    // 1. Activation réussie
    const okAct = await pg.query<{ res: any }>(
      "SELECT public.activate_license_key_atomic($1, 'client-a@orthogonal.dz', 'PDI-PRO-VALID-001') AS res",
      [CLIENT_A_UUID]
    );
    expect(okAct.rows[0].res.ok).toBe(true);
    expect(okAct.rows[0].res.profile.status).toBe("active");
    expect(okAct.rows[0].res.profile.account_type).toBe("pro");

    // 2. Double utilisation refusée (409)
    const doubleAct = await pg.query<{ res: any }>(
      "SELECT public.activate_license_key_atomic($1, 'client-a@orthogonal.dz', 'PDI-PRO-VALID-001') AS res",
      [CLIENT_A_UUID]
    );
    expect(doubleAct.rows[0].res.ok).toBe(false);
    expect(doubleAct.rows[0].res.statusCode).toBe(409);

    // 3. Mauvais email assigné refusé (403)
    const mismatchAct = await pg.query<{ res: any }>(
      "SELECT public.activate_license_key_atomic($1, 'client-a@orthogonal.dz', 'PDI-PRO-OTHER-002') AS res",
      [CLIENT_A_UUID]
    );
    expect(mismatchAct.rows[0].res.ok).toBe(false);
    expect(mismatchAct.rows[0].res.statusCode).toBe(403);

    // 4. Clé expirée refusée (410)
    const expiredAct = await pg.query<{ res: any }>(
      "SELECT public.activate_license_key_atomic($1, 'client-a@orthogonal.dz', 'PDI-PRO-EXPIR-003') AS res",
      [CLIENT_A_UUID]
    );
    expect(expiredAct.rows[0].res.ok).toBe(false);
    expect(expiredAct.rows[0].res.statusCode).toBe(410);
  });
});

describe("MIG-06 — 3. Serveur Express HTTP réel (100 % Supabase, Protection Super Admin & Fail-Closed)", () => {
  const superAdminJwt = makeSupabaseJwt(SUPER_ADMIN_UUID, SUPER_ADMIN_EMAIL);
  const clientAJwt = makeSupabaseJwt(CLIENT_A_UUID, "client-a@orthogonal.dz");

  const gateway: SupabaseServerAuthGateway = {
    verifyAccessTokenAndGetUser: async (token: string) => {
      if (token === superAdminJwt) {
        return {
          id: SUPER_ADMIN_UUID,
          email: SUPER_ADMIN_EMAIL,
          email_confirmed_at: "2026-11-23T10:00:00.000Z",
        };
      }
      if (token === clientAJwt) {
        return {
          id: CLIENT_A_UUID,
          email: "client-a@orthogonal.dz",
          email_confirmed_at: "2026-11-23T10:00:00.000Z",
        };
      }
      return null;
    },
    findProfileByUserId: async (userId: string) => {
      if (userId === SUPER_ADMIN_UUID) {
        return {
          id: SUPER_ADMIN_UUID,
          email: SUPER_ADMIN_EMAIL,
          name: "Super Admin Orthogonal",
          display_name: "Super Admin Orthogonal",
          role: "super_admin",
          status: "active",
          account_type: "enterprise",
          subscription_plan: "yearly",
          company: "Orthogonal",
          country: "Algérie",
          country_code: "DZ",
          city: "Alger",
          created_at: "2026-11-23T10:00:00.000Z",
          updated_at: "2026-11-23T10:00:00.000Z",
        };
      }
      if (userId === CLIENT_A_UUID) {
        return {
          id: CLIENT_A_UUID,
          email: "client-a@orthogonal.dz",
          name: "Client A",
          display_name: "Client A",
          role: "client",
          status: "active",
          account_type: "pro",
          subscription_plan: "yearly",
          company: "Eng Co",
          country: "France",
          country_code: "FR",
          city: "Lyon",
          created_at: "2026-11-23T10:00:00.000Z",
          updated_at: "2026-11-23T10:00:00.000Z",
        };
      }
      return null;
    },
    getSuperAdminOverview: async (session) => ({
      generatedAt: "2026-11-28T00:00:00.000Z",
      verifiedSuperAdmin: {
        userId: session.userId,
        email: session.email,
        emailConfirmedAt: session.emailConfirmedAt ?? "2026-11-23T10:00:00.000Z",
      },
      counts: {
        profiles: 2,
        activeProfiles: 2,
        superAdmins: 1,
        projects: 1,
        licenseKeys: 1,
        auditLogs: 1,
      },
      profiles: [],
      recentAuditLogs: [],
    }),
  };

  it("protège le Super Admin immuable (7243efe7...), traite les commandes/feedback/rôles/fichiers 100 % Supabase et rejette tout token Firebase", async () => {
    const createdOrders: any[] = [];
    const savedFeedback: any[] = [];
    const uploadedStorage: any[] = [];
    const rpcCalls: Array<{ name: string; args: Record<string, unknown> }> = [];
    let directProjectFileInserts = 0;

    const mockSupabaseAdmin = {
      from: (table: string) => {
        if (table === "app_settings") {
          const validAppSettingResponse = async () => ({
            data: {
              key: "country_restrictions",
              is_public: true,
              value: {
                version: 1,
                countries: [
                  {
                    code: "DZ",
                    name: "Algérie",
                    flag: "🇩🇿",
                    phoneCode: "+213",
                    currency: "DZD",
                    currencySymbol: "DZD",
                    paymentGateway: "slickpay_baridimob",
                    allowed: true,
                    defaultCities: ["Alger", "Oran"],
                  },
                  {
                    code: "FR",
                    name: "France",
                    flag: "🇫🇷",
                    phoneCode: "+33",
                    currency: "EUR",
                    currencySymbol: "€",
                    paymentGateway: "paddle",
                    allowed: true,
                    defaultCities: ["Paris", "Lyon"],
                  },
                ],
              },
            },
            error: null,
          });
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: validAppSettingResponse,
                eq: () => ({
                  maybeSingle: validAppSettingResponse,
                }),
              }),
            }),
          };
        }
        if (table === "profiles") {
          return {
            update: (patch: any) => ({
              eq: (_col: string, id: string) => ({
                select: () => ({
                  maybeSingle: async () => ({
                    data: { id, email: "client-a@orthogonal.dz", role: patch.role, status: "active" },
                    error: null,
                  }),
                }),
              }),
            }),
          };
        }
        if (table === "feedback") {
          return {
            insert: (row: any) => ({
              select: () => ({
                single: async () => {
                  const rec = { id: crypto.randomUUID(), ...row };
                  savedFeedback.push(rec);
                  return { data: rec, error: null };
                },
              }),
            }),
          };
        }
        if (table === "projects") {
          return {
            select: () => ({
              eq: (_col: string, id: string) => ({
                maybeSingle: async () => ({
                  data: { id, owner_id: CLIENT_A_UUID },
                  error: null,
                }),
              }),
            }),
          };
        }
        if (table === "project_members") {
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  maybeSingle: async () => ({
                    data: { member_role: "owner" },
                    error: null,
                  }),
                }),
              }),
            }),
          };
        }
        if (table === "project_files") {
          return {
            select: () => ({
              eq: () => ({
                order: () => ({
                  limit: async () => ({ data: uploadedStorage, error: null }),
                }),
              }),
            }),
            insert: () => {
              directProjectFileInserts += 1;
              return {
                select: () => ({
                  single: async () => ({
                    data: null,
                    error: {
                      code: "42501",
                      message:
                        "Direct project_files.insert is forbidden by FIX-04; use RPC register_project_file_storage_upload.",
                    },
                  }),
                }),
              };
            },
          };
        }
        return {
          insert: async () => ({ data: null, error: null }),
        };
      },
      rpc: async (name: string, args: Record<string, unknown> = {}) => {
        rpcCalls.push({ name, args: { ...args } });
        if (name !== "register_project_file_storage_upload") {
          return {
            data: null,
            error: {
              code: "42883",
              message: `Unexpected RPC called in mockSupabaseAdmin: ${name}`,
            },
          };
        }

        const projectId = typeof args.p_project_id === "string" ? args.p_project_id.trim() : "";
        const ownerId = typeof args.p_owner_id === "string" ? args.p_owner_id.trim() : "";
        const fileName = typeof args.p_name === "string" ? args.p_name.trim() : "";
        const mimeType = typeof args.p_mime_type === "string" ? args.p_mime_type.trim() : "";
        const sizeBytes =
          typeof args.p_size_bytes === "number" && Number.isInteger(args.p_size_bytes)
            ? args.p_size_bytes
            : Number.NaN;
        const storageBucket =
          typeof args.p_storage_bucket === "string" ? args.p_storage_bucket.trim() : "";
        const storagePath =
          typeof args.p_storage_path === "string" ? args.p_storage_path.trim() : "";
        const checksumSha256 =
          typeof args.p_checksum_sha256 === "string" ? args.p_checksum_sha256.trim() : "";
        const status =
          typeof args.p_status === "string" && args.p_status.trim()
            ? args.p_status.trim()
            : "draft";

        const allowedStatuses = new Set(["draft", "approved", "as_built", "archived"]);
        if (
          !projectId ||
          !ownerId ||
          !fileName ||
          fileName.length > 255 ||
          !mimeType ||
          mimeType.length > 128 ||
          !Number.isFinite(sizeBytes) ||
          sizeBytes <= 0 ||
          !storageBucket ||
          storageBucket.length > 128 ||
          !storagePath ||
          storagePath.length > 512 ||
          !/^[0-9a-fA-F]{64}$/.test(checksumSha256) ||
          !allowedStatuses.has(status)
        ) {
          return {
            data: null,
            error: {
              code: "22023",
              message: "Invalid arguments for register_project_file_storage_upload.",
            },
          };
        }

        const nowIso = new Date().toISOString();
        const record = {
          id: crypto.randomUUID(),
          project_id: projectId,
          owner_id: ownerId,
          file_kind: "storage_file",
          name: fileName,
          mime_type: mimeType,
          size_bytes: sizeBytes,
          storage_bucket: storageBucket,
          storage_path: storagePath,
          checksum_sha256: checksumSha256,
          deletion_state: "active",
          deletion_requested_at: null,
          deletion_completed_at: null,
          deletion_attempts: 0,
          deletion_last_error: null,
          deletion_requested_by: null,
          deletion_lease_token: null,
          deletion_lease_expires_at: null,
          status,
          created_at: nowIso,
          updated_at: nowIso,
        };

        const existingOwnerBytes = uploadedStorage
          .filter(
            (row) =>
              row.owner_id === ownerId &&
              (row.file_kind === "storage_file" ||
                (typeof row.storage_path === "string" && row.storage_path.trim().length > 0)) &&
              (row.deletion_state === "active" || row.deletion_state === "deletion_pending")
          )
          .reduce((acc, row) => acc + Number(row.size_bytes ?? 0), 0);
        const totalStorageBytes = existingOwnerBytes + sizeBytes;
        const storageUsedKb = totalStorageBytes === 0 ? 0 : Math.ceil(totalStorageBytes / 1024);

        const payload = {
          ok: true,
          record,
          storage_used_kb: storageUsedKb,
          total_storage_bytes: totalStorageBytes,
        };

        uploadedStorage.push(record);
        return { data: payload, error: null };
      },
      storage: {
        from: () => ({
          upload: async () => ({ data: { path: "ok" }, error: null }),
          remove: async () => ({ data: [], error: null }),
        }),
      },
    } as any;

    const mockPendingOrderRepo = {
      createPendingOrder: async (input: any) => {
        const order = {
          id: "ORD_PADDLE_AABBCCDDEEFF00112233445566778899",
          orderId: "ORD_PADDLE_AABBCCDDEEFF00112233445566778899",
          userId: input.verifiedUserUid,
          userUid: input.verifiedUserUid,
          userEmail: input.verifiedUserEmail,
          userName: input.verifiedUserName ?? null,
          plan: input.plan,
          accountType: input.plan,
          billingCycle: input.billingCycle,
          amount: input.amount,
          currency: input.currency,
          provider: input.provider,
          country: input.country ?? null,
          countryCode: input.countryCode ?? null,
          status: "pending" as const,
          associationStatus: "unassociated" as const,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        };
        createdOrders.push(order);
        return order;
      },
      getOrderById: async () => null,
      findOrderByProviderTransactionId: async () => null,
      associateOrderWithLeaseFencing: async () => ({
        ok: false as const,
        statusCode: 404 as const,
        code: "ORDER_NOT_FOUND" as const,
        error: "not found",
      }),
      recordOrderTransactionAssociation: async () => {
        throw new Error("not used");
      },
    };

    const started = await startServer({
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
        pendingOrderRepository: mockPendingOrderRepo,
      },
    });

    try {
      const base = `http://127.0.0.1:${started.port}`;

      // 1. Super Admin session & overview
      const sessionRes = await fetch(`${base}/api/auth/supabase/session`, {
        headers: { Authorization: `Bearer ${superAdminJwt}` },
      });
      expect(sessionRes.status).toBe(200);
      const sessionJson = (await sessionRes.json()) as any;
      expect(sessionJson.session.userId).toBe(SUPER_ADMIN_UUID);
      expect(sessionJson.session.email).toBe(SUPER_ADMIN_EMAIL);
      expect(sessionJson.session.isSuperAdmin).toBe(true);

      const overviewRes = await fetch(`${base}/api/admin/supabase/overview`, {
        headers: { Authorization: `Bearer ${superAdminJwt}` },
      });
      expect(overviewRes.status).toBe(200);
      const overviewJson = (await overviewRes.json()) as any;
      expect("legacyFirestoreModulesPendingMigration" in overviewJson.overview).toBe(false);

      // 2. Protection absolue : impossible de rétrograder le Super Admin principal (403)
      const demotePrimaryRes = await fetch(`${base}/api/admin/set-user-role`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${superAdminJwt}`,
        },
        body: JSON.stringify({ targetUid: SUPER_ADMIN_UUID, role: "client" }),
      });
      expect(demotePrimaryRes.status).toBe(403);
      const demoteJson = (await demotePrimaryRes.json()) as any;
      expect(demoteJson.code).toBe("auth/protected-super-admin-immutable");

      // 3a. Anti-tampering prix : un montant client falsifié (amount: 1) est rejeté 422
      const tamperedOrderRes = await fetch(`${base}/api/payments/orders`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${superAdminJwt}`,
        },
        body: JSON.stringify({
          plan: "pro",
          billingCycle: "yearly",
          countryCode: "FR",
          amount: 1,
        }),
      });
      expect(tamperedOrderRes.status).toBe(422);

      // 3b. Commande paiement Super Admin : associe l'UUID réel (ignore le spoof client userId)
      const orderRes = await fetch(`${base}/api/payments/orders`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${superAdminJwt}`,
        },
        body: JSON.stringify({
          plan: "pro",
          billingCycle: "yearly",
          countryCode: "FR",
          userId: "spoofed_uid",
        }),
      });
      expect(orderRes.status).toBe(201);
      expect(createdOrders).toHaveLength(1);
      expect(createdOrders[0].userId).toBe(SUPER_ADMIN_UUID);
      expect(createdOrders[0].amount).toBeGreaterThan(1);

      // 4. Rejet strict d'un faux jeton / jeton Firebase hérité (401, zéro fallback)
      const legacyTokenRes = await fetch(`${base}/api/payments/orders`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer legacy_firebase_id_token_xyz",
        },
        body: JSON.stringify({ plan: "pro", billingCycle: "yearly", countryCode: "FR" }),
      });
      expect(legacyTokenRes.status).toBe(401);

      // 5. Feedback client authentifié Supabase -> 201
      const fbRes = await fetch(`${base}/api/feedback`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${clientAJwt}`,
        },
        body: JSON.stringify({
          category: "feature_request",
          rating: 5,
          title: "Export ISO",
          message: "Super outil MIG-06",
        }),
      });
      expect(fbRes.status).toBe(201);
      expect(savedFeedback).toHaveLength(1);
      expect(savedFeedback[0].user_id).toBe(CLIENT_A_UUID);

      // 6. Upload Storage : bloque path traversal (400) et accepte JSON valide (201)
      const badUploadRes = await fetch(`${base}/api/files`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${clientAJwt}`,
        },
        body: JSON.stringify({
          projectId: CLIENT_B_UUID,
          fileName: "../../etc/passwd",
          mimeType: "application/json",
          contentBase64: Buffer.from("{}").toString("base64"),
        }),
      });
      expect(badUploadRes.status).toBe(400);
      expect(rpcCalls).toHaveLength(0);

      const validUploadPayload = '{"line":"12-P-101"}';
      const validUploadBuffer = Buffer.from(validUploadPayload);
      const validUploadChecksum = crypto
        .createHash("sha256")
        .update(validUploadBuffer)
        .digest("hex");

      const goodUploadRes = await fetch(`${base}/api/files`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${clientAJwt}`,
        },
        body: JSON.stringify({
          projectId: CLIENT_B_UUID,
          fileName: "iso-line-01.json",
          mimeType: "application/json",
          contentBase64: validUploadBuffer.toString("base64"),
        }),
      });
      expect(goodUploadRes.status).toBe(201);
      expect(uploadedStorage).toHaveLength(1);
      expect(uploadedStorage[0].storage_bucket).toBe(PDI_STORAGE_BUCKET);
      expect(uploadedStorage[0].storage_path.startsWith(`${CLIENT_A_UUID}/`)).toBe(true);
      expect(directProjectFileInserts).toBe(0);
      expect(rpcCalls).toHaveLength(1);
      expect(rpcCalls[0].name).toBe("register_project_file_storage_upload");
      expect(rpcCalls[0].args).toMatchObject({
        p_project_id: CLIENT_B_UUID,
        p_owner_id: CLIENT_A_UUID,
        p_name: "iso-line-01.json",
        p_mime_type: "application/json",
        p_size_bytes: validUploadBuffer.byteLength,
        p_storage_bucket: PDI_STORAGE_BUCKET,
        p_checksum_sha256: validUploadChecksum,
        p_status: "draft",
      });
      expect(String(rpcCalls[0].args.p_storage_path)).toBe(uploadedStorage[0].storage_path);
      expect(uploadedStorage[0].file_kind).toBe("storage_file");
      expect(uploadedStorage[0].deletion_state).toBe("active");
      expect(uploadedStorage[0].checksum_sha256).toBe(validUploadChecksum);
    } finally {
      await started.close();
    }
  });

  it("échoue en fail-closed (HTTP 503 server/supabase-unconfigured) lorsque SUPABASE_SECRET_KEY est absente", async () => {
    const started = await startServer({
      host: "127.0.0.1",
      port: 0,
      attachFrontend: false,
      env: {
        NODE_ENV: "development",
        PDI_ENV: "development",
        VITE_PDI_ENV: "development",
        SUPABASE_URL: TEST_SUPABASE_URL,
        // SUPABASE_SECRET_KEY volontairement omise
      },
      dependencies: {
        supabaseAuthGateway: gateway,
      },
    });

    try {
      const base = `http://127.0.0.1:${started.port}`;

      // /api/public/countries dégrade proprement sur la table par défaut (200)
      const countriesRes = await fetch(`${base}/api/public/countries`);
      expect(countriesRes.status).toBe(200);
      const countriesJson = (await countriesRes.json()) as any;
      expect(Array.isArray(countriesJson.countries)).toBe(true);
      expect(countriesJson.countries.length).toBeGreaterThan(5);

      // /api/payments/orders avec JWT valide mais sans SUPABASE_SECRET_KEY -> 503 fail-closed
      const orderRes = await fetch(`${base}/api/payments/orders`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${superAdminJwt}`,
        },
        body: JSON.stringify({ plan: "pro", billingCycle: "yearly", countryCode: "FR" }),
      });
      expect(orderRes.status).toBe(503);
      const orderJson = (await orderRes.json()) as any;
      expect(orderJson.code).toBe("server/supabase-unconfigured");
    } finally {
      await started.close();
    }
  });
});

describe("MIG-06 — 4. Bundle Serverless Vercel (api/_vercelHandler.cjs) sans Firebase", () => {
  it("charge et exécute api/_vercelHandler.cjs dans un processus Node isolé (VERCEL=1) sans aucune dépendance Firebase", async () => {
    const bundlePath = path.join(ROOT, "api/_vercelHandler.cjs");
    expect(fs.existsSync(bundlePath)).toBe(true);

    const bundleSrc = fs.readFileSync(bundlePath, "utf8");
    expect(bundleSrc).not.toContain('require("firebase-admin');
    expect(bundleSrc).not.toContain('require("@google-cloud/firestore")');

    const probeScript = `
      const http = require("node:http");
      const handler = require("./api/_vercelHandler.cjs");
      const fn = handler.default || handler;
      const server = http.createServer((req, res) => fn(req, res));
      server.listen(0, "127.0.0.1", async () => {
        try {
          const port = server.address().port;
          const base = "http://127.0.0.1:" + port;
          const health = await fetch(base + "/api/health");
          const healthJson = await health.json();
          const countries = await fetch(base + "/api/public/countries");
          const countriesJson = await countries.json();
          const session = await fetch(base + "/api/auth/supabase/session");
          const order = await fetch(base + "/api/payments/orders", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ plan: "pro" }),
          });
          const notFound = await fetch(base + "/api/unknown-mig06-route");
          const notFoundJson = await notFound.json();
          console.log("__MIG06_VERCEL_PROBE__" + JSON.stringify({
            healthStatus: health.status,
            backend: healthJson.backend,
            countriesStatus: countries.status,
            countriesCount: Array.isArray(countriesJson.countries) ? countriesJson.countries.length : 0,
            sessionStatus: session.status,
            orderStatus: order.status,
            notFoundStatus: notFound.status,
            notFoundCode: notFoundJson.code,
          }));
          server.close(() => process.exit(0));
        } catch (err) {
          console.error(err);
          server.close(() => process.exit(1));
        }
      });
    `;

    const { stdout } = await execFileAsync(process.execPath, ["-e", probeScript], {
      cwd: ROOT,
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        VERCEL: "1",
        NODE_ENV: "production",
        PDI_ENV: "production",
        VITE_PDI_ENV: "production",
      },
      timeout: 20_000,
    });

    const marker = "__MIG06_VERCEL_PROBE__";
    const line = stdout.split("\n").find((l) => l.includes(marker));
    expect(line).toBeDefined();
    const report = JSON.parse(line!.slice(line!.indexOf(marker) + marker.length));
    expect(report).toEqual({
      healthStatus: 200,
      backend: "supabase",
      countriesStatus: 200,
      countriesCount: expect.any(Number),
      sessionStatus: 401,
      orderStatus: 401,
      notFoundStatus: 404,
      notFoundCode: "api/not-found",
    });
    expect(report.countriesCount).toBeGreaterThan(5);
  }, 25_000);
});
