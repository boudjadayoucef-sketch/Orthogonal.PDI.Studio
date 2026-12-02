-- =============================================================================
-- ORTHOGONAL - ENG · PIPING DESIGN & ISOMETRICS (PD&I)
-- MIG-06-REMOTE-ALIGNMENT-09 — SUPPRESSION IDEMPOTENTE STORAGE & RÉCONCILIATION
-- =============================================================================
-- Objectifs :
-- 1. Ajouter sur `public.project_files` un cycle de vie de suppression dédié
--    (`deletion_state IN ('active', 'deletion_pending', 'deleted')`) et ses
--    colonnes d'audit/réconciliation (`deletion_requested_at`,
--    `deletion_completed_at`, `deletion_attempts`, `deletion_last_error`,
--    `deletion_requested_by`) SANS modifier la colonne métier `status`
--    (`draft`, `approved`, `as_built`, `archived`).
-- 2. Créer un index partiel O(k) sur `deletion_state = 'deletion_pending'` afin
--    de permettre une réconciliation périodique rapide sans service externe payant.
-- 3. Étendre le trigger `public.guard_project_file_immutability()` (`SECURITY INVOKER`,
--    `SET search_path = pg_catalog, public, auth`) sur `BEFORE INSERT OR UPDATE OR DELETE` :
--    - Empêche tout client non-`service_role` de manipuler les colonnes
--      `deletion_*` en `INSERT` ou `UPDATE`.
--    - Empêche tout client non-`service_role` de supprimer directement via
--      PostgREST une ligne `file_kind = 'storage_file'`, une ligne portant un
--      `storage_path`, ou une ligne en cours de réconciliation (`deletion_state <> 'active'`).
--    - Préserve intégralement les opérations client légitimes (`INSERT`, `UPDATE`
--      y compris `size_bytes`, `DELETE`) sur les 4 autres catégories de fichiers
--      (`drive_file`, `isometric`, `cad_export`, `attachment`) tant qu'elles sont
--      en `deletion_state = 'active'` et sans `storage_path`.
--
-- Caractéristiques :
-- - Nouvelle migration autonome (aucune modification silencieuse des migrations antérieures).
-- - Idempotente (`IF NOT EXISTS`, `CREATE OR REPLACE`).
-- - Compatible PostgreSQL 15+ / Supabase hébergé / PGlite local.
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. COLONNES DE CYCLE DE VIE DE SUPPRESSION & RÉCONCILIATION SUR `project_files`
-- -----------------------------------------------------------------------------
ALTER TABLE public.project_files
  ADD COLUMN IF NOT EXISTS deletion_state text NOT NULL DEFAULT 'active';

ALTER TABLE public.project_files
  ADD COLUMN IF NOT EXISTS deletion_requested_at timestamptz;

ALTER TABLE public.project_files
  ADD COLUMN IF NOT EXISTS deletion_completed_at timestamptz;

ALTER TABLE public.project_files
  ADD COLUMN IF NOT EXISTS deletion_attempts integer NOT NULL DEFAULT 0;

ALTER TABLE public.project_files
  ADD COLUMN IF NOT EXISTS deletion_last_error text;

ALTER TABLE public.project_files
  ADD COLUMN IF NOT EXISTS deletion_requested_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL;

-- Contraintes CHECK idempotentes (n'altèrent aucune contrainte existante sur `status` ou `file_kind`)
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_constraint con
    JOIN pg_catalog.pg_class rel ON rel.oid = con.conrelid
    JOIN pg_catalog.pg_namespace nsp ON nsp.oid = rel.relnamespace
    WHERE nsp.nspname = 'public'
      AND rel.relname = 'project_files'
      AND con.conname = 'project_files_deletion_state_check'
  ) THEN
    ALTER TABLE public.project_files
      ADD CONSTRAINT project_files_deletion_state_check
      CHECK (deletion_state IN ('active', 'deletion_pending', 'deleted'));
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_constraint con
    JOIN pg_catalog.pg_class rel ON rel.oid = con.conrelid
    JOIN pg_catalog.pg_namespace nsp ON nsp.oid = rel.relnamespace
    WHERE nsp.nspname = 'public'
      AND rel.relname = 'project_files'
      AND con.conname = 'project_files_deletion_attempts_check'
  ) THEN
    ALTER TABLE public.project_files
      ADD CONSTRAINT project_files_deletion_attempts_check
      CHECK (deletion_attempts >= 0);
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_constraint con
    JOIN pg_catalog.pg_class rel ON rel.oid = con.conrelid
    JOIN pg_catalog.pg_namespace nsp ON nsp.oid = rel.relnamespace
    WHERE nsp.nspname = 'public'
      AND rel.relname = 'project_files'
      AND con.conname = 'project_files_deletion_last_error_len_check'
  ) THEN
    ALTER TABLE public.project_files
      ADD CONSTRAINT project_files_deletion_last_error_len_check
      CHECK (deletion_last_error IS NULL OR char_length(deletion_last_error) <= 500);
  END IF;
END
$$;

CREATE INDEX IF NOT EXISTS idx_project_files_deletion_pending
  ON public.project_files (deletion_state, deletion_requested_at ASC)
  WHERE deletion_state = 'deletion_pending';

CREATE INDEX IF NOT EXISTS idx_project_files_project_active
  ON public.project_files (project_id, updated_at DESC)
  WHERE deletion_state = 'active';

-- -----------------------------------------------------------------------------
-- 2. DURCISSEMENT DU TRIGGER `public.guard_project_file_immutability()`
--    (BEFORE INSERT OR UPDATE OR DELETE, SECURITY INVOKER, search_path verrouillé)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.guard_project_file_immutability()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public, auth
AS $$
BEGIN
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
    -- Empêche tout client de contourner `DELETE /api/files/:id` pour supprimer directement
    -- une métadonnée `storage_file` (ce qui créerait un objet orphelin dans `storage.objects`),
    -- tout en préservant la suppression directe des 4 autres catégories sans `storage_path`.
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

COMMIT;
