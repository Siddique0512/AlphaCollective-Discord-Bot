import assert from "node:assert/strict";
import { test } from "node:test";
import {
  assertLinkedAccountsEncryptionReady,
  LinkedAccountsEncryptionError,
} from "./linked-accounts-crypto";

test("linked-account encryption readiness fails closed without a dedicated secret", () => {
  assert.throws(() => assertLinkedAccountsEncryptionReady(""), LinkedAccountsEncryptionError);
  assert.throws(() => assertLinkedAccountsEncryptionReady("short"), LinkedAccountsEncryptionError);
  assert.doesNotThrow(() => assertLinkedAccountsEncryptionReady("x".repeat(32)));
});
