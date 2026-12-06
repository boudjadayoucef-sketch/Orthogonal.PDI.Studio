-- =============================================================================
-- ORTHOGONAL PD&I STUDIO — SA-03-FIX-01-R2 (WORKFLOW 4.3)
-- PROPOSITION DE MIGRATION SQL LOCALE (NON EXÉCUTÉE SUR SUPABASE DISTANT)
-- =============================================================================
--
-- STATUT : LIVRABLE SQL PROPOSÉ UNIQUEMENT (hors `supabase/migrations/`).
-- - Ce fichier N'A PAS été exécuté sur Supabase Cloud.
-- - Cible : PostgreSQL 17 (Supabase). Idempotent, non destructif, fail-closed.
-- - Objectifs R2 :
--   1. Contrôles pré-vol stricts sur `public.license_keys` (détection préalable
--      des valeurs nulles/vides, formats ambigus 64-hex, incohérences entre `code`
--      et `code_hash` existants, et collisions d'empreinte avant toute écriture).
--   2. Backfill non destructif de `code_hash` (64 hex minuscules), `code_masked`
--      (`PDI-...-****-****-...`) et `code` (`SHA256:<64HEX>`), suivi de contraintes
--      `NOT NULL`, `UNIQUE (code_hash)` complète (pas seulement partielle),
--      contraintes `CHECK` inter-colonnes et restriction `SELECT` par colonne pour
--      le rôle `authenticated`.
--   3. Idempotence atomique persistante (`public.admin_idempotency_keys`) liée à
--      `(actor_user_id, scope, resource_id, idempotency_key)` + `request_hash`
--      canonique + TTL 30 jours (`expires_at`), avec restitution du `result_snapshot`
--      initial lors d'un rejeu identique et rejet `409` en cas de divergence de
--      payload (`plan`/`reason`) sur la même portée/ressource.
--   4. Durcissement de `public.activate_license_key_atomic` (rejet pass-the-hash,
--      lookup canonique sur `code_hash` + compatibilité explicite, contrôle
--      `max_users`/capacité, audit avec `codeMasked` sans fuite, suppression de
--      `code`/`code_hash` du payload retourné).
--   5. Auto-vérification SQL post-création des privilèges `SECURITY DEFINER`, du
--      `search_path`, des surcharges de fonctions et de l'isolation RLS.
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 0. CONTRÔLES PRÉ-VOL SUR `public.license_keys` (AVANT TOUTE MODIFICATION)
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  v_has_code_hash boolean;
  v_empty_codes bigint;
  v_ambiguous_hex_codes bigint;
  v_invalid_existing_hashes bigint;
  v_existing_hash_mismatches bigint;
  v_collision_count bigint;
BEGIN
  IF to_regclass('public.license_keys') IS NULL THEN
    RAISE EXCEPTION 'Pre-flight failed: public.license_keys does not exist.';
  END IF;

  SELECT count(*) INTO v_empty_codes
  FROM public.license_keys
  WHERE code IS NULL OR btrim(code) = '';
  IF v_empty_codes > 0 THEN
    RAISE EXCEPTION 'Pre-flight failed: % license_keys rows have NULL or empty code.', v_empty_codes;
  END IF;

  -- Un code brut de 64 caractères hexadécimaux sans préfixe est ambigu (risque SHA-256 non préfixé).
  SELECT count(*) INTO v_ambiguous_hex_codes
  FROM public.license_keys
  WHERE btrim(code) ~ '^[0-9A-Fa-f]{64}$';
  IF v_ambiguous_hex_codes > 0 THEN
    RAISE EXCEPTION 'Pre-flight failed: % license_keys rows contain ambiguous unprefixed 64-hex codes.', v_ambiguous_hex_codes;
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'license_keys'
      AND column_name = 'code_hash'
  ) INTO v_has_code_hash;

  IF v_has_code_hash THEN
    EXECUTE $chk1$
      SELECT count(*)
      FROM public.license_keys
      WHERE code_hash IS NOT NULL
        AND NOT (code_hash ~ '^[0-9a-f]{64}$')
    $chk1$ INTO v_invalid_existing_hashes;
    IF v_invalid_existing_hashes > 0 THEN
      RAISE EXCEPTION 'Pre-flight failed: % rows have malformed non-hex code_hash.', v_invalid_existing_hashes;
    END IF;

    -- Ne jamais écraser un `code_hash` existant qui divergerait de `code`.
    EXECUTE $chk2$
      SELECT count(*)
      FROM public.license_keys
      WHERE code_hash IS NOT NULL
        AND (
          (code ~* '^sha256:[0-9a-f]{64}$' AND lower(substring(code FROM 8)) <> code_hash)
          OR (
            NOT (code ~* '^sha256:[0-9a-f]{64}$')
            AND lower(encode(pg_catalog.sha256(convert_to(upper(btrim(code)), 'UTF8')), 'hex')) <> code_hash
          )
        )
    $chk2$ INTO v_existing_hash_mismatches;
    IF v_existing_hash_mismatches > 0 THEN
      RAISE EXCEPTION 'Pre-flight failed: % rows have mismatched code vs existing code_hash (aborting without overwrite).', v_existing_hash_mismatches;
    END IF;
  END IF;

  -- Détection préalable des collisions potentielles avant tout UPDATE (aucune suppression de ligne).
  SELECT count(*) INTO v_collision_count
  FROM (
    SELECT CASE
      WHEN code ~* '^sha256:[0-9a-f]{64}$' THEN lower(substring(code FROM 8))
      ELSE lower(encode(pg_catalog.sha256(convert_to(upper(btrim(code)), 'UTF8')), 'hex'))
    END AS target_hash
    FROM public.license_keys
    GROUP BY 1
    HAVING count(*) > 1
  ) dup;
  IF v_collision_count > 0 THEN
    RAISE EXCEPTION 'Pre-flight failed: % duplicate SHA-256 license hash collisions detected prior to backfill.', v_collision_count;
  END IF;
