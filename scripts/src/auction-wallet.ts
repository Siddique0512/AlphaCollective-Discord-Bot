import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import { base58, bech32, bech32m } from "@scure/base";
import { sha256 } from "@noble/hashes/sha2.js";
import { keccak_256 } from "@noble/hashes/sha3.js";

export type WalletNetwork = "evm" | "solana" | "btc";
export type AuctionWallet = { network: WalletNetwork; address: string };

export class WalletError extends Error {}

/** Format/checksum validation does not assert ownership or access to a wallet. */
export function validateAuctionWallet(network: string, input: string): AuctionWallet {
  const selected = network.trim().toLowerCase();
  const address = input.trim();
  if (selected === "evm") {
    if (!/^0x[0-9a-fA-F]{40}$/.test(address) || /^0x0{40}$/i.test(address)) {
      throw new WalletError("Enter a valid, non-zero EVM address.");
    }
    const body = address.slice(2);
    if (body !== body.toLowerCase() && body !== body.toUpperCase()) {
      const hash = Buffer.from(keccak_256(new TextEncoder().encode(body.toLowerCase()))).toString("hex");
      if ([...body].some((char, index) => /[a-f]/i.test(char) &&
        char !== (parseInt(hash[index]!, 16) >= 8 ? char.toUpperCase() : char.toLowerCase()))) {
        throw new WalletError("The EVM address checksum is invalid.");
      }
    }
  } else if (selected === "solana") {
    try {
      const bytes = base58.decode(address);
      if (bytes.length !== 32 || bytes.every(byte => byte === 0)) throw new Error();
    } catch {
      throw new WalletError("Enter a valid, non-zero 32-byte Solana address.");
    }
  } else if (selected === "btc") {
    try {
      if (/^bc1/i.test(address)) {
        const decoded = bech32.decodeUnsafe(address, 90) ?? bech32m.decodeUnsafe(address, 90);
        if (!decoded || decoded.prefix !== "bc") throw new Error();
        const version = decoded.words[0];
        const program = bech32.fromWords(decoded.words.slice(1));
        if (version === 0) {
          if (!bech32.decodeUnsafe(address, 90) || ![20, 32].includes(program.length)) throw new Error();
        } else if (version === 1) {
          if (!bech32m.decodeUnsafe(address, 90) || program.length !== 32) throw new Error();
        } else {
          throw new Error(); // Do not guess at unsupported future witness formats.
        }
      } else {
        const decoded = base58.decode(address);
        if (decoded.length !== 25 || ![0, 5].includes(decoded[0]!)) throw new Error();
        const checksum = sha256(sha256(decoded.slice(0, 21))).slice(0, 4);
        if (!checksum.every((byte, index) => byte === decoded[index + 21])) throw new Error();
      }
    } catch {
      throw new WalletError("Enter a valid Bitcoin mainnet address (legacy, SegWit, or Taproot).");
    }
  } else {
    throw new WalletError("Choose EVM, Solana, or BTC.");
  }
  return { network: selected as WalletNetwork, address };
}

function walletKey(secret = process.env.SESSION_SECRET) {
  if (!secret || secret.length < 32) {
    throw new WalletError("Secure wallet storage is unavailable. Staff must check SESSION_SECRET before accepting wallet submissions.");
  }
  return Buffer.from(hkdfSync("sha256", secret, "AlphaCollective", "auction-wallet-v1", 32));
}

export function walletContext(guildId: string, auctionId: number, userId: string) {
  return JSON.stringify([guildId, auctionId, userId]);
}

export function encryptAuctionWallet(wallet: AuctionWallet, context: string, secret?: string) {
  const valid = validateAuctionWallet(wallet.network, wallet.address);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", walletKey(secret), iv);
  cipher.setAAD(Buffer.from(context));
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(valid), "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64url"), cipher.getAuthTag().toString("base64url"),
    ciphertext.toString("base64url")].join(".");
}

export function decryptAuctionWallet(value: string, context: string, secret?: string): AuctionWallet {
  const [version, iv, tag, encrypted, extra] = value.split(".");
  if (version !== "v1" || !iv || !tag || !encrypted || extra) throw new WalletError("Invalid stored wallet.");
  const decipher = createDecipheriv("aes-256-gcm", walletKey(secret), Buffer.from(iv, "base64url"));
  decipher.setAAD(Buffer.from(context));
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  const parsed = JSON.parse(Buffer.concat([
    decipher.update(Buffer.from(encrypted, "base64url")), decipher.final(),
  ]).toString("utf8")) as AuctionWallet;
  return validateAuctionWallet(parsed.network, parsed.address);
}
