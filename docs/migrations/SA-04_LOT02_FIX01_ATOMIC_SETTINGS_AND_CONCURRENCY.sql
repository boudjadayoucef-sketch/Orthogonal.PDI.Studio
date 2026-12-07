-- =============================================================================
-- ORTHOGONAL PD&I STUDIO — SA-04 LOT 02 FIX-01 R4 (WORKFLOW 4.3)
-- Migration additive : Atomicité PostgreSQL Settings/Audit & Concurrence Optimiste
-- Version R4 Hardened (PostgreSQL 17 compliant, strict ACL & exception-free JSONB validation)
-- =============================================================================
-- Portée stricte (ADDITIVE ONLY) :
--   - Ne modifie et ne rejoue aucune migration historique (MIG-02, MIG-06, SA-03).
--   - Ne modifie pas les colonnes ni les politiques RLS de `public.app_settings`
--     ni de `public.audit_logs`.
--   - Ajoute la RPC atomique `public.sa04_update_app_setting_atomic(...)` exécutant
--     dans UNE SEULE TRANSACTION PostgreSQL :
--       1. Vérification stricte du rôle `service_role` (JWT + GUC).
--       2. Vérification autoritative de l'acteur dans `public.profiles` (`super_admin` + `active`)
--          et `auth.users` (`email_confirmed_at IS NOT NULL`).
--       3. Whitelist de clé (`country_restrictions`), `is_public = true`, validation SQL stricte.
--       4. Verrou transactionnel exclusif (`pg_advisory_xact_lock` + `SELECT ... FOR UPDATE`)
--          et contrôle de concurrence optimiste -> `409 Conflict` (`settings/version-conflict`).
--       5. Écriture de `public.app_settings` et insertion obligatoire de `public.audit_logs`
--          dans la même transaction (tout échec d'audit provoque un ROLLBACK natif).
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. PRÉCONTRÔLES DE SCHÉMA REQUIS
-- -----------------------------------------------------------------------------
DO $$
BEGIN
  IF to_regclass('public.app_settings') IS NULL THEN
    RAISE EXCEPTION 'SA-04 FIX-01 R4 PRECHECK FAILED: table public.app_settings is missing.'
      USING ERRCODE = '55000';
  END IF;

  IF to_regclass('public.audit_logs') IS NULL THEN
    RAISE EXCEPTION 'SA-04 FIX-01 R4 PRECHECK FAILED: table public.audit_logs is missing.'
      USING ERRCODE = '55000';
  END IF;

  IF to_regclass('public.profiles') IS NULL THEN
    RAISE EXCEPTION 'SA-04 FIX-01 R4 PRECHECK FAILED: table public.profiles is missing.'
      USING ERRCODE = '55000';
  END IF;

  IF to_regclass('auth.users') IS NULL OR to_regprocedure('auth.role()') IS NULL THEN
    RAISE EXCEPTION 'SA-04 FIX-01 R4 PRECHECK FAILED: auth.users or auth.role() is missing.'
      USING ERRCODE = '55000';
  END IF;
END
$$;

-- -----------------------------------------------------------------------------
-- 2. RPC TRANSACTIONNELLE ATOMIQUE : MISE À JOUR `app_settings` + AUDIT OBLIGATOIRE
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.sa04_update_app_setting_atomic(
  p_actor_user_id uuid,
  p_key text,
  p_value jsonb,
  p_is_public boolean DEFAULT true,
  p_reason text DEFAULT NULL,
  p_expected_updated_at timestamptz DEFAULT NULL,
  p_expected_value jsonb DEFAULT NULL,
  p_expected_is_public boolean DEFAULT NULL,
  p_expect_absent boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $$
DECLARE
  v_now timestamptz := now();
  v_key text := btrim(COALESCE(p_key, ''));
  v_clean_reason text := NULLIF(left(btrim(COALESCE(p_reason, '')), 300), '');
  v_actor_confirmed timestamptz;
  v_actor_profile public.profiles%ROWTYPE;
  v_existing public.app_settings%ROWTYPE;
  v_has_existing boolean := false;
  v_saved public.app_settings%ROWTYPE;
  v_audit_id uuid;
  v_audit_created_at timestamptz;
  v_prev_source_status text;
  v_prev_countries jsonb := '[]'::jsonb;
  v_has_prev_countries boolean := false;
  v_next_countries jsonb;
  v_country_elem jsonb;
  v_c_code text;
  v_c_name text;
  v_c_flag text;
  v_c_phone text;
  v_c_currency text;
  v_c_symbol text;
  v_c_gateway text;
  v_c_allowed boolean;
  v_c_cities jsonb;
  v_city_elem jsonb;
  v_city_val text;
  v_seen_codes text[] := ARRAY[]::text[];
  v_seen_cities text[] := ARRAY[]::text[];
  v_prev_allowed_count integer := NULL;
  v_prev_total_count integer := NULL;
  v_next_allowed_count integer := 0;
  v_next_total_count integer := 0;
  v_toggled_codes text[] := ARRAY[]::text[];
  v_added_codes text[] := ARRAY[]::text[];
  v_removed_codes text[] := ARRAY[]::text[];
  v_metadata jsonb;
  v_extra_keys text[];
BEGIN
  -- 1. Garde stricte service_role sans dépendance à public.is_service_role() ni current_user
  IF auth.role() IS DISTINCT FROM 'service_role'
     OR COALESCE(NULLIF(btrim(current_setting('role', true)), ''), 'none') IN ('authenticated', 'anon')
  THEN
    RAISE EXCEPTION 'Forbidden: sa04_update_app_setting_atomic is strictly restricted to service_role.'
      USING ERRCODE = '42501';
  END IF;

  -- 2. Validation stricte de l'acteur Super Admin actif & email confirmé
  IF p_actor_user_id IS NULL THEN
    RETURN jsonb_build_object(
      'ok', false,
      'statusCode', 403,
      'code', 'admin/unverified-actor-session',
      'error', 'Forbidden: Verified active super_admin actor session required.'
    );
  END IF;

  SELECT u.email_confirmed_at INTO v_actor_confirmed
  FROM auth.users u
  WHERE u.id = p_actor_user_id;

  SELECT * INTO v_actor_profile
  FROM public.profiles
  WHERE id = p_actor_user_id;

  IF NOT FOUND
     OR v_actor_confirmed IS NULL
     OR v_actor_profile.role <> 'super_admin'
     OR v_actor_profile.status <> 'active'
  THEN
    RETURN jsonb_build_object(
      'ok', false,
      'statusCode', 403,
      'code', 'admin/unverified-actor-session',
      'error', 'Forbidden: Verified active super_admin session required.'
    );
  END IF;

  -- 3. Whitelist stricte des clés SA-04
  IF v_key <> 'country_restrictions' THEN
    RETURN jsonb_build_object(
      'ok', false,
      'statusCode', 400,
      'code', 'settings/unsupported-setting-key',
      'error', format('Setting key ''%s'' is not in the SA-04 whitelist.', COALESCE(NULLIF(v_key, ''), '(empty)'))
    );
  END IF;

  -- `country_restrictions` doit toujours être exposé publiquement pour l'inscription/commandes
  IF p_is_public IS DISTINCT FROM true THEN
    RETURN jsonb_build_object(
      'ok', false,
      'statusCode', 400,
      'code', 'settings/invalid-is-public',
      'error', 'Setting ''country_restrictions'' must remain public (isPublic: true).'
    );
  END IF;

  -- 4. Validation structurelle SQL en profondeur de `p_value` (FIX B : branches séquentielles sans exception)
  IF p_value IS NULL OR jsonb_typeof(p_value) <> 'object' THEN
    RETURN jsonb_build_object(
      'ok', false,
      'statusCode', 400,
      'code', 'settings/invalid-payload',
      'error', 'country_restrictions value must be a JSON object.'
    );
  END IF;

  SELECT array_agg(k) INTO v_extra_keys
  FROM jsonb_object_keys(p_value) AS k
  WHERE k NOT IN ('version', 'countries');

  IF v_extra_keys IS NOT NULL AND array_length(v_extra_keys, 1) > 0 THEN
    RETURN jsonb_build_object(
      'ok', false,
      'statusCode', 400,
      'code', 'settings/invalid-payload',
      'error', format('country_restrictions value contains unsupported properties: %s', v_extra_keys::text)
    );
  END IF;

  -- Validation stricte de version (nombre JSON 1 uniquement, rejet chaînes, décimaux, booléens, etc.)
  IF NOT (p_value ? 'version') THEN
    RETURN jsonb_build_object('ok', false, 'statusCode', 400, 'code', 'settings/invalid-payload', 'error', 'country_restrictions.version is missing.');
  END IF;
  IF jsonb_typeof(p_value -> 'version') <> 'number' THEN
    RETURN jsonb_build_object('ok', false, 'statusCode', 400, 'code', 'settings/invalid-payload', 'error', 'country_restrictions.version must be a JSON number.');
  END IF;
  IF (p_value -> 'version')::numeric <> 1::numeric OR (p_value -> 'version')::numeric <> trunc((p_value -> 'version')::numeric) THEN
    RETURN jsonb_build_object('ok', false, 'statusCode', 400, 'code', 'settings/invalid-payload', 'error', 'country_restrictions.version must strictly equal integer 1.');
  END IF;

  IF NOT (p_value ? 'countries') THEN
    RETURN jsonb_build_object('ok', false, 'statusCode', 400, 'code', 'settings/invalid-payload', 'error', 'country_restrictions.countries is missing.');
  END IF;
  IF jsonb_typeof(p_value -> 'countries') <> 'array' THEN
    RETURN jsonb_build_object('ok', false, 'statusCode', 400, 'code', 'settings/invalid-payload', 'error', 'country_restrictions.countries must be a JSON array.');
  END IF;
  IF jsonb_array_length(p_value -> 'countries') = 0 OR jsonb_array_length(p_value -> 'countries') > 250 THEN
    RETURN jsonb_build_object('ok', false, 'statusCode', 400, 'code', 'settings/invalid-payload', 'error', 'country_restrictions.countries must be a non-empty array (max 250 entries).');
  END IF;

  v_next_countries := p_value -> 'countries';

  FOR v_country_elem IN
    SELECT elem FROM jsonb_array_elements(v_next_countries) AS elem
  LOOP
    IF jsonb_typeof(v_country_elem) <> 'object' THEN
      RETURN jsonb_build_object(
        'ok', false,
        'statusCode', 400,
        'code', 'settings/invalid-payload',
        'error', 'Each country entry must be a JSON object.'
      );
    END IF;

    SELECT array_agg(k) INTO v_extra_keys
    FROM jsonb_object_keys(v_country_elem) AS k
    WHERE k NOT IN ('code', 'name', 'flag', 'phoneCode', 'currency', 'currencySymbol', 'paymentGateway', 'allowed', 'defaultCities');

    -- code
    IF NOT (v_country_elem ? 'code') OR jsonb_typeof(v_country_elem -> 'code') <> 'string' THEN
      RETURN jsonb_build_object('ok', false, 'statusCode', 400, 'code', 'settings/invalid-payload', 'error', 'Country entry requires a string code property.');
    END IF;
    v_c_code := btrim(v_country_elem ->> 'code');

    IF v_extra_keys IS NOT NULL AND array_length(v_extra_keys, 1) > 0 THEN
      RETURN jsonb_build_object(
        'ok', false,
        'statusCode', 400,
        'code', 'settings/invalid-payload',
        'error', format('Country ''%s'' contains unsupported properties: %s', v_c_code, v_extra_keys::text)
      );
    END IF;

    IF v_c_code !~ '^[A-Z]{2}$' THEN
      RETURN jsonb_build_object(
        'ok', false,
        'statusCode', 400,
        'code', 'settings/invalid-payload',
        'error', format('Invalid uppercase ISO alpha-2 country code: ''%s''.', v_c_code)
      );
    END IF;

    IF v_c_code = ANY(v_seen_codes) THEN
      RETURN jsonb_build_object(
        'ok', false,
        'statusCode', 400,
        'code', 'settings/invalid-payload',
        'error', format('Duplicate ISO country code ''%s'' is not allowed.', v_c_code)
      );
    END IF;
    v_seen_codes := array_append(v_seen_codes, v_c_code);

    -- name
    IF NOT (v_country_elem ? 'name') OR jsonb_typeof(v_country_elem -> 'name') <> 'string' OR btrim(v_country_elem ->> 'name') = '' THEN
      RETURN jsonb_build_object('ok', false, 'statusCode', 400, 'code', 'settings/invalid-payload', 'error', format('Country ''%s'' requires a valid non-empty string name.', v_c_code));
    END IF;

    -- flag
    IF NOT (v_country_elem ? 'flag') OR jsonb_typeof(v_country_elem -> 'flag') <> 'string' OR btrim(v_country_elem ->> 'flag') = '' THEN
      RETURN jsonb_build_object('ok', false, 'statusCode', 400, 'code', 'settings/invalid-payload', 'error', format('Country ''%s'' requires a valid non-empty string flag.', v_c_code));
    END IF;

    -- phoneCode
    IF NOT (v_country_elem ? 'phoneCode') OR jsonb_typeof(v_country_elem -> 'phoneCode') <> 'string' OR (v_country_elem ->> 'phoneCode') !~ '^\+[0-9]{1,6}$' THEN
      RETURN jsonb_build_object('ok', false, 'statusCode', 400, 'code', 'settings/invalid-payload', 'error', format('Country ''%s'' requires a valid phoneCode string (e.g. +213).', v_c_code));
    END IF;

    -- currency
    IF NOT (v_country_elem ? 'currency') OR jsonb_typeof(v_country_elem -> 'currency') <> 'string' OR (v_country_elem ->> 'currency') NOT IN ('DZD', 'EUR', 'USD') THEN
      RETURN jsonb_build_object('ok', false, 'statusCode', 400, 'code', 'settings/invalid-payload', 'error', format('Country ''%s'' requires currency to be DZD, EUR, or USD.', v_c_code));
    END IF;
    v_c_currency := v_country_elem ->> 'currency';

    -- currencySymbol
    IF NOT (v_country_elem ? 'currencySymbol') OR jsonb_typeof(v_country_elem -> 'currencySymbol') <> 'string' OR btrim(v_country_elem ->> 'currencySymbol') = '' THEN
      RETURN jsonb_build_object('ok', false, 'statusCode', 400, 'code', 'settings/invalid-payload', 'error', format('Country ''%s'' requires a valid non-empty currencySymbol.', v_c_code));
    END IF;

    -- paymentGateway
    IF NOT (v_country_elem ? 'paymentGateway') OR jsonb_typeof(v_country_elem -> 'paymentGateway') <> 'string' OR (v_country_elem ->> 'paymentGateway') NOT IN ('slickpay_baridimob', 'paddle') THEN
      RETURN jsonb_build_object('ok', false, 'statusCode', 400, 'code', 'settings/invalid-payload', 'error', format('Country ''%s'' requires paymentGateway to be slickpay_baridimob or paddle.', v_c_code));
    END IF;
    v_c_gateway := v_country_elem ->> 'paymentGateway';

    -- Consistency gateway <-> currency
    IF (v_c_gateway = 'slickpay_baridimob' AND v_c_currency <> 'DZD')
       OR (v_c_gateway = 'paddle' AND v_c_currency = 'DZD')
    THEN
      RETURN jsonb_build_object(
        'ok', false,
        'statusCode', 400,
        'code', 'settings/invalid-payload',
        'error', format('Country ''%s'' has inconsistent paymentGateway and currency.', v_c_code)
      );
    END IF;

    -- allowed
    IF NOT (v_country_elem ? 'allowed') OR jsonb_typeof(v_country_elem -> 'allowed') <> 'boolean' THEN
      RETURN jsonb_build_object(
        'ok', false,
        'statusCode', 400,
        'code', 'settings/invalid-payload',
        'error', format('Country ''%s'' requires a strict boolean allowed flag.', v_c_code)
      );
    END IF;

    -- defaultCities (stricte validation sans exception)
    IF NOT (v_country_elem ? 'defaultCities') OR jsonb_typeof(v_country_elem -> 'defaultCities') <> 'array' OR jsonb_array_length(v_country_elem -> 'defaultCities') = 0 THEN
      RETURN jsonb_build_object('ok', false, 'statusCode', 400, 'code', 'settings/invalid-payload', 'error', format('Country ''%s'' requires a non-empty defaultCities array.', v_c_code));
    END IF;

    v_c_cities := v_country_elem -> 'defaultCities';
    v_seen_cities := ARRAY[]::text[];
    FOR v_city_elem IN SELECT elem FROM jsonb_array_elements(v_c_cities) AS elem LOOP
      IF jsonb_typeof(v_city_elem) <> 'string' THEN
        RETURN jsonb_build_object('ok', false, 'statusCode', 400, 'code', 'settings/invalid-payload', 'error', format('Country ''%s'' contains a non-string defaultCity element.', v_c_code));
      END IF;
      v_city_val := btrim(v_city_elem #>> '{}');
      IF v_city_val = '' THEN
        RETURN jsonb_build_object('ok', false, 'statusCode', 400, 'code', 'settings/invalid-payload', 'error', format('Country ''%s'' has an empty defaultCity name.', v_c_code));
      END IF;
      IF v_city_val = ANY(v_seen_cities) THEN
        RETURN jsonb_build_object('ok', false, 'statusCode', 400, 'code', 'settings/invalid-payload', 'error', format('Country ''%s'' has duplicate defaultCity ''%s''.', v_c_code, v_city_val));
      END IF;
      v_seen_cities := array_append(v_seen_cities, v_city_val);
    END LOOP;
  END LOOP;

  -- 5. Sérialisation exclusive par clé + verrou ligne FOR UPDATE
  PERFORM pg_advisory_xact_lock(
    pg_catalog.hashtext('sa04_app_settings_lock'),
    pg_catalog.hashtext(v_key)
  );

  SELECT * INTO v_existing
  FROM public.app_settings
  WHERE key = v_key
  FOR UPDATE;

  v_has_existing := FOUND;

  -- 6. Vérification de concurrence optimiste
  IF COALESCE(p_expect_absent, false) THEN
    IF v_has_existing THEN
      RETURN jsonb_build_object(
        'ok', false,
        'statusCode', 409,
        'code', 'settings/version-conflict',
        'error', 'Conflit de version : ce paramètre a déjà été initialisé ou modifié par une requête concurrente.'
      );
    END IF;
  ELSIF p_expected_updated_at IS NOT NULL THEN
    IF NOT v_has_existing THEN
      RETURN jsonb_build_object(
        'ok', false,
        'statusCode', 409,
        'code', 'settings/version-conflict',
        'error', 'Conflit de version : le paramètre attendu n''existe plus en base.'
      );
    END IF;

    IF v_existing.updated_at IS DISTINCT FROM p_expected_updated_at
       OR (p_expected_is_public IS NOT NULL AND v_existing.is_public IS DISTINCT FROM p_expected_is_public)
       OR (p_expected_value IS NOT NULL AND v_existing.value IS DISTINCT FROM p_expected_value)
    THEN
      RETURN jsonb_build_object(
        'ok', false,
        'statusCode', 409,
        'code', 'settings/version-conflict',
        'error', 'Conflit de version : le paramètre a été modifié entre-temps par un autre processus.'
      );
    END IF;
  END IF;

  -- 7. Calcul du diff d'audit
  IF NOT v_has_existing THEN
    v_prev_source_status := 'default_fallback';
  ELSE
    IF jsonb_typeof(v_existing.value) = 'array' THEN
      v_prev_countries := v_existing.value;
      v_has_prev_countries := true;
    ELSIF jsonb_typeof(v_existing.value) = 'object'
          AND jsonb_typeof(v_existing.value -> 'countries') = 'array' THEN
      v_prev_countries := v_existing.value -> 'countries';
      v_has_prev_countries := true;
    ELSE
      v_prev_countries := '[]'::jsonb;
      v_has_prev_countries := false;
    END IF;

    IF v_existing.is_public = true AND v_has_prev_countries THEN
      v_prev_source_status := 'database';
    ELSE
      v_prev_source_status := 'invalid_config';
    END IF;
  END IF;

  IF v_has_prev_countries THEN
    SELECT
      count(*)::integer,
      count(*) FILTER (WHERE (elem -> 'allowed') = 'true'::jsonb)::integer
    INTO v_prev_total_count, v_prev_allowed_count
    FROM jsonb_array_elements(v_prev_countries) AS elem
    WHERE jsonb_typeof(elem) = 'object';
  END IF;

  SELECT
    count(*)::integer,
    count(*) FILTER (WHERE (elem -> 'allowed') = 'true'::jsonb)::integer
  INTO v_next_total_count, v_next_allowed_count
  FROM jsonb_array_elements(v_next_countries) AS elem;

  IF v_has_prev_countries THEN
    SELECT COALESCE(array_agg(code_val), ARRAY[]::text[])
    INTO v_added_codes
    FROM (
      SELECT upper(btrim(n.elem ->> 'code')) AS code_val
      FROM jsonb_array_elements(v_next_countries) WITH ORDINALITY AS n(elem, ord)
      WHERE NOT EXISTS (
        SELECT 1
        FROM jsonb_array_elements(v_prev_countries) AS p(elem)
        WHERE jsonb_typeof(p.elem) = 'object'
          AND upper(btrim(COALESCE(p.elem ->> 'code', ''))) = upper(btrim(n.elem ->> 'code'))
      )
      ORDER BY n.ord
      LIMIT 25
    ) AS added_q;

    SELECT COALESCE(array_agg(code_val), ARRAY[]::text[])
    INTO v_removed_codes
    FROM (
      SELECT upper(btrim(p.elem ->> 'code')) AS code_val
      FROM jsonb_array_elements(v_prev_countries) WITH ORDINALITY AS p(elem, ord)
      WHERE jsonb_typeof(p.elem) = 'object'
        AND btrim(COALESCE(p.elem ->> 'code', '')) <> ''
        AND NOT EXISTS (
          SELECT 1
          FROM jsonb_array_elements(v_next_countries) AS n(elem)
          WHERE upper(btrim(n.elem ->> 'code')) = upper(btrim(COALESCE(p.elem ->> 'code', '')))
        )
      ORDER BY p.ord
      LIMIT 25
    ) AS removed_q;

    SELECT COALESCE(array_agg(code_val), ARRAY[]::text[])
    INTO v_toggled_codes
    FROM (
      SELECT upper(btrim(n.elem ->> 'code')) AS code_val
      FROM jsonb_array_elements(v_next_countries) WITH ORDINALITY AS n(elem, ord)
      JOIN jsonb_array_elements(v_prev_countries) AS p(elem)
        ON jsonb_typeof(p.elem) = 'object'
       AND upper(btrim(COALESCE(p.elem ->> 'code', ''))) = upper(btrim(n.elem ->> 'code'))
      WHERE (p.elem -> 'allowed') IS DISTINCT FROM (n.elem -> 'allowed')
         OR (p.elem ->> 'paymentGateway') IS DISTINCT FROM (n.elem ->> 'paymentGateway')
         OR (p.elem ->> 'currency') IS DISTINCT FROM (n.elem ->> 'currency')
      ORDER BY n.ord
      LIMIT 25
    ) AS toggled_q;
  ELSE
    SELECT COALESCE(array_agg(code_val), ARRAY[]::text[])
    INTO v_added_codes
    FROM (
      SELECT upper(btrim(n.elem ->> 'code')) AS code_val
      FROM jsonb_array_elements(v_next_countries) WITH ORDINALITY AS n(elem, ord)
      ORDER BY n.ord
      LIMIT 25
    ) AS init_q;
  END IF;

  -- 8. Écriture atomique `public.app_settings` + `public.audit_logs` dans la même transaction
  INSERT INTO public.app_settings (
    key,
    value,
    is_public,
    updated_by
  ) VALUES (
    v_key,
    p_value,
    true,
    p_actor_user_id
  )
  ON CONFLICT (key) DO UPDATE
  SET
    value = EXCLUDED.value,
    is_public = EXCLUDED.is_public,
    updated_by = EXCLUDED.updated_by
  RETURNING * INTO v_saved;

  v_metadata := jsonb_strip_nulls(
    jsonb_build_object(
      'outcome', 'success',
      'capability', 'admin.settings.manage',
      'actorRole', v_actor_profile.role,
      'recordedAt', to_char(v_now AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'settingKey', v_key,
      'isPublic', v_saved.is_public,
      'previousSourceStatus', v_prev_source_status,
      'previousAllowedCount', v_prev_allowed_count,
      'previousTotalCount', v_prev_total_count,
      'nextAllowedCount', v_next_allowed_count,
      'nextTotalCount', v_next_total_count,
      'toggledCountryCodes', to_jsonb(v_toggled_codes),
      'addedCountryCodes', to_jsonb(v_added_codes),
      'removedCountryCodes', to_jsonb(v_removed_codes),
      'atomicTransaction', true,
      'reason', v_clean_reason
    )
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
    p_actor_user_id,
    NULL,
    'admin.settings.update',
    'app_settings',
    v_key,
    'info',
    v_metadata
  )
  RETURNING id, created_at INTO v_audit_id, v_audit_created_at;

  RETURN jsonb_build_object(
    'ok', true,
    'statusCode', 200,
    'setting', jsonb_build_object(
      'key', v_saved.key,
      'value', v_saved.value,
      'is_public', v_saved.is_public,
      'updated_by', v_saved.updated_by,
      'created_at', v_saved.created_at,
      'updated_at', v_saved.updated_at
    ),
    'auditEventId', v_audit_id,
    'auditCreatedAt', v_audit_created_at,
    'previousSourceStatus', v_prev_source_status
  );
END;
$$;

REVOKE ALL ON FUNCTION public.sa04_update_app_setting_atomic(
  uuid, text, jsonb, boolean, text, timestamptz, jsonb, boolean, boolean
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.sa04_update_app_setting_atomic(
  uuid, text, jsonb, boolean, text, timestamptz, jsonb, boolean, boolean
) TO service_role;

-- -----------------------------------------------------------------------------
-- 3. AUTO-VÉRIFICATION TRANSACTIONNELLE POST-DDL AVANT COMMIT (R4 HARDENED - FIX A)
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  v_fn_count integer;
  v_proc record;
  v_app_settings_cols text[];
  v_acl_item record;
  v_has_public_exec boolean := false;
  v_has_anon_exec boolean := false;
  v_has_auth_exec boolean := false;
  v_has_service_exec boolean := false;
BEGIN
  SELECT count(*)::integer INTO v_fn_count
  FROM pg_catalog.pg_proc p
  JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public'
    AND p.proname = 'sa04_update_app_setting_atomic';

  IF v_fn_count <> 1 THEN
    RAISE EXCEPTION 'SA-04 FIX-01 R4 VERIFICATION FAILED: expected exactly 1 definition of public.sa04_update_app_setting_atomic (found %).',
      v_fn_count
      USING ERRCODE = '55000';
  END IF;

  SELECT
    p.oid,
    p.prosecdef,
    coalesce(p.proconfig, ARRAY[]::text[]) AS proconfig,
    p.proacl AS proacl
  INTO v_proc
  FROM pg_catalog.pg_proc p
  JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public'
    AND p.proname = 'sa04_update_app_setting_atomic';

  IF v_proc.prosecdef IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'SA-04 FIX-01 R4 VERIFICATION FAILED: public.sa04_update_app_setting_atomic must be SECURITY DEFINER.'
      USING ERRCODE = '55000';
  END IF;

  IF NOT ('search_path=pg_catalog, public, auth' = ANY(v_proc.proconfig)) THEN
    RAISE EXCEPTION 'SA-04 FIX-01 R4 VERIFICATION FAILED: public.sa04_update_app_setting_atomic lacks search_path=pg_catalog, public, auth.'
      USING ERRCODE = '55000';
  END IF;

  -- 1. Inspection rigoureuse de proacl via aclexplode()
  IF v_proc.proacl IS NOT NULL THEN
    FOR v_acl_item IN SELECT * FROM pg_catalog.aclexplode(v_proc.proacl) LOOP
      IF v_acl_item.grantee = 0 AND v_acl_item.privilege_type = 'EXECUTE' THEN
        v_has_public_exec := true;
      END IF;
      IF v_acl_item.grantee = (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = 'anon') AND v_acl_item.privilege_type = 'EXECUTE' THEN
        v_has_anon_exec := true;
      END IF;
      IF v_acl_item.grantee = (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = 'authenticated') AND v_acl_item.privilege_type = 'EXECUTE' THEN
        v_has_auth_exec := true;
      END IF;
      IF v_acl_item.grantee = (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = 'service_role') AND v_acl_item.privilege_type = 'EXECUTE' THEN
        v_has_service_exec := true;
      END IF;
    END LOOP;
  END IF;

  -- 2. Vérification des privilèges effectifs via has_function_privilege() pour robustesse maximale
  BEGIN
    IF pg_catalog.to_regrole('anon') IS NOT NULL AND pg_catalog.has_function_privilege('anon', v_proc.oid, 'EXECUTE') THEN
      v_has_anon_exec := true;
    END IF;
  EXCEPTION WHEN OTHERS THEN NULL;
  END;

  BEGIN
    IF pg_catalog.to_regrole('authenticated') IS NOT NULL AND pg_catalog.has_function_privilege('authenticated', v_proc.oid, 'EXECUTE') THEN
      v_has_auth_exec := true;
    END IF;
  EXCEPTION WHEN OTHERS THEN NULL;
  END;

  BEGIN
    IF pg_catalog.to_regrole('service_role') IS NOT NULL AND pg_catalog.has_function_privilege('service_role', v_proc.oid, 'EXECUTE') THEN
      v_has_service_exec := true;
    END IF;
  EXCEPTION WHEN OTHERS THEN NULL;
  END;

  IF v_has_public_exec OR v_has_anon_exec OR v_has_auth_exec THEN
    RAISE EXCEPTION 'SA-04 FIX-01 R4 VERIFICATION FAILED: PUBLIC, anon, or authenticated must NOT have EXECUTE on public.sa04_update_app_setting_atomic.'
      USING ERRCODE = '55000';
  END IF;

  IF NOT v_has_service_exec THEN
    RAISE EXCEPTION 'SA-04 FIX-01 R4 VERIFICATION FAILED: service_role must have explicit EXECUTE privilege on public.sa04_update_app_setting_atomic.'
      USING ERRCODE = '55000';
  END IF;

  SELECT array_agg(a.attname::text ORDER BY a.attnum)
  INTO v_app_settings_cols
  FROM pg_catalog.pg_attribute a
  WHERE a.attrelid = 'public.app_settings'::regclass
    AND a.attnum > 0
    AND NOT a.attisdropped;

  IF v_app_settings_cols IS DISTINCT FROM ARRAY[
    'key', 'value', 'is_public', 'updated_by', 'created_at', 'updated_at'
  ]::text[] THEN
    RAISE EXCEPTION 'SA-04 FIX-01 R4 VERIFICATION FAILED: public.app_settings columns must remain unchanged (%).',
      v_app_settings_cols
      USING ERRCODE = '55000';
  END IF;
END
$$;

COMMIT;