END
$$;

-- -----------------------------------------------------------------------------
-- 1. ÉVOLUTION SÉCURISÉE ET BACKFILL NON DESTRUCTIF DE `public.license_keys`
-- -----------------------------------------------------------------------------
ALTER TABLE public.license_keys
  ADD COLUMN IF NOT EXISTS code_hash text,
  ADD COLUMN IF NOT EXISTS code_masked text;

DROP INDEX IF EXISTS public.idx_license_keys_code_hash_unique;

DO $$
DECLARE
  v_before_count bigint;
  v_after_count bigint;
  v_null_hashes bigint;
  v_invalid_hashes bigint;
  v_null_masked bigint;
  v_dup_hashes bigint;
  v_non_canonical_codes bigint;
BEGIN
  SELECT count(*) INTO v_before_count FROM public.license_keys;

  -- Backfill idempotent : ne modifie que les lignes incomplètes ou historiques en clair,
  -- sans jamais écraser un `code_hash` ou un `code_masked` déjà validé.
  UPDATE public.license_keys
  SET
    code_hash = COALESCE(
      code_hash,
      CASE
        WHEN code ~* '^sha256:[0-9a-f]{64}$' THEN lower(substring(code FROM 8))
        ELSE lower(encode(pg_catalog.sha256(convert_to(upper(btrim(code)), 'UTF8')), 'hex'))
      END
    ),
    code_masked = CASE
      WHEN code_masked IS NOT NULL
        AND char_length(btrim(code_masked)) BETWEEN 4 AND 64
        AND code_masked !~* '^sha256:'
        AND code_masked ~ '\*'
        THEN btrim(code_masked)
      WHEN code ~* '^sha256:[0-9a-f]{64}$'
        THEN 'PDI-' || upper(left(plan, 4)) || '-****-****-' || upper(right(replace(id::text, '-', ''), 4))
      WHEN char_length(btrim(code)) <= 8
        THEN upper(left(btrim(code), 2)) || '****' || upper(right(btrim(code), 2))
      ELSE
        'PDI-' || upper(left(plan, 4)) || '-****-****-' || upper(right(btrim(code), 4))
    END,
    code = 'SHA256:' || upper(
      COALESCE(
        code_hash,
        CASE
          WHEN code ~* '^sha256:[0-9a-f]{64}$' THEN lower(substring(code FROM 8))
          ELSE lower(encode(pg_catalog.sha256(convert_to(upper(btrim(code)), 'UTF8')), 'hex'))
        END
      )
    )
  WHERE code_hash IS NULL
     OR code_masked IS NULL
     OR code !~ '^SHA256:[0-9A-F]{64}$'
     OR code_masked ~* '^sha256:';

  SELECT count(*) INTO v_after_count FROM public.license_keys;
  IF v_before_count <> v_after_count THEN
    RAISE EXCEPTION 'Backfill integrity error: license_keys row count mismatch (% vs %).', v_before_count, v_after_count;
  END IF;

  SELECT count(*) INTO v_null_hashes FROM public.license_keys WHERE code_hash IS NULL;
  IF v_null_hashes > 0 THEN
    RAISE EXCEPTION 'Backfill integrity error: % rows still have NULL code_hash.', v_null_hashes;
  END IF;

  SELECT count(*) INTO v_invalid_hashes
  FROM public.license_keys
  WHERE NOT (code_hash ~ '^[0-9a-f]{64}$');
  IF v_invalid_hashes > 0 THEN
    RAISE EXCEPTION 'Backfill integrity error: % rows have non-canonical code_hash.', v_invalid_hashes;
  END IF;

  SELECT count(*) INTO v_null_masked
  FROM public.license_keys
  WHERE code_masked IS NULL
     OR NOT (char_length(btrim(code_masked)) BETWEEN 4 AND 64)
     OR code_masked ~* '^sha256:';
  IF v_null_masked > 0 THEN
    RAISE EXCEPTION 'Backfill integrity error: % rows have invalid code_masked.', v_null_masked;
  END IF;

  SELECT count(*) INTO v_dup_hashes
  FROM (
    SELECT code_hash FROM public.license_keys GROUP BY code_hash HAVING count(*) > 1
  ) d;
  IF v_dup_hashes > 0 THEN
    RAISE EXCEPTION 'Backfill integrity error: % duplicate code_hash entries detected.', v_dup_hashes;
  END IF;

  SELECT count(*) INTO v_non_canonical_codes
  FROM public.license_keys
  WHERE code <> ('SHA256:' || upper(code_hash));
  IF v_non_canonical_codes > 0 THEN
    RAISE EXCEPTION 'Backfill integrity error: % rows violate code = SHA256:<UPPER(code_hash)>.', v_non_canonical_codes;
  END IF;
