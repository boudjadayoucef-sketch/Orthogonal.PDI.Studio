-- ============================================================================
-- ORTHOGONAL - ENG · PIPING DESIGN & ISOMETRICS (PD&I)
-- SA-04 LOT 05 FIX-04 R1 — COMPTABILISATION ATOMIQUE POSTGRESQL 17 DES QUOTAS STORAGE
-- ============================================================================
-- Migration additive, transactionnelle et strictement non destructive.
--
-- Objectif :
--   Garantir la synchronisation atomique et exacte entre `public.project_files`
--   et `public.profiles.storage_used_kb` directement dans PostgreSQL 17 :
--     - Convention officielle FIX-03 (`binary_kib_ceil`) :
--         storage_used_kb = 0 si total_bytes = 0, sinon CEIL(total_bytes / 1024)
--       calculé en arithmétique entière exacte `numeric` (zéro flottant,
--       zéro cast prématuré en `bigint`, garde explicite <= 2147483647 KB).
--     - Périmètre comptabilisable :
--         (file_kind = 'storage_file' OR NULLIF(btrim(storage_path), '') IS NOT NULL)
--         AND deletion_state IN ('active', 'deletion_pending')
--     - Ordre de verrouillage canonique unique :
--         public.profiles(owner_id) FOR NO KEY UPDATE -> public.project_files(id)
--
-- Invariants préservés :
--   - Aucune suppression ou recréation de table existante.
--   - Aucune désactivation de RLS, FORCE ROW LEVEL SECURITY ou des triggers.
--   - Aucun backfill global ni altération de données historiques existantes.
--   - `acquire_project_file_deletion_lease`, `claim_pending_project_file_deletion_batch`
--     et `fail_project_file_deletion_lease` inchangées (un fichier `deletion_pending`
--     ne libère jamais son quota avant confirmation physique `deleted`).
-- ============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. PRÉ-VÉRIFICATIONS STRUCTURELLES ET D'INTÉGRITÉ FAIL-CLOSED (ERRCODE 55000)
--    Aucune réparation automatique : en cas d'incompatibilité, la transaction
--    échoue proprement avant toute création ou modification d'objet.
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  v_missing_cols text;
  v_missing_checks text;
  v_missing_funcs text;
  v_bad_overloads text;
  v_idx_table text;
  v_idx_cols text[];
  v_idx_include text[];
  v_idx_pred_norm text;
  v_null_size_rows bigint;
  v_negative_size_rows bigint;
  v_negative_profile_kb bigint;
  v_overflow_owners bigint;
  v_rls_profiles boolean;
  v_force_rls_profiles boolean;
  v_rls_pf boolean;
  v_force_rls_pf boolean;
  v_trg_profiles_enabled "char";
  v_trg_pf_enabled "char";
