-- =============================================================================
-- ORTHOGONAL PD&I STUDIO — MIG-06 (02/02)
-- Migration SQL versionnée : Politiques RLS (Utilisateurs / Admin / Super Admin)
-- & Bucket privé Supabase Storage (`pdi-project-files`)
--
-- Principes de sécurité appliqués :
--   1. Séparation stricte des privilèges :
--      - `anon` : refus total par défaut (REVOKE ALL).
--      - `authenticated` (client) : isolation par `auth.uid()` et appartenance projet.
--      - `admin` vérifié (`public.is_admin_or_super_admin()`) : lecture/supervision
--        opérationnelle limitée (sans escalade de rôle, sans accès aux journaux d'audit
--        ni aux clés de licence globales ni aux webhooks).
--      - `super_admin` vérifié (`public.is_super_admin()`) : gouvernance complète vérifiée
--        sur `public.profiles` + `auth.users.email_confirmed_at IS NOT NULL`.
--      - `service_role` : autorité serveur exclusive pour paiements, webhooks, licences et audit.
--   2. RLS activé ET forcé (`ENABLE` + `FORCE ROW LEVEL SECURITY`) sur toutes les nouvelles tables.
--   3. Bucket privé Supabase Storage `pdi-project-files` protégé par politiques `storage.objects`
--      confinant chaque fichier au préfixe `{auth.uid()}/...` (ou accès `super_admin`).
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. FONCTION D'AUTORISATION `admin` OU `super_admin` (AUTORITÉ SERVEUR UNIQUEMENT)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.is_admin_or_super_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $$
  SELECT auth.uid() IS NOT NULL
     AND EXISTS (
       SELECT 1
       FROM public.profiles p
       JOIN auth.users u ON u.id = p.id
       WHERE p.id = auth.uid()
         AND p.role IN ('admin', 'super_admin')
         AND p.status = 'active'
         AND u.email_confirmed_at IS NOT NULL
     );
$$;

REVOKE ALL ON FUNCTION public.is_admin_or_super_admin() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_admin_or_super_admin() TO authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 2. RÉVOCATION DES PRIVILÈGES PAR DÉFAUT & OCTROIS MINIMAUX
-- -----------------------------------------------------------------------------
REVOKE ALL ON TABLE
  public.payment_webhook_events,
  public.app_settings,
  public.commercial_visits,
  public.notifications,
  public.interactive_diagrams
FROM PUBLIC, anon, authenticated;

GRANT SELECT ON TABLE public.payment_webhook_events TO authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.app_settings TO authenticated;
GRANT SELECT ON TABLE public.commercial_visits TO authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.notifications TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.interactive_diagrams TO authenticated;

GRANT ALL ON TABLE
  public.payment_webhook_events,
  public.app_settings,
  public.commercial_visits,
  public.notifications,
  public.interactive_diagrams
TO service_role;

-- -----------------------------------------------------------------------------
-- 3. ACTIVATION ET FORÇAGE DE RLS SUR TOUTES LES NOUVELLES TABLES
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

-- -----------------------------------------------------------------------------
-- 4. POLITIQUES RLS DES NOUVELLES TABLES
-- -----------------------------------------------------------------------------

-- 4.1 public.payment_webhook_events (Zero-Trust : écriture service_role uniquement, lecture super_admin uniquement)
DROP POLICY IF EXISTS payment_webhook_events_service_role_all ON public.payment_webhook_events;
CREATE POLICY payment_webhook_events_service_role_all
  ON public.payment_webhook_events FOR ALL TO service_role
  USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS payment_webhook_events_select_super_admin_only ON public.payment_webhook_events;
CREATE POLICY payment_webhook_events_select_super_admin_only
  ON public.payment_webhook_events FOR SELECT TO authenticated
  USING (public.is_super_admin());

-- 4.2 public.app_settings (lecture publique si is_public=true sinon super_admin ; écriture super_admin uniquement)
DROP POLICY IF EXISTS app_settings_service_role_all ON public.app_settings;
CREATE POLICY app_settings_service_role_all
  ON public.app_settings FOR ALL TO service_role
  USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS app_settings_select_public_or_super_admin ON public.app_settings;
CREATE POLICY app_settings_select_public_or_super_admin
  ON public.app_settings FOR SELECT TO authenticated
  USING (is_public = true OR public.is_super_admin());

