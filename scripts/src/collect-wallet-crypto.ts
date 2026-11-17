import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import { validateAuctionWallet, WalletError, type WalletNetwork } from "./auction-wallet";

export type CollectedWallet = {
  address: string;
  network: WalletNetwork | null;
};

export class CollectWalletValidationError extends Error {}

function collectWalletKey(secret = process.env.SESSION_SECRET) {
  if (!secret || secret.length < 32) {
    throw new CollectWalletValidationError(
      "Secure wallet storage is unavailable; staff must check SESSION_SECRET.",
    );
  }
  return Buffer.from(
    hkdfSync("sha256", secret, "AlphaCollective", "alpha-collect-wallet-v1", 32),
  );
}

export function collectWalletContext(
  guildId: string,
  requestId: number,
  userId: string,
) {
  return JSON.stringify(["collect-wallet", guildId, requestId, userId]);
}

export function validateCollectedWallet(
  network: WalletNetwork | null,
  input: string,
): CollectedWallet {
  if (typeof input !== "string") {
    throw new CollectWalletValidationError("Enter a wallet address.");
  }
  const address = input.trim();
  if (!address) throw new CollectWalletValidationError("Enter a wallet address.");
  if (address.length > 128) {
    throw new CollectWalletValidationError("Wallet address is too long.");
  }
  if (network) {
    try {
      return { ...validateAuctionWallet(network, address), network };
    } catch (error) {
      if (error instanceof WalletError) {
        throw new CollectWalletValidationError(error.message);
      }
      throw error;
    }
  }
  return { address, network: null };
}

export function encryptCollectedWallet(
  wallet: CollectedWallet,
  context: string,
  secret?: string,
) {
  const valid = validateCollectedWallet(wallet.network, wallet.address);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", collectWalletKey(secret), iv);
  cipher.setAAD(Buffer.from(context));
  const ciphertext = Buffer.concat([
    cipher.update(JSON.stringify(valid), "utf8"),
    cipher.final(),
  ]);
  return [
    "v1",
    iv.toString("base64url"),
    cipher.getAuthTag().toString("base64url"),
    ciphertext.toString("base64url"),
  ].join(".");
}

export function decryptCollectedWallet(
  value: string,
  context: string,
  secret?: string,
): CollectedWallet {
  const [version, iv, tag, encrypted, extra] = value.split(".");
  if (version !== "v1" || !iv || !tag || !encrypted || extra) {
    throw new CollectWalletValidationError("Invalid stored wallet.");
  }
  const decipher = createDecipheriv(
    "aes-256-gcm",
    collectWalletKey(secret),
    Buffer.from(iv, "base64url"),
  );
  decipher.setAAD(Buffer.from(context));
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  const parsed = JSON.parse(
    Buffer.concat([
      decipher.update(Buffer.from(encrypted, "base64url")),
      decipher.final(),
    ]).toString("utf8"),
  ) as { address?: unknown; network?: unknown };
  if (typeof parsed.address !== "string" ||
      !(parsed.network === null || parsed.network === "evm" ||
        parsed.network === "solana" || parsed.network === "btc")) {
    throw new CollectWalletValidationError("Invalid stored wallet.");
  }
  return validateCollectedWallet(parsed.network, parsed.address);
}

export function assertCollectWalletEncryptionReady() {
  collectWalletKey();
}
