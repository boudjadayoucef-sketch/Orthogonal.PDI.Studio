-- =============================================================================
-- ORTHOGONAL PD&I STUDIO — SA-03 (WORKFLOW 4.3)
-- LIVRABLE SQL OPTIONNEL PROPOSÉ (NON EXÉCUTÉ — HORS `supabase/migrations/`)
-- =============================================================================
--
-- STATUT : PROPOSITION TECHNIQUE UNIQUEMENT.
-- - Ce fichier N'EST PAS une migration appliquée et N'A PAS été exécuté sur Supabase Cloud.
-- - Il documente exclusivement les évolutions optionnelles pour combler les écarts
--   constatés lors de l'audit SA-03 entre MIG-02/MIG-06 et la gestion commerciale complète.
--
-- Écarts MIG-02 / MIG-06 constatés lors de l'audit SA-03 :
-- 1. `public.payments` :
--    - Absence de `confirmed_at` et `canceled_at` (seuls `created_at`, `updated_at`,
--      `associated_at` existent).
--    - Absence d'une colonne structurée `refund_reference` / `refunded_at`.
-- 2. `public.license_keys` :
--    - Absence de compteur `activation_count` distinct de `max_users` et de table
--      d'historique multi-sièges `license_key_activations`.
--    - Absence de colonne `code_hash` indexée pour stockage/recherche par empreinte.
-- 3. `public.commercial_visits` :
--    - Absence de `lead_status`, `product_interest`, `conversion_status`,
--      `converted_subscription_id`, `converted_payment_id` et `referrer`.
-- =============================================================================

-- 1. Évolution optionnelle de `public.payments`
ALTER TABLE IF EXISTS public.payments
  ADD COLUMN IF NOT EXISTS confirmed_at timestamptz,
  ADD COLUMN IF NOT EXISTS canceled_at timestamptz,
  ADD COLUMN IF NOT EXISTS refunded_at timestamptz,
  ADD COLUMN IF NOT EXISTS refund_reference text
    CHECK (refund_reference IS NULL OR char_length(btrim(refund_reference)) BETWEEN 1 AND 128);

CREATE INDEX IF NOT EXISTS idx_payments_status_created
  ON public.payments (status, created_at DESC);

-- 2. Évolution optionnelle de `public.license_keys`
ALTER TABLE IF EXISTS public.license_keys
  ADD COLUMN IF NOT EXISTS code_hash text
    CHECK (code_hash IS NULL OR char_length(code_hash) = 64),
  ADD COLUMN IF NOT EXISTS activation_count integer NOT NULL DEFAULT 0
    CHECK (activation_count >= 0);

CREATE UNIQUE INDEX IF NOT EXISTS idx_license_keys_code_hash_unique
  ON public.license_keys (code_hash)
  WHERE code_hash IS NOT NULL;

-- 3. Évolution optionnelle de `public.commercial_visits`
ALTER TABLE IF EXISTS public.commercial_visits
  ADD COLUMN IF NOT EXISTS lead_status text
    CHECK (lead_status IS NULL OR lead_status IN ('new', 'qualified', 'contacted', 'converted', 'archived')),
  ADD COLUMN IF NOT EXISTS product_interest text
    CHECK (product_interest IS NULL OR char_length(product_interest) <= 64),
  ADD COLUMN IF NOT EXISTS conversion_status text
    CHECK (conversion_status IS NULL OR conversion_status IN ('unconverted', 'trial', 'paid')),
  ADD COLUMN IF NOT EXISTS converted_subscription_id uuid REFERENCES public.subscriptions(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS converted_payment_id uuid REFERENCES public.payments(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS referrer text
    CHECK (referrer IS NULL OR char_length(referrer) <= 500);

CREATE INDEX IF NOT EXISTS idx_commercial_visits_country_created
  ON public.commercial_visits (country_code, created_at DESC);
