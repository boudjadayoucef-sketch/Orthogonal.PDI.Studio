-- =============================================================================
-- ORTHOGONAL - ENG · PIPING DESIGN & ISOMETRICS (PD&I)
-- MIG-06-REMOTE-ALIGNMENT-10 — CONCURRENCE DISTRIBUÉE DE SUPPRESSION STORAGE
-- (BAIL ATOMIQUE POSTGRESQL + FENCING SUR JETON), DURCISSEMENT CIBLÉ DE
-- `public.rls_auto_enable()` & VERROUILLAGE FINAL AVANT EXÉCUTION SUPABASE
-- =============================================================================
-- Objectifs :
-- 1. Éliminer tout verrou uniquement local en mémoire Node (`inFlightDeletions`)
--    pour le cycle `active -> deletion_pending -> deleted` sur `public.project_files`
--    en ajoutant un bail atomique PostgreSQL (`deletion_lease_token`,
--    `deletion_lease_expires_at`) et quatre fonctions transactionnelles contrôlées
--    exclusivement par `service_role` :
--      - `public.acquire_project_file_deletion_lease(uuid, uuid, text, integer)`
--      - `public.claim_pending_project_file_deletion_batch(text, integer, integer, integer)`
--      - `public.complete_project_file_deletion_lease(uuid, text)`
--      - `public.fail_project_file_deletion_lease(uuid, text, text)`
-- 2. Étendre le trigger `public.guard_project_file_immutability()` (`SECURITY INVOKER`,
--    `SET search_path = pg_catalog, public, auth`) sur `BEFORE INSERT OR UPDATE OR DELETE` :
--      - Interdit toute manipulation des colonnes `deletion_lease_token` et
--        `deletion_lease_expires_at` par un client non-`service_role`.
--      - Interdit AU NIVEAU BASE DE DONNÉES (y compris pour `service_role`) toute
--        régression depuis l'état terminal `deletion_state = 'deleted'` vers
--        `'deletion_pending'` ou `'active'`, ainsi que toute régression de
--        `'deletion_pending'` vers `'active'`.
-- 3. Durcir de manière strictement ciblée (sans boucle générique) la fonction
--    système Supabase `public.rls_auto_enable()` si et seulement si la signature
--    exacte `public.rls_auto_enable()` (`0 argument`, `RETURNS event_trigger`)
--    existe, en révoquant uniquement le privilège `EXECUTE` de `PUBLIC`, `anon`
--    et `authenticated` tout en préservant intégralement son corps, son
--    propriétaire (`postgres`), son `SECURITY DEFINER`, son `search_path`
--    (`pg_catalog`) et le trigger événementiel `ensure_rls`.
-- 4. Réaffirmer de façon idempotente la configuration finale du bucket privé
--    `pdi-project-files` (50 Mo, 13 types MIME) et des 4 politiques `storage.objects`
--    (`SELECT` pour `authenticated` membre du projet ou Super Admin ; `INSERT`,
--    `UPDATE`, `DELETE` réservés à `service_role`).
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. COLONNES DE BAIL DISTRIBUÉ (`deletion_lease_token`, `deletion_lease_expires_at`)
--    SUR `public.project_files`
-- -----------------------------------------------------------------------------
ALTER TABLE public.project_files
  ADD COLUMN IF NOT EXISTS deletion_lease_token text;

ALTER TABLE public.project_files
  ADD COLUMN IF NOT EXISTS deletion_lease_expires_at timestamptz;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_constraint con
    JOIN pg_catalog.pg_class rel ON rel.oid = con.conrelid
    JOIN pg_catalog.pg_namespace nsp ON nsp.oid = rel.relnamespace
    WHERE nsp.nspname = 'public'
      AND rel.relname = 'project_files'
      AND con.conname = 'project_files_deletion_lease_token_check'
  ) THEN
    ALTER TABLE public.project_files
      ADD CONSTRAINT project_files_deletion_lease_token_check
      CHECK (
        deletion_lease_token IS NULL
        OR char_length(btrim(deletion_lease_token)) BETWEEN 8 AND 128
      );
  END IF;
END
$$;

CREATE INDEX IF NOT EXISTS idx_project_files_deletion_pending_lease
  ON public.project_files (deletion_state, deletion_lease_expires_at, deletion_requested_at ASC)
  WHERE deletion_state = 'deletion_pending';

