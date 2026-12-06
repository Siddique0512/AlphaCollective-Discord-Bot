import assert from "node:assert/strict";
import ExcelJS from "exceljs";
import {
  MessageFlags,
  PermissionFlagsBits,
  PermissionsBitField,
} from "discord.js";
import { test } from "node:test";
import {
  collabManagerRoleId,
} from "./collab-discord";
import {
  decryptLinkedAccounts,
  encryptLinkedAccounts,
} from "./linked-accounts-crypto";
import {
  buildWalletsSpreadsheet,
  handleWalletsCommand,
  hasWalletsCommandAccess,
  parseWalletMemberMentions,
  walletsCommand,
  walletsMaximumMembers,
  type WalletsNetwork,
  type WalletsOptions,
  type WalletsOutputRecord,
} from "./wallets-command";
import type { EncryptedWalletAccount, WalletsStore } from "./wallets-store";

const accountSecret = "wallet-command-test-account-secret-long-enough";
const memberA = "12345678901234567";
const memberB = "22345678901234567";
const memberC = "32345678901234567";
const evmAddress = "0x0000000000000000000000000000000000000001";
const solAddress = "Vote111111111111111111111111111111111111111";
const btcAddress = "1BoatSLRHtKNngkdXEeobR76b53LETtpyT";

type RecordedCall = { method: string; payload?: any };

function makeInteraction(input: {
  members?: string;
  network?: string;
  format?: string;
  options?: Partial<WalletsOptions>;
  roleIds?: string[];
  permissions?: PermissionsBitField | null;
} = {}) {
  const calls: RecordedCall[] = [];
  const state = { deferred: false, replied: false };
  const values: Record<string, string> = {
    members: input.members ?? `<@${memberA}>`,
    wallet_type: input.network ?? "evm",
    format: input.format ?? "copiable",
  };
  const booleans: Record<string, boolean> = {
    username: input.options?.includeUsername ?? false,
    user_id: input.options?.includeUserId ?? false,
    x_handle: input.options?.includeXHandle ?? false,
  };
  const mock = {
    guildId: "test-guild",
    member: { roles: input.roleIds ?? [collabManagerRoleId] },
    memberPermissions: input.permissions ?? null,
    options: {
      getString(name: string) {
        return values[name] ?? null;
      },
      getBoolean(name: string) {
        return booleans[name] ?? null;
      },
    },
    get deferred() {
      return state.deferred;
    },
    get replied() {
      return state.replied;
    },
    calls,
    async deferReply(payload: unknown) {
      calls.push({ method: "deferReply", payload });
      state.deferred = true;
    },
    async reply(payload: unknown) {
      calls.push({ method: "reply", payload });
      state.replied = true;
    },
    async editReply(payload: unknown) {
      calls.push({ method: "editReply", payload });
    },
    async followUp(payload: unknown) {
      calls.push({ method: "followUp", payload });
    },
  };
  return { mock, calls };
}

function makeClient(members: Array<{ id: string; username: string; bot?: boolean }>) {
  const byId = new Map(members.map((member) => [member.id, member]));
  return {
    guilds: {
      async fetch(guildId: string) {
        assert.equal(guildId, "test-guild");
        return {
          members: {
            async fetch(userId: string) {
              const member = byId.get(userId);
              if (!member) throw new Error("Member was not found.");
              return {
                id: member.id,
                user: {
                  id: member.id,
                  username: member.username,
                  bot: member.bot ?? false,
                },
              };
            },
          },
        };
      },
    },
  };
}

function encryptedAccount(
  userId: string,
  values: {
    handle?: string;
    evm?: string;
    sol?: string;
    btc?: string;
  } = {},
  updatedAt = new Date("2026-12-01T00:00:00Z"),
): EncryptedWalletAccount {
  const encrypted = encryptLinkedAccounts(
    {
      xUsername: values.handle ?? "@fixture",
      ethereumAddress: values.evm ?? evmAddress,
      solanaAddress: values.sol ?? solAddress,
      bitcoinAddress: values.btc ?? btcAddress,
    },
    userId,
    accountSecret,
  );
  return {
    userId,
    ...encrypted,
    updatedAt,
  };
}