END
$$;

ALTER TABLE public.license_keys
  ALTER COLUMN code_hash SET NOT NULL,
  ALTER COLUMN code_masked SET NOT NULL;

ALTER TABLE public.license_keys
  DROP CONSTRAINT IF EXISTS uq_license_keys_code_hash,
  DROP CONSTRAINT IF EXISTS chk_license_keys_code_hash_hex,
  DROP CONSTRAINT IF EXISTS chk_license_keys_code_masked_safe,
  DROP CONSTRAINT IF EXISTS chk_license_keys_code_matches_hash;

ALTER TABLE public.license_keys
  ADD CONSTRAINT uq_license_keys_code_hash UNIQUE (code_hash),
  ADD CONSTRAINT chk_license_keys_code_hash_hex CHECK (code_hash ~ '^[0-9a-f]{64}$'),
  ADD CONSTRAINT chk_license_keys_code_masked_safe CHECK (
    char_length(btrim(code_masked)) BETWEEN 4 AND 64
    AND code_masked !~* '^sha256:'
  ),
  ADD CONSTRAINT chk_license_keys_code_matches_hash CHECK (
    code = ('SHA256:' || upper(code_hash))
  );

-- Durcissement colonne sur `public.license_keys` : `authenticated` conserve les lectures RLS
-- sur ses métadonnées autorisées, mais n'a plus aucun privilège SELECT sur `code` ni `code_hash`.
REVOKE SELECT ON TABLE public.license_keys FROM PUBLIC, anon, authenticated;
GRANT SELECT (
  id,
  legacy_firestore_id,
  code_masked,
  type,
  plan,
  status,
  assigned_to_email,
  assigned_user_id,
  activated_by_email,
  activated_by_user_id,
  activated_at,
  expires_at,
  max_users,
  created_at,
  updated_at
) ON TABLE public.license_keys TO authenticated;

-- -----------------------------------------------------------------------------
-- 2. TABLE D'IDEMPOTENCE ATOMIQUE POUR OPÉRATIONS COMMERCIALES ADMIN
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.admin_idempotency_keys (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  scope text NOT NULL CHECK (char_length(btrim(scope)) BETWEEN 3 AND 64),
  resource_id uuid NOT NULL,
  idempotency_key text NOT NULL CHECK (idempotency_key ~ '^[A-Za-z0-9_.:-]{8,128}$'),
  actor_user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  request_hash text NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  outcome text NOT NULL DEFAULT 'completed' CHECK (outcome IN ('completed')),
  result_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '30 days')
);

-- Mise à niveau idempotente si une table R1 antérieure existait déjà
ALTER TABLE public.admin_idempotency_keys
  ADD COLUMN IF NOT EXISTS request_hash text,
  ADD COLUMN IF NOT EXISTS expires_at timestamptz NOT NULL DEFAULT (now() + interval '30 days');

UPDATE public.admin_idempotency_keys
SET request_hash = lower(encode(pg_catalog.sha256(convert_to(
  concat_ws(chr(31), lower(actor_user_id::text), scope, lower(resource_id::text), id::text),
  'UTF8'
)), 'hex'))
WHERE request_hash IS NULL;

ALTER TABLE public.admin_idempotency_keys
  ALTER COLUMN request_hash SET NOT NULL;

ALTER TABLE public.admin_idempotency_keys
  DROP CONSTRAINT IF EXISTS uq_admin_idempotency_scope_res_key,
  DROP CONSTRAINT IF EXISTS uq_admin_idempotency_actor_key,
  DROP CONSTRAINT IF EXISTS uq_admin_idempotency_actor_scope_res_key,
  DROP CONSTRAINT IF EXISTS chk_admin_idempotency_request_hash_hex;

DO $$
DECLARE
  v_idemp_dup_count bigint;
BEGIN
  SELECT count(*) INTO v_idemp_dup_count
  FROM (
    SELECT actor_user_id, scope, resource_id, idempotency_key
    FROM public.admin_idempotency_keys
    GROUP BY actor_user_id, scope, resource_id, idempotency_key
    HAVING count(*) > 1
  ) dup;

  IF v_idemp_dup_count > 0 THEN
    RAISE EXCEPTION 'Pre-flight failed: % duplicate (actor_user_id, scope, resource_id, idempotency_key) entries detected in admin_idempotency_keys.', v_idemp_dup_count;
  END IF;
END
$$;

ALTER TABLE public.admin_idempotency_keys
  ADD CONSTRAINT chk_admin_idempotency_request_hash_hex CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  ADD CONSTRAINT uq_admin_idempotency_actor_scope_res_key UNIQUE (actor_user_id, scope, resource_id, idempotency_key);

