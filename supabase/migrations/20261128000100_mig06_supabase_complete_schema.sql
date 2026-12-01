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
--    (Précontrôle strict des 23 colonnes MIG-02, ajout des 3 colonnes Storage
--     `storage_bucket`, `storage_path`, `checksum_sha256`, contrôle complet des
--     26 colonnes Phase 1, et validation par égalité complète de l'expression
--     `project_files_file_kind_check` avec `convalidated = true`)
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  v_att_type text;
  v_att_notnull boolean;
  v_check_def text;
  v_check_valid boolean;
  v_col_mismatch text;
BEGIN
  -- 1.0 PRÉCONTRÔLE COMPLET DES 23 COLONNES MIG-02 AVANT TOUTE MODIFICATION DE `public.project_files`
  --     Vérifie la présence exacte des 23 colonnes MIG-02, leur type SQL exact, leur nullabilité exacte,
  --     rejette toute colonne MIG-02 manquante, toute divergence de type/nullabilité et toute colonne
  --     supplémentaire (seules les 3 colonnes Storage Phase 1 peuvent déjà exister en cas de réexécution).
  WITH expected_mig02_cols(colname, expected_type, expected_notnull, is_storage_phase1) AS (
    VALUES
      ('id', 'uuid', true, false),
      ('project_id', 'uuid', true, false),
      ('owner_id', 'uuid', true, false),
      ('legacy_drive_record_id', 'integer', false, false),
      ('legacy_isometric_id', 'text', false, false),
      ('file_kind', 'text', true, false),
      ('name', 'text', true, false),
      ('mime_type', 'text', true, false),
      ('size_bytes', 'bigint', false, false),
      ('size_label', 'text', false, false),
      ('drive_file_id', 'text', false, false),
      ('web_view_link', 'text', false, false),
      ('icon_link', 'text', false, false),
      ('thumbnail_link', 'text', false, false),
      ('is_pdi_project', 'boolean', true, false),
      ('drawing_number', 'text', false, false),
      ('line_pid', 'text', false, false),
      ('fluid_code', 'text', false, false),
      ('status', 'text', true, false),
      ('data_json', 'jsonb', false, false),
      ('last_synced_at', 'timestamp with time zone', false, false),
      ('created_at', 'timestamp with time zone', true, false),
      ('updated_at', 'timestamp with time zone', true, false),
      ('storage_bucket', 'text', false, true),
      ('storage_path', 'text', false, true),
      ('checksum_sha256', 'text', false, true)
  ),
  actual_pf_cols AS (
    SELECT
      a.attname AS colname,
      pg_catalog.format_type(a.atttypid, a.atttypmod) AS actual_type,
      a.attnotnull AS actual_notnull
    FROM pg_catalog.pg_attribute a
    WHERE a.attrelid = 'public.project_files'::regclass
      AND a.attnum > 0
      AND NOT a.attisdropped
  ),
  precheck_diffs AS (
    SELECT
      format(
        'col=%s expected=(type=%s, notnull=%s) actual=(type=%s, notnull=%s)',
        COALESCE(e.colname, a.colname),
        COALESCE(e.expected_type, 'ABSENT'),
        COALESCE(e.expected_notnull::text, 'ABSENT'),
        COALESCE(a.actual_type, 'MISSING'),
        COALESCE(a.actual_notnull::text, 'MISSING')
      ) AS diff_desc
    FROM expected_mig02_cols e
    FULL OUTER JOIN actual_pf_cols a ON a.colname = e.colname
    WHERE
      -- Colonne inconnue / supplémentaire non prévue dans MIG-02 + Phase 1
      e.colname IS NULL
      -- Colonne MIG-02 obligatoire manquante avant modification
      OR (e.is_storage_phase1 = false AND a.colname IS NULL)
      -- Colonne présente (MIG-02 ou Storage Phase 1 déjà créée) mais de type ou nullabilité incorrects
      OR (
        a.colname IS NOT NULL
        AND (a.actual_type <> e.expected_type OR a.actual_notnull <> e.expected_notnull)
      )
  )
  SELECT string_agg(diff_desc, '; ' ORDER BY diff_desc)
  INTO v_col_mismatch
  FROM precheck_diffs;

  IF v_col_mismatch IS NOT NULL THEN
    RAISE EXCEPTION 'MIG-06 Phase 1 pre-check failure on public.project_files before modification: %', v_col_mismatch
      USING ERRCODE = '55000';
  END IF;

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

  SELECT pg_catalog.pg_get_constraintdef(con.oid), con.convalidated
  INTO v_check_def, v_check_valid
  FROM pg_catalog.pg_constraint con
  WHERE con.conrelid = 'public.project_files'::regclass
    AND con.conname = 'project_files_storage_bucket_check'
    AND con.contype = 'c';

  IF NOT FOUND THEN
    ALTER TABLE public.project_files
      ADD CONSTRAINT project_files_storage_bucket_check
      CHECK (storage_bucket IS NULL OR char_length(btrim(storage_bucket)) BETWEEN 1 AND 128);
  ELSIF v_check_valid IS NOT TRUE
     OR regexp_replace(lower(v_check_def), '[\s()]+|::text|::integer|pg_catalog\.', '', 'g')
     <> regexp_replace(lower('CHECK (storage_bucket IS NULL OR char_length(btrim(storage_bucket)) >= 1 AND char_length(btrim(storage_bucket)) <= 128)'), '[\s()]+|::text|::integer|pg_catalog\.', '', 'g')
  THEN
    RAISE EXCEPTION 'MIG-06 Phase 1 structural incompatibility on project_files_storage_bucket_check: unexpected or unvalidated definition % (convalidated=%)', v_check_def, v_check_valid
      USING ERRCODE = '55000';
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

  SELECT pg_catalog.pg_get_constraintdef(con.oid), con.convalidated
  INTO v_check_def, v_check_valid
  FROM pg_catalog.pg_constraint con
  WHERE con.conrelid = 'public.project_files'::regclass
    AND con.conname = 'project_files_storage_path_check'
    AND con.contype = 'c';

  IF NOT FOUND THEN
    ALTER TABLE public.project_files
      ADD CONSTRAINT project_files_storage_path_check
      CHECK (storage_path IS NULL OR char_length(btrim(storage_path)) BETWEEN 1 AND 512);
  ELSIF v_check_valid IS NOT TRUE
     OR regexp_replace(lower(v_check_def), '[\s()]+|::text|::integer|pg_catalog\.', '', 'g')
     <> regexp_replace(lower('CHECK (storage_path IS NULL OR char_length(btrim(storage_path)) >= 1 AND char_length(btrim(storage_path)) <= 512)'), '[\s()]+|::text|::integer|pg_catalog\.', '', 'g')
  THEN
    RAISE EXCEPTION 'MIG-06 Phase 1 structural incompatibility on project_files_storage_path_check: unexpected or unvalidated definition % (convalidated=%)', v_check_def, v_check_valid
      USING ERRCODE = '55000';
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

  SELECT pg_catalog.pg_get_constraintdef(con.oid), con.convalidated
  INTO v_check_def, v_check_valid
  FROM pg_catalog.pg_constraint con
  WHERE con.conrelid = 'public.project_files'::regclass
    AND con.conname = 'project_files_checksum_sha256_check'
    AND con.contype = 'c';

  IF NOT FOUND THEN
    ALTER TABLE public.project_files
      ADD CONSTRAINT project_files_checksum_sha256_check
      CHECK (checksum_sha256 IS NULL OR checksum_sha256 ~ '^[0-9a-fA-F]{64}$');
  ELSIF v_check_valid IS NOT TRUE
     OR regexp_replace(lower(v_check_def), '[\s()]+|::text|::integer|pg_catalog\.', '', 'g')
     <> regexp_replace(lower('CHECK (checksum_sha256 IS NULL OR checksum_sha256 ~ ''^[0-9a-fA-F]{64}$'')'), '[\s()]+|::text|::integer|pg_catalog\.', '', 'g')
  THEN
    RAISE EXCEPTION 'MIG-06 Phase 1 structural incompatibility on project_files_checksum_sha256_check: unexpected or unvalidated definition % (convalidated=%)', v_check_def, v_check_valid
      USING ERRCODE = '55000';
  END IF;

  -- 1.4 CONTRÔLE COMPLET POST-EXTENSION DES 26 COLONNES DE `public.project_files`
  --     Vérifie dans `pg_attribute` que `public.project_files` possède exactement les 26 colonnes
  --     attendues (23 MIG-02 + 3 Storage Phase 1), avec leur type SQL exact et leur nullabilité exacte.
  WITH expected_phase1_pf_cols(colname, expected_type, expected_notnull) AS (
    VALUES
      ('id', 'uuid', true),
      ('project_id', 'uuid', true),
      ('owner_id', 'uuid', true),
      ('legacy_drive_record_id', 'integer', false),
      ('legacy_isometric_id', 'text', false),
      ('file_kind', 'text', true),
      ('name', 'text', true),
      ('mime_type', 'text', true),
      ('size_bytes', 'bigint', false),
      ('size_label', 'text', false),
      ('drive_file_id', 'text', false),
      ('web_view_link', 'text', false),
      ('icon_link', 'text', false),
      ('thumbnail_link', 'text', false),
      ('is_pdi_project', 'boolean', true),
      ('drawing_number', 'text', false),
      ('line_pid', 'text', false),
      ('fluid_code', 'text', false),
      ('status', 'text', true),
      ('data_json', 'jsonb', false),
      ('last_synced_at', 'timestamp with time zone', false),
      ('created_at', 'timestamp with time zone', true),
      ('updated_at', 'timestamp with time zone', true),
      ('storage_bucket', 'text', false),
      ('storage_path', 'text', false),
      ('checksum_sha256', 'text', false)
  ),
  actual_pf_cols_post AS (
    SELECT
      a.attname AS colname,
      pg_catalog.format_type(a.atttypid, a.atttypmod) AS actual_type,
      a.attnotnull AS actual_notnull
    FROM pg_catalog.pg_attribute a
    WHERE a.attrelid = 'public.project_files'::regclass
      AND a.attnum > 0
      AND NOT a.attisdropped
  ),
  postcheck_diffs AS (
    SELECT
      format(
        'col=%s expected=(type=%s, notnull=%s) actual=(type=%s, notnull=%s)',
        COALESCE(e.colname, a.colname),
        COALESCE(e.expected_type, 'ABSENT'),
        COALESCE(e.expected_notnull::text, 'ABSENT'),
        COALESCE(a.actual_type, 'MISSING'),
        COALESCE(a.actual_notnull::text, 'MISSING')
      ) AS diff_desc
    FROM expected_phase1_pf_cols e
    FULL OUTER JOIN actual_pf_cols_post a ON a.colname = e.colname
    WHERE e.colname IS NULL
       OR a.colname IS NULL
       OR a.actual_type <> e.expected_type
       OR a.actual_notnull <> e.expected_notnull
  )
  SELECT string_agg(diff_desc, '; ' ORDER BY diff_desc)
  INTO v_col_mismatch
  FROM postcheck_diffs;

  IF v_col_mismatch IS NOT NULL
     OR (
       SELECT count(*)
       FROM pg_catalog.pg_attribute a
       WHERE a.attrelid = 'public.project_files'::regclass
         AND a.attnum > 0
         AND NOT a.attisdropped
     ) <> 26
  THEN
    RAISE EXCEPTION 'MIG-06 Phase 1 post-extension verification failure on public.project_files (expected 26 exact columns): %', COALESCE(v_col_mismatch, 'column count mismatch')
      USING ERRCODE = '55000';
  END IF;