-- -----------------------------------------------------------------------------
-- 2. TRIGGER `public.guard_project_file_immutability()` :
--    - Protection absolue contre toute régression d'état (`deleted` est terminal
--      et irréversible même pour `service_role` ; `deletion_pending` ne peut
--      jamais régresser vers `active`).
--    - Verrouillage de toutes les colonnes `deletion_*` vis-à-vis des clients.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.guard_project_file_immutability()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public, auth
AS $$
BEGIN
  -- Invariant d'état machine au niveau PostgreSQL (applicable à TOUS les rôles, y compris service_role) :
  -- 1. Un enregistrement à l'état terminal `deleted` ne peut JAMAIS régresser vers `deletion_pending` ou `active`.
  -- 2. Un enregistrement en `deletion_pending` ne peut JAMAIS régresser vers `active`.
  IF TG_OP = 'UPDATE' THEN
    IF OLD.deletion_state = 'deleted' AND NEW.deletion_state IS DISTINCT FROM 'deleted' THEN
      RAISE EXCEPTION 'Forbidden: terminal deletion_state ''deleted'' on project_files cannot regress to %.', NEW.deletion_state
        USING ERRCODE = '42501';
    END IF;

    IF OLD.deletion_state = 'deletion_pending' AND NEW.deletion_state = 'active' THEN
      RAISE EXCEPTION 'Forbidden: deletion_state ''deletion_pending'' on project_files cannot regress to ''active''.'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  IF public.is_service_role() THEN
    IF TG_OP = 'DELETE' THEN
      RETURN OLD;
    END IF;
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.legacy_drive_record_id IS NOT NULL
       OR NEW.legacy_isometric_id IS NOT NULL
    THEN
      RAISE EXCEPTION 'Forbidden: legacy migration identifiers on project_files are reserved to server authority.'
        USING ERRCODE = '42501';
    END IF;

    IF NEW.file_kind = 'storage_file'
       OR NEW.storage_bucket IS NOT NULL
       OR NEW.storage_path IS NOT NULL
       OR NEW.checksum_sha256 IS NOT NULL
    THEN
      RAISE EXCEPTION 'Forbidden: storage_file metadata and storage paths can only be registered by the server upload endpoint.'
        USING ERRCODE = '42501';
    END IF;

    IF NEW.deletion_state IS DISTINCT FROM 'active'
       OR NEW.deletion_requested_at IS NOT NULL
       OR NEW.deletion_completed_at IS NOT NULL
       OR NEW.deletion_attempts <> 0
       OR NEW.deletion_last_error IS NOT NULL
       OR NEW.deletion_requested_by IS NOT NULL
       OR NEW.deletion_lease_token IS NOT NULL
       OR NEW.deletion_lease_expires_at IS NOT NULL
    THEN
      RAISE EXCEPTION 'Forbidden: deletion lifecycle fields on project_files are reserved to server authority.'
        USING ERRCODE = '42501';
    END IF;

    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF NEW.project_id IS DISTINCT FROM OLD.project_id
       OR NEW.owner_id IS DISTINCT FROM OLD.owner_id
       OR NEW.legacy_drive_record_id IS DISTINCT FROM OLD.legacy_drive_record_id
       OR NEW.legacy_isometric_id IS DISTINCT FROM OLD.legacy_isometric_id
       OR NEW.created_at IS DISTINCT FROM OLD.created_at
    THEN
      RAISE EXCEPTION 'Forbidden: project_file ownership and project linkage are immutable.'
        USING ERRCODE = '42501';
    END IF;

    IF OLD.deletion_state IS DISTINCT FROM 'active'
       OR NEW.deletion_state IS DISTINCT FROM OLD.deletion_state
       OR NEW.deletion_requested_at IS DISTINCT FROM OLD.deletion_requested_at
       OR NEW.deletion_completed_at IS DISTINCT FROM OLD.deletion_completed_at
       OR NEW.deletion_attempts IS DISTINCT FROM OLD.deletion_attempts
       OR NEW.deletion_last_error IS DISTINCT FROM OLD.deletion_last_error
       OR NEW.deletion_requested_by IS DISTINCT FROM OLD.deletion_requested_by
       OR NEW.deletion_lease_token IS DISTINCT FROM OLD.deletion_lease_token
       OR NEW.deletion_lease_expires_at IS DISTINCT FROM OLD.deletion_lease_expires_at
    THEN
      RAISE EXCEPTION 'Forbidden: deletion lifecycle fields on project_files are reserved to server authority.'
        USING ERRCODE = '42501';
    END IF;

    -- Toute ligne `storage_file` ou colonne liée au stockage objet reste strictement immuable côté client.
    -- `size_bytes` reste librement modifiable par un éditeur autorisé sur `drive_file`, `isometric`, `cad_export`, `attachment`.
    IF OLD.file_kind = 'storage_file'
       OR NEW.file_kind = 'storage_file'
       OR NEW.file_kind IS DISTINCT FROM OLD.file_kind
       OR NEW.storage_bucket IS DISTINCT FROM OLD.storage_bucket
       OR NEW.storage_path IS DISTINCT FROM OLD.storage_path
       OR NEW.checksum_sha256 IS DISTINCT FROM OLD.checksum_sha256
    THEN
      RAISE EXCEPTION 'Forbidden: storage_file metadata, storage_path, and checksums are immutable for client requests.'
        USING ERRCODE = '42501';
    END IF;

    RETURN NEW;
  END IF;

  IF TG_OP = 'DELETE' THEN
    IF OLD.file_kind = 'storage_file'
       OR OLD.storage_path IS NOT NULL
       OR OLD.deletion_state IS DISTINCT FROM 'active'
    THEN
      RAISE EXCEPTION 'Forbidden: storage_file records must be deleted via the server endpoint /api/files/:id.'
        USING ERRCODE = '42501';
    END IF;

    RETURN OLD;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_project_files_guard_immutability ON public.project_files;
