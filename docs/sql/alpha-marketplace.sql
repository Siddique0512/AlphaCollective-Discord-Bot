-- Additive AlphaCollective Marketplace schema.
-- This file only creates new marketplace tables and indexes. It does not alter
-- balances, existing ledger entries, auctions, raids, or any existing records.
-- Do not execute automatically during deployment. Review the target schema,
-- take a restorable backup, and obtain approval before any production migration.
BEGIN;

CREATE TABLE IF NOT EXISTS public.alpha_marketplace_settings (
  guild_id text PRIMARY KEY,
  channel_id text NOT NULL,
  header_message_id text,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.alpha_marketplace_items (
  id serial PRIMARY KEY,
  guild_id text NOT NULL,
  name text NOT NULL,
  description text,
  price integer NOT NULL CHECK (price > 0),
  quantity integer CHECK (quantity IS NULL OR quantity >= 0),
  award_role_id text,
  chain text CHECK (chain IS NULL OR chain IN ('ETH', 'SOL', 'BTC')),
  role_gate_id text,
  max_per_member integer NOT NULL DEFAULT 1 CHECK (max_per_member > 0),
  captcha_hash text,
  channel_id text NOT NULL,
  message_id text,
  status text NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'active', 'sold_out', 'disabled')),
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS alpha_marketplace_items_guild_status_idx
  ON public.alpha_marketplace_items (guild_id, status);

CREATE TABLE IF NOT EXISTS public.alpha_marketplace_item_removals (
  item_id integer PRIMARY KEY
    REFERENCES public.alpha_marketplace_items(id) ON DELETE RESTRICT,
  guild_id text NOT NULL,
  item_name text NOT NULL,
  item_price integer NOT NULL CHECK (item_price > 0),
  removed_by text NOT NULL,
  removed_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS alpha_marketplace_item_removals_guild_removed_idx
  ON public.alpha_marketplace_item_removals (guild_id, removed_at DESC);

CREATE TABLE IF NOT EXISTS public.alpha_marketplace_checkouts (
  id text PRIMARY KEY,
  guild_id text NOT NULL,
  item_id integer NOT NULL REFERENCES public.alpha_marketplace_items(id) ON DELETE RESTRICT,
  user_id text NOT NULL,
  quantity integer NOT NULL CHECK (quantity > 0),
  wallet_network text CHECK (wallet_network IS NULL OR wallet_network IN ('evm', 'solana', 'btc')),
  wallet_ciphertext text,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'completed', 'cancelled', 'expired')),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS alpha_marketplace_checkouts_guild_user_idx
  ON public.alpha_marketplace_checkouts (guild_id, user_id, status);

CREATE TABLE IF NOT EXISTS public.alpha_marketplace_purchases (
  id serial PRIMARY KEY,
  guild_id text NOT NULL,
  item_id integer NOT NULL REFERENCES public.alpha_marketplace_items(id) ON DELETE RESTRICT,
  checkout_id text NOT NULL UNIQUE
    REFERENCES public.alpha_marketplace_checkouts(id) ON DELETE RESTRICT,
  user_id text NOT NULL,
  quantity integer NOT NULL CHECK (quantity > 0),
  unit_price integer NOT NULL CHECK (unit_price > 0),
  total_price integer NOT NULL CHECK (total_price > 0),
  wallet_network text CHECK (wallet_network IS NULL OR wallet_network IN ('evm', 'solana', 'btc')),
  wallet_ciphertext text,
  award_role_id text,
  role_status text NOT NULL DEFAULT 'pending'
    CHECK (role_status IN ('pending', 'assigned', 'failed', 'not_required')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS alpha_marketplace_purchases_guild_created_idx
  ON public.alpha_marketplace_purchases (guild_id, created_at DESC);
CREATE INDEX IF NOT EXISTS alpha_marketplace_purchases_item_user_idx
  ON public.alpha_marketplace_purchases (guild_id, item_id, user_id);

COMMIT;