DROP POLICY IF EXISTS app_settings_insert_super_admin_only ON public.app_settings;
CREATE POLICY app_settings_insert_super_admin_only
  ON public.app_settings FOR INSERT TO authenticated
  WITH CHECK (public.is_super_admin());

DROP POLICY IF EXISTS app_settings_update_super_admin_only ON public.app_settings;
CREATE POLICY app_settings_update_super_admin_only
  ON public.app_settings FOR UPDATE TO authenticated
  USING (public.is_super_admin())
  WITH CHECK (public.is_super_admin());

-- 4.3 public.commercial_visits (lecture admin/super_admin, écriture serveur uniquement)
DROP POLICY IF EXISTS commercial_visits_service_role_all ON public.commercial_visits;
CREATE POLICY commercial_visits_service_role_all
  ON public.commercial_visits FOR ALL TO service_role
  USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS commercial_visits_select_admin_or_super_admin ON public.commercial_visits;
CREATE POLICY commercial_visits_select_admin_or_super_admin
  ON public.commercial_visits FOR SELECT TO authenticated
  USING (public.is_admin_or_super_admin());

-- 4.4 public.notifications (lecture destinataire ou admin/super_admin ; marquage lu par destinataire ; création admin/super_admin)
DROP POLICY IF EXISTS notifications_service_role_all ON public.notifications;
CREATE POLICY notifications_service_role_all
  ON public.notifications FOR ALL TO service_role
  USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS notifications_select_recipient_or_admin ON public.notifications;
CREATE POLICY notifications_select_recipient_or_admin
  ON public.notifications FOR SELECT TO authenticated
  USING (
    recipient_user_id = auth.uid()
    OR public.is_admin_or_super_admin()
  );

DROP POLICY IF EXISTS notifications_insert_admin_or_self ON public.notifications;
CREATE POLICY notifications_insert_admin_or_self
  ON public.notifications FOR INSERT TO authenticated
  WITH CHECK (
    (actor_user_id = auth.uid() AND (recipient_user_id = auth.uid() OR public.is_admin_or_super_admin()))
    OR public.is_super_admin()
  );

DROP POLICY IF EXISTS notifications_update_recipient_or_super_admin ON public.notifications;
CREATE POLICY notifications_update_recipient_or_super_admin
  ON public.notifications FOR UPDATE TO authenticated
  USING (recipient_user_id = auth.uid() OR public.is_super_admin())
  WITH CHECK (recipient_user_id = auth.uid() OR public.is_super_admin());

-- 4.5 public.interactive_diagrams (LOT P0-04 : privé par défaut, partage strictement limité au projet / membres autorisés)
DROP POLICY IF EXISTS interactive_diagrams_service_role_all ON public.interactive_diagrams;
CREATE POLICY interactive_diagrams_service_role_all
  ON public.interactive_diagrams FOR ALL TO service_role
  USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS interactive_diagrams_select_owner_shared_or_admin ON public.interactive_diagrams;
CREATE POLICY interactive_diagrams_select_owner_shared_or_admin
  ON public.interactive_diagrams FOR SELECT TO authenticated
  USING (
    owner_id = auth.uid()
    OR (is_shared = true AND project_id IS NOT NULL AND public.is_project_member(project_id))
    OR public.is_admin_or_super_admin()
  );

DROP POLICY IF EXISTS interactive_diagrams_insert_owner_only ON public.interactive_diagrams;
CREATE POLICY interactive_diagrams_insert_owner_only
  ON public.interactive_diagrams FOR INSERT TO authenticated
  WITH CHECK (
    owner_id = auth.uid()
    AND is_shared = false
    AND (project_id IS NULL OR public.can_edit_project(project_id))
  );

DROP POLICY IF EXISTS interactive_diagrams_update_owner_or_super_admin ON public.interactive_diagrams;
CREATE POLICY interactive_diagrams_update_owner_or_super_admin
  ON public.interactive_diagrams FOR UPDATE TO authenticated
  USING (owner_id = auth.uid() OR public.is_super_admin())
  WITH CHECK (
    (owner_id = auth.uid() OR public.is_super_admin())
    AND (project_id IS NULL OR public.can_edit_project(project_id))
  );

