-- =============================================================================
-- ORTHOGONAL PD&I STUDIO — MIG-06 — PHASE 1/2
-- Migration SQL versionnée : Alignement du schéma, extension Storage de
-- `public.project_files`, création des 5 tables absentes et RPC transactionnelles
-- de paiement / webhook / licence.
--
-- Périmètre exclusif de la Phase 1 :
--   A. Création et vérification structurelle stricte des 5 tables absentes :
--      1. `public.payment_webhook_events` (idempotence durable des webhooks)
--      2. `public.app_settings` (configuration applicative & restrictions géo)
--      3. `public.commercial_visits` (suivi des visites commerciales)
--      4. `public.notifications` (notifications projet & supervision)
--      5. `public.interactive_diagrams` (plans & schémas interactifs)
--   B. Extension contrôlée de `public.project_files` :
--      - `storage_bucket`, `storage_path`, `checksum_sha256`
--      - contrainte `project_files_file_kind_check` incluant `'storage_file'`
--      - index unique partiel `idx_project_files_storage_bucket_path_unique`
--      (Les colonnes de cycle de suppression et de bail distribué appartiennent
--       exclusivement à la Phase 2 et ne sont pas créées ici.)
--   C. Sécurité initiale deny-by-default sur les 5 nouvelles tables :
--      - `ENABLE ROW LEVEL SECURITY` + `FORCE ROW LEVEL SECURITY`
--      - `REVOKE ALL` pour `PUBLIC`, `anon` et `authenticated`
--      - `GRANT ALL` uniquement pour `service_role`
--      (Aucune politique RLS métier ni politique Storage n'est créée en Phase 1.)
--   D. Les 5 fonctions RPC transactionnelles de Phase 1 (`service_role` uniquement) :
--      - `public.acquire_webhook_event_lease(text, text, text, text, text, integer)`
--      - `public.associate_paddle_order_atomic(text, text, text, text, text, uuid, text, text, text, jsonb)`
--      - `public.complete_webhook_event_lease(text, text)`
--      - `public.fail_webhook_event_lease(text, text, text)`
--      - `public.activate_license_key_atomic(uuid, text, text)`
--
-- Garanties :
--   - Transaction unique (`BEGIN` ... `COMMIT`) sans état intermédiaire partiel.
--   - Aucun `CREATE TABLE IF NOT EXISTS` masquant une divergence de structure :
--     si une table existe déjà avec une structure incompatible, la transaction
--     est immédiatement interrompue par une erreur explicite (`ERRCODE = '55000'`).
--   - Aucune modification des politiques RLS des 12 tables MIG-02, de
--     `public.rls_auto_enable()`, de `storage.objects` ou du bucket Storage.
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 0. PRÉ-CONTRÔLE DES PRÉREQUIS MIG-02 (SANS MODIFICATION DES 12 TABLES MIG-02)
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  v_missing_tables text[];
BEGIN
  SELECT array_agg(t.tablename ORDER BY t.tablename)
  INTO v_missing_tables
  FROM (
    VALUES
      ('profiles'),
      ('user_identity_mappings'),
      ('projects'),
      ('project_members'),
      ('project_files'),
      ('license_keys'),
      ('subscriptions'),
      ('payments'),
      ('connection_logs'),
      ('subscriber_usage'),
      ('audit_logs'),
      ('feedback')
  ) AS t(tablename)
  WHERE to_regclass('public.' || t.tablename) IS NULL;

  IF v_missing_tables IS NOT NULL AND cardinality(v_missing_tables) > 0 THEN
    RAISE EXCEPTION 'MIG-06 Phase 1 prerequisite failure: missing MIG-02 core tables: %', array_to_string(v_missing_tables, ', ')
      USING ERRCODE = '55000';
  END IF;

  IF to_regprocedure('public.set_current_timestamp_updated_at()') IS NULL THEN
    RAISE EXCEPTION 'MIG-06 Phase 1 prerequisite failure: missing function public.set_current_timestamp_updated_at().'
      USING ERRCODE = '55000';
  END IF;

  IF to_regprocedure('public.is_service_role()') IS NULL THEN
    RAISE EXCEPTION 'MIG-06 Phase 1 prerequisite failure: missing function public.is_service_role().'
      USING ERRCODE = '55000';
  END IF;
END
$$;

-- -----------------------------------------------------------------------------
-- 1. EXTENSION CONTRÔLÉE DE `public.project_files` POUR SUPABASE STORAGE
--    (Colonnes `storage_bucket`, `storage_path`, `checksum_sha256` et ajout de
--     `storage_file` à `project_files_file_kind_check`)
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  v_att_type text;
  v_att_notnull boolean;
BEGIN
  -- 1.1 storage_bucket
  SELECT pg_catalog.format_type(a.atttypid, a.atttypmod), a.attnotnull
  INTO v_att_type, v_att_notnull
  FROM pg_catalog.pg_attribute a
  WHERE a.attrelid = 'public.project_files'::regclass
    AND a.attname = 'storage_bucket'
    AND a.attnum > 0
    AND NOT a.attisdropped;

  IF NOT FOUND THEN
    ALTER TABLE public.project_files
      ADD COLUMN storage_bucket text;
  ELSIF v_att_type <> 'text' OR v_att_notnull IS TRUE THEN
    RAISE EXCEPTION 'MIG-06 Phase 1 structural incompatibility on public.project_files.storage_bucket: expected nullable text, found type=% notnull=%', v_att_type, v_att_notnull
      USING ERRCODE = '55000';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_constraint con
    WHERE con.conrelid = 'public.project_files'::regclass
      AND con.conname = 'project_files_storage_bucket_check'
  ) THEN
    ALTER TABLE public.project_files
      ADD CONSTRAINT project_files_storage_bucket_check
      CHECK (storage_bucket IS NULL OR char_length(btrim(storage_bucket)) BETWEEN 1 AND 128);
  END IF;

  -- 1.2 storage_path
  SELECT pg_catalog.format_type(a.atttypid, a.atttypmod), a.attnotnull
  INTO v_att_type, v_att_notnull
  FROM pg_catalog.pg_attribute a
  WHERE a.attrelid = 'public.project_files'::regclass
    AND a.attname = 'storage_path'
    AND a.attnum > 0
    AND NOT a.attisdropped;

  IF NOT FOUND THEN
    ALTER TABLE public.project_files
      ADD COLUMN storage_path text;
  ELSIF v_att_type <> 'text' OR v_att_notnull IS TRUE THEN
    RAISE EXCEPTION 'MIG-06 Phase 1 structural incompatibility on public.project_files.storage_path: expected nullable text, found type=% notnull=%', v_att_type, v_att_notnull
      USING ERRCODE = '55000';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_constraint con
    WHERE con.conrelid = 'public.project_files'::regclass
      AND con.conname = 'project_files_storage_path_check'
  ) THEN
    ALTER TABLE public.project_files
      ADD CONSTRAINT project_files_storage_path_check
      CHECK (storage_path IS NULL OR char_length(btrim(storage_path)) BETWEEN 1 AND 512);
  END IF;

  -- 1.3 checksum_sha256
  SELECT pg_catalog.format_type(a.atttypid, a.atttypmod), a.attnotnull
  INTO v_att_type, v_att_notnull
  FROM pg_catalog.pg_attribute a
  WHERE a.attrelid = 'public.project_files'::regclass
    AND a.attname = 'checksum_sha256'
    AND a.attnum > 0
    AND NOT a.attisdropped;

  IF NOT FOUND THEN
    ALTER TABLE public.project_files
      ADD COLUMN checksum_sha256 text;
  ELSIF v_att_type <> 'text' OR v_att_notnull IS TRUE THEN
    RAISE EXCEPTION 'MIG-06 Phase 1 structural incompatibility on public.project_files.checksum_sha256: expected nullable text, found type=% notnull=%', v_att_type, v_att_notnull
      USING ERRCODE = '55000';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_constraint con
    WHERE con.conrelid = 'public.project_files'::regclass
      AND con.conname = 'project_files_checksum_sha256_check'
  ) THEN
    ALTER TABLE public.project_files
      ADD CONSTRAINT project_files_checksum_sha256_check
      CHECK (checksum_sha256 IS NULL OR checksum_sha256 ~ '^[0-9a-fA-F]{64}$');
  END IF;
