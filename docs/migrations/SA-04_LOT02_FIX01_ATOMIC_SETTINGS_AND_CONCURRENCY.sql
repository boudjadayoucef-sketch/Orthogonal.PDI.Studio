-- =============================================================================
-- ORTHOGONAL PD&I STUDIO — SA-04 LOT 02 FIX-01 R6 (WORKFLOW 4.3)
-- Migration additive : Atomicité PostgreSQL Settings/Audit & Concurrence Optimiste
-- Version R6 Hardened (PostgreSQL 17 compliant, search_path=pg_catalog,pg_temp, Fail-Closed ACL & Sequential JSONB)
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
--       3. Whitelist de clé (`country_restrictions`), `is_public = true`, validation SQL
--          strictement séquentielle sans exception sur payload JSONB arbitraire.
--       4. Verrou transactionnel exclusif (`pg_advisory_xact_lock` + `SELECT ... FOR UPDATE`)
--          et contrôle de concurrence optimiste -> `409 Conflict` (`settings/version-conflict`).
--       5. Écriture de `public.app_settings` et insertion obligatoire de `public.audit_logs`
--          dans la même transaction (tout échec d'audit provoque un ROLLBACK natif).
--   - Auto-vérification pré-COMMIT strictement fail-closed :
--       * Zéro capture silencieuse d'erreur dans les contrôles ACL
--       * Inspection `proacl IS NOT NULL`, `aclexplode(COALESCE(proacl, acldefault(...)))`,
--         `has_function_privilege()`, `pg_has_role()` et `pg_auth_members` (INHERIT + SET ROLE).
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. PRÉCONTRÔLES DE SCHÉMA ET RÔLES REQUIS (FAIL-CLOSED)
-- -----------------------------------------------------------------------------
DO $$
BEGIN
  IF pg_catalog.to_regclass('public.app_settings') IS NULL THEN
    RAISE EXCEPTION 'SA-04 FIX-01 R6 PRECHECK FAILED: table public.app_settings is missing.'
      USING ERRCODE = '55000';
  END IF;

  IF pg_catalog.to_regclass('public.audit_logs') IS NULL THEN
    RAISE EXCEPTION 'SA-04 FIX-01 R6 PRECHECK FAILED: table public.audit_logs is missing.'
      USING ERRCODE = '55000';
  END IF;

  IF pg_catalog.to_regclass('public.profiles') IS NULL THEN
    RAISE EXCEPTION 'SA-04 FIX-01 R6 PRECHECK FAILED: table public.profiles is missing.'
      USING ERRCODE = '55000';
  END IF;

  IF pg_catalog.to_regclass('auth.users') IS NULL OR pg_catalog.to_regprocedure('auth.role()') IS NULL THEN
    RAISE EXCEPTION 'SA-04 FIX-01 R6 PRECHECK FAILED: auth.users or auth.role() is missing.'
      USING ERRCODE = '55000';
  END IF;

  IF pg_catalog.to_regrole('anon') IS NULL
     OR pg_catalog.to_regrole('authenticated') IS NULL
     OR pg_catalog.to_regrole('service_role') IS NULL
  THEN
    RAISE EXCEPTION 'SA-04 FIX-01 R6 PRECHECK FAILED: required roles (anon, authenticated, service_role) must exist.'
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
SET search_path = pg_catalog, pg_temp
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
  v_countries_len integer;
  v_country_elem jsonb;
  v_version_num numeric;
  v_c_code text;
  v_c_name text;
  v_c_flag text;
  v_c_phone text;
  v_c_currency text;
  v_c_symbol text;
  v_c_gateway text;
  v_c_cities jsonb;
  v_cities_len integer;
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
  -- 1. Garde stricte service_role (JWT + GUC), sans helper faillible
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: sa04_update_app_setting_atomic is strictly restricted to service_role.'
      USING ERRCODE = '42501';
  END IF;

  IF COALESCE(NULLIF(btrim(current_setting('role', true)), ''), 'none') IN ('authenticated', 'anon') THEN
    RAISE EXCEPTION 'Forbidden: sa04_update_app_setting_atomic cannot run under authenticated or anon session role.'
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

  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'ok', false,
      'statusCode', 403,
      'code', 'admin/unverified-actor-session',
      'error', 'Forbidden: Verified active super_admin session required.'
    );
  END IF;

  IF v_actor_confirmed IS NULL THEN
    RETURN jsonb_build_object(
      'ok', false,
      'statusCode', 403,
      'code', 'admin/unverified-actor-session',
      'error', 'Forbidden: Super admin email confirmation required.'
    );
  END IF;

  IF v_actor_profile.role <> 'super_admin' THEN
    RETURN jsonb_build_object(
      'ok', false,
      'statusCode', 403,
      'code', 'admin/unverified-actor-session',
      'error', 'Forbidden: super_admin role required.'
    );
  END IF;

  IF v_actor_profile.status <> 'active' THEN
    RETURN jsonb_build_object(
      'ok', false,
      'statusCode', 403,
      'code', 'admin/unverified-actor-session',
      'error', 'Forbidden: Active super_admin status required.'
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

  -- 4. Validation structurelle SQL strictement séquentielle de `p_value` (FIX B)
  --    Aucune expression booléenne combinée (AND/OR) ne garde une fonction sensible au type
  --    afin qu'aucun réordonnancement du planificateur PostgreSQL ne puisse provoquer d'exception.
  IF p_value IS NULL THEN
    RETURN jsonb_build_object(
      'ok', false,
      'statusCode', 400,
      'code', 'settings/invalid-payload',
      'error', 'country_restrictions value must not be null.'
    );
  END IF;

  IF jsonb_typeof(p_value) <> 'object' THEN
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

  IF v_extra_keys IS NOT NULL THEN
    IF array_length(v_extra_keys, 1) > 0 THEN
      RETURN jsonb_build_object(
        'ok', false,
        'statusCode', 400,
        'code', 'settings/invalid-payload',
        'error', format('country_restrictions value contains unsupported properties: %s', v_extra_keys::text)
      );
    END IF;
  END IF;

  -- Validation stricte de version (nombre JSON entier 1 uniquement)
  IF NOT (p_value ? 'version') THEN
    RETURN jsonb_build_object('ok', false, 'statusCode', 400, 'code', 'settings/invalid-payload', 'error', 'country_restrictions.version is missing.');
  END IF;
  IF jsonb_typeof(p_value -> 'version') <> 'number' THEN
    RETURN jsonb_build_object('ok', false, 'statusCode', 400, 'code', 'settings/invalid-payload', 'error', 'country_restrictions.version must be a JSON number.');
  END IF;
  v_version_num := (p_value -> 'version')::numeric;
  IF v_version_num <> 1::numeric THEN
    RETURN jsonb_build_object('ok', false, 'statusCode', 400, 'code', 'settings/invalid-payload', 'error', 'country_restrictions.version must strictly equal integer 1.');
  END IF;
  IF v_version_num <> trunc(v_version_num) THEN
    RETURN jsonb_build_object('ok', false, 'statusCode', 400, 'code', 'settings/invalid-payload', 'error', 'country_restrictions.version must be an integer.');
  END IF;

  -- Validation stricte de countries (tableau non vide, max 250 entrées)
  IF NOT (p_value ? 'countries') THEN
    RETURN jsonb_build_object('ok', false, 'statusCode', 400, 'code', 'settings/invalid-payload', 'error', 'country_restrictions.countries is missing.');
  END IF;
  IF jsonb_typeof(p_value -> 'countries') <> 'array' THEN
    RETURN jsonb_build_object('ok', false, 'statusCode', 400, 'code', 'settings/invalid-payload', 'error', 'country_restrictions.countries must be a JSON array.');
  END IF;
  v_next_countries := p_value -> 'countries';
  v_countries_len := jsonb_array_length(v_next_countries);
  IF v_countries_len = 0 THEN
    RETURN jsonb_build_object('ok', false, 'statusCode', 400, 'code', 'settings/invalid-payload', 'error', 'country_restrictions.countries must be a non-empty array.');
  END IF;
  IF v_countries_len > 250 THEN
    RETURN jsonb_build_object('ok', false, 'statusCode', 400, 'code', 'settings/invalid-payload', 'error', 'country_restrictions.countries cannot exceed 250 entries.');
  END IF;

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

    -- code (obligatoire, chaîne ISO alpha-2 majuscule unique)
    IF NOT (v_country_elem ? 'code') THEN
      RETURN jsonb_build_object('ok', false, 'statusCode', 400, 'code', 'settings/invalid-payload', 'error', 'Country entry requires a code property.');
    END IF;
    IF jsonb_typeof(v_country_elem -> 'code') <> 'string' THEN
      RETURN jsonb_build_object('ok', false, 'statusCode', 400, 'code', 'settings/invalid-payload', 'error', 'Country entry requires a string code property.');
    END IF;
    v_c_code := btrim(v_country_elem ->> 'code');

    IF v_extra_keys IS NOT NULL THEN
      IF array_length(v_extra_keys, 1) > 0 THEN
        RETURN jsonb_build_object(
          'ok', false,
          'statusCode', 400,
          'code', 'settings/invalid-payload',
          'error', format('Country ''%s'' contains unsupported properties: %s', v_c_code, v_extra_keys::text)
        );
      END IF;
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

    -- name (obligatoire, chaîne 1..80 caractères)
    IF NOT (v_country_elem ? 'name') THEN
      RETURN jsonb_build_object('ok', false, 'statusCode', 400, 'code', 'settings/invalid-payload', 'error', format('Country ''%s'' requires a name property.', v_c_code));
    END IF;
    IF jsonb_typeof(v_country_elem -> 'name') <> 'string' THEN
      RETURN jsonb_build_object('ok', false, 'statusCode', 400, 'code', 'settings/invalid-payload', 'error', format('Country ''%s'' requires a string name.', v_c_code));
    END IF;
    v_c_name := btrim(v_country_elem ->> 'name');
    IF char_length(v_c_name) < 1 THEN
      RETURN jsonb_build_object('ok', false, 'statusCode', 400, 'code', 'settings/invalid-payload', 'error', format('Country ''%s'' name must not be empty.', v_c_code));
    END IF;
    IF char_length(v_c_name) > 80 THEN
      RETURN jsonb_build_object('ok', false, 'statusCode', 400, 'code', 'settings/invalid-payload', 'error', format('Country ''%s'' name must not exceed 80 characters.', v_c_code));
    END IF;

    -- flag (obligatoire, chaîne 1..16 caractères)
    IF NOT (v_country_elem ? 'flag') THEN
      RETURN jsonb_build_object('ok', false, 'statusCode', 400, 'code', 'settings/invalid-payload', 'error', format('Country ''%s'' requires a flag property.', v_c_code));
    END IF;
    IF jsonb_typeof(v_country_elem -> 'flag') <> 'string' THEN
      RETURN jsonb_build_object('ok', false, 'statusCode', 400, 'code', 'settings/invalid-payload', 'error', format('Country ''%s'' requires a string flag.', v_c_code));
    END IF;
    v_c_flag := btrim(v_country_elem ->> 'flag');
    IF char_length(v_c_flag) < 1 THEN
      RETURN jsonb_build_object('ok', false, 'statusCode', 400, 'code', 'settings/invalid-payload', 'error', format('Country ''%s'' flag must not be empty.', v_c_code));
    END IF;
    IF char_length(v_c_flag) > 16 THEN
      RETURN jsonb_build_object('ok', false, 'statusCode', 400, 'code', 'settings/invalid-payload', 'error', format('Country ''%s'' flag must not exceed 16 characters.', v_c_code));
    END IF;

    -- phoneCode (obligatoire, chaîne +digits)
    IF NOT (v_country_elem ? 'phoneCode') THEN
      RETURN jsonb_build_object('ok', false, 'statusCode', 400, 'code', 'settings/invalid-payload', 'error', format('Country ''%s'' requires a phoneCode property.', v_c_code));
    END IF;
    IF jsonb_typeof(v_country_elem -> 'phoneCode') <> 'string' THEN
      RETURN jsonb_build_object('ok', false, 'statusCode', 400, 'code', 'settings/invalid-payload', 'error', format('Country ''%s'' requires a string phoneCode.', v_c_code));
    END IF;
    v_c_phone := btrim(v_country_elem ->> 'phoneCode');
    IF v_c_phone !~ '^\+[0-9]{1,6}$' THEN
      RETURN jsonb_build_object('ok', false, 'statusCode', 400, 'code', 'settings/invalid-payload', 'error', format('Country ''%s'' requires a valid phoneCode string (e.g. +213).', v_c_code));
    END IF;

    -- currency (obligatoire, DZD | EUR | USD)
    IF NOT (v_country_elem ? 'currency') THEN
      RETURN jsonb_build_object('ok', false, 'statusCode', 400, 'code', 'settings/invalid-payload', 'error', format('Country ''%s'' requires a currency property.', v_c_code));
    END IF;
    IF jsonb_typeof(v_country_elem -> 'currency') <> 'string' THEN
      RETURN jsonb_build_object('ok', false, 'statusCode', 400, 'code', 'settings/invalid-payload', 'error', format('Country ''%s'' requires a string currency.', v_c_code));
    END IF;
    v_c_currency := v_country_elem ->> 'currency';
    IF v_c_currency NOT IN ('DZD', 'EUR', 'USD') THEN
      RETURN jsonb_build_object('ok', false, 'statusCode', 400, 'code', 'settings/invalid-payload', 'error', format('Country ''%s'' requires currency to be DZD, EUR, or USD.', v_c_code));
    END IF;

    -- currencySymbol (obligatoire, cohérent avec currency)
    IF NOT (v_country_elem ? 'currencySymbol') THEN
      RETURN jsonb_build_object('ok', false, 'statusCode', 400, 'code', 'settings/invalid-payload', 'error', format('Country ''%s'' requires a currencySymbol property.', v_c_code));
    END IF;
    IF jsonb_typeof(v_country_elem -> 'currencySymbol') <> 'string' THEN
      RETURN jsonb_build_object('ok', false, 'statusCode', 400, 'code', 'settings/invalid-payload', 'error', format('Country ''%s'' requires a string currencySymbol.', v_c_code));
    END IF;
    v_c_symbol := btrim(v_country_elem ->> 'currencySymbol');
    IF v_c_currency = 'DZD' THEN
      IF v_c_symbol <> 'DZD' THEN
        RETURN jsonb_build_object('ok', false, 'statusCode', 400, 'code', 'settings/invalid-payload', 'error', format('Country ''%s'' currencySymbol must equal ''DZD'' for currency DZD.', v_c_code));
      END IF;
    ELSIF v_c_currency = 'EUR' THEN
      IF v_c_symbol <> '€' THEN
        RETURN jsonb_build_object('ok', false, 'statusCode', 400, 'code', 'settings/invalid-payload', 'error', format('Country ''%s'' currencySymbol must equal ''€'' for currency EUR.', v_c_code));
      END IF;
    ELSIF v_c_currency = 'USD' THEN
      IF v_c_symbol <> '$' THEN
        RETURN jsonb_build_object('ok', false, 'statusCode', 400, 'code', 'settings/invalid-payload', 'error', format('Country ''%s'' currencySymbol must equal ''$'' for currency USD.', v_c_code));
      END IF;
    END IF;

    -- paymentGateway (obligatoire, cohérent avec currency)
    IF NOT (v_country_elem ? 'paymentGateway') THEN
      RETURN jsonb_build_object('ok', false, 'statusCode', 400, 'code', 'settings/invalid-payload', 'error', format('Country ''%s'' requires a paymentGateway property.', v_c_code));
    END IF;
    IF jsonb_typeof(v_country_elem -> 'paymentGateway') <> 'string' THEN
      RETURN jsonb_build_object('ok', false, 'statusCode', 400, 'code', 'settings/invalid-payload', 'error', format('Country ''%s'' requires a string paymentGateway.', v_c_code));
    END IF;
    v_c_gateway := v_country_elem ->> 'paymentGateway';
    IF v_c_gateway NOT IN ('slickpay_baridimob', 'paddle') THEN
      RETURN jsonb_build_object('ok', false, 'statusCode', 400, 'code', 'settings/invalid-payload', 'error', format('Country ''%s'' requires paymentGateway to be slickpay_baridimob or paddle.', v_c_code));
    END IF;

    IF v_c_gateway = 'slickpay_baridimob' THEN
      IF v_c_currency <> 'DZD' THEN
        RETURN jsonb_build_object(
          'ok', false,
          'statusCode', 400,
          'code', 'settings/invalid-payload',
          'error', format('Country ''%s'' has inconsistent paymentGateway (slickpay_baridimob) and currency (%s).', v_c_code, v_c_currency)
        );
      END IF;
    ELSIF v_c_gateway = 'paddle' THEN
      IF v_c_currency = 'DZD' THEN
        RETURN jsonb_build_object(
          'ok', false,
          'statusCode', 400,
          'code', 'settings/invalid-payload',
          'error', format('Country ''%s'' has inconsistent paymentGateway (paddle) and currency (DZD).', v_c_code)
        );
      END IF;
    END IF;

    -- allowed (obligatoire, booléen JSON strict)
    IF NOT (v_country_elem ? 'allowed') THEN
      RETURN jsonb_build_object('ok', false, 'statusCode', 400, 'code', 'settings/invalid-payload', 'error', format('Country ''%s'' requires an allowed property.', v_c_code));
    END IF;
    IF jsonb_typeof(v_country_elem -> 'allowed') <> 'boolean' THEN
      RETURN jsonb_build_object(
        'ok', false,
        'statusCode', 400,
        'code', 'settings/invalid-payload',
        'error', format('Country ''%s'' requires a strict boolean allowed flag.', v_c_code)
      );
    END IF;

    -- defaultCities (obligatoire, tableau JSON non vide <= 150 de chaînes 1..100, sans doublons insensibles à la casse)
    IF NOT (v_country_elem ? 'defaultCities') THEN
      RETURN jsonb_build_object('ok', false, 'statusCode', 400, 'code', 'settings/invalid-payload', 'error', format('Country ''%s'' requires a defaultCities property.', v_c_code));
    END IF;
    IF jsonb_typeof(v_country_elem -> 'defaultCities') <> 'array' THEN
      RETURN jsonb_build_object('ok', false, 'statusCode', 400, 'code', 'settings/invalid-payload', 'error', format('Country ''%s'' defaultCities must be a JSON array.', v_c_code));
    END IF;

    v_c_cities := v_country_elem -> 'defaultCities';
    v_cities_len := jsonb_array_length(v_c_cities);
    IF v_cities_len = 0 THEN
      RETURN jsonb_build_object('ok', false, 'statusCode', 400, 'code', 'settings/invalid-payload', 'error', format('Country ''%s'' requires a non-empty defaultCities array.', v_c_code));
    END IF;
    IF v_cities_len > 150 THEN
      RETURN jsonb_build_object('ok', false, 'statusCode', 400, 'code', 'settings/invalid-payload', 'error', format('Country ''%s'' defaultCities cannot exceed 150 entries.', v_c_code));
    END IF;

    v_seen_cities := ARRAY[]::text[];
    FOR v_city_elem IN SELECT elem FROM jsonb_array_elements(v_c_cities) AS elem LOOP
      IF jsonb_typeof(v_city_elem) <> 'string' THEN
        RETURN jsonb_build_object('ok', false, 'statusCode', 400, 'code', 'settings/invalid-payload', 'error', format('Country ''%s'' contains a non-string defaultCity element.', v_c_code));
      END IF;
      v_city_val := btrim(v_city_elem #>> '{}');
      IF char_length(v_city_val) < 1 THEN
        RETURN jsonb_build_object('ok', false, 'statusCode', 400, 'code', 'settings/invalid-payload', 'error', format('Country ''%s'' has an empty defaultCity name.', v_c_code));
      END IF;
      IF char_length(v_city_val) > 100 THEN
        RETURN jsonb_build_object('ok', false, 'statusCode', 400, 'code', 'settings/invalid-payload', 'error', format('Country ''%s'' defaultCity exceeds 100 characters.', v_c_code));
      END IF;
      IF lower(v_city_val) = ANY(v_seen_cities) THEN
        RETURN jsonb_build_object('ok', false, 'statusCode', 400, 'code', 'settings/invalid-payload', 'error', format('Country ''%s'' has duplicate defaultCity ''%s''.', v_c_code, v_city_val));
      END IF;
      v_seen_cities := array_append(v_seen_cities, lower(v_city_val));
    END LOOP;
  END LOOP;

  -- 5. Sérialisation exclusive par clé + verrou ligne FOR UPDATE
  PERFORM pg_catalog.pg_advisory_xact_lock(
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

  -- 7. Calcul du diff d'audit (branches séquentielles sur v_existing)
  IF NOT v_has_existing THEN
    v_prev_source_status := 'default_fallback';
  ELSE
    IF jsonb_typeof(v_existing.value) = 'array' THEN
      v_prev_countries := v_existing.value;
      v_has_prev_countries := true;
    ELSIF jsonb_typeof(v_existing.value) = 'object' THEN
      IF (v_existing.value ? 'countries') THEN
        IF jsonb_typeof(v_existing.value -> 'countries') = 'array' THEN
          v_prev_countries := v_existing.value -> 'countries';
          v_has_prev_countries := true;
        ELSE
          v_prev_countries := '[]'::jsonb;
          v_has_prev_countries := false;
        END IF;
      ELSE
        v_prev_countries := '[]'::jsonb;
        v_has_prev_countries := false;
      END IF;
    ELSE
      v_prev_countries := '[]'::jsonb;
      v_has_prev_countries := false;
    END IF;

    IF v_existing.is_public = true THEN
      IF v_has_prev_countries THEN
        v_prev_source_status := 'database';
      ELSE
        v_prev_source_status := 'invalid_config';
      END IF;
    ELSE
      v_prev_source_status := 'invalid_config';
    END IF;
  END IF;

  IF v_has_prev_countries THEN
    SELECT
      count(*)::integer,
      count(*) FILTER (
        WHERE CASE WHEN jsonb_typeof(elem) = 'object' THEN (elem -> 'allowed') = 'true'::jsonb ELSE false END
      )::integer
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
          AND CASE
                WHEN jsonb_typeof(p.elem) = 'object' THEN upper(btrim(COALESCE(p.elem ->> 'code', '')))
                ELSE ''
              END = upper(btrim(n.elem ->> 'code'))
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
        AND CASE
              WHEN jsonb_typeof(p.elem) = 'object' THEN btrim(COALESCE(p.elem ->> 'code', '')) <> ''
              ELSE false
            END
        AND NOT EXISTS (
          SELECT 1
          FROM jsonb_array_elements(v_next_countries) AS n(elem)
          WHERE upper(btrim(n.elem ->> 'code')) = CASE
            WHEN jsonb_typeof(p.elem) = 'object' THEN upper(btrim(COALESCE(p.elem ->> 'code', '')))
            ELSE ''
          END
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
       AND CASE
             WHEN jsonb_typeof(p.elem) = 'object' THEN upper(btrim(COALESCE(p.elem ->> 'code', '')))
             ELSE ''
           END = upper(btrim(n.elem ->> 'code'))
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
-- 3. AUTO-VÉRIFICATION TRANSACTIONNELLE POST-DDL AVANT COMMIT (R6 FAIL-CLOSED - FIX A)
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  v_fn_count integer;
  v_proc record;
  v_identity_args text;
  v_stripped_src text;
  v_anon_oid oid;
  v_auth_oid oid;
  v_service_role_oid oid;
  v_acl_item record;
  v_has_service_acl boolean := false;
  v_acl_grantees oid[] := ARRAY[]::oid[];
  v_target_role oid;
  v_escalation_path_count integer := 0;
  v_app_settings_cols text[];
  v_rls_row record;
  v_policy_count integer := 0;
BEGIN
  -- 3.1 Existence unique & signature exacte de la fonction
  SELECT count(*)::integer INTO v_fn_count
  FROM pg_catalog.pg_proc p
  JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public'
    AND p.proname = 'sa04_update_app_setting_atomic';

  IF v_fn_count <> 1 THEN
    RAISE EXCEPTION 'SA-04 FIX-01 R6 VERIFICATION FAILED: expected exactly 1 definition of public.sa04_update_app_setting_atomic (found %).',
      v_fn_count
      USING ERRCODE = '55000';
  END IF;

  SELECT
    p.oid,
    p.proowner,
    p.prosecdef,
    coalesce(p.proconfig, ARRAY[]::text[]) AS proconfig,
    p.proacl,
    p.prosrc
  INTO v_proc
  FROM pg_catalog.pg_proc p
  JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public'
    AND p.proname = 'sa04_update_app_setting_atomic';

  v_identity_args := pg_catalog.pg_get_function_identity_arguments(v_proc.oid);
  IF v_identity_args IS DISTINCT FROM 'p_actor_user_id uuid, p_key text, p_value jsonb, p_is_public boolean, p_reason text, p_expected_updated_at timestamp with time zone, p_expected_value jsonb, p_expected_is_public boolean, p_expect_absent boolean' THEN
    RAISE EXCEPTION 'SA-04 FIX-01 R6 VERIFICATION FAILED: unexpected identity signature (%).',
      v_identity_args
      USING ERRCODE = '55000';
  END IF;

  IF v_proc.prosecdef IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'SA-04 FIX-01 R6 VERIFICATION FAILED: public.sa04_update_app_setting_atomic must be SECURITY DEFINER.'
      USING ERRCODE = '55000';
  END IF;

  IF NOT ('search_path=pg_catalog, pg_temp' = ANY(v_proc.proconfig)) THEN
    RAISE EXCEPTION 'SA-04 FIX-01 R6 VERIFICATION FAILED: public.sa04_update_app_setting_atomic lacks search_path=pg_catalog, pg_temp (found %).',
      v_proc.proconfig
      USING ERRCODE = '55000';
  END IF;

  IF (SELECT count(*) FROM unnest(v_proc.proconfig) AS cfg WHERE cfg LIKE 'search_path=%') <> 1 THEN
    RAISE EXCEPTION 'SA-04 FIX-01 R6 VERIFICATION FAILED: conflicting search_path configuration in proconfig (%).',
      v_proc.proconfig
      USING ERRCODE = '55000';
  END IF;

  -- 3.2 Vérification du corps sans commentaires SQL (rejet des commentaires trompeurs)
  v_stripped_src := pg_catalog.regexp_replace(
    pg_catalog.regexp_replace(v_proc.prosrc, '/\*.*?\*/', '', 'g'),
    '--[^\n]*',
    '',
    'g'
  );

  IF v_stripped_src NOT LIKE '%auth.role() IS DISTINCT FROM ''service_role''%' THEN
    RAISE EXCEPTION 'SA-04 FIX-01 R6 VERIFICATION FAILED: missing auth.role() service_role guard in function body.'
      USING ERRCODE = '55000';
  END IF;

  IF v_stripped_src ~* '\mis_service_role\M' OR v_stripped_src ~* '\mcurrent_user\M' THEN
    RAISE EXCEPTION 'SA-04 FIX-01 R6 VERIFICATION FAILED: forbidden helper (is_service_role / current_user) found in function body.'
      USING ERRCODE = '55000';
  END IF;

  -- 3.3 Résolution fail-closed des rôles requis (aucune capture silencieuse d'erreur)
  v_anon_oid := pg_catalog.to_regrole('anon');
  v_auth_oid := pg_catalog.to_regrole('authenticated');
  v_service_role_oid := pg_catalog.to_regrole('service_role');

  IF v_anon_oid IS NULL OR v_auth_oid IS NULL OR v_service_role_oid IS NULL THEN
    RAISE EXCEPTION 'SA-04 FIX-01 R6 VERIFICATION FAILED: missing required role (anon=%, authenticated=%, service_role=%).',
      v_anon_oid, v_auth_oid, v_service_role_oid
      USING ERRCODE = '55000';
  END IF;

  -- 3.4 proacl ne doit jamais être NULL (sinon ACL par défaut = EXECUTE à PUBLIC)
  IF v_proc.proacl IS NULL THEN
    RAISE EXCEPTION 'SA-04 FIX-01 R6 VERIFICATION FAILED: proacl is NULL (default EXECUTE to PUBLIC is active).'
      USING ERRCODE = '55000';
  END IF;

  -- 3.5 Inspection exhaustive de chaque entrée aclexplode(COALESCE(proacl, acldefault(...)))
  FOR v_acl_item IN
    SELECT grantor, grantee, privilege_type, is_grantable
    FROM pg_catalog.aclexplode(
      COALESCE(v_proc.proacl, pg_catalog.acldefault('f', v_proc.proowner))
    )
  LOOP
    -- PUBLIC correspond à grantee = 0 dans pg_catalog.aclexplode()
    IF v_acl_item.grantee = 0 THEN
      RAISE EXCEPTION 'SA-04 FIX-01 R6 VERIFICATION FAILED: PUBLIC (grantee=0) holds privilege % on sa04_update_app_setting_atomic.',
        v_acl_item.privilege_type
        USING ERRCODE = '55000';
    END IF;

    IF v_acl_item.grantee = v_anon_oid OR v_acl_item.grantee = v_auth_oid THEN
      RAISE EXCEPTION 'SA-04 FIX-01 R6 VERIFICATION FAILED: anon or authenticated (oid=%) holds explicit ACL privilege %.',
        v_acl_item.grantee, v_acl_item.privilege_type
        USING ERRCODE = '55000';
    END IF;

    IF v_acl_item.grantee = v_service_role_oid THEN
      IF v_acl_item.privilege_type <> 'EXECUTE' THEN
        RAISE EXCEPTION 'SA-04 FIX-01 R6 VERIFICATION FAILED: unexpected privilege % granted to service_role.',
          v_acl_item.privilege_type
          USING ERRCODE = '55000';
      END IF;
      IF v_acl_item.is_grantable IS DISTINCT FROM false THEN
        RAISE EXCEPTION 'SA-04 FIX-01 R6 VERIFICATION FAILED: service_role must NOT hold WITH GRANT OPTION on sa04_update_app_setting_atomic.'
          USING ERRCODE = '55000';
      END IF;
      v_has_service_acl := true;
    ELSIF v_acl_item.grantee <> v_proc.proowner THEN
      RAISE EXCEPTION 'SA-04 FIX-01 R6 VERIFICATION FAILED: unexpected ACL grantee oid=% privilege=% on sa04_update_app_setting_atomic.',
        v_acl_item.grantee, v_acl_item.privilege_type
        USING ERRCODE = '55000';
    END IF;

    IF NOT (v_acl_item.grantee = ANY(v_acl_grantees)) THEN
      v_acl_grantees := array_append(v_acl_grantees, v_acl_item.grantee);
    END IF;
  END LOOP;

  IF NOT v_has_service_acl THEN
    RAISE EXCEPTION 'SA-04 FIX-01 R6 VERIFICATION FAILED: service_role lacks explicit EXECUTE entry in proacl.'
      USING ERRCODE = '55000';
  END IF;

  -- 3.6 Privilèges effectifs via has_function_privilege() (sans EXCEPTION swallowing)
  IF pg_catalog.has_function_privilege(v_anon_oid, v_proc.oid, 'EXECUTE') THEN
    RAISE EXCEPTION 'SA-04 FIX-01 R6 VERIFICATION FAILED: anon has effective EXECUTE privilege.'
      USING ERRCODE = '55000';
  END IF;

  IF pg_catalog.has_function_privilege(v_auth_oid, v_proc.oid, 'EXECUTE') THEN
    RAISE EXCEPTION 'SA-04 FIX-01 R6 VERIFICATION FAILED: authenticated has effective EXECUTE privilege.'
      USING ERRCODE = '55000';
  END IF;

  IF NOT pg_catalog.has_function_privilege(v_service_role_oid, v_proc.oid, 'EXECUTE') THEN
    RAISE EXCEPTION 'SA-04 FIX-01 R6 VERIFICATION FAILED: service_role lacks effective EXECUTE privilege.'
      USING ERRCODE = '55000';
  END IF;

  -- 3.7 Vérification transitive des appartenances de rôles (INHERIT / SET ROLE / pg_auth_members)
  --     Empêche toute escalade anon/authenticated -> service_role, proowner ou tout grantee ACL.
  FOR v_target_role IN
    SELECT DISTINCT r_oid
    FROM unnest(array_cat(ARRAY[v_service_role_oid, v_proc.proowner], v_acl_grantees)) AS r_oid
    WHERE r_oid <> 0
  LOOP
    IF pg_catalog.pg_has_role(v_anon_oid, v_target_role, 'MEMBER')
       OR pg_catalog.pg_has_role(v_anon_oid, v_target_role, 'USAGE')
    THEN
      RAISE EXCEPTION 'SA-04 FIX-01 R6 VERIFICATION FAILED: anon has role membership/usage path to privileged role oid=%.' ,
        v_target_role
        USING ERRCODE = '55000';
    END IF;

    IF pg_catalog.pg_has_role(v_auth_oid, v_target_role, 'MEMBER')
       OR pg_catalog.pg_has_role(v_auth_oid, v_target_role, 'USAGE')
    THEN
      RAISE EXCEPTION 'SA-04 FIX-01 R6 VERIFICATION FAILED: authenticated has role membership/usage path to privileged role oid=%.' ,
        v_target_role
        USING ERRCODE = '55000';
    END IF;
  END LOOP;

  WITH RECURSIVE reachable_roles AS (
    SELECT m.roleid, m.member, m.inherit_option, m.set_option
    FROM pg_catalog.pg_auth_members m
    WHERE m.member IN (v_anon_oid, v_auth_oid)
    UNION
    SELECT m.roleid, r.member, (r.inherit_option AND m.inherit_option), (r.set_option OR m.set_option)
    FROM pg_catalog.pg_auth_members m
    JOIN reachable_roles r ON m.member = r.roleid
  )
  SELECT count(*)::integer INTO v_escalation_path_count
  FROM reachable_roles rr
  WHERE rr.roleid = ANY(array_cat(ARRAY[v_service_role_oid, v_proc.proowner], v_acl_grantees));

  IF v_escalation_path_count > 0 THEN
    RAISE EXCEPTION 'SA-04 FIX-01 R6 VERIFICATION FAILED: detected % pg_auth_members escalation path(s) from anon/authenticated to privileged role.',
      v_escalation_path_count
      USING ERRCODE = '55000';
  END IF;

  -- 3.8 Intégrité inchangée des tables `public.app_settings` & `public.audit_logs` (colonnes, RLS, politiques)
  SELECT array_agg(a.attname::text ORDER BY a.attnum)
  INTO v_app_settings_cols
  FROM pg_catalog.pg_attribute a
  WHERE a.attrelid = 'public.app_settings'::regclass
    AND a.attnum > 0
    AND NOT a.attisdropped;

  IF v_app_settings_cols IS DISTINCT FROM ARRAY[
    'key', 'value', 'is_public', 'updated_by', 'created_at', 'updated_at'
  ]::text[] THEN
    RAISE EXCEPTION 'SA-04 FIX-01 R6 VERIFICATION FAILED: public.app_settings columns must remain unchanged (%).',
      v_app_settings_cols
      USING ERRCODE = '55000';
  END IF;

  FOR v_rls_row IN
    SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity
    FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relname IN ('app_settings', 'audit_logs')
  LOOP
    IF NOT v_rls_row.relrowsecurity OR NOT v_rls_row.relforcerowsecurity THEN
      RAISE EXCEPTION 'SA-04 FIX-01 R6 VERIFICATION FAILED: ENABLE + FORCE ROW LEVEL SECURITY must remain active on public.%.',
        v_rls_row.relname
        USING ERRCODE = '55000';
    END IF;
  END LOOP;

  SELECT count(*)::integer INTO v_policy_count
  FROM pg_catalog.pg_policies
  WHERE schemaname = 'public'
    AND tablename = 'app_settings'
    AND policyname IN (
      'app_settings_service_role_all',
      'app_settings_select_public_or_super_admin',
      'app_settings_insert_super_admin_only',
      'app_settings_update_super_admin_only'
    );

  IF v_policy_count <> 4 THEN
    RAISE EXCEPTION 'SA-04 FIX-01 R6 VERIFICATION FAILED: expected 4 intact RLS policies on public.app_settings (found %).',
      v_policy_count
      USING ERRCODE = '55000';
  END IF;

  SELECT count(*)::integer INTO v_policy_count
  FROM pg_catalog.pg_policies
  WHERE schemaname = 'public'
    AND tablename = 'audit_logs'
    AND policyname IN (
      'audit_logs_service_role_all',
      'audit_logs_select_super_admin_only'
    );

  IF v_policy_count <> 2 THEN
    RAISE EXCEPTION 'SA-04 FIX-01 R6 VERIFICATION FAILED: expected 2 intact RLS policies on public.audit_logs (found %).',
      v_policy_count
      USING ERRCODE = '55000';
  END IF;
END
$$;

COMMIT;
