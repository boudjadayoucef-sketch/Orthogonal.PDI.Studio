-- ============================================================================
-- MIG-06 FIX-04 : Correction P0 — Durcissement SECURITY DEFINER contre toute
--                 élévation via is_service_role() / current_user lors d'un
--                 appel RPC direct à public.list_support_accessible_profiles()
-- ============================================================================
-- Périmètre strict :
--   - Ne modifie et ne rejoue ni MIG-02 (20261123000100..20261123000300),
--     ni MIG-06 Phase 1 (20261128000100), ni MIG-06 Phase 2 (20261130000100),
--     ni MIG-06 FIX-03 (20261130000200).
--   - Corrige exclusivement le contrôle de rôle serveur dans :
--       * `public.list_support_accessible_profiles()` (SECURITY DEFINER)
--       * `public.support_profiles_view` (security_invoker = true, security_barrier = true)
--   - Cause P0 éliminée :
--       Sous `SECURITY DEFINER`, `current_user` prend la valeur du propriétaire
--       de la fonction (`postgres` / `supabase_admin`). Tout appel interne à une
--       fonction évaluant `current_user IN ('service_role', 'postgres', 'supabase_admin')`
--       (telle que la définition historique de `public.is_service_role()`) peut
--       retourner TRUE pour un appelant `authenticated` ordinaire invoquant
--       directement la RPC `SELECT * FROM public.list_support_accessible_profiles()`.
--   - Solution retenue :
--       Suppression de tout appel à `public.is_service_role()` et de toute
--       dépendance à `current_user` dans `public.list_support_accessible_profiles()`
--       et `public.support_profiles_view`.
--       L'accès serveur est désormais autorisé exclusivement lorsque le rôle JWT
--       authentifié vaut `'service_role'` (`auth.role() = 'service_role'`) ET
--       qu'aucun rôle PostgreSQL client (`authenticated` ou `anon`) n'est actif
--       dans la GUC `role` (`COALESCE(NULLIF(btrim(current_setting('role', true)), ''), 'none')
--       NOT IN ('authenticated', 'anon')`).
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- SECTION 1 — PRÉCONTRÔLES DE SÉCURITÉ
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  v_profiles_policy_count integer;
BEGIN
  IF to_regclass('public.profiles') IS NULL THEN
    RAISE EXCEPTION 'MIG-06 FIX-04 PRECHECK FAILED: table public.profiles is missing.'
      USING ERRCODE = '55000';
  END IF;

  IF to_regclass('public.support_profiles_view') IS NULL THEN
    RAISE EXCEPTION 'MIG-06 FIX-04 PRECHECK FAILED: view public.support_profiles_view is missing (MIG-06 FIX-03 prerequisite required).'
      USING ERRCODE = '55000';
  END IF;

  IF to_regprocedure('public.list_support_accessible_profiles()') IS NULL THEN
    RAISE EXCEPTION 'MIG-06 FIX-04 PRECHECK FAILED: function public.list_support_accessible_profiles() is missing (MIG-06 FIX-03 prerequisite required).'
      USING ERRCODE = '55000';
  END IF;

  IF to_regprocedure('public.is_admin_or_super_admin()') IS NULL
     OR to_regprocedure('public.is_super_admin()') IS NULL
     OR to_regprocedure('auth.uid()') IS NULL
     OR to_regprocedure('auth.role()') IS NULL THEN
    RAISE EXCEPTION 'MIG-06 FIX-04 PRECHECK FAILED: required auth/security functions (is_admin_or_super_admin / is_super_admin / auth.uid / auth.role) are missing.'
      USING ERRCODE = '55000';
  END IF;

  -- Vérifier que public.profiles conserve exactement ses 4 politiques RLS canoniques
  SELECT count(*)::integer
    INTO v_profiles_policy_count
  FROM pg_catalog.pg_policy pol
  WHERE pol.polrelid = 'public.profiles'::regclass
    AND pol.polname IN (
      'profiles_service_role_all',
      'profiles_select_self_or_super_admin',
      'profiles_insert_self_client_only',
      'profiles_update_self_presentation_only'
    );

  IF v_profiles_policy_count <> 4 THEN
    RAISE EXCEPTION 'MIG-06 FIX-04 PRECHECK FAILED: expected the 4 canonical RLS policies on public.profiles, found %.',
      v_profiles_policy_count
      USING ERRCODE = '55000';
  END IF;
END
$$;