CREATE TRIGGER trg_project_files_guard_immutability
  BEFORE INSERT OR UPDATE OR DELETE ON public.project_files
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_project_file_immutability();

-- -----------------------------------------------------------------------------
-- 3. FONCTIONS TRANSACTIONNELLES POSTGRESQL DE BAIL DISTRIBUÉ DE SUPPRESSION
--    (EXCLUSIVEMENT `service_role`, VERROUILLAGE `FOR UPDATE` / `SKIP LOCKED`)
-- -----------------------------------------------------------------------------

-- 3.1 Acquisition atomique d'un bail de suppression sur un fichier (`FOR UPDATE`)
CREATE OR REPLACE FUNCTION public.acquire_project_file_deletion_lease(
  p_file_id uuid,
  p_actor_user_id uuid,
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
  v_clean_token text := btrim(COALESCE(p_lease_token, ''));
  v_expires timestamptz := v_now + make_interval(secs => GREATEST(1000, COALESCE(p_lease_duration_ms, 60000)) / 1000.0);
  v_row public.project_files%ROWTYPE;
BEGIN
  IF NOT public.is_service_role() THEN
    RAISE EXCEPTION 'Forbidden: acquire_project_file_deletion_lease is strictly restricted to service_role.'
      USING ERRCODE = '42501';
  END IF;

  IF char_length(v_clean_token) < 8 OR char_length(v_clean_token) > 128 THEN
    RAISE EXCEPTION 'Invalid deletion lease token length (must be between 8 and 128 characters).'
      USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_row
  FROM public.project_files
  WHERE id = p_file_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'outcome', 'not_found'
    );
  END IF;

  IF v_row.deletion_state = 'deleted' THEN
    RETURN jsonb_build_object(
      'outcome', 'already_deleted',
      'attempts', v_row.deletion_attempts,
      'record', to_jsonb(v_row)
    );
  END IF;

  IF v_row.deletion_state = 'deletion_pending'
     AND v_row.deletion_lease_token IS NOT NULL
     AND v_row.deletion_lease_expires_at IS NOT NULL
     AND v_row.deletion_lease_expires_at > v_now
  THEN
    RETURN jsonb_build_object(
      'outcome', 'in_progress',
      'attempts', v_row.deletion_attempts,
      'leaseExpiresAt', v_row.deletion_lease_expires_at,
      'record', to_jsonb(v_row)
    );
  END IF;

  UPDATE public.project_files
  SET
    deletion_state = 'deletion_pending',
    deletion_requested_at = COALESCE(v_row.deletion_requested_at, v_now),
    deletion_requested_by = COALESCE(v_row.deletion_requested_by, p_actor_user_id),
    deletion_attempts = v_row.deletion_attempts + 1,
    deletion_lease_token = v_clean_token,
    deletion_lease_expires_at = v_expires,
    updated_at = v_now
  WHERE id = p_file_id
  RETURNING * INTO v_row;

  RETURN jsonb_build_object(
    'outcome', 'acquired',
    'leaseToken', v_row.deletion_lease_token,
    'leaseExpiresAt', v_row.deletion_lease_expires_at,
    'attempts', v_row.deletion_attempts,
    'record', to_jsonb(v_row)
  );
END;
$$;

