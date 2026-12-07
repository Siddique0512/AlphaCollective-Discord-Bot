import assert from "node:assert/strict";
import { MessageFlags } from "discord.js";
import { test } from "node:test";
import {
  decryptLinkedAccounts,
  encryptLinkedAccounts,
} from "./linked-accounts-crypto";
import {
  handleLinkedAccountsButton,
  handleLinkedAccountsModal,
  linkedAccountsEditButtonId,
  linkedAccountsInformationButtonId,
  linkedAccountsModalId,
} from "./linked-accounts-interactions";
import type { LinkedAccountsStore } from "./wallets-store";

const userId = "12345678901234567";
const guildId = "configured-guild";
const secret = "linked-accounts-test-secret-with-32-or-more-characters";
const formValues: Record<string, string> = {
  x_username: "@alpha_user",
  ethereum_address: "0x0000000000000000000000000000000000000001",
  solana_address: "Vote111111111111111111111111111111111111111",
  bitcoin_address: "1BoatSLRHtKNngkdXEeobR76b53LETtpyT",
};

function makeStore(existing?: Awaited<ReturnType<LinkedAccountsStore["getForUser"]>>) {
  const writes: Array<{ id: string; data: unknown }> = [];
  const reads: string[] = [];
  const store: LinkedAccountsStore = {
    async getForUser(id) {
      reads.push(id);
      return existing ?? null;
    },
    async upsertForUser(id, data) {
      writes.push({ id, data });
    },
  };
  return { store, writes, reads };
}

function makeButton(customId: string, selectedGuildId: string | null = guildId) {
  const calls: Array<{ method: string; payload?: unknown }> = [];
  let deferred = false;
  let replied = false;
  const interaction = {
    customId,
    guildId: selectedGuildId,
    user: { id: userId },
    get deferred() { return deferred; },
    get replied() { return replied; },
    async showModal(modal: unknown) {
      calls.push({ method: "showModal", payload: modal });
    },
    async deferReply(payload: unknown) {
      calls.push({ method: "deferReply", payload });
      deferred = true;
    },
    async reply(payload: unknown) {
      calls.push({ method: "reply", payload });
      replied = true;
    },
    async editReply(payload: unknown) {
      calls.push({ method: "editReply", payload });
    },
    async followUp(payload: unknown) {
      calls.push({ method: "followUp", payload });
    },
  };
  return { interaction, calls };
}

function makeModal(
  values = formValues,
  selectedGuildId: string | null = guildId,
) {
  const calls: Array<{ method: string; payload?: any }> = [];
  let deferred = false;
  let replied = false;
  const interaction = {
    customId: linkedAccountsModalId,
    guildId: selectedGuildId,
    user: { id: userId },
    fields: {
      getTextInputValue(name: string) {
        const value = values[name];
        if (value === undefined) throw new Error("Missing field in fixture");
        return value;
      },
    },
    get deferred() { return deferred; },
    get replied() { return replied; },
    async deferReply(payload: unknown) {
      calls.push({ method: "deferReply", payload });
      deferred = true;
    },
    async reply(payload: unknown) {
      calls.push({ method: "reply", payload });
      replied = true;
    },
    async editReply(payload: unknown) {
      calls.push({ method: "editReply", payload });
    },
    async followUp(payload: unknown) {
      calls.push({ method: "followUp", payload });
    },
  };
  return { interaction, calls };
}

test("Link / update button opens a four-field modal in the specified order", async () => {
  assert.equal(linkedAccountsEditButtonId, "alpha-linked-accounts:edit");
  assert.equal(linkedAccountsInformationButtonId, "alpha-linked-accounts:info");
  assert.equal(linkedAccountsModalId, "alpha-linked-accounts:modal");
  const fixture = makeButton(linkedAccountsEditButtonId);
  const { store } = makeStore();
  const handled = await handleLinkedAccountsButton(
    fixture.interaction as never,
    guildId,
    store,
    secret,
  );
  assert.equal(handled, true);
  assert.equal(fixture.calls.length, 1);
  assert.equal(fixture.calls[0]?.method, "showModal");
  const modal = fixture.calls[0]?.payload as { toJSON(): any };
  const json = modal.toJSON();
  assert.equal(json.custom_id, linkedAccountsModalId);
  assert.deepEqual(
    json.components.map((row: any) => row.components[0].custom_id),
    ["x_username", "ethereum_address", "solana_address", "bitcoin_address"],
  );
  assert.ok(json.components.every((row: any) => row.components[0].required));
});