END
$$;

-- Mise à jour idempotente et exacte de la contrainte CHECK sur `file_kind` :
-- cible uniquement les contraintes CHECK mono-colonne sur `file_kind` (via `conkey`),
-- vérifie que l'ensemble exact des littéraux autorisés est égal aux 5 valeurs
-- {'attachment','cad_export','drive_file','isometric','storage_file'} (sans aucune valeur supplémentaire),
-- et ne supprime/recrée pas la contrainte si elle est déjà exactement alignée.
DO $$
DECLARE
  v_conname text;
  v_total_checks integer := 0;
  v_exact_match boolean := false;
BEGIN
  SELECT
    count(*)::integer,
    bool_or(
      con.conname = 'project_files_file_kind_check'
      AND (
        SELECT array_agg(m[1] ORDER BY m[1])
        FROM regexp_matches(pg_catalog.pg_get_constraintdef(con.oid), '''([^'']+)''', 'g') AS m
      ) = ARRAY['attachment', 'cad_export', 'drive_file', 'isometric', 'storage_file']::text[]
    )
  INTO v_total_checks, v_exact_match
  FROM pg_catalog.pg_constraint con
  JOIN pg_catalog.pg_class rel ON rel.oid = con.conrelid
  JOIN pg_catalog.pg_namespace nsp ON nsp.oid = rel.relnamespace
  JOIN pg_catalog.pg_attribute att
    ON att.attrelid = rel.oid
   AND att.attnum = con.conkey[1]
  WHERE nsp.nspname = 'public'
    AND rel.relname = 'project_files'
    AND con.contype = 'c'
    AND cardinality(con.conkey) = 1
    AND att.attname = 'file_kind';

  IF NOT (v_total_checks = 1 AND COALESCE(v_exact_match, false)) THEN
    FOR v_conname IN
      SELECT con.conname
      FROM pg_catalog.pg_constraint con
      JOIN pg_catalog.pg_class rel ON rel.oid = con.conrelid
      JOIN pg_catalog.pg_namespace nsp ON nsp.oid = rel.relnamespace
      JOIN pg_catalog.pg_attribute att
        ON att.attrelid = rel.oid
       AND att.attnum = con.conkey[1]
      WHERE nsp.nspname = 'public'
        AND rel.relname = 'project_files'
        AND con.contype = 'c'
        AND cardinality(con.conkey) = 1
        AND att.attname = 'file_kind'
    LOOP
      EXECUTE format('ALTER TABLE public.project_files DROP CONSTRAINT IF EXISTS %I', v_conname);
    END LOOP;

    ALTER TABLE public.project_files
      ADD CONSTRAINT project_files_file_kind_check
      CHECK (file_kind IN ('drive_file', 'storage_file', 'isometric', 'cad_export', 'attachment'));
  END IF;