function store(accounts: EncryptedWalletAccount[], onRead?: (ids: readonly string[]) => void): WalletsStore {
  return {
    async getLatestForUsers(userIds) {
      onRead?.(userIds);
      return accounts.filter((account) => userIds.includes(account.userId));
    },
  };
}

function lastReply(calls: RecordedCall[]) {
  return calls.filter((call) => call.method === "editReply").at(-1)?.payload;
}

test("wallets slash definition requires wallet type, members, and output format", () => {
  const body = walletsCommand();
  assert.equal(body.name, "wallets");
  assert.equal(body.default_member_permissions, null);
  const options = body.options ?? [];
  const walletTypeOption = options.find(
    (option) => option.name === "wallet_type",
  ) as { choices?: Array<{ name: string; value: string }> } | undefined;
  const formatOption = options.find(
    (option) => option.name === "format",
  ) as { choices?: Array<{ name: string; value: string }> } | undefined;
  assert.deepEqual(
    options.filter((option) => option.required).map((option) => option.name),
    ["wallet_type", "members", "format"],
  );
  assert.deepEqual(
    walletTypeOption?.choices?.map((choice) => choice.value),
    ["evm", "sol", "btc"],
  );
  assert.deepEqual(
    formatOption?.choices?.map((choice) => choice.name),
    ["Copiable", "Spreadsheet"],
  );
  assert.deepEqual(
    options.filter((option) => !option.required).map((option) => option.name),
    ["username", "user_id", "x_handle"],
  );
  const membersOption = options.find((option) => option.name === "members") as
    | { max_length?: number }
    | undefined;
  assert.equal(membersOption?.max_length, 6_000);
});

test("member selection accepts distinct Discord mentions and rejects arbitrary text", () => {
  assert.deepEqual(
    parseWalletMemberMentions(`<@${memberA}> <@!${memberB}> <@${memberA}>`),
    [memberA, memberB],
  );
  assert.throws(() => parseWalletMemberMentions(`${memberA} ${memberB}`), /actual Discord member mentions/);
  assert.throws(() => parseWalletMemberMentions(""), /at least one/);
});

test("member selection accepts 200 unique mentions and rejects 201", () => {
  const mentions = (count: number) =>
    Array.from(
      { length: count },
      (_, index) => `<@!${(1_000_000_000_000_000_000_000n + BigInt(index)).toString()}>`,
    ).join(" ");
  assert.equal(walletsMaximumMembers, 200);
  assert.equal(parseWalletMemberMentions(mentions(200)).length, 200);
  assert.throws(
    () => parseWalletMemberMentions(mentions(201)),
    /no more than 200 members/,
  );
});

test("only Collab Managers or moderation permissions pass server-side authorization", () => {
  assert.equal(
    hasWalletsCommandAccess({
      member: { roles: [collabManagerRoleId] } as never,
      memberPermissions: null,
    }),
    true,
  );
  assert.equal(
    hasWalletsCommandAccess({
      member: { roles: [] } as never,
      memberPermissions: new PermissionsBitField(PermissionFlagsBits.ManageMessages),
    }),
    true,
  );
  assert.equal(
    hasWalletsCommandAccess({
      member: { roles: [] } as never,
      memberPermissions: new PermissionsBitField(PermissionFlagsBits.ViewChannel),
    }),
    false,
  );
});

