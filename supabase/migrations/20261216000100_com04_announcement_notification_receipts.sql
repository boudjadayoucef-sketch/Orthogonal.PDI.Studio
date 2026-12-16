-- COM-04 — Per-user read receipts for Sanity client notifications.
-- Sanity remains the editorial source of truth; this table stores only delivery/read state.
BEGIN;

DO $$
BEGIN
  IF to_regclass('public.profiles') IS NULL THEN
    RAISE EXCEPTION 'COM-04 prerequisite failure: public.profiles is missing.' USING ERRCODE = '55000';
  END IF;
  IF to_regprocedure('public.is_service_role()') IS NULL THEN
    RAISE EXCEPTION 'COM-04 prerequisite failure: public.is_service_role() is missing.' USING ERRCODE = '55000';
  END IF;
  IF to_regclass('public.announcement_notification_receipts') IS NOT NULL THEN
    RAISE EXCEPTION 'COM-04 refuses to overwrite an existing public.announcement_notification_receipts table.' USING ERRCODE = '55000';
  END IF;
END
$$;

CREATE TABLE public.announcement_notification_receipts (
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  announcement_id text NOT NULL CHECK (char_length(btrim(announcement_id)) BETWEEN 1 AND 128),
  announcement_slug text NOT NULL CHECK (char_length(btrim(announcement_slug)) BETWEEN 1 AND 120),
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, announcement_id)
);

CREATE INDEX idx_announcement_notification_receipts_user_created
  ON public.announcement_notification_receipts (user_id, created_at DESC);

ALTER TABLE public.announcement_notification_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.announcement_notification_receipts FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.announcement_notification_receipts FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.announcement_notification_receipts TO service_role;

COMMIT;
