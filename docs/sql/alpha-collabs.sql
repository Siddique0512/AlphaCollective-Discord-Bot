-- Additive schema for the compact Collab submission workflow.
-- It creates feature-owned tables only and does not modify unrelated bot data.
-- Apply this migration explicitly before enabling the Collab commands.
BEGIN;

CREATE TABLE IF NOT EXISTS public.alpha_collab_submissions (
  id serial PRIMARY KEY,
  guild_id text NOT NULL,
  submitter_user_id text NOT NULL,
  submitter_username text NOT NULL,
  project_identity text NOT NULL,
  project_url text NOT NULL,
  status text NOT NULL DEFAULT 'pending',
  message_channel_id text,
  message_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT alpha_collab_submissions_valid_status
    CHECK (status IN ('pending', 'reached_out', 'awaiting_reply', 'replied',
      'interested', 'not_interested', 'completed'))
);
CREATE UNIQUE INDEX IF NOT EXISTS alpha_collab_submissions_guild_user_project_uq
  ON public.alpha_collab_submissions
  (guild_id, submitter_user_id, project_identity);
CREATE INDEX IF NOT EXISTS alpha_collab_submissions_guild_project_created_idx
  ON public.alpha_collab_submissions (guild_id, project_identity, created_at);

CREATE TABLE IF NOT EXISTS public.alpha_collab_status_history (
  id serial PRIMARY KEY,
  submission_id integer NOT NULL
    REFERENCES public.alpha_collab_submissions(id) ON DELETE CASCADE,
  guild_id text NOT NULL,
  actor_user_id text NOT NULL,
  status text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT alpha_collab_status_history_valid_status
    CHECK (status IN ('pending', 'reached_out', 'awaiting_reply', 'replied',
      'interested', 'not_interested', 'completed'))
);
CREATE INDEX IF NOT EXISTS alpha_collab_status_history_submission_created_idx
  ON public.alpha_collab_status_history (submission_id, created_at);

COMMIT;