DROP POLICY IF EXISTS interactive_diagrams_delete_owner_or_super_admin ON public.interactive_diagrams;
CREATE POLICY interactive_diagrams_delete_owner_or_super_admin
  ON public.interactive_diagrams FOR DELETE TO authenticated
  USING (owner_id = auth.uid() OR public.is_super_admin());

-- Garde-fou SQL (LOT P0-04 / MIG-06-P0-FIX-02) : empêche tout client de créer un diagramme partagé par défaut,
-- d'altérer owner_id ou d'activer is_shared directement sans validation serveur / projet autorisé.
-- Aligné sur le modèle de sécurité des triggers MIG-02 : SECURITY INVOKER, search_path verrouillé
-- sur pg_catalog, public, auth, et privilèges explicites minimaux.
CREATE OR REPLACE FUNCTION public.guard_interactive_diagram_sharing()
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
    IF NEW.owner_id IS DISTINCT FROM auth.uid() THEN
      RAISE EXCEPTION 'Forbidden: owner_id must match authenticated user.'
        USING ERRCODE = '42501';
    END IF;
    IF NEW.is_shared IS TRUE THEN
      RAISE EXCEPTION 'Forbidden: new interactive diagrams must be private by default (is_shared = false).'
        USING ERRCODE = '42501';
    END IF;
  ELSIF TG_OP = 'UPDATE' THEN
    IF NEW.owner_id IS DISTINCT FROM OLD.owner_id THEN
      RAISE EXCEPTION 'Forbidden: interactive diagram owner_id is immutable.'
        USING ERRCODE = '42501';
    END IF;
    IF NEW.is_shared IS DISTINCT FROM OLD.is_shared THEN
      RAISE EXCEPTION 'Forbidden: interactive diagram sharing state must be updated via server-verified endpoint.'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.guard_interactive_diagram_sharing() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.guard_interactive_diagram_sharing() TO authenticated, service_role;

DROP TRIGGER IF EXISTS trg_interactive_diagrams_guard_sharing ON public.interactive_diagrams;
CREATE TRIGGER trg_interactive_diagrams_guard_sharing
  BEFORE INSERT OR UPDATE ON public.interactive_diagrams
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_interactive_diagram_sharing();

-- -----------------------------------------------------------------------------
-- 5. SÉPARATION DISTINCTE UTILISATEUR / ADMINISTRATEUR / SUPER ADMIN
--    Un `admin` vérifié peut consulter les profils et retours utilisateurs à des fins
--    de support, sans jamais pouvoir lire `audit_logs`, `user_identity_mappings`,
--    `payment_webhook_events`, `license_keys` d'autrui, ni modifier de rôle/statut.
-- -----------------------------------------------------------------------------
DROP POLICY IF EXISTS profiles_select_admin_support_readonly ON public.profiles;
CREATE POLICY profiles_select_admin_support_readonly
  ON public.profiles FOR SELECT TO authenticated
  USING (public.is_admin_or_super_admin());

DROP POLICY IF EXISTS feedback_select_admin_support_readonly ON public.feedback;
CREATE POLICY feedback_select_admin_support_readonly
  ON public.feedback FOR SELECT TO authenticated
  USING (public.is_admin_or_super_admin());

-- -----------------------------------------------------------------------------
-- 6. SUPABASE STORAGE : BUCKET PRIVÉ `pdi-project-files` & POLITIQUES RLS
--    Protégé par bloc conditionnel pour compatibilité Supabase réel + PGlite local.
-- -----------------------------------------------------------------------------
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.tables
    WHERE table_schema = 'storage'
      AND table_name = 'buckets'
  ) THEN
    INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
    VALUES (
      'pdi-project-files',
      'pdi-project-files',
      false,
      52428800,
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
    ON CONFLICT (id) DO UPDATE
    SET
      public = false,
      file_size_limit = EXCLUDED.file_size_limit,
      allowed_mime_types = EXCLUDED.allowed_mime_types;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM information_schema.tables
    WHERE table_schema = 'storage'
      AND table_name = 'objects'
  ) THEN
    -- 6.1 SELECT : Lecture autorisée uniquement aux membres actifs du projet ou au Super Admin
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

    -- 6.2 INSERT : Téléversement direct client interdit dès la création (exclusivement `service_role`)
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

    -- 6.3 UPDATE : Modification directe client interdite dès la création (exclusivement `service_role`)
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

    -- 6.4 DELETE : Suppression directe client interdite dès la création (exclusivement `service_role`)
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
