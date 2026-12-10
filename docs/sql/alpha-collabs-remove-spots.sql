-- Remove Spots from Collab submissions while retaining submission/history rows.
-- This also removes historical Spots values from existing submissions.
BEGIN;

ALTER TABLE public.alpha_collab_submissions
  DROP COLUMN IF EXISTS spots;

COMMIT;
