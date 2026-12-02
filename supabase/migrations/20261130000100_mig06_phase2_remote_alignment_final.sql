-- =============================================================================
-- ORTHOGONAL PD&I STUDIO — MIG-06 — PHASE 2/2 (CONSOLIDATION FINALE)
-- Fichier : 20261130000100_mig06_phase2_remote_alignment_final.sql
--
-- Lot SQL unique, transactionnel (`BEGIN` ... `COMMIT`), idempotent, fail-closed
-- et non destructif consolidant les 5 migrations historiques de Phase 2 :
--   1. `20261128000200_mig06_supabase_rls_and_storage.sql`
--   2. `20261129000100_mig06_remote_alignment_and_advisor_hardening.sql`
--   3. `20261129000200_mig06_disable_direct_client_storage_upload.sql`
--   4. `20261129000300_mig06_storage_deletion_reconciliation.sql`
--   5. `20261129000400_mig06_distributed_deletion_lease_and_rls_auto_enable.sql`
--
-- Garanties de sécurité et d'intégrité :
--   - Protection absolue de la Phase 1 (`20261128000100_mig06_supabase_complete_schema.sql`) :
--     aucune réécriture des 5 tables Phase 1, de leurs contraintes, de leurs 5 RPC
--     (`acquire_webhook_event_lease`, `associate_paddle_order_atomic`,
--     `complete_webhook_event_lease`, `fail_webhook_event_lease`,
--     `activate_license_key_atomic`) ni de `project_files_file_kind_check`.
--   - Zéro fenêtre de sécurité intermédiaire sur Supabase Storage :
--     les politiques `storage.objects` sont créées directement dans leur état
--     final durci (`SELECT` réservé à `authenticated` membre du projet ou
--     `super_admin` ; `INSERT`, `UPDATE`, `DELETE` réservés exclusivement à
--     `service_role` avec garde `public.is_service_role()`).
--   - Vérification séparée des privilèges SQL et de RLS sur les 5 nouvelles
--     tables et sur `storage.objects` (rejet immédiat `ERRCODE = '55000'` si
--     `PUBLIC`, `anon` ou `authenticated` détient un privilège non protégé par
--     RLS tel que `TRUNCATE`, `TRIGGER` ou `REFERENCES`).
--   - Cycle de vie de suppression distribuée `active -> deletion_pending -> deleted`
--     avec bail atomique PostgreSQL (`deletion_lease_token`,
--     `deletion_lease_expires_at`), trigger d'irréversibilité de l'état terminal
--     `deleted` et les 4 RPC obligatoires réservées à `service_role`.
--   - Durcissement ciblé de `public.rls_auto_enable()` : vérification préalable
--     de l'existence, de la signature, du propriétaire, du corps, de
--     `SECURITY DEFINER`, de `search_path=pg_catalog` et du trigger événementiel
--     `ensure_rls`, puis révocation ciblée de `EXECUTE` pour `PUBLIC`, `anon`
--     et `authenticated` sans modifier le corps, le propriétaire ni le trigger.
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 0. PRÉCONTRÔLE STRICT DE LA PHASE 1 VERROUILLÉE ET DU SOCLE MIG-02
--    Interrompt immédiatement la transaction (`ERRCODE = '55000'`) si le schéma
--    Phase 1 ou MIG-02 est absent, incomplet ou divergent.
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  v_missing_tables text[];
  v_rls_mismatch text;
  v_col_mismatch text;
  v_fk_check_def text;
  v_fk_check_valid boolean;
  v_fk_check_conkey smallint[];
  v_file_kind_attnum smallint;
  v_unknown_file_kind_checks text;
  v_missing_funcs text[];
