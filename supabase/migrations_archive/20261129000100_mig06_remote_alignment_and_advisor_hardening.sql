-- =============================================================================
-- ORTHOGONAL - ENG · PIPING DESIGN & ISOMETRICS (PD&I)
-- MIG-06-REMOTE-ALIGNMENT-05 — ALIGNEMENT STORAGE, POLITIQUES RLS STORAGE & GARDE IDENTITÉ EMAIL RPC
-- =============================================================================
-- Objectifs :
-- 1. Aligner `storage.buckets.allowed_mime_types` (`pdi-project-files`) sur la liste
--    canonique unique de 13 types MIME autorisés par `PDI_ALLOWED_STORAGE_MIME_TYPES`,
--    et durcir les politiques RLS `storage.objects` (`pdi_storage_insert_owner_prefix_only`
--    et `pdi_storage_update_owner_prefix_only`) pour empêcher tout contournement direct
--    de l'API Storage (vérification `can_edit_project`, extension métier autorisée et
--    exclusion de toute double extension ou extension exécutable/script).
-- 2. Garantir de façon idempotente et non destructive la contrainte
--    `project_files_file_kind_check` incluant `'storage_file'` sans supprimer la
--    contrainte si elle est déjà exactement alignée.
-- 3. Durcir `public.activate_license_key_atomic` (CORRECTION A-02 & Section 4) :
--    - refus strict si `auth.users.email_confirmed_at` est NULL ;
--    - vérification stricte que `auth.users.email` correspond à `public.profiles.email`
--      et à `p_user_email` (aucune confiance dans un email fourni par le client).
-- 4. NOTE SÉCURITÉ `rls_auto_enable` (Section 1 & Section 5) :
--    La fonction distante `rls_auto_enable` n'étant pas versionnée dans le dépôt local,
--    aucune modification automatique par boucle générique n'est exécutée par cette
--    migration. Son inspection (`pg_get_functiondef`, propriétaire, ACL, event triggers)
--    est effectuée exclusivement en lecture seule dans le diagnostic pré-migration.
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. ALIGNEMENT CANONIQUE DES 13 TYPES MIME DU BUCKET PRIVÉ `pdi-project-files`
--    ET DURCISSEMENT DES POLITIQUES RLS SUR `storage.objects`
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
      52428800, -- 50 MB max par fichier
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

    -- 1.2 INSERT : Téléversement direct client interdit (exclusivement `service_role`)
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

    -- 1.3 UPDATE : Modification directe client interdite (exclusivement `service_role`)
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

    -- 1.4 DELETE : Suppression directe client interdite (exclusivement `service_role`)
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
-- 2. GARANTIE IDEMPOTENTE, EXACTE ET NON DESTRUCTIVE DE `project_files_file_kind_check`
--    Vérifie par extraction exacte des littéraux que seules les 5 valeurs
--    {'attachment','cad_export','drive_file','isometric','storage_file'} sont
--    autorisées (aucune 6e valeur tolérée), et ne supprime ni ne recrée la
--    contrainte si elle est déjà exacte.
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  r RECORD;
  v_total_file_kind_checks integer := 0;
  v_aligned_check_exists boolean := false;
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'project_files'
  ) THEN
    SELECT
      count(*)::integer,
      bool_or(
        con.conname = 'project_files_file_kind_check'
        AND (
          SELECT array_agg(m[1] ORDER BY m[1])
          FROM regexp_matches(pg_catalog.pg_get_constraintdef(con.oid), '''([^'']+)''', 'g') AS m
        ) = ARRAY['attachment', 'cad_export', 'drive_file', 'isometric', 'storage_file']::text[]
      )
    INTO v_total_file_kind_checks, v_aligned_check_exists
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

    IF NOT (v_total_file_kind_checks = 1 AND COALESCE(v_aligned_check_exists, false)) THEN
      FOR r IN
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
        EXECUTE format('ALTER TABLE public.project_files DROP CONSTRAINT IF EXISTS %I', r.conname);
      END LOOP;

      ALTER TABLE public.project_files
        ADD CONSTRAINT project_files_file_kind_check
        CHECK (file_kind IN ('drive_file', 'storage_file', 'isometric', 'cad_export', 'attachment'));
    END IF;
  END IF;
END
$$;

-- -----------------------------------------------------------------------------
-- 3. DURCISSEMENT DE `public.activate_license_key_atomic` (CORRECTION A-02 & Section 4)
-- -----------------------------------------------------------------------------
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

  -- Vérification directe dans auth.users :
  -- 1. Refus strict (403 auth/unverified-email) si email_confirmed_at est NULL.
  -- 2. Récupération de l'email authentifié faisant foi (u.email) depuis auth.users.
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

REVOKE ALL ON FUNCTION public.activate_license_key_atomic(uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.activate_license_key_atomic(uuid, text, text) TO service_role;

COMMIT;
