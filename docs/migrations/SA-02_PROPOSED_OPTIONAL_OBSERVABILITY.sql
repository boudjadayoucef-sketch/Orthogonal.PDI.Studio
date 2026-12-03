-- =============================================================================
-- ORTHOGONAL PD&I STUDIO — SA-02 (WORKFLOW 4.3)
-- LIVRABLE SQL OPTIONNEL PROPOSÉ (NON EXÉCUTÉ — HORS `supabase/migrations/`)
-- =============================================================================
--
-- STATUT : PROPOSITION TECHNIQUE UNIQUEMENT.
-- - Ce fichier N'EST PAS une migration appliquée et N'A PAS été exécuté sur Supabase Cloud.
-- - Il documente exclusivement les évolutions de schéma optionnelles pour combler les
--   écarts identifiés entre MIG-02 (`public.connection_logs`, `public.subscriber_usage`)
--   et les besoins complets d'observabilité SA-02.
--
-- Écarts MIG-02 constatés lors de l'audit SA-02 :
-- 1. `public.connection_logs` :
--    - `user_id` est `NOT NULL` (empêche la journalisation des tentatives échouées sur
--      email inconnu sans profil associé).
--    - Absence de `auth_method` (ex: `password`, `pkce`, `otp_recovery`, `token_refresh`).
--    - Absence de `event_type` / `failure_reason` structuré.
-- 2. `public.subscriber_usage` :
--    - Absence de `project_id` optionnel pour relier une action à un projet précis.
--    - Absence de `usage_units` / `unit_label` pour quantifier une consommation mesurable.
-- =============================================================================

-- 1. Évolution optionnelle de `public.connection_logs`
ALTER TABLE IF EXISTS public.connection_logs
  ALTER COLUMN user_id DROP NOT NULL;

ALTER TABLE IF EXISTS public.connection_logs
  ADD COLUMN IF NOT EXISTS auth_method text
    CHECK (auth_method IS NULL OR auth_method IN ('password', 'magic_link', 'recovery', 'oauth', 'token_refresh', 'unknown')),
  ADD COLUMN IF NOT EXISTS event_type text
    CHECK (event_type IS NULL OR char_length(btrim(event_type)) BETWEEN 1 AND 64),
  ADD COLUMN IF NOT EXISTS failure_reason text
    CHECK (failure_reason IS NULL OR char_length(failure_reason) <= 200);

CREATE INDEX IF NOT EXISTS idx_connection_logs_status_occurred
  ON public.connection_logs (status, occurred_at DESC);

-- 2. Évolution optionnelle de `public.subscriber_usage`
ALTER TABLE IF EXISTS public.subscriber_usage
  ADD COLUMN IF NOT EXISTS project_id uuid REFERENCES public.projects(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS usage_units numeric(14, 2) CHECK (usage_units IS NULL OR usage_units >= 0),
  ADD COLUMN IF NOT EXISTS unit_label text CHECK (unit_label IS NULL OR char_length(unit_label) <= 32);

CREATE INDEX IF NOT EXISTS idx_subscriber_usage_project_occurred
  ON public.subscriber_usage (project_id, occurred_at DESC)
  WHERE project_id IS NOT NULL;