END
$$;

-- Mise à jour contrôlée, non destructive et par égalité d'expression complète de `project_files_file_kind_check` :
-- 1. Vérifie qu'aucune contrainte CHECK supplémentaire ou inconnue ne porte sur `file_kind`
--    (si une autre contrainte CHECK existe sur `file_kind`, interrompt la transaction avec ERRCODE = '55000' sans rien supprimer).
-- 2. Identifie explicitement `project_files_file_kind_check`, vérifie `convalidated = true` et son périmètre exact (`conkey` mono-colonne sur `file_kind`).
-- 3. Compare l'INTÉGRALITÉ de l'expression normalisée (aucun préfixe regex) avec les deux seules expressions canoniques autorisées :
--    - expression historique MIG-02 à 4 valeurs : `checkfile_kind=anyarray'drive_file','isometric','cad_export','attachment'`
--    - expression Phase 1 à 5 valeurs : `checkfile_kind=anyarray'drive_file','storage_file','isometric','cad_export','attachment'`
--    Rejette impérativement tout `OR true`, condition supplémentaire, logique inversée ou contrainte `NOT VALID`.
-- 4. Ne remplace que `project_files_file_kind_check` lorsqu'elle est encore à l'état historique MIG-02 (4 valeurs).
DO $$
DECLARE
  v_file_kind_attnum smallint;
  v_unknown_checks text;
  v_hist_oid oid;
  v_hist_conkey smallint[];
  v_hist_valid boolean;
  v_hist_def text;
  v_hist_norm text;
  v_canonical_mig02_4_norm constant text :=
    'checkfile_kind=anyarray''drive_file'',''isometric'',''cad_export'',''attachment''';
  v_canonical_phase1_5_norm constant text :=
    'checkfile_kind=anyarray''drive_file'',''storage_file'',''isometric'',''cad_export'',''attachment''';