END
$$;

CREATE UNIQUE INDEX IF NOT EXISTS idx_project_files_storage_bucket_path_unique
  ON public.project_files (storage_bucket, storage_path)
  WHERE storage_bucket IS NOT NULL AND storage_path IS NOT NULL;

-- -----------------------------------------------------------------------------
-- 2. `public.payment_webhook_events` (IDEMPOTENCE ATOMIQUE DURABLE DES WEBHOOKS)
-- Remplace définitivement Firestore `payment_webhook_events`.
-- Zéro secret webhook, zéro signature HMAC, zéro corps brut stocké.
-- -----------------------------------------------------------------------------
DO $$
BEGIN
  IF to_regclass('public.payment_webhook_events') IS NULL THEN
    CREATE TABLE public.payment_webhook_events (
      document_id text PRIMARY KEY CHECK (char_length(btrim(document_id)) BETWEEN 8 AND 160),
      provider text NOT NULL CHECK (provider IN ('paddle', 'slickpay_baridimob')),
      event_id text NOT NULL CHECK (char_length(btrim(event_id)) BETWEEN 1 AND 160),
      event_type text NOT NULL CHECK (char_length(btrim(event_type)) BETWEEN 1 AND 128),
      status text NOT NULL DEFAULT 'processing' CHECK (status IN ('processing', 'completed', 'failed')),
      attempt_count integer NOT NULL DEFAULT 1 CHECK (attempt_count >= 1),
      lease_token text CHECK (lease_token IS NULL OR char_length(btrim(lease_token)) BETWEEN 8 AND 128),
      lease_expires_at timestamptz,
      completed_at timestamptz,
      last_error_code text CHECK (last_error_code IS NULL OR char_length(btrim(last_error_code)) BETWEEN 1 AND 96),
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT uq_payment_webhook_events_provider_event UNIQUE (provider, event_id)
    );
  END IF;
END
$$;

CREATE INDEX IF NOT EXISTS idx_payment_webhook_events_status_expires
  ON public.payment_webhook_events (status, lease_expires_at);

DROP TRIGGER IF EXISTS trg_payment_webhook_events_set_updated_at ON public.payment_webhook_events;
CREATE TRIGGER trg_payment_webhook_events_set_updated_at
  BEFORE UPDATE ON public.payment_webhook_events
  FOR EACH ROW
  EXECUTE FUNCTION public.set_current_timestamp_updated_at();

-- -----------------------------------------------------------------------------
-- 3. `public.app_settings` (CONFIGURATION APPLICATIVE & RESTRICTIONS GÉO)
-- Remplace Firestore `settings/country_restrictions` et `settings/payment_gateway`.
-- -----------------------------------------------------------------------------
DO $$
BEGIN
  IF to_regclass('public.app_settings') IS NULL THEN
    CREATE TABLE public.app_settings (
      key text PRIMARY KEY CHECK (key ~ '^[a-z0-9_.-]{2,96}$'),
      value jsonb NOT NULL DEFAULT '{}'::jsonb,
      is_public boolean NOT NULL DEFAULT false,
      updated_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
  END IF;
END
$$;

DROP TRIGGER IF EXISTS trg_app_settings_set_updated_at ON public.app_settings;
CREATE TRIGGER trg_app_settings_set_updated_at
  BEFORE UPDATE ON public.app_settings
  FOR EACH ROW
  EXECUTE FUNCTION public.set_current_timestamp_updated_at();

-- -----------------------------------------------------------------------------
-- 4. `public.commercial_visits` (SUIVI DES VISITES COMMERCIALES)
-- Remplace Firestore `commercial_visits`.
-- -----------------------------------------------------------------------------
DO $$
BEGIN
  IF to_regclass('public.commercial_visits') IS NULL THEN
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
  END IF;
END
$$;

CREATE INDEX IF NOT EXISTS idx_commercial_visits_created
  ON public.commercial_visits (created_at DESC);

-- -----------------------------------------------------------------------------
-- 5. `public.notifications` (NOTIFICATIONS PROJET & SUPERVISION)
-- Remplace Firestore `notifications`.
-- -----------------------------------------------------------------------------
DO $$
BEGIN
  IF to_regclass('public.notifications') IS NULL THEN
    CREATE TABLE public.notifications (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      recipient_user_id uuid REFERENCES public.profiles(id) ON DELETE CASCADE,
      actor_user_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
      project_id uuid REFERENCES public.projects(id) ON DELETE CASCADE,
      title text NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 200),
      message text NOT NULL CHECK (char_length(btrim(message)) BETWEEN 1 AND 2000),
      severity text NOT NULL DEFAULT 'info' CHECK (severity IN ('info', 'warning', 'success', 'critical')),
      read_at timestamptz,
      metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
      created_at timestamptz NOT NULL DEFAULT now()
    );
  END IF;
END
$$;

CREATE INDEX IF NOT EXISTS idx_notifications_recipient_created
  ON public.notifications (recipient_user_id, created_at DESC);

