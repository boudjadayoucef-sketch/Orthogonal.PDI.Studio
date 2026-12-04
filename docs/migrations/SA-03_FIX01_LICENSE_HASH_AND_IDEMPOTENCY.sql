-- =============================================================================
-- ORTHOGONAL PD&I STUDIO — SA-03-FIX-01 (WORKFLOW 4.3)
-- PROPOSITION DE MIGRATION SQL LOCALE (NON EXÉCUTÉE SUR SUPABASE DISTANT)
-- =============================================================================
--
-- STATUT : LIVRABLE SQL PROPOSÉ UNIQUEMENT (hors `supabase/migrations/`).
-- - Ce fichier N'A PAS été exécuté sur Supabase Cloud.
-- - Objectifs :
--   1. Stockage haché irréversible des clés de licence (`code_hash` + `code_masked`)
--      avec backfill non destructif et vérifications pré/post-migration.
--   2. Idempotence atomique persistante (`public.admin_idempotency_keys`) et RPC SQL
--      transactionnelles (`FOR UPDATE` + mutation + `public.audit_logs` atomique).
--   3. Mise à jour de `public.activate_license_key_atomic` pour lookup par hash
--      et suppression de `code` / `code_hash` du payload JSON retourné.
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. ÉVOLUTION SÉCURISÉE DE `public.license_keys` (HASH SHA-256 UNIQUEMENT)
-- -----------------------------------------------------------------------------
ALTER TABLE IF EXISTS public.license_keys
  ADD COLUMN IF NOT EXISTS code_hash text
    CHECK (code_hash IS NULL OR code_hash ~ '^[0-9a-f]{64}$'),
  ADD COLUMN IF NOT EXISTS code_masked text
    CHECK (code_masked IS NULL OR char_length(btrim(code_masked)) BETWEEN 4 AND 64);

-- Backfill non destructif :
-- - Les clés déjà stockées sous forme `SHA256:<64hex>` conservent leur empreinte.
-- - Les clés historiques en clair sont converties en `SHA256:<64hex>` et `code_hash`,
--   sans perte de données fonctionnelles ni réutilisation de clés consommées.
DO $$
DECLARE
  v_before_count bigint;
  v_after_count bigint;
  v_null_hashes bigint;
  v_dup_hashes bigint;
  v_plaintext_remaining bigint;
BEGIN
  SELECT count(*) INTO v_before_count FROM public.license_keys;

  UPDATE public.license_keys
  SET
    code_hash = CASE
      WHEN code ~* '^sha256:[0-9a-f]{64}$' THEN lower(substring(code FROM 8))
      ELSE lower(encode(pg_catalog.sha256(convert_to(upper(btrim(code)), 'UTF8')), 'hex'))
    END,
    code_masked = COALESCE(
      code_masked,
      CASE
        WHEN code ~* '^sha256:[0-9a-f]{64}$'
          THEN 'PDI-' || upper(left(plan, 4)) || '-****-****-' || upper(right(replace(id::text, '-', ''), 4))
        WHEN char_length(btrim(code)) <= 8
          THEN upper(left(btrim(code), 2)) || '****' || upper(right(btrim(code), 2))
        ELSE
          'PDI-' || upper(left(plan, 4)) || '-****-****-' || upper(right(btrim(code), 4))
      END
    ),
    code = CASE
      WHEN code ~* '^sha256:[0-9a-f]{64}$' THEN upper(btrim(code))
      ELSE 'SHA256:' || upper(encode(pg_catalog.sha256(convert_to(upper(btrim(code)), 'UTF8')), 'hex'))
    END;

  SELECT count(*) INTO v_after_count FROM public.license_keys;
  IF v_before_count <> v_after_count THEN
    RAISE EXCEPTION 'Backfill integrity error: license_keys row count mismatch (% vs %)', v_before_count, v_after_count;
  END IF;

  SELECT count(*) INTO v_null_hashes FROM public.license_keys WHERE code_hash IS NULL;
  IF v_null_hashes > 0 THEN
    RAISE EXCEPTION 'Backfill integrity error: % rows still have NULL code_hash', v_null_hashes;
  END IF;

  SELECT count(*) INTO v_dup_hashes
  FROM (
    SELECT code_hash FROM public.license_keys GROUP BY code_hash HAVING count(*) > 1
  ) d;
  IF v_dup_hashes > 0 THEN
    RAISE EXCEPTION 'Backfill integrity error: % duplicate code_hash entries detected', v_dup_hashes;
  END IF;

  SELECT count(*) INTO v_plaintext_remaining
  FROM public.license_keys
  WHERE NOT (code ~* '^sha256:[0-9a-f]{64}$');
  IF v_plaintext_remaining > 0 THEN
    RAISE EXCEPTION 'Backfill integrity error: % plaintext license codes remain', v_plaintext_remaining;
  END IF;
