-- =============================================================================
-- ORTHOGONAL - ENG · PIPING DESIGN & ISOMETRICS (PD&I)
-- MIG-06-REMOTE-ALIGNMENT-07 & 08 — SUPPRESSION DU CONTOURNEMENT DIRECT STORAGE
-- (INSERT, UPDATE & DELETE RÉSERVÉS À `service_role`) & COMPATIBILITÉ `project_files`
-- =============================================================================
-- Objectifs :
-- 1. Éliminer toute possibilité pour un client authentifié (`authenticated`, `anon` ou `PUBLIC`)
--    de téléverser (`INSERT`), d'écraser (`UPDATE`) ou de supprimer (`DELETE`) directement
--    un objet dans `storage.objects` (`pdi-project-files`) avec un JWT navigateur en
--    contournant l'API serveur (`/api/files`).
-- 2. Restreindre les politiques `pdi_storage_insert_owner_prefix_only` (`FOR INSERT`),
--    `pdi_storage_update_owner_prefix_only` (`FOR UPDATE`) et
--    `pdi_storage_delete_owner_or_super_admin` (`FOR DELETE`) exclusivement au rôle
--    serveur `TO service_role` avec garde explicite `public.is_service_role()`, tout
--    en conservant en défense en profondeur la validation SQL du chemin à 3 segments
--    `<owner_uuid>/<project_uuid>/<filename>`, des 21 extensions d'ingénierie
--    autorisées et de l'exclusion des 44 extensions exécutables/scripts interdites.
-- 3. Renforcer `pdi_storage_select_owner_or_super_admin` (`FOR SELECT TO authenticated`)
--    pour vérifier systématiquement l'appartenance active au projet (`is_project_member`)
--    ou le rôle `super_admin`.
-- 4. Durcir le trigger `public.guard_project_file_immutability()` (`SECURITY INVOKER`,
--    `search_path = pg_catalog, public, auth`) sur `public.project_files` afin
--    d'interdire à tout client non-`service_role` de créer ou modifier directement
--    via PostgREST une ligne `file_kind = 'storage_file'` ou les colonnes serveur
--    `storage_bucket`, `storage_path` et `checksum_sha256`, tout en préservant les
--    mises à jour légitimes (dont `size_bytes`, `size_label`, `data_json`, `status`,
--    `last_synced_at`) sur les 4 autres catégories (`drive_file`, `isometric`,
--    `cad_export`, `attachment`).
-- 5. Révoquer tout privilège direct d'écriture (`INSERT, UPDATE, DELETE, TRUNCATE,
--    REFERENCES, TRIGGER`) sur `storage.objects` pour `PUBLIC`, `anon` et `authenticated`
--    (en conservant uniquement `SELECT` pour `authenticated`, sous contrôle RLS).
--
-- Réversibilité documentée :
-- En cas de retour arrière nécessaire, les politiques `storage.objects` et la
-- fonction `public.guard_project_file_immutability()` peuvent être restaurées à
-- l'état `20261129000100_mig06_remote_alignment_and_advisor_hardening.sql`.
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. VERROUILLAGE DU BUCKET PRIVÉ `pdi-project-files` ET DES 4 POLITIQUES RLS
--    SUR `storage.objects` (INSERT, UPDATE & DELETE RÉSERVÉS À `service_role`)
-- -----------------------------------------------------------------------------
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.tables
    WHERE table_schema = 'storage' AND table_name = 'buckets'
  ) THEN
    INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
    VALUES (
      'pdi-project-files',
      'pdi-project-files',
      false,
      52428800, -- 50 MB max par fichier (capacité cible SaaS / Hostinger KVM 2)
      ARRAY[
        'application/json',
        'application/pdf',
        'application/zip',
        'application/dxf',
        'application/octet-stream',
        'application/vnd.google-earth.kml+xml',
        'application/vnd.google-earth.kmz',
        'text/plain',
        'text/csv',
        'image/png',
        'image/jpeg',
        'image/svg+xml',
        'image/webp'
      ]
    )
    ON CONFLICT (id) DO UPDATE SET
      public = false,
      file_size_limit = 52428800,
      allowed_mime_types = EXCLUDED.allowed_mime_types;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM information_schema.tables
    WHERE table_schema = 'storage' AND table_name = 'objects'
  ) THEN
    -- Révocation des privilèges directs d'écriture sur storage.objects pour PUBLIC, anon et authenticated.
    -- Si le rôle exécutant la migration n'est pas propriétaire de storage.objects (ex: supabase_storage_admin),
    -- un RAISE WARNING explicite signale que le REVOKE n'a pas été exécuté et doit être vérifié par le diagnostic.
    BEGIN
      EXECUTE 'REVOKE ALL ON TABLE storage.objects FROM PUBLIC, anon';
      EXECUTE 'REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON TABLE storage.objects FROM authenticated';
    EXCEPTION
      WHEN insufficient_privilege THEN
        RAISE WARNING 'MIG-06-REMOTE-ALIGNMENT-08: insufficient_privilege to REVOKE table privileges on storage.objects (table owned by supabase_storage_admin). Verify effective privileges via the post-migration read-only diagnostic.';
    END;

    -- 1.1 SELECT : Lecture autorisée uniquement aux membres actifs du projet ou au Super Admin
    EXECUTE 'DROP POLICY IF EXISTS pdi_storage_select_owner_or_super_admin ON storage.objects';
    EXECUTE $pol$
      CREATE POLICY pdi_storage_select_owner_or_super_admin
        ON storage.objects FOR SELECT TO authenticated
        USING (
          bucket_id = 'pdi-project-files'
          AND (
            (
              split_part(name, '/', 2) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
              AND public.is_project_member((split_part(name, '/', 2))::uuid)
            )
            OR public.is_super_admin()
          )
        )
    $pol$;

    -- 1.2 INSERT : Téléversement direct client interdit (exclusivement via serveur `service_role` après validation MIME/signature/structure)
    EXECUTE 'DROP POLICY IF EXISTS pdi_storage_insert_owner_prefix_only ON storage.objects';
    EXECUTE $pol$
      CREATE POLICY pdi_storage_insert_owner_prefix_only
        ON storage.objects FOR INSERT TO service_role
        WITH CHECK (
          bucket_id = 'pdi-project-files'
          AND public.is_service_role()
          AND position('..' in name) = 0
          AND split_part(name, '/', 1) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
          AND split_part(name, '/', 2) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
          AND split_part(name, '/', 3) <> ''
          AND split_part(name, '/', 4) = ''
          AND split_part(name, '/', 3) ~* '^[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)*\.(json|pdf|zip|dxf|dwg|pcf|iso|stp|step|igs|iges|ifc|kml|kmz|txt|csv|png|jpg|jpeg|svg|webp)$'
          AND split_part(name, '/', 3) !~* '\.(exe|dll|so|dylib|msi|apk|bat|cmd|sh|bash|ps1|vbs|vbe|js|jsx|ts|tsx|mjs|cjs|html|htm|xhtml|shtml|php|phtml|py|rb|pl|jar|war|com|scr|pif|hta|cpl|reg|inf|scf|lnk|jsp|asp|aspx|cgi|wasm)(\.|$)'
        )
    $pol$;

    -- 1.3 UPDATE : Écrasement/modification directe client interdite (exclusivement `service_role`)
    EXECUTE 'DROP POLICY IF EXISTS pdi_storage_update_owner_prefix_only ON storage.objects';
    EXECUTE $pol$
      CREATE POLICY pdi_storage_update_owner_prefix_only
        ON storage.objects FOR UPDATE TO service_role
        USING (
          bucket_id = 'pdi-project-files'
          AND public.is_service_role()
        )
        WITH CHECK (
          bucket_id = 'pdi-project-files'
          AND public.is_service_role()
          AND position('..' in name) = 0
          AND split_part(name, '/', 1) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
          AND split_part(name, '/', 2) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
          AND split_part(name, '/', 3) <> ''
          AND split_part(name, '/', 4) = ''
          AND split_part(name, '/', 3) ~* '^[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)*\.(json|pdf|zip|dxf|dwg|pcf|iso|stp|step|igs|iges|ifc|kml|kmz|txt|csv|png|jpg|jpeg|svg|webp)$'
          AND split_part(name, '/', 3) !~* '\.(exe|dll|so|dylib|msi|apk|bat|cmd|sh|bash|ps1|vbs|vbe|js|jsx|ts|tsx|mjs|cjs|html|htm|xhtml|shtml|php|phtml|py|rb|pl|jar|war|com|scr|pif|hta|cpl|reg|inf|scf|lnk|jsp|asp|aspx|cgi|wasm)(\.|$)'
        )
    $pol$;

    -- 1.4 DELETE : Suppression directe client interdite (doit obligatoirement passer par `DELETE /api/files/:id` -> `service_role`)
    EXECUTE 'DROP POLICY IF EXISTS pdi_storage_delete_owner_or_super_admin ON storage.objects';
    EXECUTE $pol$
      CREATE POLICY pdi_storage_delete_owner_or_super_admin
        ON storage.objects FOR DELETE TO service_role
        USING (
          bucket_id = 'pdi-project-files'
          AND public.is_service_role()
        )
    $pol$;
  END IF;
END
$$;

-- -----------------------------------------------------------------------------
-- 2. DURCISSEMENT DU TRIGGER `public.guard_project_file_immutability()`
--    - Empêche tout client (`authenticated`) d'enregistrer ou de modifier une
--      ligne `file_kind = 'storage_file'` ou les colonnes `storage_bucket`,
--      `storage_path`, `checksum_sha256` sans passer par l'API serveur `/api/files`.
--    - Préserve intégralement les mises à jour légitimes (dont `size_bytes`,
--      `size_label`, `data_json`, `status`, `last_synced_at`) sur les 4 autres
--      catégories de fichiers (`drive_file`, `isometric`, `cad_export`, `attachment`).
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.guard_project_file_immutability()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public, auth
AS $$
BEGIN
  IF public.is_service_role() THEN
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

    -- Toute ligne existante de type `storage_file` (ou tentative de basculer vers/depuis `storage_file`,
    -- ou de renseigner `storage_bucket`, `storage_path`, `checksum_sha256`) est strictement immuable pour un client.
    -- En revanche, `size_bytes` reste librement modifiable par un éditeur autorisé sur les 4 autres catégories
    -- (`drive_file`, `isometric`, `cad_export`, `attachment`).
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
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_project_files_guard_immutability ON public.project_files;
CREATE TRIGGER trg_project_files_guard_immutability
  BEFORE INSERT OR UPDATE ON public.project_files
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_project_file_immutability();

COMMIT;