-- -----------------------------------------------------------------------------
-- 6. `public.interactive_diagrams` (PLANS & SCHÉMAS INTERACTIFS)
-- Remplace Firestore `plans` utilisé par `InteractiveDiagrams.tsx`.
-- -----------------------------------------------------------------------------
DO $$
BEGIN
  IF to_regclass('public.interactive_diagrams') IS NULL THEN
    CREATE TABLE public.interactive_diagrams (
      id text PRIMARY KEY CHECK (char_length(btrim(id)) BETWEEN 1 AND 128),
      owner_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
      project_id uuid REFERENCES public.projects(id) ON DELETE SET NULL,
      title text NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 200),
      category text NOT NULL DEFAULT 'general' CHECK (char_length(btrim(category)) BETWEEN 1 AND 80),
      is_shared boolean NOT NULL DEFAULT false,
      data jsonb NOT NULL DEFAULT '{}'::jsonb,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
  END IF;
END
$$;

CREATE INDEX IF NOT EXISTS idx_interactive_diagrams_owner_updated
  ON public.interactive_diagrams (owner_id, updated_at DESC);

DROP TRIGGER IF EXISTS trg_interactive_diagrams_set_updated_at ON public.interactive_diagrams;
CREATE TRIGGER trg_interactive_diagrams_set_updated_at
  BEFORE UPDATE ON public.interactive_diagrams
  FOR EACH ROW
  EXECUTE FUNCTION public.set_current_timestamp_updated_at();

-- -----------------------------------------------------------------------------
-- 6.5 VÉRIFICATION STRUCTURELLE EXPLICITE DES 5 TABLES PHASE 1
--     Empêche toute table préexistante incompatible d'être silencieusement
--     ignorée lors d'une exécution ou réexécution.
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  v_mismatch text;
BEGIN
  -- 1. Vérification des 47 colonnes attendues (nom, type SQL exact, NOT NULL)
  WITH expected_cols(tablename, colname, expected_type, expected_notnull) AS (
    VALUES
      -- payment_webhook_events (12 colonnes)
      ('payment_webhook_events', 'document_id', 'text', true),
      ('payment_webhook_events', 'provider', 'text', true),
      ('payment_webhook_events', 'event_id', 'text', true),
      ('payment_webhook_events', 'event_type', 'text', true),
      ('payment_webhook_events', 'status', 'text', true),
      ('payment_webhook_events', 'attempt_count', 'integer', true),
      ('payment_webhook_events', 'lease_token', 'text', false),
      ('payment_webhook_events', 'lease_expires_at', 'timestamp with time zone', false),
      ('payment_webhook_events', 'completed_at', 'timestamp with time zone', false),
      ('payment_webhook_events', 'last_error_code', 'text', false),
      ('payment_webhook_events', 'created_at', 'timestamp with time zone', true),
      ('payment_webhook_events', 'updated_at', 'timestamp with time zone', true),
      -- app_settings (6 colonnes)
      ('app_settings', 'key', 'text', true),
      ('app_settings', 'value', 'jsonb', true),
      ('app_settings', 'is_public', 'boolean', true),
      ('app_settings', 'updated_by', 'uuid', false),
      ('app_settings', 'created_at', 'timestamp with time zone', true),
      ('app_settings', 'updated_at', 'timestamp with time zone', true),
      -- commercial_visits (10 colonnes)
      ('commercial_visits', 'id', 'uuid', true),
      ('commercial_visits', 'visitor_user_id', 'uuid', false),
      ('commercial_visits', 'visitor_email', 'text', false),
      ('commercial_visits', 'country', 'text', false),
      ('commercial_visits', 'country_code', 'character(2)', false),
      ('commercial_visits', 'city', 'text', false),
      ('commercial_visits', 'source', 'text', false),
      ('commercial_visits', 'page_path', 'text', false),
      ('commercial_visits', 'user_agent', 'text', false),
      ('commercial_visits', 'created_at', 'timestamp with time zone', true),
      -- notifications (10 colonnes)
      ('notifications', 'id', 'uuid', true),
      ('notifications', 'recipient_user_id', 'uuid', false),
      ('notifications', 'actor_user_id', 'uuid', false),
      ('notifications', 'project_id', 'uuid', false),
      ('notifications', 'title', 'text', true),
      ('notifications', 'message', 'text', true),
      ('notifications', 'severity', 'text', true),
      ('notifications', 'read_at', 'timestamp with time zone', false),
      ('notifications', 'metadata', 'jsonb', true),
      ('notifications', 'created_at', 'timestamp with time zone', true),
      -- interactive_diagrams (9 colonnes)
      ('interactive_diagrams', 'id', 'text', true),
      ('interactive_diagrams', 'owner_id', 'uuid', true),
      ('interactive_diagrams', 'project_id', 'uuid', false),
      ('interactive_diagrams', 'title', 'text', true),
      ('interactive_diagrams', 'category', 'text', true),
      ('interactive_diagrams', 'is_shared', 'boolean', true),
      ('interactive_diagrams', 'data', 'jsonb', true),
      ('interactive_diagrams', 'created_at', 'timestamp with time zone', true),
      ('interactive_diagrams', 'updated_at', 'timestamp with time zone', true)
  ),
  actual_cols AS (
    SELECT
      c.relname AS tablename,
      a.attname AS colname,
      pg_catalog.format_type(a.atttypid, a.atttypmod) AS actual_type,
      a.attnotnull AS actual_notnull
    FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_catalog.pg_attribute a ON a.attrelid = c.oid
    WHERE n.nspname = 'public'
      AND c.relname IN (
        'payment_webhook_events',
        'app_settings',
        'commercial_visits',
        'notifications',
        'interactive_diagrams'
      )
      AND a.attnum > 0
      AND NOT a.attisdropped
  ),
  diffs AS (
    SELECT
      format(
        'table=%s col=%s expected=(%s, notnull=%s) actual=(%s, notnull=%s)',
        COALESCE(e.tablename, a.tablename),
        COALESCE(e.colname, a.colname),
        COALESCE(e.expected_type, 'ABSENT'),
        COALESCE(e.expected_notnull::text, 'ABSENT'),
        COALESCE(a.actual_type, 'MISSING'),
        COALESCE(a.actual_notnull::text, 'MISSING')
      ) AS diff_desc
    FROM expected_cols e
    FULL OUTER JOIN actual_cols a
      ON a.tablename = e.tablename AND a.colname = e.colname
    WHERE e.colname IS NULL
       OR a.colname IS NULL
       OR a.actual_type <> e.expected_type
       OR a.actual_notnull <> e.expected_notnull
  )
  SELECT string_agg(diff_desc, '; ') INTO v_mismatch FROM diffs;

  IF v_mismatch IS NOT NULL THEN
    RAISE EXCEPTION 'MIG-06 Phase 1 structural incompatibility detected on Phase 1 tables: %', v_mismatch
      USING ERRCODE = '55000';
  END IF;

  -- 2. Vérification des 5 clés primaires et des 7 clés étrangères
  IF (
    SELECT count(*)
    FROM pg_catalog.pg_constraint con
    JOIN pg_catalog.pg_class rel ON rel.oid = con.conrelid
    JOIN pg_catalog.pg_namespace nsp ON nsp.oid = rel.relnamespace
    WHERE nsp.nspname = 'public'
      AND rel.relname IN (
        'payment_webhook_events',
        'app_settings',
        'commercial_visits',
        'notifications',
        'interactive_diagrams'
      )
      AND con.contype = 'p'
  ) <> 5 THEN
    RAISE EXCEPTION 'MIG-06 Phase 1 structural incompatibility: missing primary key on one or more Phase 1 tables.'
      USING ERRCODE = '55000';
  END IF;

  IF (
    SELECT count(*)
    FROM pg_catalog.pg_constraint con
    JOIN pg_catalog.pg_class rel ON rel.oid = con.conrelid
    JOIN pg_catalog.pg_namespace nsp ON nsp.oid = rel.relnamespace
    WHERE nsp.nspname = 'public'
      AND rel.relname IN (
        'payment_webhook_events',
        'app_settings',
        'commercial_visits',
        'notifications',
        'interactive_diagrams'
      )
      AND con.contype = 'f'
  ) <> 7 THEN
    RAISE EXCEPTION 'MIG-06 Phase 1 structural incompatibility: expected exactly 7 foreign keys across the 5 Phase 1 tables.'
      USING ERRCODE = '55000';
  END IF;