BEGIN
  -- 1.1 Tables requises
  IF to_regclass('public.profiles') IS NULL
     OR to_regclass('public.projects') IS NULL
     OR to_regclass('public.project_files') IS NULL
  THEN
    RAISE EXCEPTION 'SA-04 LOT05 FIX-04 prerequisite failure: required tables public.profiles, public.projects, or public.project_files are missing.'
      USING ERRCODE = '55000';
  END IF;

  -- 1.2 RLS & FORCE RLS obligatoires sur public.profiles et public.project_files
  SELECT c.relrowsecurity, c.relforcerowsecurity
  INTO v_rls_profiles, v_force_rls_profiles
  FROM pg_catalog.pg_class c
  WHERE c.oid = 'public.profiles'::regclass;

  SELECT c.relrowsecurity, c.relforcerowsecurity
  INTO v_rls_pf, v_force_rls_pf
  FROM pg_catalog.pg_class c
  WHERE c.oid = 'public.project_files'::regclass;

  IF v_rls_profiles IS NOT TRUE OR v_force_rls_profiles IS NOT TRUE THEN
    RAISE EXCEPTION 'SA-04 LOT05 FIX-04 prerequisite failure: RLS and FORCE ROW LEVEL SECURITY must be enabled on public.profiles.'
      USING ERRCODE = '55000';
  END IF;

  IF v_rls_pf IS NOT TRUE OR v_force_rls_pf IS NOT TRUE THEN
    RAISE EXCEPTION 'SA-04 LOT05 FIX-04 prerequisite failure: RLS and FORCE ROW LEVEL SECURITY must be enabled on public.project_files.'
      USING ERRCODE = '55000';
  END IF;

  -- 1.3 Triggers de protection MIG-02 / MIG-06 actifs
  SELECT t.tgenabled
  INTO v_trg_profiles_enabled
  FROM pg_catalog.pg_trigger t
  WHERE t.tgrelid = 'public.profiles'::regclass
    AND t.tgname = 'trg_profiles_guard_privileged_fields'
    AND NOT t.tgisinternal;

  IF v_trg_profiles_enabled IS NULL OR v_trg_profiles_enabled = 'D' THEN
    RAISE EXCEPTION 'SA-04 LOT05 FIX-04 prerequisite failure: trigger trg_profiles_guard_privileged_fields is missing or disabled on public.profiles.'
      USING ERRCODE = '55000';
  END IF;

  SELECT t.tgenabled
  INTO v_trg_pf_enabled
  FROM pg_catalog.pg_trigger t
  WHERE t.tgrelid = 'public.project_files'::regclass
    AND t.tgname = 'trg_project_files_guard_immutability'
    AND NOT t.tgisinternal;

  IF v_trg_pf_enabled IS NULL OR v_trg_pf_enabled = 'D' THEN
    RAISE EXCEPTION 'SA-04 LOT05 FIX-04 prerequisite failure: trigger trg_project_files_guard_immutability is missing or disabled on public.project_files.'
      USING ERRCODE = '55000';
  END IF;

  -- 1.4 Colonnes et types exacts attendus sur public.profiles et public.project_files
  WITH expected_cols(relname, attname, expected_type, expected_notnull) AS (
    VALUES
      ('profiles',      'id',                        'uuid',                     true),
      ('profiles',      'storage_used_kb',           'integer',                  true),
      ('profiles',      'updated_at',                'timestamp with time zone', true),
      ('project_files', 'id',                        'uuid',                     true),
      ('project_files', 'project_id',                'uuid',                     true),
      ('project_files', 'owner_id',                  'uuid',                     true),
      ('project_files', 'file_kind',                 'text',                     true),
      ('project_files', 'name',                      'text',                     true),
      ('project_files', 'mime_type',                 'text',                     true),
      ('project_files', 'size_bytes',                'bigint',                   false),
      ('project_files', 'storage_bucket',            'text',                     false),
      ('project_files', 'storage_path',              'text',                     false),
      ('project_files', 'checksum_sha256',           'text',                     false),
      ('project_files', 'status',                    'text',                     true),
      ('project_files', 'deletion_state',            'text',                     true),
      ('project_files', 'deletion_requested_at',     'timestamp with time zone', false),
      ('project_files', 'deletion_completed_at',     'timestamp with time zone', false),
      ('project_files', 'deletion_attempts',         'integer',                  true),
      ('project_files', 'deletion_last_error',       'text',                     false),
      ('project_files', 'deletion_requested_by',     'uuid',                     false),
      ('project_files', 'deletion_lease_token',      'text',                     false),
      ('project_files', 'deletion_lease_expires_at', 'timestamp with time zone', false),
      ('project_files', 'updated_at',                'timestamp with time zone', true)
  ),
  actual_cols AS (
    SELECT
      c.relname,
      a.attname,
      pg_catalog.format_type(a.atttypid, a.atttypmod) AS actual_type,
      a.attnotnull AS actual_notnull
    FROM pg_catalog.pg_attribute a
    JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relname IN ('profiles', 'project_files')
      AND a.attnum > 0
      AND NOT a.attisdropped
  )
  SELECT string_agg(
    format(
      '%s.%s expected=(%s, notnull=%s) actual=(%s, notnull=%s)',
      e.relname,
      e.attname,
      e.expected_type,
      e.expected_notnull,
      COALESCE(a.actual_type, 'MISSING'),
      COALESCE(a.actual_notnull::text, 'MISSING')
    ),
    '; '
    ORDER BY e.relname, e.attname
  )
  INTO v_missing_cols
  FROM expected_cols e
  LEFT JOIN actual_cols a ON a.relname = e.relname AND a.attname = e.attname
  WHERE a.attname IS NULL
     OR a.actual_type <> e.expected_type
     OR a.actual_notnull <> e.expected_notnull;

  IF v_missing_cols IS NOT NULL THEN
    RAISE EXCEPTION 'SA-04 LOT05 FIX-04 structural incompatibility on columns: %', v_missing_cols
      USING ERRCODE = '55000';
  END IF;

  -- 1.5 Contraintes CHECK validées requises sur profiles et project_files
  WITH required_checks(relname, conname) AS (
    VALUES
      ('profiles',      'profiles_storage_used_kb_check'),
      ('project_files', 'project_files_file_kind_check'),
      ('project_files', 'project_files_size_bytes_check'),
      ('project_files', 'project_files_storage_bucket_check'),
      ('project_files', 'project_files_storage_path_check'),
      ('project_files', 'project_files_checksum_sha256_check'),
      ('project_files', 'project_files_deletion_state_check'),
      ('project_files', 'project_files_deletion_attempts_check'),
      ('project_files', 'project_files_deletion_lease_token_check')
  ),
  actual_checks AS (
    SELECT
      c.relname,
      con.conname,
      con.convalidated
    FROM pg_catalog.pg_constraint con
    JOIN pg_catalog.pg_class c ON c.oid = con.conrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relname IN ('profiles', 'project_files')
      AND con.contype = 'c'
  )
  SELECT string_agg(
    format('%s.%s (validated=%s)', r.relname, r.conname, COALESCE(a.convalidated::text, 'MISSING')),
    '; '
    ORDER BY r.relname, r.conname
  )
  INTO v_missing_checks
  FROM required_checks r
  LEFT JOIN actual_checks a ON a.relname = r.relname AND a.conname = r.conname
  WHERE a.conname IS NULL OR a.convalidated IS NOT TRUE;

  IF v_missing_checks IS NOT NULL THEN
    RAISE EXCEPTION 'SA-04 LOT05 FIX-04 prerequisite failure: required CHECK constraint(s) missing or NOT VALID: %', v_missing_checks
      USING ERRCODE = '55000';
  END IF;

  -- 1.6 Existence et signature exacte de public.is_service_role() et des 4 RPC MIG-06 de suppression
  WITH required_funcs(sig) AS (
    VALUES
      ('public.is_service_role()'),
      ('public.acquire_project_file_deletion_lease(uuid, uuid, text, integer)'),
      ('public.claim_pending_project_file_deletion_batch(text, integer, integer, integer)'),
      ('public.complete_project_file_deletion_lease(uuid, text)'),
      ('public.fail_project_file_deletion_lease(uuid, text, text)')
  )
  SELECT string_agg(sig, ', ' ORDER BY sig)
  INTO v_missing_funcs
  FROM required_funcs
  WHERE to_regprocedure(sig) IS NULL;

  IF v_missing_funcs IS NOT NULL THEN
    RAISE EXCEPTION 'SA-04 LOT05 FIX-04 prerequisite failure: required PostgreSQL function(s) missing: %', v_missing_funcs
      USING ERRCODE = '55000';
  END IF;

  -- 1.7 Absence de surcharge / définition incompatible pour les objets FIX-04
  SELECT string_agg(
    format('%s(%s)', p.proname, pg_catalog.pg_get_function_identity_arguments(p.oid)),
    '; '
    ORDER BY p.proname
  )
  INTO v_bad_overloads
  FROM pg_catalog.pg_proc p
  JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public'
    AND (
      (
        p.proname = 'sync_profile_storage_used_kb_locked'
        AND pg_catalog.pg_get_function_identity_arguments(p.oid) <> 'p_owner_id uuid'
      )
      OR (
        p.proname = 'register_project_file_storage_upload'
        AND pg_catalog.pg_get_function_identity_arguments(p.oid)
          <> 'p_project_id uuid, p_owner_id uuid, p_name text, p_mime_type text, p_size_bytes bigint, p_storage_bucket text, p_storage_path text, p_checksum_sha256 text, p_status text'
      )
      OR (
        p.proname = 'complete_project_file_deletion_lease'
        AND pg_catalog.pg_get_function_identity_arguments(p.oid) <> 'p_file_id uuid, p_lease_token text'
      )
    );

  IF v_bad_overloads IS NOT NULL THEN
    RAISE EXCEPTION 'SA-04 LOT05 FIX-04 structural incompatibility: unexpected overload(s) detected: %', v_bad_overloads
      USING ERRCODE = '55000';
  END IF;

  IF to_regclass('public.idx_project_files_owner_storage_accounted') IS NOT NULL THEN
    SELECT
      tbl.relname,
      ARRAY(
        SELECT att.attname::text
        FROM unnest(ix.indkey::smallint[]) WITH ORDINALITY AS k(attnum, ord)
        JOIN pg_catalog.pg_attribute att ON att.attrelid = tbl.oid AND att.attnum = k.attnum
        WHERE k.ord <= ix.indnkeyatts
        ORDER BY k.ord
      ),
      ARRAY(
        SELECT att.attname::text
        FROM unnest(ix.indkey::smallint[]) WITH ORDINALITY AS k(attnum, ord)
        JOIN pg_catalog.pg_attribute att ON att.attrelid = tbl.oid AND att.attnum = k.attnum
        WHERE k.ord > ix.indnkeyatts
        ORDER BY k.ord
      ),
      CASE
        WHEN ix.indpred IS NOT NULL THEN
          regexp_replace(lower(pg_catalog.pg_get_expr(ix.indpred, ix.indrelid)), '[\s()\[\]]+|::text|pg_catalog\.', '', 'g')
        ELSE NULL
      END
    INTO v_idx_table, v_idx_cols, v_idx_include, v_idx_pred_norm
    FROM pg_catalog.pg_index ix
    JOIN pg_catalog.pg_class tbl ON tbl.oid = ix.indrelid
    WHERE ix.indexrelid = 'public.idx_project_files_owner_storage_accounted'::regclass;

    IF v_idx_table IS DISTINCT FROM 'project_files'
       OR v_idx_cols IS DISTINCT FROM ARRAY['owner_id']::text[]
       OR v_idx_include IS DISTINCT FROM ARRAY['size_bytes']::text[]
       OR v_idx_pred_norm IS NULL
       OR position('file_kind=''storage_file''' in v_idx_pred_norm) = 0
       OR position('deletion_state=anyarray''active'',''deletion_pending''' in v_idx_pred_norm) = 0
    THEN
      RAISE EXCEPTION 'SA-04 LOT05 FIX-04 structural incompatibility: existing index idx_project_files_owner_storage_accounted has an incompatible definition.'
        USING ERRCODE = '55000';
    END IF;
  END IF;

  -- 1.8 Intégrité des données existantes (lecture seule, aucune réparation automatique)
  SELECT
    COUNT(*) FILTER (WHERE pf.size_bytes IS NULL),
    COUNT(*) FILTER (WHERE pf.size_bytes < 0)
  INTO v_null_size_rows, v_negative_size_rows
  FROM public.project_files pf
  WHERE (pf.file_kind = 'storage_file' OR NULLIF(btrim(pf.storage_path), '') IS NOT NULL)
    AND pf.deletion_state IN ('active', 'deletion_pending');

  IF v_null_size_rows > 0 THEN
    RAISE EXCEPTION 'SA-04 LOT05 FIX-04 data integrity failure: % accounted Storage row(s) in public.project_files have size_bytes IS NULL (manual remediation required before enabling atomic quota accounting).',
      v_null_size_rows
      USING ERRCODE = '55000';
  END IF;

  IF v_negative_size_rows > 0 THEN
    RAISE EXCEPTION 'SA-04 LOT05 FIX-04 data integrity failure: % accounted Storage row(s) in public.project_files have negative size_bytes.',
      v_negative_size_rows
      USING ERRCODE = '55000';
  END IF;

  SELECT COUNT(*)
  INTO v_negative_profile_kb
  FROM public.profiles p
  WHERE p.storage_used_kb < 0;

  IF v_negative_profile_kb > 0 THEN
    RAISE EXCEPTION 'SA-04 LOT05 FIX-04 data integrity failure: % row(s) in public.profiles have negative storage_used_kb.',
      v_negative_profile_kb
      USING ERRCODE = '55000';
  END IF;

  SELECT COUNT(*)
  INTO v_overflow_owners
  FROM (
    SELECT pf.owner_id, COALESCE(SUM(pf.size_bytes), 0::numeric) AS total_bytes
    FROM public.project_files pf
    WHERE (pf.file_kind = 'storage_file' OR NULLIF(btrim(pf.storage_path), '') IS NOT NULL)
      AND pf.deletion_state IN ('active', 'deletion_pending')
    GROUP BY pf.owner_id
    HAVING (
      pg_catalog.div(COALESCE(SUM(pf.size_bytes), 0::numeric), 1024::numeric)
      + CASE WHEN pg_catalog.mod(COALESCE(SUM(pf.size_bytes), 0::numeric), 1024::numeric) > 0::numeric THEN 1::numeric ELSE 0::numeric END
    ) > 2147483647::numeric
  ) AS overflowing;

  IF v_overflow_owners > 0 THEN
    RAISE EXCEPTION 'SA-04 LOT05 FIX-04 data integrity failure: % owner(s) exceed PostgreSQL integer storage_used_kb capacity (2147483647 KB).',
      v_overflow_owners
      USING ERRCODE = '55000';
  END IF;
