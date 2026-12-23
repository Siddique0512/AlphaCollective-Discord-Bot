-- Persistent storage for /collab target setup and the existing two-button panel.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS public.alpha_collab_targets (
  id serial PRIMARY KEY,
  guild_id text NOT NULL,
  project_identity text NOT NULL,
  project_url text NOT NULL,
  contact_type text,
  contact_value text,
  status_snapshot text,
  created_by_user_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT alpha_collab_targets_valid_contact CHECK (
    (contact_type IS NULL AND contact_value IS NULL) OR
    (contact_type IN ('discord', 'x') AND contact_value IS NOT NULL)
  )
);
CREATE UNIQUE INDEX IF NOT EXISTS alpha_collab_targets_guild_project_uq
  ON public.alpha_collab_targets (guild_id, project_identity);
CREATE INDEX IF NOT EXISTS alpha_collab_targets_guild_created_idx
  ON public.alpha_collab_targets (guild_id, created_at);

CREATE TABLE IF NOT EXISTS public.alpha_collab_target_settings (
  guild_id text PRIMARY KEY,
  channel_id text NOT NULL,
  message_id text NOT NULL,
  previous_channel_id text,
  previous_message_id text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT alpha_collab_target_settings_valid_previous_message CHECK (
    (previous_channel_id IS NULL) = (previous_message_id IS NULL)
  )
);

COMMIT;