END
$$;

-- -----------------------------------------------------------------------------
-- 7. SÉCURITÉ INITIALE PAR DÉFAUT DES 5 NOUVELLES TABLES (PHASE 1)
--    - Activation et forçage de Row Level Security (`ENABLE` + `FORCE`).
--    - Révocation de tous les privilèges directs pour `PUBLIC`, `anon`, `authenticated`.
--    - Conservation des privilèges nécessaires à `service_role`.
--    - Aucune politique RLS métier n'est créée en Phase 1 (exclusivité Phase 2).
-- -----------------------------------------------------------------------------
ALTER TABLE public.payment_webhook_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payment_webhook_events FORCE ROW LEVEL SECURITY;

ALTER TABLE public.app_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.app_settings FORCE ROW LEVEL SECURITY;

ALTER TABLE public.commercial_visits ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.commercial_visits FORCE ROW LEVEL SECURITY;

ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notifications FORCE ROW LEVEL SECURITY;

ALTER TABLE public.interactive_diagrams ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.interactive_diagrams FORCE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE
  public.payment_webhook_events,
  public.app_settings,
  public.commercial_visits,
  public.notifications,
  public.interactive_diagrams
FROM PUBLIC, anon, authenticated;

GRANT ALL ON TABLE
  public.payment_webhook_events,
  public.app_settings,
  public.commercial_visits,
  public.notifications,
  public.interactive_diagrams
TO service_role;

-- =============================================================================
-- 8. FONCTIONS TRANSACTIONNELLES ATOMIQUES SERVEUR DE PHASE 1 (`service_role`)
-- =============================================================================