CREATE INDEX IF NOT EXISTS idx_admin_idempotency_expires_at
  ON public.admin_idempotency_keys (expires_at);

ALTER TABLE public.admin_idempotency_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.admin_idempotency_keys FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS admin_idempotency_service_role_only ON public.admin_idempotency_keys;
CREATE POLICY admin_idempotency_service_role_only
  ON public.admin_idempotency_keys
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

REVOKE ALL ON TABLE public.admin_idempotency_keys FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, DELETE ON TABLE public.admin_idempotency_keys TO service_role;

-- -----------------------------------------------------------------------------
-- 3. RPC TRANSACTIONNELLE ATOMIQUE : MUTATION D'ABONNEMENT + IDEMPOTENCE + AUDIT
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.sa03_mutate_subscription_atomic(
  p_actor_user_id uuid,
  p_subscription_id uuid,
  p_action text,
  p_plan text DEFAULT NULL,
  p_idempotency_key text DEFAULT NULL,
  p_reason text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $$
DECLARE
  v_now timestamptz := now();
  v_actor_profile public.profiles%ROWTYPE;
  v_actor_confirmed timestamptz;
  v_sub public.subscriptions%ROWTYPE;
  v_action text := btrim(COALESCE(p_action, ''));
  v_plan text := btrim(COALESCE(p_plan, ''));
  v_clean_reason text := NULLIF(btrim(COALESCE(p_reason, '')), '');
  v_idemp_key text := btrim(COALESCE(p_idempotency_key, ''));
  v_scope text;
  v_request_hash text;
  v_existing_idemp public.admin_idempotency_keys%ROWTYPE;
  v_has_entitlement boolean := false;
  v_required_plan text;
  v_base_start timestamptz;
  v_next_end timestamptz;
  v_event_type text;
  v_severity text := 'warning';
  v_prev_status text;
  v_prev_plan text;
  v_prev_end timestamptz;
  v_prev_rank integer;
  v_next_rank integer;
BEGIN
  IF NOT public.is_service_role() THEN
    RAISE EXCEPTION 'Forbidden: sa03_mutate_subscription_atomic is strictly restricted to service_role.'
      USING ERRCODE = '42501';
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

  IF v_action NOT IN ('suspend', 'reactivate', 'cancel', 'expire', 'renew', 'change_plan') THEN
    RETURN jsonb_build_object(
      'ok', false,
      'statusCode', 400,
      'code', 'commercial/invalid-subscription-action',
      'error', format('Action d''abonnement non supportée : %s', v_action)
    );
  END IF;

  IF v_action = 'renew' AND NOT (v_idemp_key ~ '^[A-Za-z0-9_.:-]{8,128}$') THEN
    RETURN jsonb_build_object(
      'ok', false,
      'statusCode', 400,
      'code', 'commercial/idempotency-key-required',
      'error', 'Une clé d''idempotence valide est obligatoire pour renouveler un abonnement.'
    );
  END IF;

  IF v_idemp_key <> '' AND NOT (v_idemp_key ~ '^[A-Za-z0-9_.:-]{8,128}$') THEN
    RETURN jsonb_build_object(
      'ok', false,
      'statusCode', 400,
      'code', 'commercial/idempotency-key-required',
      'error', 'Format de clé d''idempotence invalide.'
    );
  END IF;

  v_scope := 'subscription_' || v_action;

  IF v_idemp_key <> '' THEN
    v_request_hash := lower(encode(pg_catalog.sha256(convert_to(
      concat_ws(
        chr(31),
        lower(p_actor_user_id::text),
        v_scope,
        lower(p_subscription_id::text),
        v_action,
        lower(COALESCE(NULLIF(v_plan, ''), '')),
        COALESCE(v_clean_reason, '')
      ),
      'UTF8'
    )), 'hex'));

    -- Verrou transactionnel par (actor_user_id, scope, resource_id, idempotency_key)
    -- pour sérialiser tout rejeu concurrent sans bloquer d'autres acteurs/ressources/actions.
    PERFORM pg_advisory_xact_lock(
      pg_catalog.hashtext(lower(p_actor_user_id::text) || ':' || v_scope),
      pg_catalog.hashtext(lower(p_subscription_id::text) || ':' || v_idemp_key)
    );

    -- Purge d'une clé expirée au-delà du TTL de 30 jours sur le même quadrant canonique
    DELETE FROM public.admin_idempotency_keys
    WHERE actor_user_id = p_actor_user_id
      AND scope = v_scope
      AND resource_id = p_subscription_id
      AND idempotency_key = v_idemp_key
      AND expires_at <= v_now;

    SELECT * INTO v_existing_idemp
    FROM public.admin_idempotency_keys
    WHERE actor_user_id = p_actor_user_id
      AND scope = v_scope
      AND resource_id = p_subscription_id
      AND idempotency_key = v_idemp_key
    FOR UPDATE;

    IF FOUND THEN
      IF v_existing_idemp.request_hash <> v_request_hash THEN
        RETURN jsonb_build_object(
          'ok', false,
          'statusCode', 409,
          'code', 'commercial/idempotency-key-payload-mismatch',
          'error', 'Conflit d''idempotence : cette clé a déjà été utilisée pour cette action et cette ressource avec des paramètres différents.'
        );
      END IF;

      RETURN jsonb_build_object(
        'ok', true,
        'statusCode', 200,
        'idempotentReplay', true,
        'subscription', COALESCE(
          v_existing_idemp.result_snapshot -> 'subscription',
          '{}'::jsonb
        )
      );
    END IF;
  END IF;

  -- Verrouillage exclusif de la ligne d'abonnement
  SELECT * INTO v_sub
  FROM public.subscriptions
  WHERE id = p_subscription_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'ok', false,
      'statusCode', 404,
      'code', 'commercial/subscription-not-found',
      'error', 'Abonnement introuvable.'
    );
  END IF;

  v_prev_status := v_sub.status;
  v_prev_plan := v_sub.plan;
  v_prev_end := v_sub.current_period_end;

  IF v_prev_status = 'revoked' THEN
    RETURN jsonb_build_object(
      'ok', false,
      'statusCode', 409,
      'code', 'commercial/subscription-revoked-terminal',
      'error', 'Un abonnement révoqué est dans un état terminal irréversible.'
    );
  END IF;

  IF v_action = 'renew' THEN
    IF v_sub.billing_cycle = 'lifetime' OR v_prev_status NOT IN ('active', 'past_due', 'expired') THEN
      RETURN jsonb_build_object(
        'ok', false,
        'statusCode', 409,
        'code', 'commercial/invalid-subscription-transition',
        'error', format('Renouvellement interdit pour un abonnement %s (%s).', v_prev_status, v_sub.billing_cycle)
      );
    END IF;
  END IF;

  -- Vérification de légitimité financière (paiement completed ou licence active)
  IF v_action IN ('reactivate', 'renew', 'change_plan') THEN
    v_required_plan := CASE WHEN v_action = 'change_plan' THEN v_plan ELSE v_prev_plan END;

    SELECT (
      EXISTS (
        SELECT 1 FROM public.payments p
        WHERE p.user_id = v_sub.user_id
          AND p.status = 'completed'
          AND (p.subscription_id IS NULL OR p.subscription_id = v_sub.id)
          AND p.plan = v_required_plan
      )
      OR (
        v_sub.license_key_id IS NOT NULL AND EXISTS (
          SELECT 1 FROM public.license_keys lk
          WHERE lk.id = v_sub.license_key_id
            AND lk.status = 'active'
            AND lk.expires_at > v_now
            AND lk.plan = v_required_plan
        )
      )
    ) INTO v_has_entitlement;
  END IF;

  IF v_action = 'suspend' THEN
    IF v_prev_status NOT IN ('active', 'past_due') THEN
      RETURN jsonb_build_object('ok', false, 'statusCode', 409, 'code', 'commercial/invalid-subscription-transition', 'error', 'Transition suspend interdite.');
    END IF;
    UPDATE public.subscriptions SET status = 'suspended', updated_at = v_now WHERE id = v_sub.id RETURNING * INTO v_sub;
    v_event_type := 'commercial_subscription_suspended';
  ELSIF v_action = 'cancel' THEN
    IF v_prev_status NOT IN ('pending_activation', 'active', 'past_due', 'suspended') THEN
      RETURN jsonb_build_object('ok', false, 'statusCode', 409, 'code', 'commercial/invalid-subscription-transition', 'error', 'Transition cancel interdite.');
    END IF;
    UPDATE public.subscriptions SET status = 'canceled', canceled_at = v_now, updated_at = v_now WHERE id = v_sub.id RETURNING * INTO v_sub;
    v_event_type := 'commercial_subscription_canceled';
  ELSIF v_action = 'expire' THEN
    IF v_prev_status NOT IN ('active', 'past_due', 'suspended') THEN
      RETURN jsonb_build_object('ok', false, 'statusCode', 409, 'code', 'commercial/invalid-subscription-transition', 'error', 'Transition expire interdite.');
    END IF;
    IF v_sub.billing_cycle = 'lifetime' OR (v_prev_end IS NOT NULL AND v_prev_end > v_now) THEN
      RETURN jsonb_build_object('ok', false, 'statusCode', 409, 'code', 'commercial/subscription-period-still-valid', 'error', 'Échéance non atteinte.');
    END IF;
    UPDATE public.subscriptions SET status = 'expired', updated_at = v_now WHERE id = v_sub.id RETURNING * INTO v_sub;
    v_event_type := 'commercial_subscription_expired';
  ELSIF v_action = 'reactivate' THEN
    IF v_prev_status NOT IN ('pending_activation', 'past_due', 'suspended', 'canceled') THEN
      RETURN jsonb_build_object('ok', false, 'statusCode', 409, 'code', 'commercial/invalid-subscription-transition', 'error', 'Transition reactivate interdite.');
    END IF;
    IF v_sub.billing_cycle <> 'lifetime' AND v_prev_end IS NOT NULL AND v_prev_end <= v_now THEN
      RETURN jsonb_build_object('ok', false, 'statusCode', 409, 'code', 'commercial/invalid-subscription-transition', 'error', 'Période déjà échue.');
    END IF;
    IF NOT v_has_entitlement THEN
      RETURN jsonb_build_object('ok', false, 'statusCode', 409, 'code', 'commercial/confirmed-payment-required', 'error', 'Paiement confirmé ou licence active requis.');
    END IF;
    UPDATE public.subscriptions SET status = 'active', canceled_at = NULL, updated_at = v_now WHERE id = v_sub.id RETURNING * INTO v_sub;
    v_event_type := 'commercial_subscription_reactivated';
    v_severity := 'info';
  ELSIF v_action = 'renew' THEN
    IF NOT v_has_entitlement THEN
      RETURN jsonb_build_object('ok', false, 'statusCode', 409, 'code', 'commercial/confirmed-payment-required', 'error', 'Paiement confirmé ou licence active requis pour le renouvellement.');
    END IF;
    v_base_start := CASE WHEN v_prev_end IS NOT NULL AND v_prev_end > v_now THEN v_prev_end ELSE v_now END;
    v_next_end := CASE
      WHEN v_sub.billing_cycle = 'yearly' THEN v_base_start + interval '1 year'
      WHEN v_sub.billing_cycle = 'trial' THEN v_base_start + interval '7 days'
      ELSE v_base_start + interval '30 days'
    END;
    UPDATE public.subscriptions
    SET status = 'active',
        current_period_start = v_base_start,
        current_period_end = v_next_end,
        canceled_at = NULL,
        updated_at = v_now
    WHERE id = v_sub.id
    RETURNING * INTO v_sub;

    v_event_type := 'commercial_subscription_renewed';
    v_severity := 'info';
  ELSIF v_action = 'change_plan' THEN
    IF v_plan NOT IN ('basic', 'pro', 'team', 'enterprise') THEN
      RETURN jsonb_build_object('ok', false, 'statusCode', 400, 'code', 'commercial/invalid-plan', 'error', 'Plan invalide.');
    END IF;
    IF v_plan = v_prev_plan THEN
      RETURN jsonb_build_object('ok', false, 'statusCode', 400, 'code', 'commercial/plan-unchanged', 'error', 'Plan inchangé.');
    END IF;
    IF v_prev_status = 'expired' THEN
      RETURN jsonb_build_object('ok', false, 'statusCode', 409, 'code', 'commercial/invalid-subscription-transition', 'error', 'Abonnement expiré.');
    END IF;
    v_prev_rank := CASE v_prev_plan WHEN 'basic' THEN 1 WHEN 'pro' THEN 2 WHEN 'team' THEN 3 ELSE 4 END;
    v_next_rank := CASE v_plan WHEN 'basic' THEN 1 WHEN 'pro' THEN 2 WHEN 'team' THEN 3 ELSE 4 END;
    IF v_next_rank > v_prev_rank AND NOT v_has_entitlement THEN
      RETURN jsonb_build_object('ok', false, 'statusCode', 409, 'code', 'commercial/confirmed-payment-required', 'error', 'Montée en gamme refusée sans paiement confirmé.');
    END IF;
    UPDATE public.subscriptions SET plan = v_plan, updated_at = v_now WHERE id = v_sub.id RETURNING * INTO v_sub;
    v_event_type := 'commercial_subscription_plan_changed';
  END IF;

  IF v_idemp_key <> '' THEN
    INSERT INTO public.admin_idempotency_keys (
      scope,
      resource_id,
      idempotency_key,
      actor_user_id,
      request_hash,
      outcome,
      result_snapshot,
      created_at,
      expires_at
    ) VALUES (
      v_scope,
      v_sub.id,
      v_idemp_key,
      p_actor_user_id,
      v_request_hash,
      'completed',
      jsonb_build_object(
        'subscription', to_jsonb(v_sub),
        'status', v_sub.status,
        'plan', v_sub.plan,
        'currentPeriodEnd', v_sub.current_period_end
      ),
      v_now,
      v_now + interval '30 days'
    );
  END IF;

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
    v_sub.user_id,
    v_event_type,
    'subscriptions',
    v_sub.id::text,
    v_severity,
    jsonb_strip_nulls(jsonb_build_object(
      'action', v_action,
      'previousStatus', v_prev_status,
      'newStatus', v_sub.status,
      'previousPlan', v_prev_plan,
      'newPlan', v_sub.plan,
      'previousPeriodEnd', v_prev_end,
      'newPeriodEnd', v_sub.current_period_end,
      'idempotencyKey', NULLIF(v_idemp_key, ''),
      'requestHash', v_request_hash,
      'reason', v_clean_reason
    ))
  );

  RETURN jsonb_build_object(
    'ok', true,
    'statusCode', 200,
    'idempotentReplay', false,
    'subscription', to_jsonb(v_sub)
  );