-- ----------------------------------------------------------------------------
-- SECTION 2 — DURCISSEMENT DE public.list_support_accessible_profiles()
--             SANS DÉPENDANCE À is_service_role() NI À current_user
-- ----------------------------------------------------------------------------
-- Justification du maintien de SECURITY DEFINER :
--   `public.profiles` est protégée par `FORCE ROW LEVEL SECURITY` avec pour seule
--   politique SELECT authentifiée `profiles_select_self_or_super_admin`
--   (`id = auth.uid() OR public.is_super_admin()`), afin qu'un administrateur
--   Support (`role = 'admin'`) ne puisse jamais interroger directement
--   `public.profiles` ni lire ses 6 colonnes sensibles.
--   `public.list_support_accessible_profiles()` doit donc demeurer `SECURITY DEFINER`
--   pour lire les 16 colonnes non sensibles de `public.profiles` au profit d'un
--   Support/Admin actif et confirmé (`public.is_admin_or_super_admin()`), mais
--   son filtre `WHERE` ne doit jamais faire confiance à `current_user` (qui vaut
--   le propriétaire `postgres` sous `SECURITY DEFINER`).
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.list_support_accessible_profiles()
RETURNS TABLE (
  id uuid,
  email text,
  name text,
  display_name text,
  company text,
  country text,
  country_code character(2),
  city text,
  role text,
  account_type text,
  subscription_plan text,
  status text,
  projects_count integer,
  last_login_at timestamptz,
  created_at timestamptz,
  updated_at timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $$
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
  FROM public.profiles AS p
  WHERE p.id = auth.uid()
     OR public.is_admin_or_super_admin()
     OR (
       auth.role() = 'service_role'
       AND COALESCE(NULLIF(btrim(current_setting('role', true)), ''), 'none') NOT IN ('authenticated', 'anon')
     );
$$;

REVOKE ALL ON FUNCTION public.list_support_accessible_profiles() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.list_support_accessible_profiles() TO authenticated, service_role;

-- ----------------------------------------------------------------------------
-- SECTION 3 — ALIGNEMENT DE public.support_profiles_view
--             (security_invoker = true, security_barrier = true)
-- ----------------------------------------------------------------------------

CREATE OR REPLACE VIEW public.support_profiles_view
WITH (security_invoker = true, security_barrier = true)
AS
SELECT
  p.id,
  p.email,
  p.name,
  p.display_name,
  p.company,
  p.country,
  p.country_code::character(2) AS country_code,
  p.city,
  p.role,
  p.account_type,
  p.subscription_plan,
  p.status,
  p.projects_count,
  p.last_login_at,
  p.created_at,
  p.updated_at
FROM public.list_support_accessible_profiles() AS p
WHERE p.id = auth.uid()
   OR public.is_admin_or_super_admin()
   OR (
     auth.role() = 'service_role'
     AND COALESCE(NULLIF(btrim(current_setting('role', true)), ''), 'none') NOT IN ('authenticated', 'anon')
   );

REVOKE ALL ON TABLE public.support_profiles_view FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.support_profiles_view TO authenticated, service_role;

-- ----------------------------------------------------------------------------
-- SECTION 4 — AUTO-VÉRIFICATION TRANSACTIONNELLE STRICTE AVANT COMMIT
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  v_reloptions text[];
  v_security_definer_view_count integer;
  v_col_mismatch text;
  v_sensitive_exposed integer;
  v_fn_oid oid;
  v_fn_secdef boolean;
  v_fn_volatile "char";
  v_fn_config text[];
  v_fn_def text;
  v_view_def text;
  v_profiles_policies text[];
BEGIN
  -- 4.1 Vérifier que support_profiles_view conserve security_invoker=true ET security_barrier=true
  SELECT coalesce(c.reloptions, ARRAY[]::text[])
    INTO v_reloptions
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public'
    AND c.relname = 'support_profiles_view'
    AND c.relkind = 'v';

  IF NOT ('security_invoker=true' = ANY(v_reloptions)) THEN
    RAISE EXCEPTION 'MIG-06 FIX-04 VERIFICATION FAILED: public.support_profiles_view does not have security_invoker=true (reloptions=%).',
      v_reloptions
      USING ERRCODE = '55000';
  END IF;

  IF NOT ('security_barrier=true' = ANY(v_reloptions)) THEN
    RAISE EXCEPTION 'MIG-06 FIX-04 VERIFICATION FAILED: public.support_profiles_view does not have security_barrier=true (reloptions=%).',
      v_reloptions
      USING ERRCODE = '55000';
  END IF;

  -- 4.2 Vérifier l'absence totale de vue security_definer_view dans le schéma public
  SELECT count(*)::integer
    INTO v_security_definer_view_count
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public'
    AND c.relkind = 'v'
    AND NOT ('security_invoker=true' = ANY(coalesce(c.reloptions, ARRAY[]::text[]))
             OR 'security_invoker=1' = ANY(coalesce(c.reloptions, ARRAY[]::text[]))
             OR 'security_invoker=on' = ANY(coalesce(c.reloptions, ARRAY[]::text[])));

  IF v_security_definer_view_count <> 0 THEN
    RAISE EXCEPTION 'MIG-06 FIX-04 VERIFICATION FAILED: % view(s) in schema public still trigger security_definer_view.',
      v_security_definer_view_count
      USING ERRCODE = '55000';
  END IF;

  -- 4.3 Vérifier la liste exacte des 16 colonnes non sensibles et l'absence des 6 colonnes sensibles
  WITH expected_cols(attnum, col_name) AS (
    VALUES
      (1, 'id'),
      (2, 'email'),
      (3, 'name'),
      (4, 'display_name'),
      (5, 'company'),
      (6, 'country'),
      (7, 'country_code'),
      (8, 'city'),
      (9, 'role'),
      (10, 'account_type'),
      (11, 'subscription_plan'),
      (12, 'status'),
      (13, 'projects_count'),
      (14, 'last_login_at'),
      (15, 'created_at'),
      (16, 'updated_at')
  ),
  actual_cols AS (
    SELECT
      row_number() OVER (ORDER BY a.attnum)::integer AS attnum,
      a.attname::text AS col_name
    FROM pg_catalog.pg_attribute a
    WHERE a.attrelid = 'public.support_profiles_view'::regclass
      AND a.attnum > 0
      AND NOT a.attisdropped
  )
  SELECT string_agg(
    format('pos=%s expected=%s actual=%s', coalesce(e.attnum, a.attnum), coalesce(e.col_name, '<none>'), coalesce(a.col_name, '<none>')),
    '; '
  )
  INTO v_col_mismatch
  FROM expected_cols e
  FULL OUTER JOIN actual_cols a ON a.attnum = e.attnum
  WHERE e.col_name IS DISTINCT FROM a.col_name;

  IF v_col_mismatch IS NOT NULL THEN
    RAISE EXCEPTION 'MIG-06 FIX-04 VERIFICATION FAILED: support_profiles_view columns mismatch: %',
      v_col_mismatch
      USING ERRCODE = '55000';
  END IF;

  SELECT count(*)::integer
    INTO v_sensitive_exposed
  FROM pg_catalog.pg_attribute a
  WHERE a.attrelid = 'public.support_profiles_view'::regclass
    AND a.attnum > 0
    AND NOT a.attisdropped
    AND a.attname IN (
      'firebase_uid',
      'payment_gateway',
      'currency',
      'photo_url',
      'login_count',
      'storage_used_kb'
    );

  IF v_sensitive_exposed <> 0 THEN
    RAISE EXCEPTION 'MIG-06 FIX-04 VERIFICATION FAILED: sensitive column(s) exposed in public.support_profiles_view.'
      USING ERRCODE = '55000';
  END IF;

  -- 4.4 Vérifier les privilèges de public.support_profiles_view
  IF has_table_privilege('anon', 'public.support_profiles_view', 'SELECT')
     OR has_table_privilege('public', 'public.support_profiles_view', 'SELECT') THEN
    RAISE EXCEPTION 'MIG-06 FIX-04 VERIFICATION FAILED: anon or PUBLIC still has SELECT on public.support_profiles_view.'
      USING ERRCODE = '55000';
  END IF;

  IF NOT has_table_privilege('authenticated', 'public.support_profiles_view', 'SELECT')
     OR NOT has_table_privilege('service_role', 'public.support_profiles_view', 'SELECT') THEN
    RAISE EXCEPTION 'MIG-06 FIX-04 VERIFICATION FAILED: authenticated or service_role lacks SELECT on public.support_profiles_view.'
      USING ERRCODE = '55000';
  END IF;

  IF has_table_privilege('authenticated', 'public.support_profiles_view', 'INSERT')
     OR has_table_privilege('authenticated', 'public.support_profiles_view', 'UPDATE')
     OR has_table_privilege('authenticated', 'public.support_profiles_view', 'DELETE') THEN
    RAISE EXCEPTION 'MIG-06 FIX-04 VERIFICATION FAILED: authenticated has write privileges on public.support_profiles_view.'
      USING ERRCODE = '55000';
  END IF;

  -- 4.5 Vérifier le durcissement de public.list_support_accessible_profiles()
  --     et l'absence totale d'appel à is_service_role() ou current_user
  v_fn_oid := to_regprocedure('public.list_support_accessible_profiles()');
  IF v_fn_oid IS NULL THEN
    RAISE EXCEPTION 'MIG-06 FIX-04 VERIFICATION FAILED: function public.list_support_accessible_profiles() is missing.'
      USING ERRCODE = '55000';
  END IF;

  SELECT p.prosecdef, p.provolatile, coalesce(p.proconfig, ARRAY[]::text[]), pg_catalog.pg_get_functiondef(p.oid)
    INTO v_fn_secdef, v_fn_volatile, v_fn_config, v_fn_def
  FROM pg_catalog.pg_proc p
  WHERE p.oid = v_fn_oid;

  IF v_fn_secdef IS DISTINCT FROM true
     OR v_fn_volatile IS DISTINCT FROM 's'
     OR NOT ('search_path=pg_catalog, public, auth' = ANY(v_fn_config)) THEN
    RAISE EXCEPTION 'MIG-06 FIX-04 VERIFICATION FAILED: public.list_support_accessible_profiles() invalid security attributes (secdef=%, volatile=%, config=%).',
      v_fn_secdef, v_fn_volatile, v_fn_config
      USING ERRCODE = '55000';
  END IF;

  IF lower(v_fn_def) ~ '\mis_service_role\M' OR lower(v_fn_def) ~ '\mcurrent_user\M' THEN
    RAISE EXCEPTION 'MIG-06 FIX-04 VERIFICATION FAILED: public.list_support_accessible_profiles() still references is_service_role() or current_user.'
      USING ERRCODE = '55000';
  END IF;

  IF lower(v_fn_def) !~ 'auth\.role\(\)\s*=\s*''service_role''' THEN
    RAISE EXCEPTION 'MIG-06 FIX-04 VERIFICATION FAILED: public.list_support_accessible_profiles() lacks explicit auth.role() = ''service_role'' guard.'
      USING ERRCODE = '55000';
  END IF;

  v_view_def := pg_catalog.pg_get_viewdef('public.support_profiles_view'::regclass, true);
  IF lower(v_view_def) ~ '\mis_service_role\M' OR lower(v_view_def) ~ '\mcurrent_user\M' THEN
    RAISE EXCEPTION 'MIG-06 FIX-04 VERIFICATION FAILED: public.support_profiles_view still references is_service_role() or current_user.'
      USING ERRCODE = '55000';
  END IF;

  IF has_function_privilege('anon', v_fn_oid, 'EXECUTE')
     OR EXISTS (
       SELECT 1
       FROM aclexplode(coalesce((SELECT proacl FROM pg_catalog.pg_proc WHERE oid = v_fn_oid), acldefault('f', (SELECT proowner FROM pg_catalog.pg_proc WHERE oid = v_fn_oid)))) acl
       WHERE acl.grantee = 0 AND acl.privilege_type = 'EXECUTE'
     ) THEN
    RAISE EXCEPTION 'MIG-06 FIX-04 VERIFICATION FAILED: PUBLIC or anon still has EXECUTE on public.list_support_accessible_profiles().'
      USING ERRCODE = '55000';
  END IF;

  IF NOT has_function_privilege('authenticated', v_fn_oid, 'EXECUTE')
     OR NOT has_function_privilege('service_role', v_fn_oid, 'EXECUTE') THEN
    RAISE EXCEPTION 'MIG-06 FIX-04 VERIFICATION FAILED: authenticated or service_role lacks EXECUTE on public.list_support_accessible_profiles().'
      USING ERRCODE = '55000';
  END IF;

  -- 4.6 Vérifier qu'aucun accès direct plus large à public.profiles n'a été ajouté
  SELECT array_agg(pol.polname::text ORDER BY pol.polname)
    INTO v_profiles_policies
  FROM pg_catalog.pg_policy pol
  WHERE pol.polrelid = 'public.profiles'::regclass;

  IF v_profiles_policies IS DISTINCT FROM ARRAY[
    'profiles_insert_self_client_only',
    'profiles_select_self_or_super_admin',
    'profiles_service_role_all',
    'profiles_update_self_presentation_only'
  ]::text[] THEN
    RAISE EXCEPTION 'MIG-06 FIX-04 VERIFICATION FAILED: public.profiles RLS policies were altered: %',
      v_profiles_policies
      USING ERRCODE = '55000';
  END IF;
END
$$;

COMMIT;