BEGIN
  SELECT a.attnum
  INTO v_file_kind_attnum
  FROM pg_catalog.pg_attribute a
  WHERE a.attrelid = 'public.project_files'::regclass
    AND a.attname = 'file_kind'
    AND a.attnum > 0
    AND NOT a.attisdropped;

  IF v_file_kind_attnum IS NULL THEN
    RAISE EXCEPTION 'MIG-06 Phase 1 structural incompatibility: column public.project_files.file_kind is missing.'
      USING ERRCODE = '55000';
  END IF;

  -- Interdire et ne JAMAIS supprimer toute contrainte CHECK supplémentaire ou inconnue impliquant `file_kind`
  SELECT string_agg(format('%s (%s)', con.conname, pg_catalog.pg_get_constraintdef(con.oid)), '; ' ORDER BY con.conname)
  INTO v_unknown_checks
  FROM pg_catalog.pg_constraint con
  WHERE con.conrelid = 'public.project_files'::regclass
    AND con.contype = 'c'
    AND (
      v_file_kind_attnum = ANY(con.conkey)
      OR pg_catalog.pg_get_constraintdef(con.oid) ~* '\mfile_kind\M'
    )
    AND con.conname <> 'project_files_file_kind_check';

  IF v_unknown_checks IS NOT NULL THEN
    RAISE EXCEPTION 'MIG-06 Phase 1 structural incompatibility on public.project_files.file_kind: unknown or additional CHECK constraint(s) detected and preserved without deletion: %', v_unknown_checks
      USING ERRCODE = '55000';
  END IF;

  -- Identifier explicitement la contrainte historique `project_files_file_kind_check`
  SELECT con.oid, con.conkey, con.convalidated, pg_catalog.pg_get_constraintdef(con.oid)
  INTO v_hist_oid, v_hist_conkey, v_hist_valid, v_hist_def
  FROM pg_catalog.pg_constraint con
  WHERE con.conrelid = 'public.project_files'::regclass
    AND con.contype = 'c'
    AND con.conname = 'project_files_file_kind_check';

  IF v_hist_oid IS NULL THEN
    RAISE EXCEPTION 'MIG-06 Phase 1 structural incompatibility on public.project_files.file_kind: expected constraint project_files_file_kind_check is missing.'
      USING ERRCODE = '55000';
  END IF;

  IF v_hist_valid IS NOT TRUE THEN
    RAISE EXCEPTION 'MIG-06 Phase 1 structural incompatibility on project_files_file_kind_check: constraint is NOT VALID (convalidated=false) for definition %', v_hist_def
      USING ERRCODE = '55000';
  END IF;

  IF v_hist_conkey IS DISTINCT FROM ARRAY[v_file_kind_attnum]::smallint[] THEN
    RAISE EXCEPTION 'MIG-06 Phase 1 structural incompatibility on project_files_file_kind_check: unexpected column scope conkey=% (expected [%]) for definition %', v_hist_conkey, v_file_kind_attnum, v_hist_def
      USING ERRCODE = '55000';
  END IF;

  v_hist_norm := regexp_replace(lower(v_hist_def), '[\s()\[\]]+|::text|pg_catalog\.', '', 'g');

  -- Cas 1 : Égalité complète avec l'expression canonique Phase 1 à 5 valeurs -> idempotent, aucun DROP
  IF v_hist_norm = v_canonical_phase1_5_norm THEN
    NULL;
  -- Cas 2 : Égalité complète avec l'expression canonique historique MIG-02 à 4 valeurs -> remplacement ciblé uniquement de project_files_file_kind_check
  ELSIF v_hist_norm = v_canonical_mig02_4_norm THEN
    ALTER TABLE public.project_files
      DROP CONSTRAINT project_files_file_kind_check;

    ALTER TABLE public.project_files
      ADD CONSTRAINT project_files_file_kind_check
      CHECK (file_kind IN ('drive_file', 'storage_file', 'isometric', 'cad_export', 'attachment'));
  ELSE
    RAISE EXCEPTION 'MIG-06 Phase 1 structural incompatibility on project_files_file_kind_check: unexpected constraint definition % (normalized: %)', v_hist_def, v_hist_norm
      USING ERRCODE = '55000';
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

    CREATE INDEX idx_payment_webhook_events_status_expires
      ON public.payment_webhook_events (status, lease_expires_at);

    CREATE TRIGGER trg_payment_webhook_events_set_updated_at
      BEFORE UPDATE ON public.payment_webhook_events
      FOR EACH ROW
      EXECUTE FUNCTION public.set_current_timestamp_updated_at();
  END IF;
END
$$;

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

    CREATE TRIGGER trg_app_settings_set_updated_at
      BEFORE UPDATE ON public.app_settings
      FOR EACH ROW
      EXECUTE FUNCTION public.set_current_timestamp_updated_at();
  END IF;
END
$$;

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

    CREATE INDEX idx_commercial_visits_created
      ON public.commercial_visits (created_at DESC);
  END IF;