END
$$;

CREATE UNIQUE INDEX IF NOT EXISTS idx_license_keys_code_hash_unique
  ON public.license_keys (code_hash)
  WHERE code_hash IS NOT NULL;

-- -----------------------------------------------------------------------------
-- 2. TABLE D'IDEMPOTENCE ATOMIQUE POUR OPÉRATIONS COMMERCIALES ADMIN
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.admin_idempotency_keys (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  scope text NOT NULL CHECK (char_length(btrim(scope)) BETWEEN 3 AND 64),
  resource_id uuid NOT NULL,
  idempotency_key text NOT NULL CHECK (idempotency_key ~ '^[A-Za-z0-9_.:-]{8,128}$'),
  actor_user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  outcome text NOT NULL DEFAULT 'completed' CHECK (outcome IN ('completed')),
  result_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_admin_idempotency_scope_res_key UNIQUE (scope, resource_id, idempotency_key)
);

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
GRANT SELECT, INSERT ON TABLE public.admin_idempotency_keys TO service_role;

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
  v_idemp_key text := btrim(COALESCE(p_idempotency_key, ''));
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

  -- Verrouillage exclusif de la ligne d'abonnement (bloque toute course parallèle)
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
    IF NOT (v_idemp_key ~ '^[A-Za-z0-9_.:-]{8,128}$') THEN
      RETURN jsonb_build_object(
        'ok', false,
        'statusCode', 400,
        'code', 'commercial/idempotency-key-required',
        'error', 'Une clé d''idempotence valide est obligatoire.'
      );
    END IF;

    SELECT * INTO v_existing_idemp
    FROM public.admin_idempotency_keys
    WHERE scope = 'subscription_renew'
      AND resource_id = p_subscription_id
      AND idempotency_key = v_idemp_key;

    IF FOUND THEN
      RETURN jsonb_build_object(
        'ok', true,
        'statusCode', 200,
        'idempotentReplay', true,
        'subscription', to_jsonb(v_sub)
      );
    END IF;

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

    INSERT INTO public.admin_idempotency_keys (scope, resource_id, idempotency_key, actor_user_id, result_snapshot)
    VALUES ('subscription_renew', v_sub.id, v_idemp_key, p_actor_user_id, jsonb_build_object('currentPeriodEnd', v_next_end));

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
      'reason', NULLIF(btrim(COALESCE(p_reason, '')), '')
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
-- 4. MISE À JOUR ATOMIQUE DE `activate_license_key_atomic` (LOOKUP PAR HASH)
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
BEGIN
  IF NOT public.is_service_role() THEN
    RAISE EXCEPTION 'Forbidden: activate_license_key_atomic is strictly restricted to service_role.'
      USING ERRCODE = '42501';
  END IF;

  IF v_code ~* '^SHA256:[0-9A-F]{64}$' THEN
    v_code_hash := lower(substring(v_code FROM 8));
  ELSE
    v_code_hash := lower(encode(pg_catalog.sha256(convert_to(v_code, 'UTF8')), 'hex'));
  END IF;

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
  WHERE code_hash = v_code_hash
     OR upper(code) = 'SHA256:' || upper(v_code_hash)
     OR upper(code) = v_code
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

  INSERT INTO public.audit_logs (
    actor_user_id, target_user_id, event_type, resource_type, resource_id, severity, metadata
  ) VALUES (
    p_user_id,
    p_user_id,
    'license_key_activated',
    'license_keys',
    v_key.id::text,
    'info',
    jsonb_build_object('plan', v_key.plan, 'licenseType', v_key.type)
  );

  v_safe_masked := COALESCE(
    v_key.code_masked,
    'PDI-' || upper(left(v_key.plan, 4)) || '-****-****-' || upper(right(replace(v_key.id::text, '-', ''), 4))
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

COMMIT;

-- =============================================================================
-- PROCÉDURE DE ROLLBACK (SI NÉCESSAIRE APRÈS APPLICATION MANUELLE APPROUVÉE)
-- =============================================================================
-- Note : le backfill `code -> SHA256:<hex>` étant volontairement irréversible,
-- une sauvegarde logique (`pg_dump --table=public.license_keys`) est obligatoire
-- avant toute exécution en production.
-- DROP FUNCTION IF EXISTS public.sa03_mutate_subscription_atomic(uuid, uuid, text, text, text, text);
-- DROP TABLE IF EXISTS public.admin_idempotency_keys;
-- DROP INDEX IF EXISTS public.idx_license_keys_code_hash_unique;
-- ALTER TABLE IF EXISTS public.license_keys DROP COLUMN IF EXISTS code_masked, DROP COLUMN IF EXISTS code_hash;