BEGIN
  -- 0.1 Présence des 17 tables métier public (12 MIG-02 + 5 Phase 1)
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
      ('feedback'),
      ('payment_webhook_events'),
      ('app_settings'),
      ('commercial_visits'),
      ('notifications'),
      ('interactive_diagrams')
  ) AS t(tablename)
  WHERE to_regclass('public.' || t.tablename) IS NULL;

  IF v_missing_tables IS NOT NULL AND cardinality(v_missing_tables) > 0 THEN
    RAISE EXCEPTION 'MIG-06 Phase 2 prerequisite failure: missing required Phase 1 / MIG-02 tables: %', array_to_string(v_missing_tables, ', ')
      USING ERRCODE = '55000';
  END IF;

  -- 0.2 Vérification que RLS est ENABLE et FORCE sur chacune des 17 tables public
  SELECT string_agg(
    format('%s (rls=%s, force=%s)', c.relname, c.relrowsecurity, c.relforcerowsecurity),
    ', ' ORDER BY c.relname
  )
  INTO v_rls_mismatch
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public'
    AND c.relkind = 'r'
    AND c.relname IN (
      'profiles',
      'user_identity_mappings',
      'projects',
      'project_members',
      'project_files',
      'license_keys',
      'subscriptions',
      'payments',
      'connection_logs',
      'subscriber_usage',
      'audit_logs',
      'feedback',
      'payment_webhook_events',
      'app_settings',
      'commercial_visits',
      'notifications',
      'interactive_diagrams'
    )
    AND (c.relrowsecurity IS NOT TRUE OR c.relforcerowsecurity IS NOT TRUE);

  IF v_rls_mismatch IS NOT NULL THEN
    RAISE EXCEPTION 'MIG-06 Phase 2 prerequisite failure: RLS ENABLE+FORCE missing on public table(s): %', v_rls_mismatch
      USING ERRCODE = '55000';
  END IF;

  -- 0.3 Vérification exacte des 47 colonnes des 5 nouvelles tables Phase 1 (type, NOT NULL, DEFAULT)
  WITH expected_phase1_cols(tablename, colname, expected_type, expected_notnull, expected_default_norm) AS (
    VALUES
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
      ('app_settings', 'key', 'text', true, NULL),
      ('app_settings', 'value', 'jsonb', true, '''{}'''),
      ('app_settings', 'is_public', 'boolean', true, 'false'),
      ('app_settings', 'updated_by', 'uuid', false, NULL),
      ('app_settings', 'created_at', 'timestamp with time zone', true, 'now'),
      ('app_settings', 'updated_at', 'timestamp with time zone', true, 'now'),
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
  actual_phase1_cols AS (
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
        'table=%s col=%s expected=(type=%s,notnull=%s,default=%s) actual=(type=%s,notnull=%s,default=%s)',
        COALESCE(e.tablename, a.tablename),
        COALESCE(e.colname, a.colname),
        COALESCE(e.expected_type, 'ABSENT'),
        COALESCE(e.expected_notnull::text, 'ABSENT'),
        COALESCE(e.expected_default_norm, 'NULL'),
        COALESCE(a.actual_type, 'MISSING'),
        COALESCE(a.actual_notnull::text, 'MISSING'),
        COALESCE(a.actual_default_norm, 'NULL')
      ) AS diff_desc
    FROM expected_phase1_cols e
    FULL OUTER JOIN actual_phase1_cols a
      ON a.tablename = e.tablename AND a.colname = e.colname
    WHERE e.colname IS NULL
       OR a.colname IS NULL
       OR a.actual_type <> e.expected_type
       OR a.actual_notnull <> e.expected_notnull
       OR a.actual_default_norm IS DISTINCT FROM e.expected_default_norm
  )
  SELECT string_agg(diff_desc, '; ' ORDER BY diff_desc)
  INTO v_col_mismatch
  FROM diffs;

  IF v_col_mismatch IS NOT NULL THEN
    RAISE EXCEPTION 'MIG-06 Phase 2 prerequisite failure: Phase 1 table structure mismatch: %', v_col_mismatch
      USING ERRCODE = '55000';
  END IF;

  -- 0.4 Vérification des 26 colonnes Phase 1 de public.project_files (et tolérance uniquement des 8 colonnes Phase 2 si déjà présentes avec le bon type/nullabilité)
  WITH expected_pf_cols(colname, expected_type, expected_notnull, is_phase2_col) AS (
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
      ('storage_bucket', 'text', false, false),
      ('storage_path', 'text', false, false),
      ('checksum_sha256', 'text', false, false),
      ('deletion_state', 'text', true, true),
      ('deletion_requested_at', 'timestamp with time zone', false, true),
      ('deletion_completed_at', 'timestamp with time zone', false, true),
      ('deletion_attempts', 'integer', true, true),
      ('deletion_last_error', 'text', false, true),
      ('deletion_requested_by', 'uuid', false, true),
      ('deletion_lease_token', 'text', false, true),
      ('deletion_lease_expires_at', 'timestamp with time zone', false, true)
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
  pf_diffs AS (
    SELECT
      format(
        'col=%s expected=(type=%s,notnull=%s) actual=(type=%s,notnull=%s)',
        COALESCE(e.colname, a.colname),
        COALESCE(e.expected_type, 'ABSENT'),
        COALESCE(e.expected_notnull::text, 'ABSENT'),
        COALESCE(a.actual_type, 'MISSING'),
        COALESCE(a.actual_notnull::text, 'MISSING')
      ) AS diff_desc
    FROM expected_pf_cols e
    FULL OUTER JOIN actual_pf_cols a ON a.colname = e.colname
    WHERE e.colname IS NULL
       OR (e.is_phase2_col = false AND a.colname IS NULL)
       OR (
         a.colname IS NOT NULL
         AND (a.actual_type <> e.expected_type OR a.actual_notnull <> e.expected_notnull)
       )
  )
  SELECT string_agg(diff_desc, '; ' ORDER BY diff_desc)
  INTO v_col_mismatch
  FROM pf_diffs;

  IF v_col_mismatch IS NOT NULL THEN
    RAISE EXCEPTION 'MIG-06 Phase 2 prerequisite failure on public.project_files columns: %', v_col_mismatch
      USING ERRCODE = '55000';
  END IF;

  -- 0.5 Vérification stricte (en lecture seule, sans aucune modification) de project_files_file_kind_check
  SELECT a.attnum
  INTO v_file_kind_attnum
  FROM pg_catalog.pg_attribute a
  WHERE a.attrelid = 'public.project_files'::regclass
    AND a.attname = 'file_kind'
    AND a.attnum > 0
    AND NOT a.attisdropped;

  SELECT string_agg(con.conname, ', ' ORDER BY con.conname)
  INTO v_unknown_file_kind_checks
  FROM pg_catalog.pg_constraint con
  WHERE con.conrelid = 'public.project_files'::regclass
    AND con.contype = 'c'
    AND (
      v_file_kind_attnum = ANY(con.conkey)
      OR pg_catalog.pg_get_constraintdef(con.oid) ~* '\mfile_kind\M'
    )
    AND con.conname <> 'project_files_file_kind_check';

  IF v_unknown_file_kind_checks IS NOT NULL THEN
    RAISE EXCEPTION 'MIG-06 Phase 2 prerequisite failure: unexpected CHECK constraint(s) on public.project_files.file_kind: %', v_unknown_file_kind_checks
      USING ERRCODE = '55000';
  END IF;

  SELECT pg_catalog.pg_get_constraintdef(con.oid), con.convalidated, con.conkey
  INTO v_fk_check_def, v_fk_check_valid, v_fk_check_conkey
  FROM pg_catalog.pg_constraint con
  WHERE con.conrelid = 'public.project_files'::regclass
    AND con.contype = 'c'
    AND con.conname = 'project_files_file_kind_check';

  IF v_fk_check_def IS NULL
     OR v_fk_check_valid IS NOT TRUE
     OR v_fk_check_conkey IS DISTINCT FROM ARRAY[v_file_kind_attnum]::smallint[]
     OR regexp_replace(lower(v_fk_check_def), '[\s()\[\]]+|::text|pg_catalog\.', '', 'g')
        <> 'checkfile_kind=anyarray''drive_file'',''storage_file'',''isometric'',''cad_export'',''attachment'''
  THEN
    RAISE EXCEPTION 'MIG-06 Phase 2 prerequisite failure: project_files_file_kind_check is missing, unvalidated, or does not match exact Phase 1 5-value definition (found: %, valid: %)',
      COALESCE(v_fk_check_def, 'MISSING'), COALESCE(v_fk_check_valid::text, 'MISSING')
      USING ERRCODE = '55000';
  END IF;

  -- 0.6 Vérification des fonctions MIG-02 et des 5 RPC Phase 1 (sans les modifier)
  SELECT array_agg(f.sig ORDER BY f.sig)
  INTO v_missing_funcs
  FROM (
    VALUES
      ('public.set_current_timestamp_updated_at()'),
      ('public.is_service_role()'),
      ('public.is_super_admin()'),
      ('public.is_project_member(uuid)'),
      ('public.is_project_owner(uuid)'),
      ('public.can_edit_project(uuid)'),
      ('public.acquire_webhook_event_lease(text,text,text,text,text,integer)'),
      ('public.associate_paddle_order_atomic(text,text,text,text,text,uuid,text,text,text,jsonb)'),
      ('public.complete_webhook_event_lease(text,text)'),
      ('public.fail_webhook_event_lease(text,text,text)'),
      ('public.activate_license_key_atomic(uuid,text,text)')
  ) AS f(sig)
  WHERE to_regprocedure(f.sig) IS NULL;

  IF v_missing_funcs IS NOT NULL AND cardinality(v_missing_funcs) > 0 THEN
    RAISE EXCEPTION 'MIG-06 Phase 2 prerequisite failure: missing required Phase 1 / MIG-02 function(s): %', array_to_string(v_missing_funcs, ', ')
      USING ERRCODE = '55000';
  END IF;
END
$$;

-- -----------------------------------------------------------------------------
-- 1. FONCTIONS D'AUTORISATION ET GARDE-FOU DE PARTAGE DE DIAGRAMMES (PHASE 2)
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

DO $$
DECLARE
  v_tg_fn oid;
  v_tg_type smallint;
  v_tg_enabled text;
BEGIN
  SELECT tg.tgfoid, tg.tgtype, tg.tgenabled::text
  INTO v_tg_fn, v_tg_type, v_tg_enabled
  FROM pg_catalog.pg_trigger tg
  WHERE tg.tgrelid = 'public.interactive_diagrams'::regclass
    AND tg.tgname = 'trg_interactive_diagrams_guard_sharing'
    AND NOT tg.tgisinternal;

  IF NOT FOUND THEN
    CREATE TRIGGER trg_interactive_diagrams_guard_sharing
      BEFORE INSERT OR UPDATE ON public.interactive_diagrams
      FOR EACH ROW
      EXECUTE FUNCTION public.guard_interactive_diagram_sharing();
  ELSIF v_tg_fn IS DISTINCT FROM to_regprocedure('public.guard_interactive_diagram_sharing()')
     OR v_tg_type <> 23
     OR v_tg_enabled <> 'O'
  THEN
    RAISE EXCEPTION 'MIG-06 Phase 2 structural incompatibility on trigger trg_interactive_diagrams_guard_sharing: fn=% tgtype=% enabled=%',
      COALESCE(v_tg_fn::regprocedure::text, 'NULL'), v_tg_type, v_tg_enabled
      USING ERRCODE = '55000';
  END IF;
END
$$;

-- -----------------------------------------------------------------------------
-- 2. PRIVILÈGES SQL MINIMAUX, POLITIQUES RLS MÉTIER DES 5 TABLES PHASE 1,
--    POLITIQUE SUPPORT SUR `feedback` ET VUE SUPPORT SÉCURISÉE `support_profiles_view`
--    - `public.notifications` : insertion réservée à l'autorité serveur (`service_role`),
--      aucun `GRANT INSERT` ni politique `INSERT` pour `authenticated` (anti-spam / anti-escalade) ;
--      aucun `GRANT UPDATE` global sur la table pour `authenticated`, seul le privilège de colonne
--      `GRANT UPDATE (read_at) ON TABLE public.notifications TO authenticated` est accordé afin
--      qu'un destinataire ne puisse jamais altérer `severity`, `title`, `message`, `actor_user_id`,
--      `recipient_user_id`, `project_id`, `metadata` ou `created_at`.
--    - `public.profiles` : aucune politique donnant un `SELECT` complet de toutes les colonnes
--      au rôle `admin` ; lecture support restreinte aux colonnes non sensibles via
--      `public.support_profiles_view` (`security_barrier = true`).
--    - Aucune suppression aveugle d'une politique existante dont la définition
--      divergerait : si une politique inconnue existe ou si une politique
--      existante ne correspond pas à la définition canonique, la migration
--      échoue avec `ERRCODE = '55000'`.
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

REVOKE UPDATE (
  id,
  recipient_user_id,
  actor_user_id,
  project_id,
  title,
  message,
  severity,
  read_at,
  metadata,
  created_at
) ON TABLE public.notifications FROM PUBLIC, anon, authenticated;

GRANT SELECT ON TABLE public.payment_webhook_events TO authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.app_settings TO authenticated;
GRANT SELECT ON TABLE public.commercial_visits TO authenticated;
GRANT SELECT ON TABLE public.notifications TO authenticated;
GRANT UPDATE (read_at) ON TABLE public.notifications TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.interactive_diagrams TO authenticated;

GRANT ALL ON TABLE
  public.payment_webhook_events,
  public.app_settings,
  public.commercial_visits,
  public.notifications,
  public.interactive_diagrams
TO service_role;

-- Vue dédiée de lecture support sur `public.profiles` exposant exclusivement les 16 colonnes
-- non sensibles nécessaires au support (sans `firebase_uid`, `payment_gateway`, `currency`,
-- `photo_url`, `login_count`, `storage_used_kb`).
CREATE OR REPLACE VIEW public.support_profiles_view
WITH (security_barrier = true)
AS
SELECT
  p.id,
  p.email,
  p.name,
  p.display_name,
  p.company,
  p.country,
  p.country_code,
  p.city,
  p.role,
  p.account_type,
  p.subscription_plan,
  p.status,
  p.projects_count,
  p.last_login_at,
  p.created_at,
  p.updated_at
FROM public.profiles p
WHERE p.id = auth.uid()
   OR public.is_admin_or_super_admin()
   OR public.is_service_role();

REVOKE ALL ON TABLE public.support_profiles_view FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.support_profiles_view TO authenticated, service_role;

DO $$
DECLARE
  v_unknown_policies text;
  r RECORD;
  v_act_permissive text;
  v_act_roles text;
  v_act_cmd text;
  v_act_qual text;
  v_act_check text;
BEGIN
  -- 2.1 Vérifier qu'aucune politique inconnue ou ciblant PUBLIC/anon n'existe sur les 5 nouvelles tables ni sur profiles
  WITH allowed_phase2_policies(tablename, policyname) AS (
    VALUES
      ('payment_webhook_events', 'payment_webhook_events_service_role_all'),
      ('payment_webhook_events', 'payment_webhook_events_select_super_admin_only'),
      ('app_settings', 'app_settings_service_role_all'),
      ('app_settings', 'app_settings_select_public_or_super_admin'),
      ('app_settings', 'app_settings_insert_super_admin_only'),
      ('app_settings', 'app_settings_update_super_admin_only'),
      ('commercial_visits', 'commercial_visits_service_role_all'),
      ('commercial_visits', 'commercial_visits_select_admin_or_super_admin'),
      ('notifications', 'notifications_service_role_all'),
      ('notifications', 'notifications_select_recipient_or_admin'),
      ('notifications', 'notifications_update_recipient_or_super_admin'),
      ('interactive_diagrams', 'interactive_diagrams_service_role_all'),
      ('interactive_diagrams', 'interactive_diagrams_select_owner_shared_or_admin'),
      ('interactive_diagrams', 'interactive_diagrams_insert_owner_only'),
      ('interactive_diagrams', 'interactive_diagrams_update_owner_or_super_admin'),
      ('interactive_diagrams', 'interactive_diagrams_delete_owner_or_super_admin'),
      ('profiles', 'profiles_service_role_all'),
      ('profiles', 'profiles_select_self_or_super_admin'),
      ('profiles', 'profiles_insert_self_client_only'),
      ('profiles', 'profiles_update_self_presentation_only')
  )
  SELECT string_agg(format('%s.%s (roles=%s, cmd=%s)', pol.tablename, pol.policyname, pol.roles::text, pol.cmd), '; ' ORDER BY pol.tablename, pol.policyname)
  INTO v_unknown_policies
  FROM pg_catalog.pg_policies pol
  LEFT JOIN allowed_phase2_policies ap
    ON ap.tablename = pol.tablename AND ap.policyname = pol.policyname
  WHERE pol.schemaname = 'public'
    AND pol.tablename IN (
      'payment_webhook_events',
      'app_settings',
      'commercial_visits',
      'notifications',
      'interactive_diagrams',
      'profiles'
    )
    AND (
      ap.policyname IS NULL
      OR pol.roles && ARRAY['public', 'anon']::name[]
    );

  IF v_unknown_policies IS NOT NULL THEN
    RAISE EXCEPTION 'MIG-06 Phase 2 security incompatibility: unexpected or permissive RLS policy detected on Phase 1 / profiles tables (preserved without deletion): %', v_unknown_policies
      USING ERRCODE = '55000';
  END IF;

  -- 2.2 Création idempotente ou vérification de définition complète des 17 politiques RLS de Phase 2 (16 sur les 5 tables Phase 1 + 1 sur feedback)
  FOR r IN
    SELECT *
    FROM (
      VALUES
        (
          'payment_webhook_events',
          'payment_webhook_events_service_role_all',
          'ALL',
          '{service_role}',
          'true',
          'true',
          'CREATE POLICY payment_webhook_events_service_role_all ON public.payment_webhook_events FOR ALL TO service_role USING (true) WITH CHECK (true)'
        ),
        (
          'payment_webhook_events',
          'payment_webhook_events_select_super_admin_only',
          'SELECT',
          '{authenticated}',
          'public.is_super_admin()',
          NULL,
          'CREATE POLICY payment_webhook_events_select_super_admin_only ON public.payment_webhook_events FOR SELECT TO authenticated USING (public.is_super_admin())'
        ),
        (
          'app_settings',
          'app_settings_service_role_all',
          'ALL',
          '{service_role}',
          'true',
          'true',
          'CREATE POLICY app_settings_service_role_all ON public.app_settings FOR ALL TO service_role USING (true) WITH CHECK (true)'
        ),
        (
          'app_settings',
          'app_settings_select_public_or_super_admin',
          'SELECT',
          '{authenticated}',
          '((is_public = true) OR public.is_super_admin())',
          NULL,
          'CREATE POLICY app_settings_select_public_or_super_admin ON public.app_settings FOR SELECT TO authenticated USING (is_public = true OR public.is_super_admin())'
        ),
        (
          'app_settings',
          'app_settings_insert_super_admin_only',
          'INSERT',
          '{authenticated}',
          NULL,
          'public.is_super_admin()',
          'CREATE POLICY app_settings_insert_super_admin_only ON public.app_settings FOR INSERT TO authenticated WITH CHECK (public.is_super_admin())'
        ),
        (
          'app_settings',
          'app_settings_update_super_admin_only',
          'UPDATE',
          '{authenticated}',
          'public.is_super_admin()',
          'public.is_super_admin()',
          'CREATE POLICY app_settings_update_super_admin_only ON public.app_settings FOR UPDATE TO authenticated USING (public.is_super_admin()) WITH CHECK (public.is_super_admin())'
        ),
        (
          'commercial_visits',
          'commercial_visits_service_role_all',
          'ALL',
          '{service_role}',
          'true',
          'true',
          'CREATE POLICY commercial_visits_service_role_all ON public.commercial_visits FOR ALL TO service_role USING (true) WITH CHECK (true)'
        ),
        (
          'commercial_visits',
          'commercial_visits_select_admin_or_super_admin',
          'SELECT',
          '{authenticated}',
          'public.is_admin_or_super_admin()',
          NULL,
          'CREATE POLICY commercial_visits_select_admin_or_super_admin ON public.commercial_visits FOR SELECT TO authenticated USING (public.is_admin_or_super_admin())'
        ),
        (
          'notifications',
          'notifications_service_role_all',
          'ALL',
          '{service_role}',
          'true',
          'true',
          'CREATE POLICY notifications_service_role_all ON public.notifications FOR ALL TO service_role USING (true) WITH CHECK (true)'
        ),
        (
          'notifications',
          'notifications_select_recipient_or_admin',
          'SELECT',
          '{authenticated}',
          '((recipient_user_id = auth.uid()) OR public.is_admin_or_super_admin())',
          NULL,
          'CREATE POLICY notifications_select_recipient_or_admin ON public.notifications FOR SELECT TO authenticated USING (recipient_user_id = auth.uid() OR public.is_admin_or_super_admin())'
        ),
        (
          'notifications',
          'notifications_update_recipient_or_super_admin',
          'UPDATE',
          '{authenticated}',
          '((recipient_user_id = auth.uid()) OR public.is_super_admin())',
          '((recipient_user_id = auth.uid()) OR public.is_super_admin())',
          'CREATE POLICY notifications_update_recipient_or_super_admin ON public.notifications FOR UPDATE TO authenticated USING (recipient_user_id = auth.uid() OR public.is_super_admin()) WITH CHECK (recipient_user_id = auth.uid() OR public.is_super_admin())'
        ),
        (
          'interactive_diagrams',
          'interactive_diagrams_service_role_all',
          'ALL',
          '{service_role}',
          'true',
          'true',
          'CREATE POLICY interactive_diagrams_service_role_all ON public.interactive_diagrams FOR ALL TO service_role USING (true) WITH CHECK (true)'
        ),
        (
          'interactive_diagrams',
          'interactive_diagrams_select_owner_shared_or_admin',
          'SELECT',
          '{authenticated}',
          '((owner_id = auth.uid()) OR ((is_shared = true) AND (project_id IS NOT NULL) AND public.is_project_member(project_id)) OR public.is_admin_or_super_admin())',
          NULL,
          'CREATE POLICY interactive_diagrams_select_owner_shared_or_admin ON public.interactive_diagrams FOR SELECT TO authenticated USING (owner_id = auth.uid() OR (is_shared = true AND project_id IS NOT NULL AND public.is_project_member(project_id)) OR public.is_admin_or_super_admin())'
        ),
        (
          'interactive_diagrams',
          'interactive_diagrams_insert_owner_only',
          'INSERT',
          '{authenticated}',
          NULL,
          '((owner_id = auth.uid()) AND (is_shared = false) AND ((project_id IS NULL) OR public.can_edit_project(project_id)))',
          'CREATE POLICY interactive_diagrams_insert_owner_only ON public.interactive_diagrams FOR INSERT TO authenticated WITH CHECK (owner_id = auth.uid() AND is_shared = false AND (project_id IS NULL OR public.can_edit_project(project_id)))'
        ),
        (
          'interactive_diagrams',
          'interactive_diagrams_update_owner_or_super_admin',
          'UPDATE',
          '{authenticated}',
          '((owner_id = auth.uid()) OR public.is_super_admin())',
          '(((owner_id = auth.uid()) OR public.is_super_admin()) AND ((project_id IS NULL) OR public.can_edit_project(project_id)))',
          'CREATE POLICY interactive_diagrams_update_owner_or_super_admin ON public.interactive_diagrams FOR UPDATE TO authenticated USING (owner_id = auth.uid() OR public.is_super_admin()) WITH CHECK ((owner_id = auth.uid() OR public.is_super_admin()) AND (project_id IS NULL OR public.can_edit_project(project_id)))'
        ),
        (
          'interactive_diagrams',
          'interactive_diagrams_delete_owner_or_super_admin',
          'DELETE',
          '{authenticated}',
          '((owner_id = auth.uid()) OR public.is_super_admin())',
          NULL,
          'CREATE POLICY interactive_diagrams_delete_owner_or_super_admin ON public.interactive_diagrams FOR DELETE TO authenticated USING (owner_id = auth.uid() OR public.is_super_admin())'
        ),
        (
          'feedback',
          'feedback_select_admin_support_readonly',
          'SELECT',
          '{authenticated}',
          'public.is_admin_or_super_admin()',
          NULL,
          'CREATE POLICY feedback_select_admin_support_readonly ON public.feedback FOR SELECT TO authenticated USING (public.is_admin_or_super_admin())'
        )
    ) AS p(tablename, policyname, expected_cmd, expected_roles, expected_qual, expected_with_check, create_sql)
  LOOP
    SELECT pol.permissive, pol.roles::text, pol.cmd, pol.qual, pol.with_check
    INTO v_act_permissive, v_act_roles, v_act_cmd, v_act_qual, v_act_check
    FROM pg_catalog.pg_policies pol
    WHERE pol.schemaname = 'public'
      AND pol.tablename = r.tablename
      AND pol.policyname = r.policyname;

    IF NOT FOUND THEN
      EXECUTE r.create_sql;
    ELSE
      IF v_act_permissive <> 'PERMISSIVE'
         OR v_act_roles <> r.expected_roles
         OR v_act_cmd <> r.expected_cmd
         OR (r.expected_qual IS NULL AND v_act_qual IS NOT NULL)
         OR (
           r.expected_qual IS NOT NULL
           AND regexp_replace(lower(COALESCE(v_act_qual, '')), '[\s()]+|::text|::uuid|public\.', '', 'g')
               <> regexp_replace(lower(r.expected_qual), '[\s()]+|::text|::uuid|public\.', '', 'g')
         )
         OR (r.expected_with_check IS NULL AND v_act_check IS NOT NULL)
         OR (
           r.expected_with_check IS NOT NULL
           AND regexp_replace(lower(COALESCE(v_act_check, '')), '[\s()]+|::text|::uuid|public\.', '', 'g')
               <> regexp_replace(lower(r.expected_with_check), '[\s()]+|::text|::uuid|public\.', '', 'g')
         )
      THEN
        RAISE EXCEPTION 'MIG-06 Phase 2 security incompatibility on policy %.%: found roles=% cmd=% qual=% with_check=%',
          r.tablename, r.policyname, v_act_roles, v_act_cmd, COALESCE(v_act_qual, 'NULL'), COALESCE(v_act_check, 'NULL')
          USING ERRCODE = '55000';
      END IF;
    END IF;
  END LOOP;
END
$$;

-- -----------------------------------------------------------------------------
-- 3. SUPPRESSION DISTRIBUÉE SUR `public.project_files` :
--    - 8 colonnes de cycle de vie et de bail atomique PostgreSQL
--    - 4 contraintes CHECK validées (`convalidated = true`) + 1 clé étrangère
--    - 3 index partiels de réconciliation et de filtrage actif
--    - Trigger `guard_project_file_immutability()` (`BEFORE INSERT OR UPDATE OR DELETE`)
--      garantissant l'irréversibilité de l'état terminal `deleted`
--    - 4 RPC transactionnelles obligatoires réservées à `service_role`
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  v_att_type text;
  v_att_notnull boolean;
  v_def_norm text;
  v_check_def text;
  v_check_valid boolean;
  v_fk_exists boolean;
  v_mismatch text;
BEGIN
  -- 3.1 deletion_state (text NOT NULL DEFAULT 'active')
  SELECT
    pg_catalog.format_type(a.atttypid, a.atttypmod),
    a.attnotnull,
    CASE WHEN ad.adbin IS NOT NULL THEN regexp_replace(lower(pg_catalog.pg_get_expr(ad.adbin, ad.adrelid)), '[\s()]+|::text', '', 'g') ELSE NULL END
  INTO v_att_type, v_att_notnull, v_def_norm
  FROM pg_catalog.pg_attribute a
  LEFT JOIN pg_catalog.pg_attrdef ad ON ad.adrelid = a.attrelid AND ad.adnum = a.attnum
  WHERE a.attrelid = 'public.project_files'::regclass
    AND a.attname = 'deletion_state'
    AND a.attnum > 0
    AND NOT a.attisdropped;

  IF NOT FOUND THEN
    ALTER TABLE public.project_files
      ADD COLUMN deletion_state text NOT NULL DEFAULT 'active';
  ELSIF v_att_type <> 'text' OR v_att_notnull IS NOT TRUE OR v_def_norm IS DISTINCT FROM '''active''' THEN
    RAISE EXCEPTION 'MIG-06 Phase 2 structural incompatibility on public.project_files.deletion_state: type=% notnull=% default=%',
      v_att_type, v_att_notnull, COALESCE(v_def_norm, 'NULL')
      USING ERRCODE = '55000';
  END IF;

  -- 3.2 deletion_requested_at (timestamptz nullable)
  SELECT pg_catalog.format_type(a.atttypid, a.atttypmod), a.attnotnull
  INTO v_att_type, v_att_notnull
  FROM pg_catalog.pg_attribute a
  WHERE a.attrelid = 'public.project_files'::regclass
    AND a.attname = 'deletion_requested_at'
    AND a.attnum > 0
    AND NOT a.attisdropped;

  IF NOT FOUND THEN
    ALTER TABLE public.project_files
      ADD COLUMN deletion_requested_at timestamptz;
  ELSIF v_att_type <> 'timestamp with time zone' OR v_att_notnull IS TRUE THEN
    RAISE EXCEPTION 'MIG-06 Phase 2 structural incompatibility on public.project_files.deletion_requested_at: type=% notnull=%',
      v_att_type, v_att_notnull
      USING ERRCODE = '55000';
  END IF;

  -- 3.3 deletion_completed_at (timestamptz nullable)
  SELECT pg_catalog.format_type(a.atttypid, a.atttypmod), a.attnotnull
  INTO v_att_type, v_att_notnull
  FROM pg_catalog.pg_attribute a
  WHERE a.attrelid = 'public.project_files'::regclass
    AND a.attname = 'deletion_completed_at'
    AND a.attnum > 0
    AND NOT a.attisdropped;

  IF NOT FOUND THEN
    ALTER TABLE public.project_files
      ADD COLUMN deletion_completed_at timestamptz;
  ELSIF v_att_type <> 'timestamp with time zone' OR v_att_notnull IS TRUE THEN
    RAISE EXCEPTION 'MIG-06 Phase 2 structural incompatibility on public.project_files.deletion_completed_at: type=% notnull=%',
      v_att_type, v_att_notnull
      USING ERRCODE = '55000';
  END IF;

  -- 3.4 deletion_attempts (integer NOT NULL DEFAULT 0)
  SELECT
    pg_catalog.format_type(a.atttypid, a.atttypmod),
    a.attnotnull,
    CASE WHEN ad.adbin IS NOT NULL THEN regexp_replace(lower(pg_catalog.pg_get_expr(ad.adbin, ad.adrelid)), '[\s()]+|::integer', '', 'g') ELSE NULL END
  INTO v_att_type, v_att_notnull, v_def_norm
  FROM pg_catalog.pg_attribute a
  LEFT JOIN pg_catalog.pg_attrdef ad ON ad.adrelid = a.attrelid AND ad.adnum = a.attnum
  WHERE a.attrelid = 'public.project_files'::regclass
    AND a.attname = 'deletion_attempts'
    AND a.attnum > 0
    AND NOT a.attisdropped;

  IF NOT FOUND THEN
    ALTER TABLE public.project_files
      ADD COLUMN deletion_attempts integer NOT NULL DEFAULT 0;
  ELSIF v_att_type <> 'integer' OR v_att_notnull IS NOT TRUE OR v_def_norm IS DISTINCT FROM '0' THEN
    RAISE EXCEPTION 'MIG-06 Phase 2 structural incompatibility on public.project_files.deletion_attempts: type=% notnull=% default=%',
      v_att_type, v_att_notnull, COALESCE(v_def_norm, 'NULL')
      USING ERRCODE = '55000';
  END IF;

  -- 3.5 deletion_last_error (text nullable)
  SELECT pg_catalog.format_type(a.atttypid, a.atttypmod), a.attnotnull
  INTO v_att_type, v_att_notnull
  FROM pg_catalog.pg_attribute a
  WHERE a.attrelid = 'public.project_files'::regclass
    AND a.attname = 'deletion_last_error'
    AND a.attnum > 0
    AND NOT a.attisdropped;

  IF NOT FOUND THEN
    ALTER TABLE public.project_files
      ADD COLUMN deletion_last_error text;
  ELSIF v_att_type <> 'text' OR v_att_notnull IS TRUE THEN
    RAISE EXCEPTION 'MIG-06 Phase 2 structural incompatibility on public.project_files.deletion_last_error: type=% notnull=%',
      v_att_type, v_att_notnull
      USING ERRCODE = '55000';
  END IF;

  -- 3.6 deletion_requested_by (uuid nullable REFERENCES public.profiles(id) ON DELETE SET NULL)
  SELECT pg_catalog.format_type(a.atttypid, a.atttypmod), a.attnotnull
  INTO v_att_type, v_att_notnull
  FROM pg_catalog.pg_attribute a
  WHERE a.attrelid = 'public.project_files'::regclass
    AND a.attname = 'deletion_requested_by'
    AND a.attnum > 0
    AND NOT a.attisdropped;

  IF NOT FOUND THEN
    ALTER TABLE public.project_files
      ADD COLUMN deletion_requested_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL;
  ELSIF v_att_type <> 'uuid' OR v_att_notnull IS TRUE THEN
    RAISE EXCEPTION 'MIG-06 Phase 2 structural incompatibility on public.project_files.deletion_requested_by: type=% notnull=%',
      v_att_type, v_att_notnull
      USING ERRCODE = '55000';
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_constraint con
    JOIN pg_catalog.pg_attribute att ON att.attrelid = con.conrelid AND att.attnum = con.conkey[1]
    WHERE con.conrelid = 'public.project_files'::regclass
      AND con.contype = 'f'
      AND cardinality(con.conkey) = 1
      AND att.attname = 'deletion_requested_by'
      AND con.confrelid = 'public.profiles'::regclass
      AND con.confdeltype = 'n'
      AND con.convalidated IS TRUE
  ) INTO v_fk_exists;

  IF v_fk_exists IS NOT TRUE THEN
    RAISE EXCEPTION 'MIG-06 Phase 2 structural incompatibility: missing or invalid FK on public.project_files(deletion_requested_by) REFERENCES public.profiles(id) ON DELETE SET NULL'
      USING ERRCODE = '55000';
  END IF;

  -- 3.7 deletion_lease_token (text nullable)
  SELECT pg_catalog.format_type(a.atttypid, a.atttypmod), a.attnotnull
  INTO v_att_type, v_att_notnull
  FROM pg_catalog.pg_attribute a
  WHERE a.attrelid = 'public.project_files'::regclass
    AND a.attname = 'deletion_lease_token'
    AND a.attnum > 0
    AND NOT a.attisdropped;

  IF NOT FOUND THEN
    ALTER TABLE public.project_files
      ADD COLUMN deletion_lease_token text;
  ELSIF v_att_type <> 'text' OR v_att_notnull IS TRUE THEN
    RAISE EXCEPTION 'MIG-06 Phase 2 structural incompatibility on public.project_files.deletion_lease_token: type=% notnull=%',
      v_att_type, v_att_notnull
      USING ERRCODE = '55000';
  END IF;

  -- 3.8 deletion_lease_expires_at (timestamptz nullable)
  SELECT pg_catalog.format_type(a.atttypid, a.atttypmod), a.attnotnull
  INTO v_att_type, v_att_notnull
  FROM pg_catalog.pg_attribute a
  WHERE a.attrelid = 'public.project_files'::regclass
    AND a.attname = 'deletion_lease_expires_at'
    AND a.attnum > 0
    AND NOT a.attisdropped;

  IF NOT FOUND THEN
    ALTER TABLE public.project_files
      ADD COLUMN deletion_lease_expires_at timestamptz;
  ELSIF v_att_type <> 'timestamp with time zone' OR v_att_notnull IS TRUE THEN
    RAISE EXCEPTION 'MIG-06 Phase 2 structural incompatibility on public.project_files.deletion_lease_expires_at: type=% notnull=%',
      v_att_type, v_att_notnull
      USING ERRCODE = '55000';
  END IF;

  -- 3.9 Contrainte CHECK project_files_deletion_state_check (égalité complète d'expression + convalidated = true)
  SELECT pg_catalog.pg_get_constraintdef(con.oid), con.convalidated
  INTO v_check_def, v_check_valid
  FROM pg_catalog.pg_constraint con
  WHERE con.conrelid = 'public.project_files'::regclass
    AND con.conname = 'project_files_deletion_state_check'
    AND con.contype = 'c';

  IF NOT FOUND THEN
    ALTER TABLE public.project_files
      ADD CONSTRAINT project_files_deletion_state_check
      CHECK (deletion_state IN ('active', 'deletion_pending', 'deleted'));
  ELSIF v_check_valid IS NOT TRUE
     OR regexp_replace(lower(v_check_def), '[\s()\[\]]+|::text|pg_catalog\.', '', 'g')
        <> 'checkdeletion_state=anyarray''active'',''deletion_pending'',''deleted'''
  THEN
    RAISE EXCEPTION 'MIG-06 Phase 2 structural incompatibility on project_files_deletion_state_check: definition=% valid=%',
      v_check_def, v_check_valid
      USING ERRCODE = '55000';
  END IF;

  -- 3.10 Contrainte CHECK project_files_deletion_attempts_check
  SELECT pg_catalog.pg_get_constraintdef(con.oid), con.convalidated
  INTO v_check_def, v_check_valid
  FROM pg_catalog.pg_constraint con
  WHERE con.conrelid = 'public.project_files'::regclass
    AND con.conname = 'project_files_deletion_attempts_check'
    AND con.contype = 'c';

  IF NOT FOUND THEN
    ALTER TABLE public.project_files
      ADD CONSTRAINT project_files_deletion_attempts_check
      CHECK (deletion_attempts >= 0);
  ELSIF v_check_valid IS NOT TRUE
     OR regexp_replace(lower(v_check_def), '[\s()]+|::integer|pg_catalog\.', '', 'g')
        <> 'checkdeletion_attempts>=0'
  THEN
    RAISE EXCEPTION 'MIG-06 Phase 2 structural incompatibility on project_files_deletion_attempts_check: definition=% valid=%',
      v_check_def, v_check_valid
      USING ERRCODE = '55000';
  END IF;

  -- 3.11 Contrainte CHECK project_files_deletion_last_error_len_check
  SELECT pg_catalog.pg_get_constraintdef(con.oid), con.convalidated
  INTO v_check_def, v_check_valid
  FROM pg_catalog.pg_constraint con
  WHERE con.conrelid = 'public.project_files'::regclass
    AND con.conname = 'project_files_deletion_last_error_len_check'
    AND con.contype = 'c';

  IF NOT FOUND THEN
    ALTER TABLE public.project_files
      ADD CONSTRAINT project_files_deletion_last_error_len_check
      CHECK (deletion_last_error IS NULL OR char_length(deletion_last_error) <= 500);
  ELSIF v_check_valid IS NOT TRUE
     OR regexp_replace(lower(v_check_def), '[\s()]+|::text|::integer|pg_catalog\.', '', 'g')
        <> regexp_replace(lower('CHECK (deletion_last_error IS NULL OR char_length(deletion_last_error) <= 500)'), '[\s()]+|::text|::integer|pg_catalog\.', '', 'g')
  THEN
    RAISE EXCEPTION 'MIG-06 Phase 2 structural incompatibility on project_files_deletion_last_error_len_check: definition=% valid=%',
      v_check_def, v_check_valid
      USING ERRCODE = '55000';
  END IF;

  -- 3.12 Contrainte CHECK project_files_deletion_lease_token_check
  SELECT pg_catalog.pg_get_constraintdef(con.oid), con.convalidated
  INTO v_check_def, v_check_valid
  FROM pg_catalog.pg_constraint con
  WHERE con.conrelid = 'public.project_files'::regclass
    AND con.conname = 'project_files_deletion_lease_token_check'
    AND con.contype = 'c';

  IF NOT FOUND THEN
    ALTER TABLE public.project_files
      ADD CONSTRAINT project_files_deletion_lease_token_check
      CHECK (
        deletion_lease_token IS NULL
        OR char_length(btrim(deletion_lease_token)) BETWEEN 8 AND 128
      );
  ELSIF v_check_valid IS NOT TRUE
     OR regexp_replace(lower(v_check_def), '[\s()]+|::text|::integer|pg_catalog\.', '', 'g')
        <> regexp_replace(lower('CHECK (deletion_lease_token IS NULL OR char_length(btrim(deletion_lease_token)) >= 8 AND char_length(btrim(deletion_lease_token)) <= 128)'), '[\s()]+|::text|::integer|pg_catalog\.', '', 'g')
  THEN
    RAISE EXCEPTION 'MIG-06 Phase 2 structural incompatibility on project_files_deletion_lease_token_check: definition=% valid=%',
      v_check_def, v_check_valid
      USING ERRCODE = '55000';
  END IF;

  -- 3.13 Vérification complète post-extension des 34 colonnes de public.project_files
  IF (
    SELECT count(*)
    FROM pg_catalog.pg_attribute a
    WHERE a.attrelid = 'public.project_files'::regclass
      AND a.attnum > 0
      AND NOT a.attisdropped
  ) <> 34 THEN
    RAISE EXCEPTION 'MIG-06 Phase 2 post-extension verification failure on public.project_files: expected exactly 34 columns'
      USING ERRCODE = '55000';
  END IF;
END
$$;

CREATE INDEX IF NOT EXISTS idx_project_files_deletion_pending
  ON public.project_files (deletion_state, deletion_requested_at ASC)
  WHERE deletion_state = 'deletion_pending';

CREATE INDEX IF NOT EXISTS idx_project_files_project_active
  ON public.project_files (project_id, updated_at DESC)
  WHERE deletion_state = 'active';

CREATE INDEX IF NOT EXISTS idx_project_files_deletion_pending_lease
  ON public.project_files (deletion_state, deletion_lease_expires_at, deletion_requested_at ASC)
  WHERE deletion_state = 'deletion_pending';

-- Vérification de la définition exacte des 3 index partiels Phase 2 sur public.project_files
DO $$
DECLARE
  v_idx_mismatch text;
BEGIN
  WITH expected_pf_indexes(indexname, expected_unique, expected_cols, expected_desc_flags, expected_pred_norm) AS (
    VALUES
      (
        'idx_project_files_deletion_pending',
        false,
        ARRAY['deletion_state', 'deletion_requested_at']::text[],
        ARRAY[false, false]::boolean[],
        'deletion_state=''deletion_pending'''
      ),
      (
        'idx_project_files_project_active',
        false,
        ARRAY['project_id', 'updated_at']::text[],
        ARRAY[false, true]::boolean[],
        'deletion_state=''active'''
      ),
      (
        'idx_project_files_deletion_pending_lease',
        false,
        ARRAY['deletion_state', 'deletion_lease_expires_at', 'deletion_requested_at']::text[],
        ARRAY[false, false, false]::boolean[],
        'deletion_state=''deletion_pending'''
      )
  ),
  actual_pf_indexes AS (
    SELECT
      idx_cls.relname AS indexname,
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
      AND tbl_cls.relname = 'project_files'
      AND idx_cls.relname IN (
        'idx_project_files_deletion_pending',
        'idx_project_files_project_active',
        'idx_project_files_deletion_pending_lease'
      )
  ),
  diffs AS (
    SELECT
      format(
        'index=%s expected=(unique=%s,cols=%s,desc=%s,pred=%s) actual=(unique=%s,cols=%s,desc=%s,pred=%s)',
        e.indexname,
        e.expected_unique,
        array_to_string(e.expected_cols, ','),
        array_to_string(e.expected_desc_flags, ','),
        e.expected_pred_norm,
        COALESCE(a.actual_unique::text, 'MISSING'),
        COALESCE(array_to_string(a.actual_cols, ','), 'MISSING'),
        COALESCE(array_to_string(a.actual_desc_flags, ','), 'MISSING'),
        COALESCE(a.actual_pred_norm, 'NULL')
      ) AS diff_desc
    FROM expected_pf_indexes e
    LEFT JOIN actual_pf_indexes a ON a.indexname = e.indexname
    WHERE a.indexname IS NULL
       OR a.actual_unique IS DISTINCT FROM e.expected_unique
       OR a.actual_cols IS DISTINCT FROM e.expected_cols
       OR a.actual_desc_flags IS DISTINCT FROM e.expected_desc_flags
       OR a.actual_pred_norm IS DISTINCT FROM e.expected_pred_norm
  )
  SELECT string_agg(diff_desc, '; ' ORDER BY diff_desc)
  INTO v_idx_mismatch
  FROM diffs;

  IF v_idx_mismatch IS NOT NULL THEN
    RAISE EXCEPTION 'MIG-06 Phase 2 structural incompatibility on project_files Phase 2 index definitions: %', v_idx_mismatch
      USING ERRCODE = '55000';
  END IF;
END
$$;

-- Trigger `public.guard_project_file_immutability()` (`BEFORE INSERT OR UPDATE OR DELETE`)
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

  -- Invariant de suppression physique (applicable à TOUS les rôles, y compris service_role et ON DELETE CASCADE depuis public.projects) :
  -- 1. Un client (`authenticated`) ne peut JAMAIS supprimer physiquement (ni directement ni en cascade)
  --    une ligne `storage_file`, une ligne ayant un `storage_path`, ou une ligne dont `deletion_state <> 'active'`.
  -- 2. Même sous `service_role` (y compris lors d'un `ON DELETE CASCADE` depuis `public.projects`),
  --    une ligne `storage_file` non purgée (`deletion_state IN ('active', 'deletion_pending')`) ou une ligne
  --    en cours de réconciliation (`deletion_state = 'deletion_pending'`) ne peut JAMAIS être supprimée
  --    physiquement avant que la purge Storage ait abouti à l'état terminal `deleted`.
  -- 3. N'utilise jamais `pg_trigger_depth() > 0` afin d'interdire tout contournement par suppression en cascade.
  IF TG_OP = 'DELETE' THEN
    IF NOT public.is_service_role() THEN
      IF OLD.file_kind = 'storage_file'
         OR OLD.storage_path IS NOT NULL
         OR OLD.deletion_state IS DISTINCT FROM 'active'
      THEN
        RAISE EXCEPTION 'Forbidden: storage_file records must be deleted via the server endpoint /api/files/:id.'
          USING ERRCODE = '42501';
      END IF;

      RETURN OLD;
    END IF;

    IF (OLD.file_kind = 'storage_file' OR OLD.storage_path IS NOT NULL)
       AND OLD.deletion_state IS DISTINCT FROM 'deleted'
    THEN
      RAISE EXCEPTION 'Forbidden: unpurged storage_file record (deletion_state=%) cannot be physically deleted before Storage purge completes (deletion_state must be ''deleted'').', OLD.deletion_state
        USING ERRCODE = '42501';
    END IF;

    IF OLD.deletion_state = 'deletion_pending' THEN
      RAISE EXCEPTION 'Forbidden: project_file in deletion_pending state cannot be physically deleted before reconciliation completes.'
        USING ERRCODE = '42501';
    END IF;

    RETURN OLD;
  END IF;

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

  RETURN NEW;
END;
$$;

DO $$
DECLARE
  v_tg_fn oid;
  v_tg_type smallint;
  v_tg_enabled text;
BEGIN
  SELECT tg.tgfoid, tg.tgtype, tg.tgenabled::text
  INTO v_tg_fn, v_tg_type, v_tg_enabled
  FROM pg_catalog.pg_trigger tg
  WHERE tg.tgrelid = 'public.project_files'::regclass
    AND tg.tgname = 'trg_project_files_guard_immutability'
    AND NOT tg.tgisinternal;

  IF NOT FOUND THEN
    CREATE TRIGGER trg_project_files_guard_immutability
      BEFORE INSERT OR UPDATE OR DELETE ON public.project_files
      FOR EACH ROW
      EXECUTE FUNCTION public.guard_project_file_immutability();
  ELSIF v_tg_fn = to_regprocedure('public.guard_project_file_immutability()')
    AND v_tg_enabled = 'O'
    AND v_tg_type IN (23, 31)
  THEN
    -- Si le trigger est encore à l'état MIG-02 (BEFORE INSERT OR UPDATE, tgtype=23), on l'étend proprement à BEFORE INSERT OR UPDATE OR DELETE (tgtype=31)
    IF v_tg_type = 23 THEN
      DROP TRIGGER trg_project_files_guard_immutability ON public.project_files;
      CREATE TRIGGER trg_project_files_guard_immutability
        BEFORE INSERT OR UPDATE OR DELETE ON public.project_files
        FOR EACH ROW
        EXECUTE FUNCTION public.guard_project_file_immutability();
    END IF;
  ELSE
    RAISE EXCEPTION 'MIG-06 Phase 2 structural incompatibility on trigger trg_project_files_guard_immutability: fn=% tgtype=% enabled=%',
      COALESCE(v_tg_fn::regprocedure::text, 'NULL'), v_tg_type, v_tg_enabled
      USING ERRCODE = '55000';
  END IF;
END
$$;

-- 3.14 Les 4 RPC obligatoires de gestion des baux de suppression distribuée (`service_role` exclusivement)

-- (1/4) Acquisition atomique d'un bail de suppression sur un fichier (`FOR UPDATE`)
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

-- (2/4) Réservation atomique par lot pour les workers de réconciliation (`FOR UPDATE SKIP LOCKED`)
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

-- (3/4) Finalisation atomique conditionnée au jeton propriétaire (`deletion_pending -> deleted`)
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

-- (4/4) Enregistrement atomique d'échec/ambiguïté conditionné au jeton propriétaire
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
-- 4. SUPABASE STORAGE : BUCKET PRIVÉ `pdi-project-files`, PRIVILÈGES SQL &
--    4 POLITIQUES DURCIES SUR `storage.objects` (ZÉRO ÉTAT INTERMÉDIAIRE PERMISSIF)
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  v_unknown_storage_policies text;
  r RECORD;
  v_act_permissive text;
  v_act_roles text;
  v_act_cmd text;
  v_act_qual text;
  v_act_check text;
  v_storage_rls boolean;
  v_storage_relacl text;
  v_storage_owner text;
BEGIN
  IF to_regclass('storage.buckets') IS NULL OR to_regclass('storage.objects') IS NULL THEN
    RAISE EXCEPTION 'MIG-06 Phase 2 prerequisite failure: storage.buckets or storage.objects table is missing.'
      USING ERRCODE = '55000';
  END IF;

  -- 4.1 Provisionnement / alignement du bucket privé `pdi-project-files` (50 Mo, 13 types MIME canoniques)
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
  ON CONFLICT (id) DO UPDATE SET
    name = 'pdi-project-files',
    public = false,
    file_size_limit = 52428800,
    allowed_mime_types = EXCLUDED.allowed_mime_types;

  -- 4.2 Révocation des privilèges directs sur storage.objects (sans changement de propriétaire système)
  BEGIN
    EXECUTE 'REVOKE ALL ON TABLE storage.objects FROM PUBLIC, anon';
    EXECUTE 'REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON TABLE storage.objects FROM authenticated';
  EXCEPTION
    WHEN insufficient_privilege THEN
      RAISE WARNING 'MIG-06 Phase 2: insufficient_privilege to REVOKE table privileges on storage.objects (owned by supabase_storage_admin). Enforcing strict non-RLS privilege check and RLS mutation block.';
  END;

  -- 4.3 Vérification qu'aucune politique inconnue, ciblant PUBLIC/anon ou autorisant une mutation client n'existe sur storage.objects
  SELECT string_agg(format('%s (roles=%s, cmd=%s)', pol.policyname, pol.roles::text, pol.cmd), '; ' ORDER BY pol.policyname)
  INTO v_unknown_storage_policies
  FROM pg_catalog.pg_policies pol
  WHERE pol.schemaname = 'storage'
    AND pol.tablename = 'objects'
    AND (
      pol.policyname NOT IN (
        'pdi_storage_select_owner_or_super_admin',
        'pdi_storage_insert_owner_prefix_only',
        'pdi_storage_update_owner_prefix_only',
        'pdi_storage_delete_owner_or_super_admin'
      )
      OR (pol.cmd IN ('INSERT', 'UPDATE', 'DELETE', 'ALL') AND pol.roles && ARRAY['public', 'anon', 'authenticated']::name[])
      OR pol.roles && ARRAY['public', 'anon']::name[]
    );

  IF v_unknown_storage_policies IS NOT NULL THEN
    RAISE EXCEPTION 'MIG-06 Phase 2 security incompatibility on storage.objects: unexpected or client-permissive policy detected (preserved without deletion): %', v_unknown_storage_policies
      USING ERRCODE = '55000';
  END IF;

  -- 4.4 Création ou vérification de définition complète des 4 politiques durcies sur storage.objects
  FOR r IN
    SELECT *
    FROM (
      VALUES
        (
          'pdi_storage_select_owner_or_super_admin',
          'SELECT',
          '{authenticated}',
          $q$(bucket_id = 'pdi-project-files') AND (CASE WHEN (split_part(name, '/', 2) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') THEN public.is_project_member((split_part(name, '/', 2))::uuid) ELSE false END OR public.is_super_admin())$q$,
          NULL,
          $sql$
            CREATE POLICY pdi_storage_select_owner_or_super_admin
              ON storage.objects FOR SELECT TO authenticated
              USING (
                bucket_id = 'pdi-project-files'
                AND (
                  CASE
                    WHEN split_part(name, '/', 2) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                    THEN public.is_project_member((split_part(name, '/', 2))::uuid)
                    ELSE false
                  END
                  OR public.is_super_admin()
                )
              )
          $sql$
        ),
        (
          'pdi_storage_insert_owner_prefix_only',
          'INSERT',
          '{service_role}',
          NULL,
          $q$(bucket_id = 'pdi-project-files') AND public.is_service_role() AND (position('..' in name) = 0) AND (split_part(name, '/', 1) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') AND (split_part(name, '/', 2) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') AND (split_part(name, '/', 3) <> '') AND (split_part(name, '/', 4) = '') AND (split_part(name, '/', 3) ~* '^[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)*\.(json|pdf|zip|dxf|dwg|pcf|iso|stp|step|igs|iges|ifc|kml|kmz|txt|csv|png|jpg|jpeg|svg|webp)$') AND (split_part(name, '/', 3) !~* '\.(exe|dll|so|dylib|msi|apk|bat|cmd|sh|bash|ps1|vbs|vbe|js|jsx|ts|tsx|mjs|cjs|html|htm|xhtml|shtml|php|phtml|py|rb|pl|jar|war|com|scr|pif|hta|cpl|reg|inf|scf|lnk|jsp|asp|aspx|cgi|wasm)(\.|$)')$q$,
          $sql$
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
          $sql$
        ),
        (
          'pdi_storage_update_owner_prefix_only',
          'UPDATE',
          '{service_role}',
          $q$(bucket_id = 'pdi-project-files') AND public.is_service_role()$q$,
          $q$(bucket_id = 'pdi-project-files') AND public.is_service_role() AND (position('..' in name) = 0) AND (split_part(name, '/', 1) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') AND (split_part(name, '/', 2) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') AND (split_part(name, '/', 3) <> '') AND (split_part(name, '/', 4) = '') AND (split_part(name, '/', 3) ~* '^[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)*\.(json|pdf|zip|dxf|dwg|pcf|iso|stp|step|igs|iges|ifc|kml|kmz|txt|csv|png|jpg|jpeg|svg|webp)$') AND (split_part(name, '/', 3) !~* '\.(exe|dll|so|dylib|msi|apk|bat|cmd|sh|bash|ps1|vbs|vbe|js|jsx|ts|tsx|mjs|cjs|html|htm|xhtml|shtml|php|phtml|py|rb|pl|jar|war|com|scr|pif|hta|cpl|reg|inf|scf|lnk|jsp|asp|aspx|cgi|wasm)(\.|$)')$q$,
          $sql$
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
          $sql$
        ),
        (
          'pdi_storage_delete_owner_or_super_admin',
          'DELETE',
          '{service_role}',
          $q$(bucket_id = 'pdi-project-files') AND public.is_service_role()$q$,
          NULL,
          $sql$
            CREATE POLICY pdi_storage_delete_owner_or_super_admin
              ON storage.objects FOR DELETE TO service_role
              USING (
                bucket_id = 'pdi-project-files'
                AND public.is_service_role()
              )
          $sql$
        )
    ) AS sp(policyname, expected_cmd, expected_roles, expected_qual, expected_with_check, create_sql)
  LOOP
    SELECT pol.permissive, pol.roles::text, pol.cmd, pol.qual, pol.with_check
    INTO v_act_permissive, v_act_roles, v_act_cmd, v_act_qual, v_act_check
    FROM pg_catalog.pg_policies pol
    WHERE pol.schemaname = 'storage'
      AND pol.tablename = 'objects'
      AND pol.policyname = r.policyname;

    IF NOT FOUND THEN
      EXECUTE r.create_sql;
    ELSE
      IF v_act_permissive <> 'PERMISSIVE'
         OR v_act_roles <> r.expected_roles
         OR v_act_cmd <> r.expected_cmd
         OR (r.expected_qual IS NULL AND v_act_qual IS NOT NULL)
         OR (
           r.expected_qual IS NOT NULL
           AND regexp_replace(lower(COALESCE(v_act_qual, '')), '[\s()]+|::text|::uuid|public\.', '', 'g')
               <> regexp_replace(lower(r.expected_qual), '[\s()]+|::text|::uuid|public\.', '', 'g')
         )
         OR (r.expected_with_check IS NULL AND v_act_check IS NOT NULL)
         OR (
           r.expected_with_check IS NOT NULL
           AND regexp_replace(lower(COALESCE(v_act_check, '')), '[\s()]+|::text|::uuid|public\.', '', 'g')
               <> regexp_replace(lower(r.expected_with_check), '[\s()]+|::text|::uuid|public\.', '', 'g')
         )
      THEN
        RAISE EXCEPTION 'MIG-06 Phase 2 security incompatibility on storage.objects policy %: found roles=% cmd=% qual=% with_check=%',
          r.policyname, v_act_roles, v_act_cmd, COALESCE(v_act_qual, 'NULL'), COALESCE(v_act_check, 'NULL')
          USING ERRCODE = '55000';
      END IF;
    END IF;
  END LOOP;

  -- 4.5 Vérification stricte des privilèges effectifs sur storage.objects :
  --     - RLS activé sur storage.objects
  --     - Aucun privilège accordé à PUBLIC
  --     - Aucun privilège non protégé par RLS (TRUNCATE, TRIGGER, REFERENCES) accordé à anon ou authenticated
  SELECT
    c.relrowsecurity,
    COALESCE(array_to_string(c.relacl, ','), ''),
    pg_catalog.pg_get_userbyid(c.relowner)
  INTO v_storage_rls, v_storage_relacl, v_storage_owner
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'storage' AND c.relname = 'objects';

  IF v_storage_rls IS NOT TRUE THEN
    RAISE EXCEPTION 'MIG-06 Phase 2 security incompatibility: RLS is not enabled on storage.objects'
      USING ERRCODE = '55000';
  END IF;

  IF v_storage_relacl ~ '(^|,)=[^/]*[arwdDxt]' THEN
    RAISE EXCEPTION 'MIG-06 Phase 2 security incompatibility: PUBLIC role holds direct privileges on storage.objects (relacl=%)', v_storage_relacl
      USING ERRCODE = '55000';
  END IF;

  IF has_table_privilege('anon', 'storage.objects', 'TRUNCATE')
     OR has_table_privilege('anon', 'storage.objects', 'TRIGGER')
     OR has_table_privilege('anon', 'storage.objects', 'REFERENCES')
     OR has_table_privilege('authenticated', 'storage.objects', 'TRUNCATE')
     OR has_table_privilege('authenticated', 'storage.objects', 'TRIGGER')
     OR has_table_privilege('authenticated', 'storage.objects', 'REFERENCES')
  THEN
    RAISE EXCEPTION 'MIG-06 Phase 2 security incompatibility: dangerous non-RLS privilege (TRUNCATE, TRIGGER, or REFERENCES) granted to anon or authenticated on storage.objects'
      USING ERRCODE = '55000';
  END IF;
END
$$;

-- -----------------------------------------------------------------------------
-- 5. PROTECTION CIBLÉE DE `public.rls_auto_enable()`
--    - Vérifie l'existence, l'absence de surcharge, le type de retour `event_trigger`,
--      le propriétaire (`postgres` / `supabase_admin`), `SECURITY DEFINER`,
--      `search_path=pg_catalog`, le corps attendu et le trigger événementiel
--      `ensure_rls` actif sur `ddl_command_end`.
--    - Si le propriétaire, le corps, le search_path ou l'event trigger diffère
--      de l'état attendu, arrête immédiatement la transaction (`ERRCODE = '55000'`)
--      sans jamais réécrire silencieusement la fonction.
--    - Révoque uniquement `EXECUTE` de `PUBLIC`, `anon` et `authenticated`.
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  v_proc_count integer;
  v_proc_oid oid;
  v_owner text;
  v_rettype text;
  v_secdef boolean;
  v_config text[];
  v_prosrc text;
  v_proacl text;
  v_evt_enabled text;
  v_evt_event text;
BEGIN
  SELECT count(*)::integer
  INTO v_proc_count
  FROM pg_catalog.pg_proc p
  JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public'
    AND p.proname = 'rls_auto_enable';

  IF v_proc_count <> 1 OR to_regprocedure('public.rls_auto_enable()') IS NULL THEN
    RAISE EXCEPTION 'MIG-06 Phase 2 security incompatibility: public.rls_auto_enable() is missing or overloaded (found % function(s) named rls_auto_enable).', v_proc_count
      USING ERRCODE = '55000';
  END IF;

  v_proc_oid := to_regprocedure('public.rls_auto_enable()');

  SELECT
    pg_catalog.pg_get_userbyid(p.proowner),
    pg_catalog.format_type(p.prorettype, NULL),
    p.prosecdef,
    p.proconfig,
    p.prosrc,
    COALESCE(array_to_string(p.proacl, ','), '')
  INTO v_owner, v_rettype, v_secdef, v_config, v_prosrc, v_proacl
  FROM pg_catalog.pg_proc p
  WHERE p.oid = v_proc_oid;

  IF v_owner NOT IN ('postgres', 'supabase_admin') THEN
    RAISE EXCEPTION 'MIG-06 Phase 2 security incompatibility on public.rls_auto_enable(): unexpected owner % (expected postgres). Refusing to modify.', v_owner
      USING ERRCODE = '55000';
  END IF;

  IF v_rettype <> 'event_trigger' THEN
    RAISE EXCEPTION 'MIG-06 Phase 2 security incompatibility on public.rls_auto_enable(): unexpected return type % (expected event_trigger).', v_rettype
      USING ERRCODE = '55000';
  END IF;

  IF v_secdef IS NOT TRUE THEN
    RAISE EXCEPTION 'MIG-06 Phase 2 security incompatibility on public.rls_auto_enable(): expected SECURITY DEFINER (prosecdef=true).'
      USING ERRCODE = '55000';
  END IF;

  IF v_config IS NULL OR NOT (v_config @> ARRAY['search_path=pg_catalog']::text[]) THEN
    RAISE EXCEPTION 'MIG-06 Phase 2 security incompatibility on public.rls_auto_enable(): unexpected proconfig % (expected search_path=pg_catalog).', COALESCE(array_to_string(v_config, ','), 'NULL')
      USING ERRCODE = '55000';
  END IF;

  IF v_prosrc IS NULL
     OR v_prosrc !~* 'pg_event_trigger_ddl_commands'
     OR v_prosrc !~* 'ENABLE\s+ROW\s+LEVEL\s+SECURITY'
  THEN
    RAISE EXCEPTION 'MIG-06 Phase 2 security incompatibility on public.rls_auto_enable(): unexpected function body detected. Refusing to continue.'
      USING ERRCODE = '55000';
  END IF;

  SELECT evt.evtenabled::text, evt.evtevent::text
  INTO v_evt_enabled, v_evt_event
  FROM pg_catalog.pg_event_trigger evt
  WHERE evt.evtname = 'ensure_rls'
    AND evt.evtfoid = v_proc_oid;

  IF NOT FOUND OR v_evt_enabled = 'D' OR v_evt_event <> 'ddl_command_end' THEN
    RAISE EXCEPTION 'MIG-06 Phase 2 security incompatibility on public.rls_auto_enable(): event trigger ensure_rls is missing, disabled, or not bound to ddl_command_end (enabled=%, event=%).',
      COALESCE(v_evt_enabled, 'MISSING'), COALESCE(v_evt_event, 'MISSING')
      USING ERRCODE = '55000';
  END IF;

  -- Révocation ciblée de EXECUTE pour PUBLIC, anon et authenticated uniquement
  EXECUTE 'REVOKE EXECUTE ON FUNCTION public.rls_auto_enable() FROM PUBLIC, anon, authenticated';

  SELECT COALESCE(array_to_string(p.proacl, ','), '')
  INTO v_proacl
  FROM pg_catalog.pg_proc p
  WHERE p.oid = v_proc_oid;

  IF (v_proacl = '' OR v_proacl ~ '(^|,)=[^/]*X')
     OR pg_catalog.has_function_privilege('anon', v_proc_oid, 'EXECUTE')
     OR pg_catalog.has_function_privilege('authenticated', v_proc_oid, 'EXECUTE')
  THEN
    RAISE EXCEPTION 'MIG-06 Phase 2 security failure: EXECUTE privilege on public.rls_auto_enable() is still granted to PUBLIC, anon, or authenticated after REVOKE.'
      USING ERRCODE = '55000';
  END IF;
END
$$;

-- -----------------------------------------------------------------------------
-- 6. AUTO-VÉRIFICATION POST-MIGRATION INTÉGRALE AVANT COMMIT
--    Garantit qu'aucun état partiel ou divergent ne peut être validé.
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  v_policy_count integer;
  v_storage_policy_count integer;
  v_bucket_ok boolean;
  v_grant_mismatch text;
  v_rpc_mismatch text;
BEGIN
  -- 6.1 Exactement 55 politiques RLS sur les 17 tables public (38 MIG-02 + 16 sur les 5 tables Phase 1 + 1 feedback_select_admin_support_readonly)
  SELECT count(*)::integer
  INTO v_policy_count
  FROM pg_catalog.pg_policies pol
  WHERE pol.schemaname = 'public'
    AND pol.tablename IN (
      'profiles',
      'user_identity_mappings',
      'projects',
      'project_members',
      'project_files',
      'license_keys',
      'subscriptions',
      'payments',
      'connection_logs',
      'subscriber_usage',
      'audit_logs',
      'feedback',
      'payment_webhook_events',
      'app_settings',
      'commercial_visits',
      'notifications',
      'interactive_diagrams'
    );

  IF v_policy_count <> 55 THEN
    RAISE EXCEPTION 'MIG-06 Phase 2 final verification failure: expected exactly 55 public RLS policies across 17 tables, found %.', v_policy_count
      USING ERRCODE = '55000';
  END IF;

  -- 6.2 Vérification des grants effectifs sur les 5 nouvelles tables Phase 1
  --     (`notifications` : INSERT = false, UPDATE table global = false pour `authenticated`,
  --      et privilège de colonne UPDATE(read_at) = true uniquement)
  WITH expected_grants(tablename, auth_select, auth_insert, auth_update, auth_delete) AS (
    VALUES
      ('payment_webhook_events', true, false, false, false),
      ('app_settings', true, true, true, false),
      ('commercial_visits', true, false, false, false),
      ('notifications', true, false, false, false),
      ('interactive_diagrams', true, true, true, true)
  ),
  grant_diffs AS (
    SELECT
      e.tablename
    FROM expected_grants e
    JOIN pg_catalog.pg_class c ON c.relname = e.tablename
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
    WHERE (c.relacl IS NULL OR array_to_string(c.relacl, ',') ~ '(^|,)=[^/]*[arwdDxt]')
       OR has_table_privilege('anon', c.oid, 'SELECT')
       OR has_table_privilege('anon', c.oid, 'INSERT')
       OR has_table_privilege('anon', c.oid, 'UPDATE')
       OR has_table_privilege('anon', c.oid, 'DELETE')
       OR has_table_privilege('anon', c.oid, 'TRUNCATE')
       OR has_table_privilege('anon', c.oid, 'REFERENCES')
       OR has_table_privilege('anon', c.oid, 'TRIGGER')
       OR has_table_privilege('authenticated', c.oid, 'SELECT') IS DISTINCT FROM e.auth_select
       OR has_table_privilege('authenticated', c.oid, 'INSERT') IS DISTINCT FROM e.auth_insert
       OR has_table_privilege('authenticated', c.oid, 'UPDATE') IS DISTINCT FROM e.auth_update
       OR has_table_privilege('authenticated', c.oid, 'DELETE') IS DISTINCT FROM e.auth_delete
       OR has_table_privilege('authenticated', c.oid, 'TRUNCATE')
       OR has_table_privilege('authenticated', c.oid, 'REFERENCES')
       OR has_table_privilege('authenticated', c.oid, 'TRIGGER')
       OR NOT has_table_privilege('service_role', c.oid, 'SELECT')
       OR NOT has_table_privilege('service_role', c.oid, 'INSERT')
       OR NOT has_table_privilege('service_role', c.oid, 'UPDATE')
       OR NOT has_table_privilege('service_role', c.oid, 'DELETE')
  )
  SELECT string_agg(tablename, ', ' ORDER BY tablename)
  INTO v_grant_mismatch
  FROM grant_diffs;

  IF v_grant_mismatch IS NOT NULL THEN
    RAISE EXCEPTION 'MIG-06 Phase 2 final verification failure: table privilege mismatch on Phase 1 table(s): %', v_grant_mismatch
      USING ERRCODE = '55000';
  END IF;

  -- 6.2a Vérification stricte des privilèges de colonnes et ACL (relacl + attacl) sur public.notifications :
  --      - aucun UPDATE global sur la table pour authenticated ou anon
  --      - UPDATE autorisé uniquement sur la colonne read_at pour authenticated
  --      - UPDATE interdit sur id, recipient_user_id, actor_user_id, project_id, title, message, severity, metadata, created_at pour authenticated et anon
  --      - UPDATE autorisé sur toutes les colonnes pour service_role
  WITH expected_notif_col_privs(colname, auth_update_allowed) AS (
    VALUES
      ('id', false),
      ('recipient_user_id', false),
      ('actor_user_id', false),
      ('project_id', false),
      ('title', false),
      ('message', false),
      ('severity', false),
      ('read_at', true),
      ('metadata', false),
      ('created_at', false)
  ),
  actual_notif_cols AS (
    SELECT
      a.attname,
      a.attnum,
      a.attacl
    FROM pg_catalog.pg_attribute a
    WHERE a.attrelid = 'public.notifications'::regclass
      AND a.attnum > 0
      AND NOT a.attisdropped
  ),
  notif_col_diffs AS (
    SELECT
      COALESCE(ec.colname, a.attname) AS colname
    FROM expected_notif_col_privs ec
    FULL OUTER JOIN actual_notif_cols a
      ON a.attname = ec.colname
    WHERE ec.colname IS NULL
       OR a.attname IS NULL
       OR has_column_privilege('anon', 'public.notifications'::regclass, a.attnum, 'UPDATE')
       OR has_column_privilege('authenticated', 'public.notifications'::regclass, a.attnum, 'UPDATE') IS DISTINCT FROM ec.auth_update_allowed
       OR NOT has_column_privilege('service_role', 'public.notifications'::regclass, a.attnum, 'UPDATE')
       OR (a.attacl IS NOT NULL AND array_to_string(a.attacl, ',') ~ '(^|,)(=|anon=)[^/]*[arwdDxt]')
       OR (
         ec.auth_update_allowed = true
         AND (
           a.attacl IS NULL
           OR array_to_string(a.attacl, ',') !~ '(^|,)authenticated=[^/]*w'
           OR array_to_string(a.attacl, ',') ~ '(^|,)authenticated=[^/]*[ardDxt]'
         )
       )
       OR (
         ec.auth_update_allowed = false
         AND a.attacl IS NOT NULL
         AND array_to_string(a.attacl, ',') ~ '(^|,)authenticated=[^/]*w'
       )
  )
  SELECT string_agg(colname, ', ' ORDER BY colname)
  INTO v_grant_mismatch
  FROM notif_col_diffs;

  IF v_grant_mismatch IS NOT NULL
     OR (
       SELECT array_to_string(c.relacl, ',') ~ '(^|,)authenticated=[^/]*[awdDxt]'
       FROM pg_catalog.pg_class c
       WHERE c.oid = 'public.notifications'::regclass
     )
  THEN
    RAISE EXCEPTION 'MIG-06 Phase 2 final verification failure: column UPDATE privilege or ACL mismatch on public.notifications (columns: %)',
      COALESCE(v_grant_mismatch, 'table relacl contains write privilege for authenticated')
      USING ERRCODE = '55000';
  END IF;

  -- 6.2b Vérification de public.support_profiles_view (16 colonnes non sensibles, aucune colonne sensible, ACL strictes)
  IF to_regclass('public.support_profiles_view') IS NULL
     OR has_table_privilege('anon', 'public.support_profiles_view', 'SELECT')
     OR NOT has_table_privilege('authenticated', 'public.support_profiles_view', 'SELECT')
     OR has_table_privilege('authenticated', 'public.support_profiles_view', 'INSERT')
     OR has_table_privilege('authenticated', 'public.support_profiles_view', 'UPDATE')
     OR has_table_privilege('authenticated', 'public.support_profiles_view', 'DELETE')
     OR EXISTS (
       SELECT 1
       FROM pg_catalog.pg_attribute a
       WHERE a.attrelid = 'public.support_profiles_view'::regclass
         AND a.attnum > 0
         AND NOT a.attisdropped
         AND a.attname IN ('firebase_uid', 'payment_gateway', 'currency', 'photo_url', 'login_count', 'storage_used_kb')
     )
  THEN
    RAISE EXCEPTION 'MIG-06 Phase 2 final verification failure: public.support_profiles_view is missing, exposes sensitive columns, or has invalid privileges.'
      USING ERRCODE = '55000';
  END IF;

  -- 6.3 Vérification des 4 RPC de suppression distribuée (SECURITY DEFINER, search_path, ACL service_role uniquement)
  WITH expected_del_rpcs(sig, proname) AS (
    VALUES
      ('public.acquire_project_file_deletion_lease(uuid,uuid,text,integer)', 'acquire_project_file_deletion_lease'),
      ('public.claim_pending_project_file_deletion_batch(text,integer,integer,integer)', 'claim_pending_project_file_deletion_batch'),
      ('public.complete_project_file_deletion_lease(uuid,text)', 'complete_project_file_deletion_lease'),
      ('public.fail_project_file_deletion_lease(uuid,text,text)', 'fail_project_file_deletion_lease')
  ),
  rpc_diffs AS (
    SELECT d.sig
    FROM expected_del_rpcs d
    LEFT JOIN pg_catalog.pg_proc p ON p.oid = to_regprocedure(d.sig)
    WHERE p.oid IS NULL
       OR p.prosecdef IS NOT TRUE
       OR p.proconfig IS DISTINCT FROM ARRAY['search_path=pg_catalog, public, auth']::text[]
       OR (p.proacl IS NULL OR array_to_string(p.proacl, ',') ~ '(^|,)=[^/]*X')
       OR pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE')
       OR pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE')
       OR NOT pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE')
  )
  SELECT string_agg(sig, ', ' ORDER BY sig)
  INTO v_rpc_mismatch
  FROM rpc_diffs;

  IF v_rpc_mismatch IS NOT NULL THEN
    RAISE EXCEPTION 'MIG-06 Phase 2 final verification failure: deletion lease RPC configuration/ACL mismatch on: %', v_rpc_mismatch
      USING ERRCODE = '55000';
  END IF;

  -- 6.4 Vérification finale du bucket pdi-project-files et des 4 politiques sur storage.objects
  SELECT
    count(*) = 1
    AND bool_and(
      b.public = false
      AND b.file_size_limit = 52428800
      AND cardinality(b.allowed_mime_types) = 13
      AND b.allowed_mime_types @> ARRAY[
        'application/json','application/pdf','application/zip','application/dxf',
        'application/octet-stream','application/vnd.google-earth.kml+xml',
        'application/vnd.google-earth.kmz','text/plain','text/csv',
        'image/png','image/jpeg','image/svg+xml','image/webp'
      ]::text[]
      AND ARRAY[
        'application/json','application/pdf','application/zip','application/dxf',
        'application/octet-stream','application/vnd.google-earth.kml+xml',
        'application/vnd.google-earth.kmz','text/plain','text/csv',
        'image/png','image/jpeg','image/svg+xml','image/webp'
      ]::text[] @> b.allowed_mime_types
    )
  INTO v_bucket_ok
  FROM storage.buckets b
  WHERE b.id = 'pdi-project-files';

  IF v_bucket_ok IS NOT TRUE THEN
    RAISE EXCEPTION 'MIG-06 Phase 2 final verification failure: bucket pdi-project-files configuration is invalid.'
      USING ERRCODE = '55000';
  END IF;

  SELECT count(*)::integer
  INTO v_storage_policy_count
  FROM pg_catalog.pg_policies pol
  WHERE pol.schemaname = 'storage'
    AND pol.tablename = 'objects';

  IF v_storage_policy_count <> 4 THEN
    RAISE EXCEPTION 'MIG-06 Phase 2 final verification failure: expected exactly 4 policies on storage.objects, found %.', v_storage_policy_count
      USING ERRCODE = '55000';
  END IF;
END
$$;

COMMIT;