END
$$;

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

    CREATE INDEX idx_notifications_recipient_created
      ON public.notifications (recipient_user_id, created_at DESC);
  END IF;
END
$$;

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

    CREATE INDEX idx_interactive_diagrams_owner_updated
      ON public.interactive_diagrams (owner_id, updated_at DESC);

    CREATE TRIGGER trg_interactive_diagrams_set_updated_at
      BEFORE UPDATE ON public.interactive_diagrams
      FOR EACH ROW
      EXECUTE FUNCTION public.set_current_timestamp_updated_at();
  END IF;
END
$$;

-- -----------------------------------------------------------------------------
-- 6.5 VÉRIFICATION STRUCTURELLE COMPLÈTE ET NON DESTRUCTIVE (PHASE 1)
--     Vérifie réellement (et pas seulement par comptage) :
--       1. Les 47 colonnes des 5 nouvelles tables (nom, type SQL, NOT NULL, 0 extra)
--       2. Les valeurs DEFAULT attendues sur les 47 colonnes
--       3. Les 5 clés primaires et leurs colonnes exactes
--       4. La contrainte UNIQUE `uq_payment_webhook_events_provider_event`, ses colonnes exactes et son unicité
--       5. Les 7 clés étrangères, leurs colonnes locales, tables/colonnes référencées et règles `ON DELETE`
--       6. Les 22 contraintes CHECK attendues sur les 5 nouvelles tables (8 + 1 + 7 + 3 + 3) et leurs expressions exactes
--       7. Les 5 index explicitement créés (colonnes, ordre ASC/DESC, caractère unique, prédicat WHERE)
--       8. Les 3 triggers `updated_at` (table cible, événement BEFORE UPDATE FOR EACH ROW, fonction exécutée)
--     Toute divergence lève immédiatement `RAISE EXCEPTION ... USING ERRCODE = '55000'`
--     et annule intégralement la transaction.
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  v_mismatch text;
BEGIN
  -- 1 & 2. Vérification des 47 colonnes attendues (nom, type SQL exact, NOT NULL, et expression DEFAULT exacte)
  WITH expected_cols(tablename, colname, expected_type, expected_notnull, expected_default_norm) AS (
    VALUES
      -- payment_webhook_events (12 colonnes)
      ('payment_webhook_events', 'document_id', 'text', true, NULL),
      ('payment_webhook_events', 'provider', 'text', true, NULL),
      ('payment_webhook_events', 'event_id', 'text', true, NULL),
      ('payment_webhook_events', 'event_type', 'text', true, NULL),
      ('payment_webhook_events', 'status', 'text', true, '''processing'''),
      ('payment_webhook_events', 'attempt_count', 'integer', true, '1'),
      ('payment_webhook_events', 'lease_token', 'text', false, NULL),
      ('payment_webhook_events', 'lease_expires_at', 'timestamp with time zone', false, NULL),
      ('payment_webhook_events', 'completed_at', 'timestamp with time zone', false, NULL),
      ('payment_webhook_events', 'last_error_code', 'text', false, NULL),
      ('payment_webhook_events', 'created_at', 'timestamp with time zone', true, 'now'),
      ('payment_webhook_events', 'updated_at', 'timestamp with time zone', true, 'now'),
      -- app_settings (6 colonnes)
      ('app_settings', 'key', 'text', true, NULL),
      ('app_settings', 'value', 'jsonb', true, '''{}'''),
      ('app_settings', 'is_public', 'boolean', true, 'false'),
      ('app_settings', 'updated_by', 'uuid', false, NULL),
      ('app_settings', 'created_at', 'timestamp with time zone', true, 'now'),
      ('app_settings', 'updated_at', 'timestamp with time zone', true, 'now'),
      -- commercial_visits (10 colonnes)
      ('commercial_visits', 'id', 'uuid', true, 'gen_random_uuid'),
      ('commercial_visits', 'visitor_user_id', 'uuid', false, NULL),
      ('commercial_visits', 'visitor_email', 'text', false, NULL),
      ('commercial_visits', 'country', 'text', false, NULL),
      ('commercial_visits', 'country_code', 'character(2)', false, NULL),
      ('commercial_visits', 'city', 'text', false, NULL),
      ('commercial_visits', 'source', 'text', false, NULL),
      ('commercial_visits', 'page_path', 'text', false, NULL),
      ('commercial_visits', 'user_agent', 'text', false, NULL),
      ('commercial_visits', 'created_at', 'timestamp with time zone', true, 'now'),
      -- notifications (10 colonnes)
      ('notifications', 'id', 'uuid', true, 'gen_random_uuid'),
      ('notifications', 'recipient_user_id', 'uuid', false, NULL),
      ('notifications', 'actor_user_id', 'uuid', false, NULL),
      ('notifications', 'project_id', 'uuid', false, NULL),
      ('notifications', 'title', 'text', true, NULL),
      ('notifications', 'message', 'text', true, NULL),
      ('notifications', 'severity', 'text', true, '''info'''),
      ('notifications', 'read_at', 'timestamp with time zone', false, NULL),
      ('notifications', 'metadata', 'jsonb', true, '''{}'''),
      ('notifications', 'created_at', 'timestamp with time zone', true, 'now'),
      -- interactive_diagrams (9 colonnes)
      ('interactive_diagrams', 'id', 'text', true, NULL),
      ('interactive_diagrams', 'owner_id', 'uuid', true, NULL),
      ('interactive_diagrams', 'project_id', 'uuid', false, NULL),
      ('interactive_diagrams', 'title', 'text', true, NULL),
      ('interactive_diagrams', 'category', 'text', true, '''general'''),
      ('interactive_diagrams', 'is_shared', 'boolean', true, 'false'),
      ('interactive_diagrams', 'data', 'jsonb', true, '''{}'''),
      ('interactive_diagrams', 'created_at', 'timestamp with time zone', true, 'now'),
      ('interactive_diagrams', 'updated_at', 'timestamp with time zone', true, 'now')
  ),
  actual_cols AS (
    SELECT
      c.relname AS tablename,
      a.attname AS colname,
      pg_catalog.format_type(a.atttypid, a.atttypmod) AS actual_type,
      a.attnotnull AS actual_notnull,
      CASE
        WHEN ad.adbin IS NOT NULL THEN
          regexp_replace(
            lower(pg_catalog.pg_get_expr(ad.adbin, ad.adrelid)),
            '[\s()]+|::text|::jsonb|::boolean|::integer|::uuid|::timestampwithtimezone|::timestamptz|pg_catalog\.|public\.',
            '',
            'g'
          )
        ELSE NULL
      END AS actual_default_norm
    FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_catalog.pg_attribute a ON a.attrelid = c.oid
    LEFT JOIN pg_catalog.pg_attrdef ad ON ad.adrelid = c.oid AND ad.adnum = a.attnum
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
        'table=%s col=%s expected=(type=%s, notnull=%s, default=%s) actual=(type=%s, notnull=%s, default=%s)',
        COALESCE(e.tablename, a.tablename),
        COALESCE(e.colname, a.colname),
        COALESCE(e.expected_type, 'ABSENT'),
        COALESCE(e.expected_notnull::text, 'ABSENT'),
        COALESCE(e.expected_default_norm, 'NULL'),
        COALESCE(a.actual_type, 'MISSING'),
        COALESCE(a.actual_notnull::text, 'MISSING'),
        COALESCE(a.actual_default_norm, 'NULL')
      ) AS diff_desc
    FROM expected_cols e
    FULL OUTER JOIN actual_cols a
      ON a.tablename = e.tablename AND a.colname = e.colname
    WHERE e.colname IS NULL
       OR a.colname IS NULL
       OR a.actual_type <> e.expected_type
       OR a.actual_notnull <> e.expected_notnull
       OR a.actual_default_norm IS DISTINCT FROM e.expected_default_norm
  )
  SELECT string_agg(diff_desc, '; ') INTO v_mismatch FROM diffs;

  IF v_mismatch IS NOT NULL THEN
    RAISE EXCEPTION 'MIG-06 Phase 1 structural incompatibility detected on Phase 1 columns/defaults: %', v_mismatch
      USING ERRCODE = '55000';
  END IF;

  -- 3. Vérification exacte des 5 clés primaires et de leurs colonnes exactes
  WITH expected_pks(tablename, expected_pk_cols) AS (
    VALUES
      ('payment_webhook_events', ARRAY['document_id']::text[]),
      ('app_settings', ARRAY['key']::text[]),
      ('commercial_visits', ARRAY['id']::text[]),
      ('notifications', ARRAY['id']::text[]),
      ('interactive_diagrams', ARRAY['id']::text[])
  ),
  actual_pks AS (
    SELECT
      rel.relname AS tablename,
      con.conname,
      ARRAY(
        SELECT att.attname::text
        FROM unnest(con.conkey) WITH ORDINALITY AS k(attnum, ord)
        JOIN pg_catalog.pg_attribute att ON att.attrelid = rel.oid AND att.attnum = k.attnum
        ORDER BY k.ord
      ) AS actual_pk_cols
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
  ),
  pk_diffs AS (
    SELECT
      format(
        'table=%s expected_pk=(%s) actual_pk=(%s)',
        COALESCE(e.tablename, a.tablename),
        COALESCE(array_to_string(e.expected_pk_cols, ','), 'NONE'),
        COALESCE(array_to_string(a.actual_pk_cols, ','), 'MISSING')
      ) AS diff_desc
    FROM expected_pks e
    FULL OUTER JOIN actual_pks a ON a.tablename = e.tablename
    WHERE e.tablename IS NULL
       OR a.tablename IS NULL
       OR a.actual_pk_cols IS DISTINCT FROM e.expected_pk_cols
  )
  SELECT string_agg(diff_desc, '; ') INTO v_mismatch FROM pk_diffs;

  IF v_mismatch IS NOT NULL THEN
    RAISE EXCEPTION 'MIG-06 Phase 1 structural incompatibility detected on Phase 1 PRIMARY KEY constraints: %', v_mismatch
      USING ERRCODE = '55000';
  END IF;

  -- 4. Vérification exacte de la contrainte UNIQUE `uq_payment_webhook_events_provider_event`
  --    (colonnes exactes `['provider', 'event_id']`, index unique sous-jacent, et absence d'autres contraintes UNIQUE sur les 5 tables)
  WITH actual_uniques AS (
    SELECT
      rel.relname AS tablename,
      con.conname,
      ix.indisunique,
      ARRAY(
        SELECT att.attname::text
        FROM unnest(con.conkey) WITH ORDINALITY AS k(attnum, ord)
        JOIN pg_catalog.pg_attribute att ON att.attrelid = rel.oid AND att.attnum = k.attnum
        ORDER BY k.ord
      ) AS actual_uq_cols
    FROM pg_catalog.pg_constraint con
    JOIN pg_catalog.pg_class rel ON rel.oid = con.conrelid
    JOIN pg_catalog.pg_namespace nsp ON nsp.oid = rel.relnamespace
    LEFT JOIN pg_catalog.pg_index ix ON ix.indexrelid = con.conindid
    WHERE nsp.nspname = 'public'
      AND rel.relname IN (
        'payment_webhook_events',
        'app_settings',
        'commercial_visits',
        'notifications',
        'interactive_diagrams'
      )
      AND con.contype = 'u'
  )
  SELECT
    CASE
      WHEN (SELECT count(*) FROM actual_uniques) <> 1 THEN
        format('expected exactly 1 UNIQUE constraint across Phase 1 tables, found %s', (SELECT count(*) FROM actual_uniques))
      WHEN NOT EXISTS (
        SELECT 1
        FROM actual_uniques u
        WHERE u.tablename = 'payment_webhook_events'
          AND u.conname = 'uq_payment_webhook_events_provider_event'
          AND u.indisunique IS TRUE
          AND u.actual_uq_cols = ARRAY['provider', 'event_id']::text[]
      ) THEN
        'uq_payment_webhook_events_provider_event is missing or does not strictly cover UNIQUE (provider, event_id)'
      ELSE NULL
    END
  INTO v_mismatch;

  IF v_mismatch IS NOT NULL THEN
    RAISE EXCEPTION 'MIG-06 Phase 1 structural incompatibility detected on Phase 1 UNIQUE constraints: %', v_mismatch
      USING ERRCODE = '55000';
  END IF;

  -- 5. Vérification exacte des 7 clés étrangères (table, colonne locale, table cible, colonne cible, règle ON DELETE, et absence de FK supplémentaires)
  WITH expected_fks(tablename, local_cols, ref_table, ref_cols, expected_deltype) AS (
    VALUES
      ('app_settings', ARRAY['updated_by']::text[], 'profiles', ARRAY['id']::text[], 'n'),
      ('commercial_visits', ARRAY['visitor_user_id']::text[], 'profiles', ARRAY['id']::text[], 'n'),
      ('notifications', ARRAY['recipient_user_id']::text[], 'profiles', ARRAY['id']::text[], 'c'),
      ('notifications', ARRAY['actor_user_id']::text[], 'profiles', ARRAY['id']::text[], 'n'),
      ('notifications', ARRAY['project_id']::text[], 'projects', ARRAY['id']::text[], 'c'),
      ('interactive_diagrams', ARRAY['owner_id']::text[], 'profiles', ARRAY['id']::text[], 'c'),
      ('interactive_diagrams', ARRAY['project_id']::text[], 'projects', ARRAY['id']::text[], 'n')
  ),
  actual_fks AS (
    SELECT
      rel.relname AS tablename,
      con.conname,
      ARRAY(
        SELECT att.attname::text
        FROM unnest(con.conkey) WITH ORDINALITY AS k(attnum, ord)
        JOIN pg_catalog.pg_attribute att ON att.attrelid = rel.oid AND att.attnum = k.attnum
        ORDER BY k.ord
      ) AS local_cols,
      ref_rel.relname AS ref_table,
      ARRAY(
        SELECT ratt.attname::text
        FROM unnest(con.confkey) WITH ORDINALITY AS rk(attnum, ord)
        JOIN pg_catalog.pg_attribute ratt ON ratt.attrelid = ref_rel.oid AND ratt.attnum = rk.attnum
        ORDER BY rk.ord
      ) AS ref_cols,
      con.confdeltype::text AS actual_deltype,
      con.convalidated AS actual_validated
    FROM pg_catalog.pg_constraint con
    JOIN pg_catalog.pg_class rel ON rel.oid = con.conrelid
    JOIN pg_catalog.pg_namespace nsp ON nsp.oid = rel.relnamespace
    JOIN pg_catalog.pg_class ref_rel ON ref_rel.oid = con.confrelid
    JOIN pg_catalog.pg_namespace ref_nsp ON ref_nsp.oid = ref_rel.relnamespace
    WHERE nsp.nspname = 'public'
      AND ref_nsp.nspname = 'public'
      AND rel.relname IN (
        'payment_webhook_events',
        'app_settings',
        'commercial_visits',
        'notifications',
        'interactive_diagrams'
      )
      AND con.contype = 'f'
  ),
  fk_diffs AS (
    SELECT
      format(
        'table=%s cols=(%s) expected_ref=%s(%s)[del=%s,valid=true] actual_ref=%s(%s)[del=%s,valid=%s]',
        COALESCE(e.tablename, a.tablename),
        COALESCE(array_to_string(e.local_cols, ','), array_to_string(a.local_cols, ',')),
        COALESCE(e.ref_table, 'NONE'),
        COALESCE(array_to_string(e.ref_cols, ','), 'NONE'),
        COALESCE(e.expected_deltype, 'NONE'),
        COALESCE(a.ref_table, 'MISSING'),
        COALESCE(array_to_string(a.ref_cols, ','), 'MISSING'),
        COALESCE(a.actual_deltype, 'MISSING'),
        COALESCE(a.actual_validated::text, 'MISSING')
      ) AS diff_desc
    FROM expected_fks e
    FULL OUTER JOIN actual_fks a
      ON a.tablename = e.tablename AND a.local_cols = e.local_cols
    WHERE e.tablename IS NULL
       OR a.tablename IS NULL
       OR a.ref_table IS DISTINCT FROM e.ref_table
       OR a.ref_cols IS DISTINCT FROM e.ref_cols
       OR a.actual_deltype IS DISTINCT FROM e.expected_deltype
       OR a.actual_validated IS NOT TRUE
  )
  SELECT string_agg(diff_desc, '; ') INTO v_mismatch FROM fk_diffs;

  IF v_mismatch IS NOT NULL THEN
    RAISE EXCEPTION 'MIG-06 Phase 1 structural incompatibility detected on Phase 1 FOREIGN KEY constraints: %', v_mismatch
      USING ERRCODE = '55000';
  END IF;

  -- 6. Vérification exacte des 22 contraintes CHECK attendues sur les 5 nouvelles tables, de leurs expressions et de convalidated = true
  WITH expected_checks(tablename, colname, expected_expr_raw) AS (
    VALUES
      -- payment_webhook_events (8 contraintes CHECK)
      ('payment_webhook_events', 'document_id', 'CHECK (char_length(btrim(document_id)) >= 8 AND char_length(btrim(document_id)) <= 160)'),
      ('payment_webhook_events', 'provider', 'CHECK (provider = ANY (ARRAY[''paddle''::text, ''slickpay_baridimob''::text]))'),
      ('payment_webhook_events', 'event_id', 'CHECK (char_length(btrim(event_id)) >= 1 AND char_length(btrim(event_id)) <= 160)'),
      ('payment_webhook_events', 'event_type', 'CHECK (char_length(btrim(event_type)) >= 1 AND char_length(btrim(event_type)) <= 128)'),
      ('payment_webhook_events', 'status', 'CHECK (status = ANY (ARRAY[''processing''::text, ''completed''::text, ''failed''::text]))'),
      ('payment_webhook_events', 'attempt_count', 'CHECK (attempt_count >= 1)'),
      ('payment_webhook_events', 'lease_token', 'CHECK (lease_token IS NULL OR char_length(btrim(lease_token)) >= 8 AND char_length(btrim(lease_token)) <= 128)'),
      ('payment_webhook_events', 'last_error_code', 'CHECK (last_error_code IS NULL OR char_length(btrim(last_error_code)) >= 1 AND char_length(btrim(last_error_code)) <= 96)'),
      -- app_settings (1 contrainte CHECK)
      ('app_settings', 'key', 'CHECK (key ~ ''^[a-z0-9_.-]{2,96}$'')'),
      -- commercial_visits (7 contraintes CHECK)
      ('commercial_visits', 'visitor_email', 'CHECK (visitor_email IS NULL OR char_length(btrim(visitor_email)) >= 3 AND char_length(btrim(visitor_email)) <= 320)'),
      ('commercial_visits', 'country', 'CHECK (country IS NULL OR char_length(country) <= 100)'),
      ('commercial_visits', 'country_code', 'CHECK (country_code IS NULL OR country_code ~ ''^[A-Z]{2}$'')'),
      ('commercial_visits', 'city', 'CHECK (city IS NULL OR char_length(city) <= 100)'),
      ('commercial_visits', 'source', 'CHECK (source IS NULL OR char_length(source) <= 120)'),
      ('commercial_visits', 'page_path', 'CHECK (page_path IS NULL OR char_length(page_path) <= 255)'),
      ('commercial_visits', 'user_agent', 'CHECK (user_agent IS NULL OR char_length(user_agent) <= 500)'),
      -- notifications (3 contraintes CHECK)
      ('notifications', 'title', 'CHECK (char_length(btrim(title)) >= 1 AND char_length(btrim(title)) <= 200)'),
      ('notifications', 'message', 'CHECK (char_length(btrim(message)) >= 1 AND char_length(btrim(message)) <= 2000)'),
      ('notifications', 'severity', 'CHECK (severity = ANY (ARRAY[''info''::text, ''warning''::text, ''success''::text, ''critical''::text]))'),
      -- interactive_diagrams (3 contraintes CHECK)
      ('interactive_diagrams', 'id', 'CHECK (char_length(btrim(id)) >= 1 AND char_length(btrim(id)) <= 128)'),
      ('interactive_diagrams', 'title', 'CHECK (char_length(btrim(title)) >= 1 AND char_length(btrim(title)) <= 200)'),
      ('interactive_diagrams', 'category', 'CHECK (char_length(btrim(category)) >= 1 AND char_length(btrim(category)) <= 80)')
  ),
  expected_checks_norm AS (
    SELECT
      tablename,
      colname,
      expected_expr_raw,
      regexp_replace(lower(expected_expr_raw), '[\s()\[\]]+|::text|::integer|::bpchar|::character|pg_catalog\.', '', 'g') AS expected_norm
    FROM expected_checks
  ),
  actual_checks_norm AS (
    SELECT
      rel.relname AS tablename,
      CASE
        WHEN cardinality(con.conkey) = 1 THEN att.attname::text
        ELSE '<multi_or_table_level>'
      END AS colname,
      con.conname,
      con.convalidated,
      pg_catalog.pg_get_constraintdef(con.oid) AS actual_expr_raw,
      regexp_replace(lower(pg_catalog.pg_get_constraintdef(con.oid)), '[\s()\[\]]+|::text|::integer|::bpchar|::character|pg_catalog\.', '', 'g') AS actual_norm
    FROM pg_catalog.pg_constraint con
    JOIN pg_catalog.pg_class rel ON rel.oid = con.conrelid
    JOIN pg_catalog.pg_namespace nsp ON nsp.oid = rel.relnamespace
    LEFT JOIN pg_catalog.pg_attribute att
      ON att.attrelid = rel.oid AND cardinality(con.conkey) = 1 AND att.attnum = con.conkey[1]
    WHERE nsp.nspname = 'public'
      AND rel.relname IN (
        'payment_webhook_events',
        'app_settings',
        'commercial_visits',
        'notifications',
        'interactive_diagrams'
      )
      AND con.contype = 'c'
  ),
  check_diffs AS (
    SELECT
      format(
        'table=%s col=%s expected_check=(%s,valid=true) actual_check=(%s,valid=%s)',
        COALESCE(e.tablename, a.tablename),
        COALESCE(e.colname, a.colname),
        COALESCE(e.expected_expr_raw, 'ABSENT'),
        COALESCE(a.actual_expr_raw, 'MISSING'),
        COALESCE(a.convalidated::text, 'MISSING')
      ) AS diff_desc
    FROM expected_checks_norm e
    FULL OUTER JOIN actual_checks_norm a
      ON a.tablename = e.tablename AND a.colname = e.colname AND a.actual_norm = e.expected_norm AND a.convalidated IS TRUE
    WHERE e.expected_norm IS NULL OR a.actual_norm IS NULL
  )
  SELECT string_agg(diff_desc, '; ') INTO v_mismatch FROM check_diffs;

  IF v_mismatch IS NOT NULL THEN
    RAISE EXCEPTION 'MIG-06 Phase 1 structural incompatibility detected on Phase 1 CHECK constraints: %', v_mismatch
      USING ERRCODE = '55000';
  END IF;

  -- 7. Vérification exacte des 5 index explicitement créés en Phase 1
  --    (table, caractère unique, colonnes dans l'ordre exact, options d'ordre ASC/DESC, prédicat WHERE)
  WITH expected_indexes(indexname, tablename, expected_unique, expected_cols, expected_desc_flags, expected_pred_norm) AS (
    VALUES
      (
        'idx_project_files_storage_bucket_path_unique',
        'project_files',
        true,
        ARRAY['storage_bucket', 'storage_path']::text[],
        ARRAY[false, false]::boolean[],
        'storage_bucketisnotnullandstorage_pathisnotnull'
      ),
      (
        'idx_payment_webhook_events_status_expires',
        'payment_webhook_events',
        false,
        ARRAY['status', 'lease_expires_at']::text[],
        ARRAY[false, false]::boolean[],
        NULL
      ),
      (
        'idx_commercial_visits_created',
        'commercial_visits',
        false,
        ARRAY['created_at']::text[],
        ARRAY[true]::boolean[],
        NULL
      ),
      (
        'idx_notifications_recipient_created',
        'notifications',
        false,
        ARRAY['recipient_user_id', 'created_at']::text[],
        ARRAY[false, true]::boolean[],
        NULL
      ),
      (
        'idx_interactive_diagrams_owner_updated',
        'interactive_diagrams',
        false,
        ARRAY['owner_id', 'updated_at']::text[],
        ARRAY[false, true]::boolean[],
        NULL
      )
  ),
  actual_indexes AS (
    SELECT
      idx_cls.relname AS indexname,
      tbl_cls.relname AS tablename,
      ix.indisunique AS actual_unique,
      ARRAY(
        SELECT att.attname::text
        FROM unnest(ix.indkey::smallint[]) WITH ORDINALITY AS k(attnum, ord)
        JOIN pg_catalog.pg_attribute att ON att.attrelid = tbl_cls.oid AND att.attnum = k.attnum
        WHERE k.ord <= ix.indnkeyatts
        ORDER BY k.ord
      ) AS actual_cols,
      ARRAY(
        SELECT ((ix.indoption::smallint[])[k.ord - 1] & 1) = 1
        FROM generate_series(1, ix.indnkeyatts) AS k(ord)
        ORDER BY k.ord
      ) AS actual_desc_flags,
      CASE
        WHEN ix.indpred IS NOT NULL THEN
          regexp_replace(lower(pg_catalog.pg_get_expr(ix.indpred, ix.indrelid)), '[\s()]+|::text', '', 'g')
        ELSE NULL
      END AS actual_pred_norm
    FROM pg_catalog.pg_index ix
    JOIN pg_catalog.pg_class idx_cls ON idx_cls.oid = ix.indexrelid
    JOIN pg_catalog.pg_class tbl_cls ON tbl_cls.oid = ix.indrelid
    JOIN pg_catalog.pg_namespace nsp ON nsp.oid = idx_cls.relnamespace
    WHERE nsp.nspname = 'public'
      AND idx_cls.relname IN (
        'idx_project_files_storage_bucket_path_unique',
        'idx_payment_webhook_events_status_expires',
        'idx_commercial_visits_created',
        'idx_notifications_recipient_created',
        'idx_interactive_diagrams_owner_updated'
      )
  ),
  idx_diffs AS (
    SELECT
      format(
        'index=%s table=%s expected=(unique=%s, cols=%s, desc=%s, pred=%s) actual=(unique=%s, cols=%s, desc=%s, pred=%s)',
        e.indexname,
        e.tablename,
        e.expected_unique,
        array_to_string(e.expected_cols, ','),
        array_to_string(e.expected_desc_flags, ','),
        COALESCE(e.expected_pred_norm, 'NULL'),
        COALESCE(a.actual_unique::text, 'MISSING'),
        COALESCE(array_to_string(a.actual_cols, ','), 'MISSING'),
        COALESCE(array_to_string(a.actual_desc_flags, ','), 'MISSING'),
        COALESCE(a.actual_pred_norm, 'NULL')
      ) AS diff_desc
    FROM expected_indexes e
    LEFT JOIN actual_indexes a ON a.indexname = e.indexname AND a.tablename = e.tablename
    WHERE a.indexname IS NULL
       OR a.actual_unique IS DISTINCT FROM e.expected_unique
       OR a.actual_cols IS DISTINCT FROM e.expected_cols
       OR a.actual_desc_flags IS DISTINCT FROM e.expected_desc_flags
       OR a.actual_pred_norm IS DISTINCT FROM e.expected_pred_norm
  )
  SELECT string_agg(diff_desc, '; ') INTO v_mismatch FROM idx_diffs;

  IF v_mismatch IS NOT NULL THEN
    RAISE EXCEPTION 'MIG-06 Phase 1 structural incompatibility detected on Phase 1 INDEX definitions: %', v_mismatch
      USING ERRCODE = '55000';
  END IF;

  -- 8. Vérification exacte des 3 triggers `updated_at` sur les nouvelles tables
  --    (table cible, fonction `public.set_current_timestamp_updated_at()`, `tgenabled = 'O'`, et `BEFORE UPDATE FOR EACH ROW` soit `tgtype = 19`)
  WITH expected_triggers(tgname, tablename) AS (
    VALUES
      ('trg_payment_webhook_events_set_updated_at', 'payment_webhook_events'),
      ('trg_app_settings_set_updated_at', 'app_settings'),
      ('trg_interactive_diagrams_set_updated_at', 'interactive_diagrams')
  ),
  actual_triggers AS (
    SELECT
      tg.tgname,
      rel.relname AS tablename,
      tg.tgfoid,
      tg.tgtype,
      tg.tgenabled::text AS tgenabled
    FROM pg_catalog.pg_trigger tg
    JOIN pg_catalog.pg_class rel ON rel.oid = tg.tgrelid
    JOIN pg_catalog.pg_namespace nsp ON nsp.oid = rel.relnamespace
    WHERE nsp.nspname = 'public'
      AND NOT tg.tgisinternal
      AND rel.relname IN (
        'payment_webhook_events',
        'app_settings',
        'commercial_visits',
        'notifications',
        'interactive_diagrams'
      )
  ),
  tg_diffs AS (
    SELECT
      format(
        'trigger=%s table=%s actual_fn=%s actual_tgtype=%s actual_enabled=%s',
        COALESCE(e.tgname, a.tgname),
        COALESCE(e.tablename, a.tablename),
        COALESCE(a.tgfoid::regprocedure::text, 'MISSING'),
        COALESCE(a.tgtype::text, 'MISSING'),
        COALESCE(a.tgenabled, 'MISSING')
      ) AS diff_desc
    FROM expected_triggers e
    FULL OUTER JOIN actual_triggers a
      ON a.tgname = e.tgname AND a.tablename = e.tablename
    WHERE e.tgname IS NULL
       OR a.tgname IS NULL
       OR a.tgfoid IS DISTINCT FROM to_regprocedure('public.set_current_timestamp_updated_at()')
       OR a.tgtype <> 19
       OR a.tgenabled <> 'O'
  )
  SELECT string_agg(diff_desc, '; ') INTO v_mismatch FROM tg_diffs;

  IF v_mismatch IS NOT NULL THEN
    RAISE EXCEPTION 'MIG-06 Phase 1 structural incompatibility detected on Phase 1 TRIGGER definitions: %', v_mismatch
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
