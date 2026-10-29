-- Additive wallet-collection schema. This creates two new tables only.
-- Existing economy, auction, raid, marketplace, and mint records are untouched.
-- Wallet addresses are encrypted by the application before being stored.
BEGIN;

CREATE TABLE IF NOT EXISTS public.alpha_collect_wallet_requests (
  id serial PRIMARY KEY,
  guild_id text NOT NULL,
  project_name text NOT NULL,
  eligible_user_ids text[] NOT NULL DEFAULT '{}',
  chain text CHECK (chain IS NULL OR chain IN ('evm', 'solana', 'btc')),
  deadline timestamptz,
  channel_id text NOT NULL,
  message_id text,
  status text NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'open', 'expired', 'closed', 'failed')),
  created_by text NOT NULL,
  displayed_submissions integer NOT NULL DEFAULT 0
    CHECK (displayed_submissions >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT alpha_collect_wallet_requests_guild_id_uq UNIQUE (guild_id, id)
);

CREATE INDEX IF NOT EXISTS alpha_collect_wallet_requests_due_idx
  ON public.alpha_collect_wallet_requests (guild_id, status, deadline);

CREATE TABLE IF NOT EXISTS public.alpha_collect_wallet_submissions (
  guild_id text NOT NULL,
  request_id integer NOT NULL,
  user_id text NOT NULL,
  username text NOT NULL,
  wallet_ciphertext text NOT NULL,
  submitted_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT alpha_collect_wallet_submissions_pk
    PRIMARY KEY (request_id, user_id),
  CONSTRAINT alpha_collect_wallet_submissions_request_fk
    FOREIGN KEY (guild_id, request_id)
    REFERENCES public.alpha_collect_wallet_requests (guild_id, id)
    ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS alpha_collect_wallet_submissions_request_time_idx
  ON public.alpha_collect_wallet_submissions (guild_id, request_id, submitted_at);

COMMIT;
