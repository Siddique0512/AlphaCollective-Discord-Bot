import assert from "node:assert/strict";
import { test } from "node:test";
import { bech32, bech32m } from "@scure/base";
import { validateAuctionWallet, encryptAuctionWallet, decryptAuctionWallet, walletContext } from "./auction-wallet";
import { buildBidModal, buildWinnerWalletModal, buildWalletNetworkMessage } from "./auction-bid-form";

const secret = "test-only-encryption-key-not-a-real-secret";
const evm = { network: "evm" as const, address: "0x52908400098527886E0F7030069857D2E4169EE7" };

test("EVM addresses validate format, zero address and mixed-case EIP-55 checksums", () => {
  assert.equal(validateAuctionWallet("EVM", evm.address).network, "evm");
  assert.equal(validateAuctionWallet("evm", evm.address.toLowerCase()).address, evm.address.toLowerCase());
  assert.throws(() => validateAuctionWallet("evm", evm.address.replace("E416", "e416")), /checksum/);
  for (const bad of ["0x" + "0".repeat(40), "0x123", "not-a-wallet"]) {
    assert.throws(() => validateAuctionWallet("evm", bad));
  }
});

test("Solana requires a base58-encoded nonzero 32-byte key and rejects wrong networks", () => {
  assert.equal(validateAuctionWallet("solana", "So11111111111111111111111111111111111111112").network, "solana");
  for (const bad of ["11111111111111111111111111111111", "So1", evm.address, "0OIl"]) {
    assert.throws(() => validateAuctionWallet("solana", bad));
  }
  assert.throws(() => validateAuctionWallet("doge", evm.address));
});

test("Bitcoin mainnet validates Base58Check, SegWit and Taproot checksums, rejecting testnet", () => {
  assert.equal(validateAuctionWallet("btc", "1BoatSLRHtKNngkdXEeobR76b53LETtpyT").network, "btc");
  assert.equal(validateAuctionWallet("btc", "3J98t1WpEZ73CNmQviecrnyiWrnqRhWNLy").network, "btc");
  const program = new Uint8Array(32).fill(1);
  const segwit = bech32.encode("bc", [0, ...bech32.toWords(program)]);
  const taproot = bech32m.encode("bc", [1, ...bech32m.toWords(program)]);
  assert.equal(validateAuctionWallet("btc", segwit).address, segwit);
  assert.equal(validateAuctionWallet("btc", taproot).address, taproot);
  for (const bad of ["1BoatSLRHtKNngkdXEeobR76b53LETtpyU",
    bech32.encode("tb", [0, ...bech32.toWords(program)]),
    bech32.encode("bc", [1, ...bech32.toWords(program)]),
    segwit.slice(0, -1) + (segwit.endsWith("q") ? "p" : "q"), evm.address]) {
    assert.throws(() => validateAuctionWallet("btc", bad));
  }
});

test("wallet encryption is randomized, persistent and authenticated per guild/auction/member", () => {
  const context = walletContext("guild", 5, "member");
  const encrypted = encryptAuctionWallet(evm, context, secret);
  assert.notEqual(encrypted, encryptAuctionWallet(evm, context, secret));
  assert.ok(!encrypted.includes(evm.address));
  assert.deepEqual(decryptAuctionWallet(encrypted, context, secret), evm);
  for (const wrongContext of [walletContext("other", 5, "member"),
    walletContext("guild", 6, "member"), walletContext("guild", 5, "other")]) {
    assert.throws(() => decryptAuctionWallet(encrypted, wrongContext, secret));
  }
  assert.throws(() => decryptAuctionWallet(encrypted, context, secret + "wrong"));
  const parts = encrypted.split(".");
  const payload = Buffer.from(parts[3]!, "base64url"); payload[0] = payload[0]! ^ 1;
  parts[3] = payload.toString("base64url");
  assert.throws(() => decryptAuctionWallet(parts.join("."), context, secret));
  assert.throws(() => encryptAuctionWallet(evm, context, "short"), /storage is unavailable/);
});

test("bidding requests only amount; winner network choices request only a required wallet", () => {
  const bid = buildBidModal(9).toJSON();
  assert.equal(bid.custom_id, "alpha-auction:submit:9");
  assert.equal(bid.components.length, 1);
  assert.ok(!JSON.stringify(bid).includes('"custom_id":"wallet"'));
  const buttons = buildWalletNetworkMessage(9).components[0]!.components;
  assert.equal(buttons.length, 3);
  for (const network of ["evm", "solana", "btc"] as const) {
    const modal = buildWinnerWalletModal(9, network).toJSON();
    assert.equal(modal.custom_id, `alpha-auction:winner-submit:${network}:9`);
    const json = JSON.stringify(modal);
    assert.ok(json.includes('"label":"Your EVM, Solana, or BTC address"'));
    assert.equal(modal.components.length, 1);
    assert.equal((json.match(/"required":true/g) ?? []).length, 1);
    assert.ok(!json.includes('"custom_id":"amount"'));
  }
});
