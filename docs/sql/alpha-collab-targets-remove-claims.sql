-- Remove only target claim assignments from the feature-owned target table.
-- Target rows, X links, contacts, status_snapshot, message settings,
-- submissions, status history, and unrelated bot data are preserved.
ALTER TABLE public.alpha_collab_targets
  DROP COLUMN IF EXISTS claimed_by_user_id;