test("My Information defers privately and decrypts only the clicking member's own row", async () => {
  const encrypted = {
    userId,
    ...encryptLinkedAccounts({
      xUsername: "@alpha_user",
      ethereumAddress: formValues.ethereum_address!,
      solanaAddress: formValues.solana_address!,
      bitcoinAddress: formValues.bitcoin_address!,
    }, userId, secret),
    updatedAt: new Date(),
  };
  const fixture = makeButton(linkedAccountsInformationButtonId);
  const { store, reads } = makeStore(encrypted);
  await handleLinkedAccountsButton(
    fixture.interaction as never,
    guildId,
    store,
    secret,
  );
  assert.equal(fixture.calls[0]?.method, "deferReply");
  assert.equal(
    (fixture.calls[0]?.payload as { flags: number }).flags,
    MessageFlags.Ephemeral,
  );
  assert.deepEqual(reads, [userId]);
  const reply = fixture.calls.find((call) => call.method === "editReply")?.payload as {
    content: string;
    allowedMentions: unknown;
  };
  assert.match(reply.content, /👤 \*\*Your linked accounts\*\*/);
  assert.match(reply.content, /`@alpha_user`/);
  assert.match(reply.content, new RegExp(formValues.ethereum_address!));
  assert.deepEqual(reply.allowedMentions, { parse: [] });
});

test("My Information gives an ephemeral prompt when the member has no linked accounts", async () => {
  const fixture = makeButton(linkedAccountsInformationButtonId);
  const { store } = makeStore();
  await handleLinkedAccountsButton(
    fixture.interaction as never,
    guildId,
    store,
    secret,
  );
  const reply = fixture.calls.find((call) => call.method === "editReply")?.payload as {
    content: string;
  };
  assert.match(reply.content, /haven’t linked your accounts yet/i);
  assert.match(reply.content, /Link \/ update my accounts/);
});

test("modal submission defers privately and upserts encrypted values by Discord user ID", async () => {
  const fixture = makeModal();
  const { store, writes } = makeStore();
  await handleLinkedAccountsModal(
    fixture.interaction as never,
    guildId,
    store,
    secret,
  );
  assert.equal(fixture.calls[0]?.method, "deferReply");
  assert.equal(
    (fixture.calls[0]?.payload as { flags: number }).flags,
    MessageFlags.Ephemeral,
  );
  assert.equal(writes.length, 1);
  assert.equal(writes[0]?.id, userId);
  const saved = writes[0]?.data as Parameters<typeof decryptLinkedAccounts>[0];
  assert.deepEqual(decryptLinkedAccounts(saved, userId, secret), {
    xUsername: "@alpha_user",
    ethereumAddress: formValues.ethereum_address,
    solanaAddress: formValues.solana_address,
    bitcoinAddress: formValues.bitcoin_address,
  });
  assert.equal(JSON.stringify(saved).includes(formValues.ethereum_address), false);
});

test("invalid modal values and missing encryption configuration never write records", async () => {
  const invalid = makeModal({ ...formValues, ethereum_address: "not-an-address" });
  const invalidStore = makeStore();
  await handleLinkedAccountsModal(
    invalid.interaction as never,
    guildId,
    invalidStore.store,
    secret,
  );
  assert.equal(invalidStore.writes.length, 0);
  assert.match(
    String((invalid.calls.at(-1)?.payload as { content: string }).content),
    /EVM wallet/i,
  );

  const noSecret = makeModal();
  const noSecretStore = makeStore();
  await handleLinkedAccountsModal(
    noSecret.interaction as never,
    guildId,
    noSecretStore.store,
    "",
  );
  assert.equal(noSecretStore.writes.length, 0);
  assert.ok(noSecret.calls.some((call) =>
    (call.payload as { content?: string })?.content?.includes("not configured"),
  ));
});

test("linked-account interactions reject use outside the configured server privately", async () => {
  const button = makeButton(linkedAccountsInformationButtonId, "other-guild");
  const { store, reads } = makeStore();
  await handleLinkedAccountsButton(button.interaction as never, guildId, store, secret);
  assert.equal(reads.length, 0);
  assert.equal(button.calls[0]?.method, "reply");
  assert.equal((button.calls[0]?.payload as { flags: number }).flags, MessageFlags.Ephemeral);

  const modal = makeModal(formValues, "other-guild");
  const modalStore = makeStore();
  await handleLinkedAccountsModal(modal.interaction as never, guildId, modalStore.store, secret);
  assert.equal(modalStore.writes.length, 0);
});

test("unknown linked-account buttons are not consumed by this handler", async () => {
  const fixture = makeButton(`${linkedAccountsInformationButtonId}:forged`);
  const { store } = makeStore();
  assert.equal(
    await handleLinkedAccountsButton(fixture.interaction as never, guildId, store, secret),
    false,
  );
  assert.equal(fixture.calls.length, 0);
});