END
$$;

-- -----------------------------------------------------------------------------
-- 2. INDEX PARTIEL COUVRANT POUR LE RECALCUL EXACT PAR PROPRIÉTAIRE
--    Supporte un Index-Only Scan borné aux lignes Storage comptabilisables.
-- -----------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS idx_project_files_owner_storage_accounted
  ON public.project_files (owner_id)
  INCLUDE (size_bytes)
  WHERE (file_kind = 'storage_file' OR NULLIF(btrim(storage_path), '') IS NOT NULL)
    AND deletion_state IN ('active', 'deletion_pending');

-- -----------------------------------------------------------------------------
-- 3. FONCTION INTERNE DE SYNCHRONISATION EXACTE :
--    public.sync_profile_storage_used_kb_locked(p_owner_id uuid)
--
--    Sécurité & invariants :
--    - Helper strictement interne : REVOKE ALL FROM PUBLIC, anon, authenticated,
--      service_role (exécuté uniquement depuis les RPC SECURITY DEFINER propriétaires).
--    - Vérifie public.is_service_role().
--    - Vérifie que l'appelant a déjà acquis le verrou `profiles(p_owner_id)
--      FOR NO KEY UPDATE` dans la transaction courante (preuve locale de
--      transaction + XID assigné + re-vérification FOR NO KEY UPDATE NOWAIT).
--    - Conserve SUM(bigint) en type exact `numeric` (zéro cast prématuré en
--      bigint, zéro flottant), applique CEIL(total_bytes / 1024) via div/mod
--      exact, et lève ERRCODE 22003 en cas de dépassement > 2147483647 KB.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.sync_profile_storage_used_kb_locked(
  p_owner_id uuid
)
RETURNS TABLE (
  total_bytes numeric,
  storage_used_kb integer
)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public, auth
AS $$
DECLARE
  v_locked_owner_setting text;
  v_profile_id uuid;
  v_total_bytes numeric := 0::numeric;
  v_null_size_count bigint := 0;
  v_negative_size_count bigint := 0;
  v_new_kb_numeric numeric := 0::numeric;
  v_new_kb integer := 0;
BEGIN
  IF NOT public.is_service_role() THEN
    RAISE EXCEPTION 'Forbidden: sync_profile_storage_used_kb_locked is restricted to service_role context'
      USING ERRCODE = '42501';
  END IF;

  IF p_owner_id IS NULL THEN
    RAISE EXCEPTION 'Invalid p_owner_id for sync_profile_storage_used_kb_locked'
      USING ERRCODE = '22023';
  END IF;

  -- Vérification stricte que le verrou profiles(p_owner_id) FOR NO KEY UPDATE
  -- a été préalablement acquis par l'appelant dans la transaction courante.
  v_locked_owner_setting := NULLIF(pg_catalog.current_setting('pdi.storage_quota_locked_owner_id', true), '');
  IF pg_catalog.pg_current_xact_id_if_assigned() IS NULL
     OR v_locked_owner_setting IS DISTINCT FROM p_owner_id::text
  THEN
    RAISE EXCEPTION 'Protocol violation: caller must acquire profiles(%) FOR NO KEY UPDATE before calling sync_profile_storage_used_kb_locked',
      p_owner_id
      USING ERRCODE = '55000';
  END IF;

  -- Confirmation de l'existence du profil et détention effective du verrou sans attente
  SELECT p.id
  INTO v_profile_id
  FROM public.profiles p
  WHERE p.id = p_owner_id
  FOR NO KEY UPDATE NOWAIT;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Target owner profile % does not exist', p_owner_id
      USING ERRCODE = 'P0002';
  END IF;

  -- Agrégation exacte en `numeric` sur les seules lignes Storage comptabilisables du propriétaire
  SELECT
    COALESCE(SUM(pf.size_bytes), 0::numeric),
    COUNT(*) FILTER (WHERE pf.size_bytes IS NULL),
    COUNT(*) FILTER (WHERE pf.size_bytes < 0)
  INTO v_total_bytes, v_null_size_count, v_negative_size_count
  FROM public.project_files pf
  WHERE pf.owner_id = p_owner_id
    AND (pf.file_kind = 'storage_file' OR NULLIF(btrim(pf.storage_path), '') IS NOT NULL)
    AND pf.deletion_state IN ('active', 'deletion_pending');

  IF v_null_size_count > 0 THEN
    RAISE EXCEPTION 'Storage quota fail-closed: % accounted Storage row(s) have NULL size_bytes for owner %',
      v_null_size_count, p_owner_id
      USING ERRCODE = '22023';
  END IF;

  IF v_negative_size_count > 0 OR v_total_bytes < 0::numeric THEN
    RAISE EXCEPTION 'Storage quota fail-closed: negative size_bytes detected for owner %', p_owner_id
      USING ERRCODE = '22023';
  END IF;

  -- Conversion exacte CEIL(total_bytes / 1024) en arithmétique entière numeric (zéro flottant, zéro cast bigint)
  IF v_total_bytes = 0::numeric THEN
    v_new_kb_numeric := 0::numeric;
  ELSE
    v_new_kb_numeric := pg_catalog.div(v_total_bytes, 1024::numeric)
      + CASE WHEN pg_catalog.mod(v_total_bytes, 1024::numeric) > 0::numeric THEN 1::numeric ELSE 0::numeric END;
  END IF;

  -- Vérification explicite de la borne maximale integer (2147483647 KB) avant cast
  IF v_new_kb_numeric < 0::numeric OR v_new_kb_numeric > 2147483647::numeric THEN
    RAISE EXCEPTION 'Storage quota numeric overflow: computed storage_used_kb (%) exceeds PostgreSQL integer max (2147483647) for owner %',
      v_new_kb_numeric, p_owner_id
      USING ERRCODE = '22003';
  END IF;

  v_new_kb := v_new_kb_numeric::integer;

  UPDATE public.profiles
  SET storage_used_kb = v_new_kb,
      updated_at = now()
  WHERE id = p_owner_id;

  total_bytes := v_total_bytes;
  storage_used_kb := v_new_kb;
  RETURN NEXT;
END;
$$;

REVOKE ALL ON FUNCTION public.sync_profile_storage_used_kb_locked(uuid)
  FROM PUBLIC, anon, authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 4. RPC ATOMIQUE D'ENREGISTREMENT D'UPLOAD STORAGE :
--    public.register_project_file_storage_upload(...)
--
--    Ordre de verrouillage canonique :
--      1. public.profiles(p_owner_id) FOR NO KEY UPDATE
--      2. INSERT INTO public.project_files (file_kind='storage_file', deletion_state='active')
--      3. sync_profile_storage_used_kb_locked(p_owner_id)
--    Rollback intégral automatique en cas d'échec à n'importe quelle étape.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.register_project_file_storage_upload(
  p_project_id uuid,
  p_owner_id uuid,
  p_name text,
  p_mime_type text,
  p_size_bytes bigint,
  p_storage_bucket text,
  p_storage_path text,
  p_checksum_sha256 text,
  p_status text DEFAULT 'draft'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $$
DECLARE
  v_clean_name text := NULLIF(btrim(COALESCE(p_name, '')), '');
  v_clean_mime text := NULLIF(btrim(COALESCE(p_mime_type, '')), '');
  v_clean_bucket text := NULLIF(btrim(COALESCE(p_storage_bucket, '')), '');
  v_clean_path text := NULLIF(btrim(COALESCE(p_storage_path, '')), '');
  v_clean_checksum text := NULLIF(btrim(COALESCE(p_checksum_sha256, '')), '');
  v_clean_status text := COALESCE(NULLIF(btrim(COALESCE(p_status, '')), ''), 'draft');
  v_profile_id uuid;
  v_row public.project_files%ROWTYPE;
  v_total_bytes numeric := 0::numeric;
  v_storage_used_kb integer := 0;
BEGIN
  IF NOT public.is_service_role() THEN
    RAISE EXCEPTION 'Forbidden: register_project_file_storage_upload is restricted to service_role'
      USING ERRCODE = '42501';
  END IF;

  -- Validation stricte des arguments obligatoires
  IF p_project_id IS NULL OR p_owner_id IS NULL THEN
    RAISE EXCEPTION 'Invalid arguments for register_project_file_storage_upload: project_id and owner_id are required'
      USING ERRCODE = '22023';
  END IF;

  IF v_clean_name IS NULL OR char_length(v_clean_name) > 255 THEN
    RAISE EXCEPTION 'Invalid file name for register_project_file_storage_upload'
      USING ERRCODE = '22023';
  END IF;

  IF v_clean_mime IS NULL OR char_length(v_clean_mime) > 128 THEN
    RAISE EXCEPTION 'Invalid mime_type for register_project_file_storage_upload'
      USING ERRCODE = '22023';
  END IF;

  IF p_size_bytes IS NULL OR p_size_bytes <= 0 THEN
    RAISE EXCEPTION 'Invalid size_bytes for register_project_file_storage_upload: must be a strictly positive integer'
      USING ERRCODE = '22023';
  END IF;

  IF v_clean_bucket IS NULL OR char_length(v_clean_bucket) > 128 THEN
    RAISE EXCEPTION 'Invalid storage_bucket for register_project_file_storage_upload'
      USING ERRCODE = '22023';
  END IF;

  IF v_clean_path IS NULL OR char_length(v_clean_path) > 512 THEN
    RAISE EXCEPTION 'Invalid storage_path for register_project_file_storage_upload'
      USING ERRCODE = '22023';
  END IF;

  IF v_clean_checksum IS NULL OR v_clean_checksum !~ '^[0-9a-fA-F]{64}$' THEN
    RAISE EXCEPTION 'Invalid checksum_sha256 for register_project_file_storage_upload'
      USING ERRCODE = '22023';
  END IF;

  IF v_clean_status NOT IN ('draft', 'approved', 'as_built', 'archived') THEN
    RAISE EXCEPTION 'Invalid status for register_project_file_storage_upload'
      USING ERRCODE = '22023';
  END IF;

  -- 1. Acquisition du verrou propriétaire canonique AVANT toute mutation project_files
  SELECT p.id
  INTO v_profile_id
  FROM public.profiles p
  WHERE p.id = p_owner_id
  FOR NO KEY UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Target owner profile % does not exist', p_owner_id
      USING ERRCODE = 'P0002';
  END IF;

  -- 2. Insertion de la ligne Storage en état initial `active`
  INSERT INTO public.project_files (
    project_id,
    owner_id,
    file_kind,
    name,
    mime_type,
    size_bytes,
    storage_bucket,
    storage_path,
    checksum_sha256,
    deletion_state,
    status
  )
  VALUES (
    p_project_id,
    p_owner_id,
    'storage_file',
    v_clean_name,
    v_clean_mime,
    p_size_bytes,
    v_clean_bucket,
    v_clean_path,
    v_clean_checksum,
    'active',
    v_clean_status
  )
  RETURNING * INTO v_row;

  -- 3. Synchronisation atomique du compteur dans la même transaction
  PERFORM pg_catalog.set_config('pdi.storage_quota_locked_owner_id', p_owner_id::text, true);
  SELECT s.total_bytes, s.storage_used_kb
  INTO v_total_bytes, v_storage_used_kb
  FROM public.sync_profile_storage_used_kb_locked(p_owner_id) s;
  PERFORM pg_catalog.set_config('pdi.storage_quota_locked_owner_id', '', true);

  RETURN jsonb_build_object(
    'ok', true,
    'record', to_jsonb(v_row),
    'storage_used_kb', v_storage_used_kb,
    'total_storage_bytes', v_total_bytes
  );
END;
$$;

REVOKE ALL ON FUNCTION public.register_project_file_storage_upload(
  uuid, uuid, text, text, bigint, text, text, text, text
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.register_project_file_storage_upload(
  uuid, uuid, text, text, bigint, text, text, text, text
) TO service_role;

-- -----------------------------------------------------------------------------
-- 5. ÉVOLUTION ATOMIQUE DE public.complete_project_file_deletion_lease(uuid, text)
--
--    Conserve intégralement le contrat fonctionnel existant :
--      - `not_found`       -> aucune modification du compteur
--      - `already_deleted` -> idempotent, aucune modification du compteur
--      - `lease_conflict`  -> aucune modification du compteur
--      - `completed`       -> transition effective `deletion_pending -> deleted`
--                             + synchronisation atomique UNIQUEMENT si la ligne
--                             est un fichier Storage comptabilisable.
--    Ordre de verrouillage canonique :
--      1. Lecture légère de `owner_id` (sans verrou)
--      2. `public.profiles(owner_id) FOR NO KEY UPDATE`
--      3. `public.project_files(p_file_id) FOR UPDATE`
--      4. Re-vérification complète de l'état et du token de bail
--      5. Transition `deletion_pending -> deleted`
--      6. `sync_profile_storage_used_kb_locked(owner_id)` si Storage
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.complete_project_file_deletion_lease(
  p_file_id uuid,
  p_lease_token text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $$
DECLARE
  v_clean_token text := NULLIF(btrim(COALESCE(p_lease_token, '')), '');
  v_now timestamptz := now();
  v_lookup_owner_id uuid;
  v_locked_owner_id uuid;
  v_row public.project_files%ROWTYPE;
  v_is_accounted_storage boolean := false;
  v_total_bytes numeric := NULL;
  v_storage_used_kb integer := NULL;
BEGIN
  IF NOT public.is_service_role() THEN
    RAISE EXCEPTION 'Forbidden: complete_project_file_deletion_lease is restricted to service_role'
      USING ERRCODE = '42501';
  END IF;

  IF p_file_id IS NULL OR v_clean_token IS NULL OR char_length(v_clean_token) < 8 OR char_length(v_clean_token) > 128 THEN
    RAISE EXCEPTION 'Invalid arguments for complete_project_file_deletion_lease'
      USING ERRCODE = '22023';
  END IF;

  -- 1. Lecture légère sans verrou de owner_id
  SELECT pf.owner_id
  INTO v_lookup_owner_id
  FROM public.project_files pf
  WHERE pf.id = p_file_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'ok', false,
      'outcome', 'not_found',
      'code', 'FILE_NOT_FOUND'
    );
  END IF;

  -- 2. Verrouillage canonique du propriétaire AVANT project_files(id) FOR UPDATE
  SELECT p.id
  INTO v_locked_owner_id
  FROM public.profiles p
  WHERE p.id = v_lookup_owner_id
  FOR NO KEY UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Target owner profile % does not exist for project_file %', v_lookup_owner_id, p_file_id
      USING ERRCODE = 'P0002';
  END IF;

  -- 3. Verrouillage de la ligne cible project_files
  SELECT *
  INTO v_row
  FROM public.project_files
  WHERE id = p_file_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'ok', false,
      'outcome', 'not_found',
      'code', 'FILE_NOT_FOUND'
    );
  END IF;

  IF v_row.owner_id IS DISTINCT FROM v_locked_owner_id THEN
    RAISE EXCEPTION 'Concurrent owner_id mismatch detected on project_file % during deletion finalization', p_file_id
      USING ERRCODE = '40001';
  END IF;

  -- 4. Vérification d'idempotence et de bail (aucune écriture ni décrémentation)
  IF v_row.deletion_state = 'deleted' THEN
    RETURN jsonb_build_object(
      'ok', true,
      'outcome', 'already_deleted',
      'attempts', v_row.deletion_attempts,
      'record', to_jsonb(v_row)
    );
  END IF;

  IF v_row.deletion_state <> 'deletion_pending' OR v_row.deletion_lease_token IS DISTINCT FROM v_clean_token THEN
    RETURN jsonb_build_object(
      'ok', false,
      'outcome', 'lease_conflict',
      'code', 'DELETION_LEASE_CONFLICT',
      'attempts', v_row.deletion_attempts,
      'deletion_state', v_row.deletion_state
    );
  END IF;

  -- 5. Transition effective atomique deletion_pending -> deleted
  UPDATE public.project_files
  SET deletion_state = 'deleted',
      deletion_completed_at = v_now,
      deletion_last_error = NULL,
      deletion_lease_token = NULL,
      deletion_lease_expires_at = NULL,
      updated_at = v_now
  WHERE id = p_file_id
    AND deletion_state = 'deletion_pending'
    AND deletion_lease_token = v_clean_token
  RETURNING * INTO v_row;

  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'ok', false,
      'outcome', 'lease_conflict',
      'code', 'DELETION_LEASE_CONFLICT'
    );
  END IF;

  -- 6. Synchronisation atomique du compteur uniquement si la ligne est un fichier Storage comptabilisable
  v_is_accounted_storage :=
    (v_row.file_kind = 'storage_file' OR NULLIF(btrim(v_row.storage_path), '') IS NOT NULL);

  IF v_is_accounted_storage THEN
    PERFORM pg_catalog.set_config('pdi.storage_quota_locked_owner_id', v_row.owner_id::text, true);
    SELECT s.total_bytes, s.storage_used_kb
    INTO v_total_bytes, v_storage_used_kb
    FROM public.sync_profile_storage_used_kb_locked(v_row.owner_id) s;
    PERFORM pg_catalog.set_config('pdi.storage_quota_locked_owner_id', '', true);

    RETURN jsonb_build_object(
      'ok', true,
      'outcome', 'completed',
      'attempts', v_row.deletion_attempts,
      'record', to_jsonb(v_row),
      'storage_used_kb', v_storage_used_kb,
      'total_storage_bytes', v_total_bytes
    );
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'outcome', 'completed',
    'attempts', v_row.deletion_attempts,
    'record', to_jsonb(v_row)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.complete_project_file_deletion_lease(uuid, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.complete_project_file_deletion_lease(uuid, text)
  TO service_role;

-- -----------------------------------------------------------------------------
-- 6. AUTO-VÉRIFICATION TRANSACTIONNELLE POST-DDL AVANT COMMIT (ERRCODE 55000)
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  v_sync_oid oid;
  v_upload_oid oid;
  v_complete_oid oid;
  v_sync_secdef boolean;
  v_sync_config text[];
  v_upload_secdef boolean;
  v_upload_config text[];
  v_complete_secdef boolean;
  v_complete_config text[];
  v_rls_ok boolean;
BEGIN
  IF to_regclass('public.idx_project_files_owner_storage_accounted') IS NULL THEN
    RAISE EXCEPTION 'SA-04 LOT05 FIX-04 post-DDL failure: idx_project_files_owner_storage_accounted is missing.'
      USING ERRCODE = '55000';
  END IF;

  v_sync_oid := to_regprocedure('public.sync_profile_storage_used_kb_locked(uuid)');
  v_upload_oid := to_regprocedure(
    'public.register_project_file_storage_upload(uuid, uuid, text, text, bigint, text, text, text, text)'
  );
  v_complete_oid := to_regprocedure('public.complete_project_file_deletion_lease(uuid, text)');

  IF v_sync_oid IS NULL OR v_upload_oid IS NULL OR v_complete_oid IS NULL THEN
    RAISE EXCEPTION 'SA-04 LOT05 FIX-04 post-DDL failure: one or more FIX-04 functions are missing.'
      USING ERRCODE = '55000';
  END IF;

  SELECT prosecdef, proconfig INTO v_sync_secdef, v_sync_config
  FROM pg_catalog.pg_proc WHERE oid = v_sync_oid;

  SELECT prosecdef, proconfig INTO v_upload_secdef, v_upload_config
  FROM pg_catalog.pg_proc WHERE oid = v_upload_oid;

  SELECT prosecdef, proconfig INTO v_complete_secdef, v_complete_config
  FROM pg_catalog.pg_proc WHERE oid = v_complete_oid;

  IF v_sync_secdef IS TRUE
     OR v_upload_secdef IS NOT TRUE
     OR v_complete_secdef IS NOT TRUE
  THEN
    RAISE EXCEPTION 'SA-04 LOT05 FIX-04 post-DDL failure: unexpected SECURITY DEFINER/INVOKER configuration.'
      USING ERRCODE = '55000';
  END IF;

  IF NOT ('search_path=pg_catalog, public, auth' = ANY(COALESCE(v_sync_config, ARRAY[]::text[])))
     OR NOT ('search_path=pg_catalog, public, auth' = ANY(COALESCE(v_upload_config, ARRAY[]::text[])))
     OR NOT ('search_path=pg_catalog, public, auth' = ANY(COALESCE(v_complete_config, ARRAY[]::text[])))
  THEN
    RAISE EXCEPTION 'SA-04 LOT05 FIX-04 post-DDL failure: missing explicit search_path on FIX-04 function(s).'
      USING ERRCODE = '55000';
  END IF;

  -- Privilèges stricts : helper interne non accessible à PUBLIC/anon/authenticated/service_role
  IF has_function_privilege('public', v_sync_oid, 'EXECUTE')
     OR has_function_privilege('anon', v_sync_oid, 'EXECUTE')
     OR has_function_privilege('authenticated', v_sync_oid, 'EXECUTE')
     OR has_function_privilege('service_role', v_sync_oid, 'EXECUTE')
  THEN
    RAISE EXCEPTION 'SA-04 LOT05 FIX-04 post-DDL failure: internal helper sync_profile_storage_used_kb_locked must not be executable by PUBLIC, anon, authenticated, or service_role.'
      USING ERRCODE = '55000';
  END IF;

  -- Privilèges stricts : RPC d'upload et de finalisation réservées exclusivement à service_role
  IF has_function_privilege('public', v_upload_oid, 'EXECUTE')
     OR has_function_privilege('anon', v_upload_oid, 'EXECUTE')
     OR has_function_privilege('authenticated', v_upload_oid, 'EXECUTE')
     OR NOT has_function_privilege('service_role', v_upload_oid, 'EXECUTE')
  THEN
    RAISE EXCEPTION 'SA-04 LOT05 FIX-04 post-DDL failure: invalid EXECUTE privileges on register_project_file_storage_upload.'
      USING ERRCODE = '55000';
  END IF;

  IF has_function_privilege('public', v_complete_oid, 'EXECUTE')
     OR has_function_privilege('anon', v_complete_oid, 'EXECUTE')
     OR has_function_privilege('authenticated', v_complete_oid, 'EXECUTE')
     OR NOT has_function_privilege('service_role', v_complete_oid, 'EXECUTE')
  THEN
    RAISE EXCEPTION 'SA-04 LOT05 FIX-04 post-DDL failure: invalid EXECUTE privileges on complete_project_file_deletion_lease.'
      USING ERRCODE = '55000';
  END IF;

  -- Confirmation que RLS + FORCE RLS restent intacts
  SELECT bool_and(c.relrowsecurity AND c.relforcerowsecurity)
  INTO v_rls_ok
  FROM pg_catalog.pg_class c
  WHERE c.oid IN ('public.profiles'::regclass, 'public.project_files'::regclass);

  IF v_rls_ok IS NOT TRUE THEN
    RAISE EXCEPTION 'SA-04 LOT05 FIX-04 post-DDL failure: RLS / FORCE RLS compromised.'
      USING ERRCODE = '55000';
  END IF;
END
$$;

COMMIT;
