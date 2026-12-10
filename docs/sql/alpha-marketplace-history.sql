-- Add Marketplace item removal history without changing existing inventory.
-- Addition and purchase history are read from existing records.
BEGIN;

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

COMMIT;