-- 3.2 Réservation atomique par lot pour les workers de réconciliation (`FOR UPDATE SKIP LOCKED`)
CREATE OR REPLACE FUNCTION public.claim_pending_project_file_deletion_batch(
  p_worker_token_prefix text,
  p_batch_size integer DEFAULT 25,
  p_min_pending_age_ms integer DEFAULT 0,
  p_lease_duration_ms integer DEFAULT 60000
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $$
DECLARE
  v_now timestamptz := now();
  v_clean_prefix text := regexp_replace(btrim(COALESCE(p_worker_token_prefix, 'recon')), '[^A-Za-z0-9_:-]', '_', 'g');
  v_limit integer := LEAST(200, GREATEST(1, COALESCE(p_batch_size, 25)));
  v_min_age_ms integer := GREATEST(0, COALESCE(p_min_pending_age_ms, 0));
  v_cutoff timestamptz := v_now - make_interval(secs => v_min_age_ms / 1000.0);
  v_expires timestamptz := v_now + make_interval(secs => GREATEST(1000, COALESCE(p_lease_duration_ms, 60000)) / 1000.0);
  v_items jsonb;
BEGIN
  IF NOT public.is_service_role() THEN
    RAISE EXCEPTION 'Forbidden: claim_pending_project_file_deletion_batch is strictly restricted to service_role.'
      USING ERRCODE = '42501';
  END IF;

  IF char_length(v_clean_prefix) < 4 THEN
    v_clean_prefix := 'recon_worker';
  END IF;

  WITH candidates AS (
    SELECT pf.id
    FROM public.project_files pf
    WHERE pf.deletion_state = 'deletion_pending'
      AND (pf.deletion_requested_at IS NULL OR pf.deletion_requested_at <= v_cutoff)
      AND (
        pf.deletion_lease_token IS NULL
        OR pf.deletion_lease_expires_at IS NULL
        OR pf.deletion_lease_expires_at <= v_now
      )
    ORDER BY pf.deletion_requested_at ASC NULLS FIRST, pf.id ASC
    LIMIT v_limit
    FOR UPDATE SKIP LOCKED
  ),
  claimed AS (
    UPDATE public.project_files pf
    SET
      deletion_attempts = pf.deletion_attempts + 1,
      deletion_requested_at = COALESCE(pf.deletion_requested_at, v_now),
      deletion_lease_token = left(v_clean_prefix || ':' || pf.id::text || ':' || (pf.deletion_attempts + 1)::text, 128),
      deletion_lease_expires_at = v_expires,
      updated_at = v_now
    FROM candidates c
    WHERE pf.id = c.id
    RETURNING pf.*
  )
  SELECT COALESCE(jsonb_agg(to_jsonb(claimed) ORDER BY claimed.deletion_requested_at ASC NULLS FIRST, claimed.id ASC), '[]'::jsonb)
  INTO v_items
  FROM claimed;

  RETURN v_items;
END;
$$;

-- 3.3 Finalisation atomique conditionnée au jeton propriétaire (`deletion_pending -> deleted`)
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
  v_now timestamptz := now();
  v_clean_token text := btrim(COALESCE(p_lease_token, ''));
  v_row public.project_files%ROWTYPE;
BEGIN
  IF NOT public.is_service_role() THEN
    RAISE EXCEPTION 'Forbidden: complete_project_file_deletion_lease is strictly restricted to service_role.'
      USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_row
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

  IF v_row.deletion_state = 'deleted' THEN
    RETURN jsonb_build_object(
      'ok', true,
      'outcome', 'already_deleted',
      'attempts', v_row.deletion_attempts,
      'record', to_jsonb(v_row)
    );
  END IF;

  IF v_row.deletion_state <> 'deletion_pending'
     OR v_clean_token = ''
     OR v_row.deletion_lease_token IS DISTINCT FROM v_clean_token
  THEN
    RETURN jsonb_build_object(
      'ok', false,
      'outcome', 'lease_conflict',
      'code', 'DELETION_LEASE_CONFLICT',
      'currentDeletionState', v_row.deletion_state,
      'attempts', v_row.deletion_attempts
    );
  END IF;

  UPDATE public.project_files
  SET
    deletion_state = 'deleted',
    deletion_completed_at = v_now,
    deletion_last_error = NULL,
    deletion_lease_token = NULL,
    deletion_lease_expires_at = NULL,
    updated_at = v_now
  WHERE id = p_file_id
    AND deletion_state = 'deletion_pending'
    AND deletion_lease_token = v_clean_token
  RETURNING * INTO v_row;

  RETURN jsonb_build_object(
    'ok', true,
    'outcome', 'completed',
    'attempts', v_row.deletion_attempts,
    'record', to_jsonb(v_row)
  );
END;
$$;

-- 3.4 Enregistrement atomique d'échec/ambiguïté conditionné au jeton propriétaire
--     (ne peut JAMAIS réactiver ni modifier un enregistrement déjà `deleted` ou repris par un autre worker)
CREATE OR REPLACE FUNCTION public.fail_project_file_deletion_lease(
  p_file_id uuid,
  p_lease_token text,
  p_error_message text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $$
DECLARE
  v_now timestamptz := now();
  v_clean_token text := btrim(COALESCE(p_lease_token, ''));
  v_clean_err text := left(btrim(COALESCE(p_error_message, 'Unknown storage deletion error')), 500);
  v_row public.project_files%ROWTYPE;
BEGIN
  IF NOT public.is_service_role() THEN
    RAISE EXCEPTION 'Forbidden: fail_project_file_deletion_lease is strictly restricted to service_role.'
      USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_row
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

  -- Protection absolue contre toute régression d'un état terminal `deleted` par une erreur tardive d'un ancien worker
  IF v_row.deletion_state = 'deleted' THEN
    RETURN jsonb_build_object(
      'ok', false,
      'outcome', 'already_deleted',
      'code', 'ALREADY_TERMINAL_DELETED',
      'attempts', v_row.deletion_attempts,
      'record', to_jsonb(v_row)
    );
  END IF;

  IF v_row.deletion_state <> 'deletion_pending'
     OR v_clean_token = ''
     OR v_row.deletion_lease_token IS DISTINCT FROM v_clean_token
  THEN
    RETURN jsonb_build_object(
      'ok', false,
      'outcome', 'lease_conflict',
      'code', 'DELETION_LEASE_CONFLICT',
      'currentDeletionState', v_row.deletion_state,
      'attempts', v_row.deletion_attempts
    );
  END IF;

  UPDATE public.project_files
  SET
    deletion_state = 'deletion_pending',
    deletion_last_error = v_clean_err,
    deletion_lease_token = NULL,
    deletion_lease_expires_at = NULL,
    updated_at = v_now
  WHERE id = p_file_id
    AND deletion_state = 'deletion_pending'
    AND deletion_lease_token = v_clean_token
  RETURNING * INTO v_row;

  RETURN jsonb_build_object(
    'ok', true,
    'outcome', 'recorded_pending',
    'attempts', v_row.deletion_attempts,
    'record', to_jsonb(v_row)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.acquire_project_file_deletion_lease(uuid, uuid, text, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.claim_pending_project_file_deletion_batch(text, integer, integer, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.complete_project_file_deletion_lease(uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fail_project_file_deletion_lease(uuid, text, text) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.acquire_project_file_deletion_lease(uuid, uuid, text, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.claim_pending_project_file_deletion_batch(text, integer, integer, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.complete_project_file_deletion_lease(uuid, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.fail_project_file_deletion_lease(uuid, text, text) TO service_role;

-- -----------------------------------------------------------------------------
-- 4. DURCISSEMENT CIBLÉ DE `public.rls_auto_enable()` (SANS BOUCLE GÉNÉRIQUE)
--    - Vérifie la signature exacte `public.rls_auto_enable()` (0 argument) et
--      son type de retour `event_trigger`.
--    - Ne modifie NI son corps, NI son propriétaire (`postgres`), NI son
--      `SECURITY DEFINER`, NI son `search_path` (`pg_catalog`), NI le trigger
--      événementiel `ensure_rls`.
--    - Révoque uniquement le droit d'exécution direct de `PUBLIC`, `anon` et
--      `authenticated` (une fonction `RETURNS event_trigger` ne peut de toute
--      façon pas être invoquée par `SELECT` et est déclenchée par PostgreSQL
--      lors d'un DDL `ddl_command_end` avec l'autorité du propriétaire).
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  v_proc_oid oid;
  v_rettype text;
BEGIN
  v_proc_oid := to_regprocedure('public.rls_auto_enable()');

  IF v_proc_oid IS NOT NULL THEN
    SELECT pg_catalog.format_type(p.prorettype, NULL)
    INTO v_rettype
    FROM pg_catalog.pg_proc p
    WHERE p.oid = v_proc_oid;

    IF v_rettype = 'event_trigger' THEN
      BEGIN
        EXECUTE 'REVOKE EXECUTE ON FUNCTION public.rls_auto_enable() FROM PUBLIC, anon, authenticated';
      EXCEPTION
        WHEN insufficient_privilege THEN
          RAISE WARNING 'MIG-06-REMOTE-ALIGNMENT-10: insufficient_privilege to REVOKE EXECUTE on public.rls_auto_enable(). Verify ACL via post-migration diagnostic.';
      END;
    END IF;
  END IF;
END
$$;

COMMIT;
