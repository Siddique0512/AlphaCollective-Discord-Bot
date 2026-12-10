-- Allow new Collab submissions without a Spots value.
-- Existing spot values and all submission/history rows are preserved.
BEGIN;

ALTER TABLE public.alpha_collab_submissions
  ALTER COLUMN spots DROP NOT NULL;

ALTER TABLE public.alpha_collab_submissions
  DROP CONSTRAINT IF EXISTS alpha_collab_submissions_spots_range;

ALTER TABLE public.alpha_collab_submissions
  ADD CONSTRAINT alpha_collab_submissions_spots_range
  CHECK (spots IS NULL OR spots BETWEEN 1 AND 1000000) NOT VALID;

ALTER TABLE public.alpha_collab_submissions
  VALIDATE CONSTRAINT alpha_collab_submissions_spots_range;

COMMIT;