for (const [network, address] of [
  ["evm", evmAddress],
  ["sol", solAddress],
  ["btc", btcAddress],
] as const satisfies readonly (readonly [WalletsNetwork, string])[]) {
  test(`copiable output returns the latest ${network.toUpperCase()} wallet privately`, async () => {
    const older = encryptedAccount(
      memberA,
      {
        evm: "0x0000000000000000000000000000000000000002",
        sol: "So11111111111111111111111111111111111111112",
        btc: "3J98t1WpEZ73CNmQviecrnyiWrnqRhWNLy",
      },
      new Date("2026-11-30T00:00:00Z"),
    );
    const latest = encryptedAccount(memberA, { handle: "@new_handle" },
      new Date("2026-12-05T00:00:00Z"));
    const { mock, calls } = makeInteraction({
      network,
      options: { includeUsername: true, includeUserId: true, includeXHandle: true },
    });
    await handleWalletsCommand(
      mock as never,
      makeClient([{ id: memberA, username: "DiscordMember" }]) as never,
      "test-guild",
      store([latest, older]),
      accountSecret,
    );
    const defer = calls.find((call) => call.method === "deferReply");
    assert.equal(defer?.payload.flags, MessageFlags.Ephemeral);
    const reply = lastReply(calls);
    assert.match(reply.content, new RegExp(`<@${memberA}> - \`${address.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\``));
    assert.match(reply.content, /Username: `DiscordMember`/);
    assert.match(reply.content, new RegExp(`ID: \`${memberA}\``));
    assert.match(reply.content, /X Handle: `@new_handle`/);
    assert.deepEqual(reply.allowedMentions, { parse: [] });
    assert.equal(calls.some((call) => call.method === "reply"), false);
  });
}

test("spreadsheet uses the screenshot column order and one row per selected member", async () => {
  const rows: WalletsOutputRecord[] = [
    { userId: memberA, username: "Arise n' Shine", wallet: evmAddress, xHandle: "@ariseshine393" },
    { userId: memberB, username: "Azithkumar", wallet: null, xHandle: null },
  ];
  const options: WalletsOptions = {
    includeUsername: true,
    includeUserId: true,
    includeXHandle: true,
  };
  const workbookBuffer = await buildWalletsSpreadsheet(rows, options);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(workbookBuffer as never);
  const sheet = workbook.getWorksheet("Wallets");
  assert.ok(sheet);
  assert.equal(sheet.rowCount, 3);
  assert.deepEqual(
    [1, 2, 3, 4].map((column) => sheet.getCell(1, column).value),
    ["discord_username", "discord_id", "wallet", "x_username"],
  );
  assert.deepEqual(
    [1, 2, 3, 4].map((column) => sheet.getCell(2, column).value),
    ["Arise n' Shine", memberA, evmAddress, "@ariseshine393"],
  );
  assert.equal(sheet.getCell("C3").value, "Not Submitted");
  assert.equal(sheet.getCell("D3").value, "Not Submitted");
});

test("spreadsheet includes only selected detail columns and retains the required wallet column", async () => {
  const workbookBuffer = await buildWalletsSpreadsheet(
    [{ userId: memberA, username: "member", wallet: solAddress, xHandle: "@member" }],
    { includeUsername: false, includeUserId: true, includeXHandle: false },
  );
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(workbookBuffer as never);
  const sheet = workbook.getWorksheet("Wallets");
  assert.ok(sheet);
  assert.equal(sheet.columnCount, 2);
  assert.deepEqual(
    [1, 2].map((column) => sheet.getCell(1, column).value),
    ["discord_id", "wallet"],
  );
});

test("wallet command attaches the spreadsheet privately for multiple members", async () => {
  const { mock, calls } = makeInteraction({
    members: `<@${memberA}> <@${memberB}>`,
    network: "btc",
    format: "spreadsheet",
    options: { includeUsername: true },
  });
  await handleWalletsCommand(
    mock as never,
    makeClient([
      { id: memberA, username: "alice" },
      { id: memberB, username: "bob" },
    ]) as never,
    "test-guild",
    store([encryptedAccount(memberA)]),
    accountSecret,
  );
  const reply = lastReply(calls);
  assert.match(reply.content, /Private BTC wallet spreadsheet \(2 members\)/);
  assert.equal(reply.files.length, 1);
  assert.equal(reply.files[0].name, "wallets-btc.xlsx");
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(reply.files[0].attachment as never);
  const sheet = workbook.getWorksheet("Wallets");
  assert.ok(sheet);
  assert.equal(sheet.rowCount, 3);
  assert.equal(sheet.getCell("A2").value, "alice");
  assert.equal(sheet.getCell("B2").value, btcAddress);
  assert.equal(sheet.getCell("A3").value, "bob");
  assert.equal(sheet.getCell("B3").value, "Not Submitted");
  assert.equal(calls.find((call) => call.method === "deferReply")?.payload.flags, MessageFlags.Ephemeral);
});