END;
$$;

-- -----------------------------------------------------------------------------
-- 4. MISE À JOUR ATOMIQUE DE `activate_license_key_atomic` (ANTI-PASS-THE-HASH)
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
  v_code_hash text;
  v_email text := lower(btrim(COALESCE(p_user_email, '')));
  v_auth_email text;
  v_email_confirmed_at timestamptz;
  v_key public.license_keys%ROWTYPE;
  v_profile public.profiles%ROWTYPE;
  v_safe_masked text;
  v_linked_sub_count integer := 0;
BEGIN
  IF NOT public.is_service_role() THEN
    RAISE EXCEPTION 'Forbidden: activate_license_key_atomic is strictly restricted to service_role.'
      USING ERRCODE = '42501';
  END IF;

  -- Rejet strict de toute tentative de pass-the-hash (SHA256:... ou digest 64-hex direct)
  IF v_code = ''
     OR char_length(v_code) < 6
     OR char_length(v_code) > 64
     OR v_code ~* '^SHA256:'
     OR v_code ~ '^[0-9A-F]{64}$'
  THEN
    RETURN jsonb_build_object(
      'ok', false,
      'statusCode', 400,
      'code', 'license/invalid-code',
      'error', 'Code de licence invalide (format brut requis, aucune empreinte directe acceptée).'
    );
  END IF;

  v_code_hash := lower(encode(pg_catalog.sha256(convert_to(v_code, 'UTF8')), 'hex'));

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

  -- Lookup canonique sur `code_hash`, avec compatibilité explicite `SHA256:<HEX>` / legacy plaintext
  SELECT * INTO v_key
  FROM public.license_keys
  WHERE code_hash = v_code_hash
     OR code = 'SHA256:' || upper(v_code_hash)
     OR upper(code) = v_code
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'statusCode', 404, 'code', 'LICENSE_NOT_FOUND', 'error', 'Clé de licence introuvable ou invalide.');
  END IF;

  IF v_key.status <> 'generated'
     OR v_key.activated_at IS NOT NULL
     OR v_key.activated_by_user_id IS NOT NULL
  THEN
    RETURN jsonb_build_object('ok', false, 'statusCode', 409, 'code', 'LICENSE_ALREADY_USED_OR_REVOKED', 'error', format('Cette clé de licence n''est plus activable (statut: %s).', v_key.status));
  END IF;

  IF v_key.expires_at <= v_now THEN
    UPDATE public.license_keys SET status = 'expired', updated_at = v_now WHERE id = v_key.id;
    RETURN jsonb_build_object('ok', false, 'statusCode', 410, 'code', 'LICENSE_EXPIRED', 'error', 'Cette clé de licence a expiré.');
  END IF;

  IF v_key.assigned_to_email IS NOT NULL AND lower(btrim(v_key.assigned_to_email)) <> v_auth_email THEN
    RETURN jsonb_build_object('ok', false, 'statusCode', 403, 'code', 'LICENSE_EMAIL_MISMATCH', 'error', 'Cette clé de licence est assignée à une autre adresse email.');
  END IF;

  SELECT count(*)::integer INTO v_linked_sub_count
  FROM public.subscriptions s
  WHERE s.license_key_id = v_key.id;

  IF v_key.max_users < 1 OR v_linked_sub_count >= v_key.max_users THEN
    RETURN jsonb_build_object(
      'ok', false,
      'statusCode', 409,
      'code', 'LICENSE_USAGE_LIMIT_REACHED',
      'error', 'La limite d''utilisateurs ou d''activations autorisée pour cette clé de licence est atteinte.'
    );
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
    user_id, plan, billing_cycle, status, provider, license_key_id, current_period_start, current_period_end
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

  v_safe_masked := COALESCE(
    NULLIF(btrim(v_key.code_masked), ''),
    'PDI-' || upper(left(v_key.plan, 4)) || '-****-****-' || upper(right(replace(v_key.id::text, '-', ''), 4))
  );

  INSERT INTO public.audit_logs (
    actor_user_id, target_user_id, event_type, resource_type, resource_id, severity, metadata
  ) VALUES (
    p_user_id,
    p_user_id,
    'license_key_activated',
    'license_keys',
    v_key.id::text,
    'info',
    jsonb_build_object(
      'plan', v_key.plan,
      'licenseType', v_key.type,
      'codeMasked', v_safe_masked,
      'hashAlgorithm', 'sha256'
    )
  );

  RETURN jsonb_build_object(
    'ok', true,
    'statusCode', 200,
    'profile', to_jsonb(v_profile),
    'licenseKey', (to_jsonb(v_key) - 'code' - 'code_hash') || jsonb_build_object('codeMasked', v_safe_masked)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.sa03_mutate_subscription_atomic(uuid, uuid, text, text, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.activate_license_key_atomic(uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.sa03_mutate_subscription_atomic(uuid, uuid, text, text, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.activate_license_key_atomic(uuid, text, text) TO service_role;

-- -----------------------------------------------------------------------------
-- 5. AUTO-VÉRIFICATION POST-CRÉATION (PRIVILÈGES SECURITY DEFINER, SURCHARGES, RLS)
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  v_fn_name text;
  v_fn_count integer;
  v_proc record;
  v_rls_enabled boolean;
  v_rls_forced boolean;
BEGIN
  FOREACH v_fn_name IN ARRAY ARRAY['sa03_mutate_subscription_atomic', 'activate_license_key_atomic']
  LOOP
    SELECT count(*) INTO v_fn_count
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname = v_fn_name;

    IF v_fn_count <> 1 THEN
      RAISE EXCEPTION 'Post-DDL verification failed: expected exactly 1 definition of public.% (found %).', v_fn_name, v_fn_count;
    END IF;

    SELECT p.oid, p.prosecdef, p.proconfig
    INTO v_proc
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname = v_fn_name;

    IF NOT v_proc.prosecdef THEN
      RAISE EXCEPTION 'Post-DDL verification failed: public.% is not SECURITY DEFINER.', v_fn_name;
    END IF;

    IF v_proc.proconfig IS NULL OR NOT ('search_path=pg_catalog, public, auth' = ANY(v_proc.proconfig)) THEN
      RAISE EXCEPTION 'Post-DDL verification failed: public.% lacks pinned search_path=pg_catalog, public, auth.', v_fn_name;
    END IF;

    IF pg_catalog.has_function_privilege('public', v_proc.oid, 'EXECUTE')
       OR pg_catalog.has_function_privilege('anon', v_proc.oid, 'EXECUTE')
       OR pg_catalog.has_function_privilege('authenticated', v_proc.oid, 'EXECUTE')
    THEN
      RAISE EXCEPTION 'Post-DDL verification failed: public.% must NOT grant EXECUTE to PUBLIC/anon/authenticated.', v_fn_name;
    END IF;

    IF NOT pg_catalog.has_function_privilege('service_role', v_proc.oid, 'EXECUTE') THEN
      RAISE EXCEPTION 'Post-DDL verification failed: public.% must grant EXECUTE to service_role.', v_fn_name;
    END IF;
  END LOOP;

  SELECT relrowsecurity, relforcerowsecurity
  INTO v_rls_enabled, v_rls_forced
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public'
    AND c.relname = 'admin_idempotency_keys';

  IF NOT COALESCE(v_rls_enabled, false) OR NOT COALESCE(v_rls_forced, false) THEN
    RAISE EXCEPTION 'Post-DDL verification failed: admin_idempotency_keys must have ENABLE and FORCE ROW LEVEL SECURITY.';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint con
    JOIN pg_class c ON c.oid = con.conrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relname = 'admin_idempotency_keys'
      AND con.conname = 'uq_admin_idempotency_actor_scope_res_key'
      AND con.contype = 'u'
      AND (
        SELECT array_agg(att.attname::text ORDER BY u.ord)
        FROM unnest(con.conkey) WITH ORDINALITY AS u(attnum, ord)
        JOIN pg_attribute att ON att.attrelid = c.oid AND att.attnum = u.attnum
      ) = ARRAY['actor_user_id', 'scope', 'resource_id', 'idempotency_key']
  ) THEN
    RAISE EXCEPTION 'Post-DDL verification failed: uq_admin_idempotency_actor_scope_res_key UNIQUE(actor_user_id, scope, resource_id, idempotency_key) missing.';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_constraint con
    JOIN pg_class c ON c.oid = con.conrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relname = 'admin_idempotency_keys'
      AND con.conname = 'uq_admin_idempotency_actor_key'
  ) THEN
    RAISE EXCEPTION 'Post-DDL verification failed: legacy restrictive constraint uq_admin_idempotency_actor_key must not exist.';
  END IF;
END
$$;

COMMIT;

-- =============================================================================
-- PROCÉDURE DE ROLLBACK (SI NÉCESSAIRE APRÈS APPLICATION MANUELLE APPROUVÉE)
-- =============================================================================
-- AVERTISSEMENT IMPORTANT :
-- Le backfill `code -> SHA256:<64HEX>` étant volontairement irréversible par
-- hachage SHA-256, AUCUNE restauration des codes en clair n'est possible via SQL
-- seul : une sauvegarde logique préalable (`pg_dump --table=public.license_keys`)
-- est STRICTEMENT OBLIGATOIRE avant toute exécution en production.
--
-- Ordre de rollback DDL si nécessaire (après restauration `license_keys`) :
--   DROP FUNCTION IF EXISTS public.sa03_mutate_subscription_atomic(uuid, uuid, text, text, text, text);
--   DROP TABLE IF EXISTS public.admin_idempotency_keys;
--   ALTER TABLE IF EXISTS public.license_keys
--     DROP CONSTRAINT IF EXISTS chk_license_keys_code_matches_hash,
--     DROP CONSTRAINT IF EXISTS chk_license_keys_code_masked_safe,
--     DROP CONSTRAINT IF EXISTS chk_license_keys_code_hash_hex,
--     DROP CONSTRAINT IF EXISTS uq_license_keys_code_hash;
--   ALTER TABLE IF EXISTS public.license_keys
--     DROP COLUMN IF EXISTS code_masked,
--     DROP COLUMN IF EXISTS code_hash;
--   GRANT SELECT ON TABLE public.license_keys TO authenticated;
