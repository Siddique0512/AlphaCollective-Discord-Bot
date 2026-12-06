import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import { base58 } from "@scure/base";
import { validateAuctionWallet } from "./auction-wallet";

export const linkedAccountsEncryptionSecretName = "ALPHA_ACCOUNT_ENCRYPTION_KEY";

export type LinkedAccountField =
  | "xUsername"
  | "ethereumAddress"
  | "solanaAddress"
  | "bitcoinAddress";

export type LinkedAccounts = {
  xUsername: string;
  ethereumAddress: string;
  solanaAddress: string;
  bitcoinAddress: string;
};

export type EncryptedLinkedAccounts = {
  xUsernameCiphertext: string;
  ethereumAddressCiphertext: string;
  solanaAddressCiphertext: string;
  bitcoinAddressCiphertext: string;
};

export class LinkedAccountsValidationError extends Error {}

export class LinkedAccountsEncryptionError extends Error {
  constructor() {
    super("Private account storage is not configured.");
  }
}

function linkedAccountsKey(secret = process.env[linkedAccountsEncryptionSecretName]) {
  if (!secret || secret.trim().length < 32) {
    throw new LinkedAccountsEncryptionError();
  }
  return Buffer.from(
    hkdfSync(
      "sha256",
      secret,
      "AlphaCollective",
      "alpha-linked-accounts-aes-256-gcm-v1",
      32,
    ),
  );
}

function normalizeHandle(input: string) {
  const handle = input.trim().replace(/^@/, "");
  if (!/^[A-Za-z0-9_]{1,15}$/.test(handle)) {
    throw new LinkedAccountsValidationError(
      "The saved X username could not be validated.",
    );
  }
  return `@${handle}`;
}

function normalizeEthereumAddress(input: string) {
  const address = input.trim();
  if (!/^0x[0-9a-fA-F]{40}$/.test(address)) {
    throw new LinkedAccountsValidationError(
      "The saved EVM wallet could not be validated.",
    );
  }
  return address;
}

function normalizeSolanaAddress(input: string) {
  const address = input.trim();
  try {
    if (base58.decode(address).length !== 32) throw new Error();
  } catch {
    throw new LinkedAccountsValidationError(
      "The saved Solana wallet could not be validated.",
    );
  }
  return address;
}

function normalizeBitcoinAddress(input: string) {
  const address = input.trim();
  try {
    return validateAuctionWallet("btc", address).address;
  } catch {
    throw new LinkedAccountsValidationError(
      "The saved Bitcoin wallet could not be validated.",
    );
  }
}

const normalizeField: Record<LinkedAccountField, (value: string) => string> = {
  xUsername: normalizeHandle,
  ethereumAddress: normalizeEthereumAddress,
  solanaAddress: normalizeSolanaAddress,
  bitcoinAddress: normalizeBitcoinAddress,
};

export function validateLinkedAccounts(input: LinkedAccounts): LinkedAccounts {
  if (!input || typeof input !== "object") {
    throw new LinkedAccountsValidationError("Saved account data could not be validated.");
  }
  return {
    xUsername: normalizeHandle(input.xUsername),
    ethereumAddress: normalizeEthereumAddress(input.ethereumAddress),
    solanaAddress: normalizeSolanaAddress(input.solanaAddress),
    bitcoinAddress: normalizeBitcoinAddress(input.bitcoinAddress),
  };
}

function fieldContext(userId: string, field: LinkedAccountField) {
  return Buffer.from(JSON.stringify(["alpha-linked-accounts", userId, field]));
}

function encryptField(
  value: string,
  userId: string,
  field: LinkedAccountField,
  key: Buffer,
) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(fieldContext(userId, field));
  const ciphertext = Buffer.concat([
    cipher.update(value, "utf8"),
    cipher.final(),
  ]);
  return [
    "v1",
    iv.toString("base64url"),
    cipher.getAuthTag().toString("base64url"),
    ciphertext.toString("base64url"),
  ].join(".");
}

function decryptField(
  value: string,
  userId: string,
  field: LinkedAccountField,
  key: Buffer,
) {
  const [version, iv, tag, encrypted, extra] = value.split(".");
  if (version !== "v1" || !iv || !tag || !encrypted || extra) {
    throw new LinkedAccountsEncryptionError();
  }
  const decipher = createDecipheriv(
    "aes-256-gcm",
    key,
    Buffer.from(iv, "base64url"),
  );
  decipher.setAAD(fieldContext(userId, field));
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([
    decipher.update(Buffer.from(encrypted, "base64url")),
    decipher.final(),
  ]).toString("utf8");
}

export function decryptLinkedAccountField(
  value: string,
  userId: string,
  field: LinkedAccountField,
  secret?: string,
) {
  return normalizeField[field](
    decryptField(value, userId, field, linkedAccountsKey(secret)),
  );
}

export function encryptLinkedAccounts(
  accounts: LinkedAccounts,
  userId: string,
  secret?: string,
): EncryptedLinkedAccounts {
  const normalized = validateLinkedAccounts(accounts);
  const key = linkedAccountsKey(secret);
  return {
    xUsernameCiphertext: encryptField(normalized.xUsername, userId, "xUsername", key),
    ethereumAddressCiphertext: encryptField(
      normalized.ethereumAddress,
      userId,
      "ethereumAddress",
      key,
    ),
    solanaAddressCiphertext: encryptField(
      normalized.solanaAddress,
      userId,
      "solanaAddress",
      key,
    ),
    bitcoinAddressCiphertext: encryptField(
      normalized.bitcoinAddress,
      userId,
      "bitcoinAddress",
      key,
    ),
  };
}

export function decryptLinkedAccounts(
  encrypted: EncryptedLinkedAccounts,
  userId: string,
  secret?: string,
): LinkedAccounts {
  return {
    xUsername: decryptLinkedAccountField(
      encrypted.xUsernameCiphertext,
      userId,
      "xUsername",
      secret,
    ),
    ethereumAddress: decryptLinkedAccountField(
      encrypted.ethereumAddressCiphertext,
      userId,
      "ethereumAddress",
      secret,
    ),
    solanaAddress: decryptLinkedAccountField(
      encrypted.solanaAddressCiphertext,
      userId,
      "solanaAddress",
      secret,
    ),
    bitcoinAddress: decryptLinkedAccountField(
      encrypted.bitcoinAddressCiphertext,
      userId,
      "bitcoinAddress",
      secret,
    ),
  };
}

export function assertLinkedAccountsEncryptionReady(
  secret = process.env[linkedAccountsEncryptionSecretName],
) {
  linkedAccountsKey(secret);
}