test("unauthorized wallet lookups are denied ephemerally before member or database access", async () => {
  const { mock, calls } = makeInteraction({
    roleIds: [],
    permissions: new PermissionsBitField(PermissionFlagsBits.ViewChannel),
  });
  let reads = 0;
  let memberFetches = 0;
  await handleWalletsCommand(
    mock as never,
    {
      guilds: {
        async fetch() {
          memberFetches++;
          throw new Error("Should not fetch.");
        },
      },
    } as never,
    "test-guild",
    store([], () => reads++),
    accountSecret,
  );
  const reply = calls.find((call) => call.method === "reply");
  assert.equal(reply?.payload.flags, MessageFlags.Ephemeral);
  assert.match(reply?.payload.content ?? "", /Only Collab Managers/);
  assert.equal(reads, 0);
  assert.equal(memberFetches, 0);
});

test("missing encrypted account records return Not Submitted and missing keys fail closed", async () => {
  const { mock, calls } = makeInteraction({ options: { includeXHandle: true } });
  await handleWalletsCommand(
    mock as never,
    makeClient([{ id: memberA, username: "member" }]) as never,
    "test-guild",
    store([]),
  );
  assert.match(lastReply(calls).content, new RegExp(`<@${memberA}> - Not Submitted`));
  assert.match(lastReply(calls).content, /X Handle: `Not Submitted`/);

  const missingSecret = makeInteraction();
  await handleWalletsCommand(
    missingSecret.mock as never,
    makeClient([{ id: memberA, username: "member" }]) as never,
    "test-guild",
    store([encryptedAccount(memberA)]),
    "",
  );
  assert.match(
    lastReply(missingSecret.calls).content,
    /Secure wallet lookup is not configured/,
  );
  assert.doesNotMatch(JSON.stringify(missingSecret.calls), /0x0000000000000000000000000000000000000001/);
});

test("wallet database errors stay private and do not echo error details", async () => {
  const privateAddress = "0x0000000000000000000000000000000000000001";
  const { mock, calls } = makeInteraction();
  await handleWalletsCommand(
    mock as never,
    makeClient([{ id: memberA, username: "member" }]) as never,
    "test-guild",
    {
      async getLatestForUsers() {
        throw new Error(`Database rejected ${privateAddress}`);
      },
    },
    accountSecret,
  );
  const reply = lastReply(calls);
  assert.equal(reply.content, "Wallet records could not be read safely. No wallet details were returned.");
  assert.doesNotMatch(JSON.stringify(calls), new RegExp(privateAddress));
});

test("a missing selected wallet type is shown as Not Submitted without exposing other wallet types", async () => {
  const partial = {
    ...encryptedAccount(memberA),
    ethereumAddressCiphertext: null,
  };
  const { mock, calls } = makeInteraction({
    network: "evm",
    options: { includeXHandle: true },
  });
  await handleWalletsCommand(
    mock as never,
    makeClient([{ id: memberA, username: "member" }]) as never,
    "test-guild",
    store([partial]),
    accountSecret,
  );
  const content = lastReply(calls).content as string;
  assert.match(content, new RegExp(`<@${memberA}> - Not Submitted`));
  assert.match(content, /X Handle: `@fixture`/);
  assert.doesNotMatch(content, /Vote111|1BoatSLRHt/);
});

test("X handle and wallet values decrypt only for the matching Discord user ID", () => {
  const encrypted = encryptLinkedAccounts(
    {
      xUsername: "@correct",
      ethereumAddress: evmAddress,
      solanaAddress: solAddress,
      bitcoinAddress: btcAddress,
    },
    memberA,
    accountSecret,
  );
  assert.equal(
    decryptLinkedAccounts(encrypted, memberA, accountSecret).xUsername,
    "@correct",
  );
  assert.throws(
    () => decryptLinkedAccounts(encrypted, memberB, accountSecret),
  );
});
