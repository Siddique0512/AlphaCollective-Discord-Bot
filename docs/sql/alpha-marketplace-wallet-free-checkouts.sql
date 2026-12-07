-- Allow wallet-free marketplace checkouts and purchases.
-- Existing wallet-backed records are unchanged; only the constraints are
-- relaxed to permit NULL for new wallet-free purchases.
BEGIN;

ALTER TABLE public.alpha_marketplace_checkouts
  ALTER COLUMN wallet_network DROP NOT NULL,
  ALTER COLUMN wallet_ciphertext DROP NOT NULL;

ALTER TABLE public.alpha_marketplace_checkouts
  DROP CONSTRAINT IF EXISTS alpha_marketplace_checkouts_valid_network,
  DROP CONSTRAINT IF EXISTS alpha_marketplace_checkouts_wallet_network_check;

ALTER TABLE public.alpha_marketplace_checkouts
  ADD CONSTRAINT alpha_marketplace_checkouts_valid_network
  CHECK (wallet_network IS NULL OR wallet_network IN ('evm', 'solana', 'btc'));

ALTER TABLE public.alpha_marketplace_purchases
  ALTER COLUMN wallet_network DROP NOT NULL,
  ALTER COLUMN wallet_ciphertext DROP NOT NULL;

ALTER TABLE public.alpha_marketplace_purchases
  DROP CONSTRAINT IF EXISTS alpha_marketplace_purchases_valid_network,
  DROP CONSTRAINT IF EXISTS alpha_marketplace_purchases_wallet_network_check;

ALTER TABLE public.alpha_marketplace_purchases
  ADD CONSTRAINT alpha_marketplace_purchases_valid_network
  CHECK (wallet_network IS NULL OR wallet_network IN ('evm', 'solana', 'btc'));

COMMIT;