-- 8.1 Acquisition atomique d'un bail d'idempotence webhook (verrouillage ligne `FOR UPDATE`)
CREATE OR REPLACE FUNCTION public.acquire_webhook_event_lease(
  p_document_id text,
  p_provider text,
  p_event_id text,
  p_event_type text,
  p_lease_token text,
  p_lease_duration_ms integer DEFAULT 60000
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $$
DECLARE
  v_now timestamptz := now();
  v_expires timestamptz := now() + make_interval(secs => GREATEST(1, COALESCE(p_lease_duration_ms, 60000)) / 1000.0);
  v_row public.payment_webhook_events%ROWTYPE;
BEGIN
  IF NOT public.is_service_role() THEN
    RAISE EXCEPTION 'Forbidden: acquire_webhook_event_lease is strictly restricted to service_role.'
      USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.payment_webhook_events (
    document_id,
    provider,
    event_id,
    event_type,
    status,
    attempt_count,
    lease_token,
    lease_expires_at,
    completed_at,
    last_error_code,
    created_at,
    updated_at
  )
  VALUES (
    p_document_id,
    p_provider,
    p_event_id,
    p_event_type,
    'processing',
    1,
    p_lease_token,
    v_expires,
    NULL,
    NULL,
    v_now,
    v_now
  )
  ON CONFLICT (document_id) DO NOTHING
  RETURNING * INTO v_row;

  IF FOUND THEN
    RETURN jsonb_build_object(
      'outcome', 'acquired',
      'documentId', v_row.document_id,
      'leaseToken', v_row.lease_token,
      'attemptCount', v_row.attempt_count,
      'record', to_jsonb(v_row)
    );
  END IF;

  SELECT * INTO v_row
  FROM public.payment_webhook_events
  WHERE document_id = p_document_id
  FOR UPDATE;

  IF v_row.status = 'completed' THEN
    RETURN jsonb_build_object(
      'outcome', 'already_processed',
      'documentId', v_row.document_id,
      'record', to_jsonb(v_row)
    );
  END IF;

  IF v_row.status = 'processing'
     AND v_row.lease_token IS NOT NULL
     AND v_row.lease_expires_at IS NOT NULL
     AND v_row.lease_expires_at > v_now
  THEN
    RETURN jsonb_build_object(
      'outcome', 'in_progress',
      'documentId', v_row.document_id,
      'record', to_jsonb(v_row)
    );
  END IF;

  UPDATE public.payment_webhook_events
  SET
    event_type = p_event_type,
    status = 'processing',
    attempt_count = v_row.attempt_count + 1,
    lease_token = p_lease_token,
    lease_expires_at = v_expires,
    completed_at = NULL,
    updated_at = v_now
  WHERE document_id = p_document_id
  RETURNING * INTO v_row;

  RETURN jsonb_build_object(
    'outcome', 'acquired',
    'documentId', v_row.document_id,
    'leaseToken', v_row.lease_token,
    'attemptCount', v_row.attempt_count,
    'record', to_jsonb(v_row)
  );
END;
$$;

-- 8.2 Association atomique commande <-> transaction Paddle avec fencing sur `lease_token`
CREATE OR REPLACE FUNCTION public.associate_paddle_order_atomic(
  p_document_id text,
  p_provider text,
  p_event_id text,
  p_lease_token text,
  p_order_id text,
  p_user_id uuid,
  p_provider_transaction_id text,
  p_event_type text,
  p_custom_data_user_uid text DEFAULT NULL,
  p_metadata jsonb DEFAULT '{}'::jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $$
DECLARE
  v_now timestamptz := now();
  v_event public.payment_webhook_events%ROWTYPE;
  v_order public.payments%ROWTYPE;
  v_conflict_order_id text;
BEGIN
  IF NOT public.is_service_role() THEN
    RAISE EXCEPTION 'Forbidden: associate_paddle_order_atomic is strictly restricted to service_role.'
      USING ERRCODE = '42501';
  END IF;

  -- 1. Verrouiller le bail webhook EN PREMIER (ordre de verrouillage déterministe anti-deadlock)
  SELECT * INTO v_event
  FROM public.payment_webhook_events
  WHERE document_id = p_document_id
  FOR UPDATE;

  IF NOT FOUND
     OR v_event.provider <> p_provider
     OR v_event.event_id <> p_event_id
     OR v_event.status <> 'processing'
     OR p_lease_token IS NULL
     OR v_event.lease_token IS DISTINCT FROM p_lease_token
     OR v_event.lease_expires_at IS NULL
     OR v_event.lease_expires_at <= v_now
  THEN
    RETURN jsonb_build_object(
      'ok', false,
      'statusCode', 409,
      'code', 'LEASE_CONFLICT',
      'error', 'Cannot associate order: active webhook lease token is invalid, expired, or superseded.'
    );
  END IF;

  -- 2. Verrouiller la commande cible
  SELECT * INTO v_order
  FROM public.payments
  WHERE order_id = p_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'ok', false,
      'statusCode', 404,
      'code', 'ORDER_NOT_FOUND',
      'error', format('Authoritative pending order %L was not found.', p_order_id)
    );
  END IF;

  IF v_order.provider <> p_provider THEN
    RETURN jsonb_build_object(
      'ok', false,
      'statusCode', 422,
      'code', 'ORDER_PROVIDER_MISMATCH',
      'error', format('Order provider %L does not match webhook provider %L.', v_order.provider, p_provider)
    );
  END IF;

  IF p_user_id IS NOT NULL AND v_order.user_id IS DISTINCT FROM p_user_id THEN
    RETURN jsonb_build_object(
      'ok', false,
      'statusCode', 403,
      'code', 'ORDER_USER_MISMATCH',
      'error', 'Order owner mismatch detected.'
    );
  END IF;

  IF p_custom_data_user_uid IS NOT NULL
     AND btrim(p_custom_data_user_uid) <> ''
     AND btrim(p_custom_data_user_uid) <> v_order.user_id::text
  THEN
    RETURN jsonb_build_object(
      'ok', false,
      'statusCode', 403,
      'code', 'ORDER_USER_MISMATCH',
      'error', 'Webhook custom_data userUid does not match authoritative order owner.'
    );
  END IF;

  IF v_order.status <> 'pending' THEN
    RETURN jsonb_build_object(
      'ok', false,
      'statusCode', 409,
      'code', 'ORDER_INVALID_STATUS',
      'error', format('Order %L has non-associable status %L.', p_order_id, v_order.status)
    );
  END IF;

  -- 3. Vérifier l'unicité de provider_transaction_id sur les autres commandes
  SELECT order_id INTO v_conflict_order_id
  FROM public.payments
  WHERE provider = p_provider
    AND provider_transaction_id = p_provider_transaction_id
    AND order_id <> p_order_id
  LIMIT 1;

  IF v_conflict_order_id IS NOT NULL THEN
    RETURN jsonb_build_object(
      'ok', false,
      'statusCode', 409,
      'code', 'TRANSACTION_ALREADY_ASSOCIATED_TO_ANOTHER_ORDER',
      'error', format('Transaction %L is already associated with another order.', p_provider_transaction_id)
    );
  END IF;

  -- 4. Vérifier la cohérence si déjà associée
  IF v_order.provider_transaction_id IS NOT NULL
     AND v_order.provider_transaction_id <> p_provider_transaction_id
  THEN
    RETURN jsonb_build_object(
      'ok', false,
      'statusCode', 409,
      'code', 'PROVIDER_TRANSACTION_ID_MISMATCH',
      'error', 'Order is already linked to a different providerTransactionId.'
    );
  END IF;

  IF v_order.association_status = 'associated'
     AND v_order.provider_transaction_id = p_provider_transaction_id
     AND v_order.last_event_id = p_event_id
  THEN
    RETURN jsonb_build_object(
      'ok', true,
      'statusCode', 200,
      'alreadyAssociatedForSameEvent', true,
      'order', to_jsonb(v_order)
    );
  END IF;

  UPDATE public.payments
  SET
    association_status = 'associated',
    provider_transaction_id = p_provider_transaction_id,
    last_event_id = p_event_id,
    last_event_type = p_event_type,
    associated_at = COALESCE(v_order.associated_at, v_now),
    provider_metadata = COALESCE(v_order.provider_metadata, '{}'::jsonb) || COALESCE(p_metadata, '{}'::jsonb),
    updated_at = v_now
  WHERE order_id = p_order_id
  RETURNING * INTO v_order;

  RETURN jsonb_build_object(
    'ok', true,
    'statusCode', 200,
    'alreadyAssociatedForSameEvent', false,
    'order', to_jsonb(v_order)
  );
END;
$$;

-- 8.3 Finalisation atomique d'un bail webhook (`processing -> completed`)
CREATE OR REPLACE FUNCTION public.complete_webhook_event_lease(
  p_document_id text,
  p_lease_token text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $$
DECLARE
  v_now timestamptz := now();
  v_row public.payment_webhook_events%ROWTYPE;
BEGIN
  IF NOT public.is_service_role() THEN
    RAISE EXCEPTION 'Forbidden: complete_webhook_event_lease is strictly restricted to service_role.'
      USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_row
  FROM public.payment_webhook_events
  WHERE document_id = p_document_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'code', 'EVENT_NOT_FOUND', 'error', 'Webhook event lease not found.');
  END IF;

  IF v_row.status <> 'processing' OR v_row.lease_token IS DISTINCT FROM p_lease_token THEN
    RETURN jsonb_build_object('ok', false, 'code', 'LEASE_CONFLICT', 'error', 'Webhook lease token mismatch or no longer processing.');
  END IF;

  UPDATE public.payment_webhook_events
  SET
    status = 'completed',
    completed_at = v_now,
    lease_expires_at = NULL,
    last_error_code = NULL,
    updated_at = v_now
  WHERE document_id = p_document_id
  RETURNING * INTO v_row;

  RETURN jsonb_build_object('ok', true, 'documentId', v_row.document_id, 'record', to_jsonb(v_row));
END;
$$;

-- 8.4 Échec contrôlé atomique d'un bail webhook (`processing -> failed`)
CREATE OR REPLACE FUNCTION public.fail_webhook_event_lease(
  p_document_id text,
  p_lease_token text,
  p_error_code text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $$
DECLARE
  v_now timestamptz := now();
  v_row public.payment_webhook_events%ROWTYPE;
BEGIN
  IF NOT public.is_service_role() THEN
    RAISE EXCEPTION 'Forbidden: fail_webhook_event_lease is strictly restricted to service_role.'
      USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_row
  FROM public.payment_webhook_events
  WHERE document_id = p_document_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'code', 'EVENT_NOT_FOUND', 'error', 'Webhook event lease not found.');
  END IF;

  IF v_row.status <> 'processing' OR v_row.lease_token IS DISTINCT FROM p_lease_token THEN
    RETURN jsonb_build_object('ok', false, 'code', 'LEASE_CONFLICT', 'error', 'Webhook lease token mismatch or no longer processing.');
  END IF;

  UPDATE public.payment_webhook_events
  SET
    status = 'failed',
    lease_expires_at = NULL,
    last_error_code = left(regexp_replace(COALESCE(p_error_code, 'UNKNOWN_ERROR'), '[^A-Za-z0-9_:-]', '_', 'g'), 96),
    updated_at = v_now
  WHERE document_id = p_document_id
  RETURNING * INTO v_row;

  RETURN jsonb_build_object('ok', true, 'documentId', v_row.document_id, 'record', to_jsonb(v_row));
END;
$$;

-- 8.5 Activation atomique de clé de licence (remplace Firestore `activateAccountWithLicenseKey`)
CREATE OR REPLACE FUNCTION public.activate_license_key_atomic(
  p_user_id uuid,
  p_user_email text,
  p_license_code text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $$
DECLARE
  v_now timestamptz := now();
  v_code text := upper(btrim(COALESCE(p_license_code, '')));
  v_email text := lower(btrim(COALESCE(p_user_email, '')));
  v_auth_email text;
  v_email_confirmed_at timestamptz;
  v_key public.license_keys%ROWTYPE;
  v_profile public.profiles%ROWTYPE;
BEGIN
  IF NOT public.is_service_role() THEN
    RAISE EXCEPTION 'Forbidden: activate_license_key_atomic is strictly restricted to service_role.'
      USING ERRCODE = '42501';
  END IF;

  -- Défense en profondeur au niveau SQL :
  -- 1. Aucune clé de licence ne peut être consommée tant que auth.users.email_confirmed_at est NULL.
  -- 2. L'email utilisé pour vérifier assigned_to_email provient exclusivement de auth.users.email
  --    et doit correspondre à public.profiles.email ainsi qu'à p_user_email.
  SELECT lower(btrim(COALESCE(u.email, ''))), u.email_confirmed_at
    INTO v_auth_email, v_email_confirmed_at
  FROM auth.users u
  WHERE u.id = p_user_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'statusCode', 404, 'code', 'AUTH_USER_NOT_FOUND', 'error', 'Utilisateur Auth introuvable.');
  END IF;

  IF v_email_confirmed_at IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'statusCode', 403, 'code', 'auth/unverified-email', 'error', 'Confirmation de l''adresse email requise avant toute activation de licence.');
  END IF;

  SELECT * INTO v_profile
  FROM public.profiles
  WHERE id = p_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'statusCode', 404, 'code', 'PROFILE_NOT_FOUND', 'error', 'Profil utilisateur introuvable.');
  END IF;

  IF v_auth_email = ''
     OR lower(btrim(COALESCE(v_profile.email, ''))) <> v_auth_email
     OR (v_email <> '' AND v_email <> v_auth_email)
  THEN
    RETURN jsonb_build_object('ok', false, 'statusCode', 403, 'code', 'auth/email-identity-mismatch', 'error', 'Incohérence d''identité email entre Supabase Auth, le profil et la requête.');
  END IF;

  IF v_profile.status IN ('suspended', 'revoked', 'disabled') THEN
    RETURN jsonb_build_object('ok', false, 'statusCode', 403, 'code', 'ACCOUNT_BLOCKED', 'error', 'Compte suspendu ou révoqué.');
  END IF;

  SELECT * INTO v_key
  FROM public.license_keys
  WHERE upper(code) = v_code
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'statusCode', 404, 'code', 'LICENSE_NOT_FOUND', 'error', 'Clé de licence introuvable ou invalide.');
  END IF;

  IF v_key.status <> 'generated' THEN
    RETURN jsonb_build_object('ok', false, 'statusCode', 409, 'code', 'LICENSE_ALREADY_USED_OR_REVOKED', 'error', format('Cette clé de licence n''est plus activable (statut: %s).', v_key.status));
  END IF;

  IF v_key.expires_at <= v_now THEN
    UPDATE public.license_keys SET status = 'expired', updated_at = v_now WHERE id = v_key.id;
    RETURN jsonb_build_object('ok', false, 'statusCode', 410, 'code', 'LICENSE_EXPIRED', 'error', 'Cette clé de licence a expiré.');
  END IF;

  IF v_key.assigned_to_email IS NOT NULL AND lower(btrim(v_key.assigned_to_email)) <> v_auth_email THEN
    RETURN jsonb_build_object('ok', false, 'statusCode', 403, 'code', 'LICENSE_EMAIL_MISMATCH', 'error', 'Cette clé de licence est assignée à une autre adresse email.');
  END IF;

  UPDATE public.license_keys
  SET
    status = 'active',
    activated_by_email = v_auth_email,
    activated_by_user_id = p_user_id,
    activated_at = v_now,
    updated_at = v_now
  WHERE id = v_key.id
  RETURNING * INTO v_key;

  UPDATE public.profiles
  SET
    account_type = v_key.plan,
    status = 'active',
    updated_at = v_now
  WHERE id = p_user_id
  RETURNING * INTO v_profile;

  INSERT INTO public.subscriptions (
    user_id,
    plan,
    billing_cycle,
    status,
    provider,
    license_key_id,
    current_period_start,
    current_period_end
  ) VALUES (
    p_user_id,
    v_key.plan,
    CASE WHEN v_profile.subscription_plan IN ('monthly','yearly','trial','lifetime') THEN v_profile.subscription_plan ELSE 'yearly' END,
    'active',
    'license_key',
    v_key.id,
    v_now,
    v_key.expires_at
  );

  INSERT INTO public.audit_logs (
    actor_user_id,
    target_user_id,
    event_type,
    resource_type,
    resource_id,
    severity,
    metadata
  ) VALUES (
    p_user_id,
    p_user_id,
    'license_key_activated',
    'license_keys',
    v_key.id::text,
    'info',
    jsonb_build_object('plan', v_key.plan, 'licenseType', v_key.type)
  );

  RETURN jsonb_build_object(
    'ok', true,
    'statusCode', 200,
    'profile', to_jsonb(v_profile),
    'licenseKey', to_jsonb(v_key)
  );
END;
$$;

-- Révocation stricte des RPC financières / webhooks vis-à-vis de PUBLIC, anon et authenticated
REVOKE ALL ON FUNCTION public.acquire_webhook_event_lease(text, text, text, text, text, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.associate_paddle_order_atomic(text, text, text, text, text, uuid, text, text, text, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.complete_webhook_event_lease(text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fail_webhook_event_lease(text, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.activate_license_key_atomic(uuid, text, text) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.acquire_webhook_event_lease(text, text, text, text, text, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.associate_paddle_order_atomic(text, text, text, text, text, uuid, text, text, text, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.complete_webhook_event_lease(text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.fail_webhook_event_lease(text, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.activate_license_key_atomic(uuid, text, text) TO service_role;

COMMIT;
