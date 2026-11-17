import assert from "node:assert/strict";
import ExcelJS from "exceljs";
import {
  MessageFlags,
  PermissionFlagsBits,
  PermissionsBitField,
  type ChatInputCommandInteraction,
  type Client,
  type ModalSubmitInteraction,
} from "discord.js";
import test from "node:test";
import type { Logger } from "pino";
import {
  buildCollectWalletAnnouncement,
  buildCollectWalletWorkbook,
  collectWalletCommand,
  collectWalletPrefix,
  isCollectWalletSubcommand,
  handleCollectWalletButton,
  handleCollectWalletCommand,
  handleCollectWalletModal,
  mergeCollectWalletOptions,
  parseCollectDeadline,
  parseCollectMemberMentions,
  synchronizeCollectWalletProgress,
} from "./collect-wallet";
import {
  collectWalletContext,
  decryptCollectedWallet,
  encryptCollectedWallet,
  validateCollectedWallet,
} from "./collect-wallet-crypto";
import type {
  CollectWalletRequest,
  CollectWalletStore,
  CollectWalletSubmission,
} from "./collect-wallet-service";

const testSecret = "collect-wallet-unit-test-secret-that-is-long-enough";
const memberA = "12345678901234567";
const memberB = "22345678901234567";
const staffPermissions = new PermissionsBitField(PermissionFlagsBits.ManageMessages);
const noPermissions = new PermissionsBitField(PermissionFlagsBits.ViewChannel);
const logger = {
  error() {},
  warn() {},
  info() {},
} as unknown as Logger;

function request(overrides: Partial<CollectWalletRequest> = {}): CollectWalletRequest {
  return {
    id: 42,
    guildId: "guild",
    projectName: "Test Project",
    eligibleUserIds: [memberA, memberB],
    chain: null,
    deadline: null,
    channelId: "channel",
    messageId: "message",
    status: "open",
    createdBy: "staff",
    displayedSubmissions: 0,
    ...overrides,
  };
}

function store(overrides: Partial<CollectWalletStore> = {}): CollectWalletStore {
  return {
    async createRequest(input) {
      return request(input);
    },
    async activateRequest() { return true; },
    async failDraft() {},
    async getRequest() { return request(); },
    async getSubmissionAccess() { return { request: request(), state: "ready" }; },
    async hasSubmission() { return false; },
    async insertSubmission() { return "submitted"; },
    async submissionCount() { return 0; },
    async listSubmissions() { return []; },
    async listNeedsSync() { return []; },
    async syncDisplayed() {},
    async nextDeadline() { return undefined; },
    ...overrides,
  };
}

function permissions(staff: boolean) {
  return staff ? staffPermissions : noPermissions;
}

function interactionFixture(customId: string, staff = false, userId = memberA) {
  const state: {
    deferred: boolean;
    replied: boolean;
    replies: unknown[];
    modal: unknown;
  } = { deferred: false, replied: false, replies: [], modal: null };
  const interaction = {
    customId,
    guildId: "guild",
    user: { id: userId, username: userId === memberA ? "ali" : "guro" },
    memberPermissions: permissions(staff),
    message: { flags: { has: (flag: number) => flag === MessageFlags.Ephemeral } },
    get deferred() { return state.deferred; },
    get replied() { return state.replied; },
    async reply(payload: unknown) {
      state.replied = true;
      state.replies.push(payload);
    },
    async followUp(payload: unknown) {
      state.replies.push(payload);
    },
    async deferReply(payload: unknown) {
      state.deferred = true;
      state.replies.push(payload);
    },
    async deferUpdate() {
      state.deferred = true;
    },
    async editReply(payload: unknown) {
      state.replies.push(payload);
    },
    async showModal(payload: unknown) {
      state.replied = true;
      state.modal = payload;
    },
    fields: { getTextInputValue: () => "wallet-unvalidated" },
  };
  return {
    mock: interaction as unknown as any,
    state,
  };
}

function encryptedSubmission(
  req: CollectWalletRequest,
  userId: string,
  address: string,
): CollectWalletSubmission {
  return {
    guildId: req.guildId,
    requestId: req.id,
    userId,
    username: userId === memberA ? "ali" : "guro",
    walletCiphertext: encryptCollectedWallet(
      { address, network: null },
      collectWalletContext(req.guildId, req.id, userId),
      testSecret,
    ),
    submittedAt: new Date(),
  };
}

test("command is /collect wallet with optional member, deadline, chain and channel fields", () => {
  const definition = collectWalletCommand() as unknown as {
    name: string;
    default_member_permissions?: string;
    options?: Array<{ name: string; options?: Array<{ name: string; required?: boolean; description?: string }> }>;
  };
  assert.equal(definition.name, "collect");
  assert.ok(definition.default_member_permissions);
  assert.equal(definition.options?.[0]?.name, "wallet");
  const options = definition.options?.[0]?.options ?? [];
  assert.deepEqual(options.map((option) => [option.name, option.required]), [
    ["project_name", true],
    ["members", false],
    ["deadline", false],
    ["chain", false],
    ["channel", false],
  ]);
  assert.equal(options.find((option) => option.name === "deadline")?.description, "30m • 1h • 1h 30m • 2d");
});

test("registration merging preserves unrelated /collect subcommands", () => {
  const wallet = { name: "wallet", type: 1, description: "new" };
  assert.deepEqual(
    mergeCollectWalletOptions(
      [{ name: "legacy", type: 1 }, { name: "wallet", type: 1, description: "old" }],
      wallet,
    ),
    [{ name: "legacy", type: 1 }, wallet],
  );
  assert.throws(
    () => mergeCollectWalletOptions([{ name: "wallet", type: 2 }], wallet),
    /conflicts/,
  );
});

test("collect wallet routing leaves unrelated /collect subcommands to their own handlers", () => {
  assert.equal(isCollectWalletSubcommand("wallet"), true);
  assert.equal(isCollectWalletSubcommand("other"), false);
  assert.equal(isCollectWalletSubcommand(null), false);
});

test("member mentions accept actual Discord IDs, deduplicate, and reject arbitrary text", () => {
  assert.deepEqual(
    parseCollectMemberMentions(`<@${memberA}> <@!${memberB}> <@${memberA}>`),
    [memberA, memberB],
  );
  assert.deepEqual(parseCollectMemberMentions(null), []);
  assert.throws(() => parseCollectMemberMentions("@Ali"), /actual Discord member mentions/);
  assert.throws(
    () => parseCollectMemberMentions(Array.from({ length: 26 }, (_, index) =>
      `<@${String(100_000_000_000_000 + index)}>`).join(" ")),
    /no more than 25/,
  );
});

test("deadline durations support days, hours and minutes from the current request time", () => {
  const now = Date.UTC(2026, 9, 29, 12);
  assert.equal(parseCollectDeadline(null, now), null);
  for (const [input, milliseconds] of [
    ["30m", 30 * 60_000],
    ["1h", 60 * 60_000],
    ["1h 30m", 90 * 60_000],
    ["2d", 2 * 24 * 60 * 60_000],
    ["2d 6h", (2 * 24 + 6) * 60 * 60_000],
    ["1d 4h 30m", (24 + 4) * 60 * 60_000 + 30 * 60_000],
  ] as const) {
    assert.equal(parseCollectDeadline(input, now)?.getTime(), now + milliseconds);
  }
  for (const input of ["0m", "-1h", "1h 0m", "2h 1d", "1h 1h", "30", "2d 6h 2m 1m", "2026-10-29T13:00:00Z"]) {
    assert.throws(() => parseCollectDeadline(input, now), /duration|positive/i, input);
  }
});

test("announcement places real member pings outside the embed and shows request progress", () => {
  const req = request({
    projectName: "Alpha Project",
    chain: "solana",
    deadline: new Date("2026-11-01T18:00:00Z"),
  });
  const open = buildCollectWalletAnnouncement(req, 1);
  assert.equal(open.content, `<@${memberA}> | <@${memberB}> submit your wallet for Alpha Project`);
  assert.deepEqual(open.allowedMentions?.users, [memberA, memberB]);
  const embed = open.embeds?.[0]?.toJSON();
  assert.equal(embed?.title, "Alpha Project");
  assert.ok(embed?.description?.includes("📊 Submission Progress: 1/2 submitted"));
  assert.ok(embed?.description?.includes("⛓️ Chain: Solana (SOL)"));
  assert.ok(embed?.description?.includes("Deadline: <t:1793556000:F>"));
  assert.equal(embed?.footer?.text, "AlphaCollective • Wallet Request #42");
  const buttonRow = open.components?.[0]?.toJSON();
  assert.deepEqual(buttonRow?.components.map((button) =>
    (button as { label?: string }).label), [
    "👛 Submit Wallet",
    "💼 Wallets",
    "📦 Export",
  ]);
  const closed = buildCollectWalletAnnouncement(req, 2, true);
  const closedButtons = closed.components?.[0]?.toJSON().components;
  assert.equal(closedButtons?.[0]?.disabled, true);
  assert.equal(Boolean(closedButtons?.[1]?.disabled), false);
  assert.equal(Boolean(closedButtons?.[2]?.disabled), false);
});

test("selected-chain validation is strict; no-chain submission only requires nonempty text", () => {
  const evm = "0x52908400098527886E0F7030069857D2E4169EE7";
  assert.deepEqual(validateCollectedWallet("evm", evm), { network: "evm", address: evm });
  const solana = "So11111111111111111111111111111111111111112";
  assert.deepEqual(validateCollectedWallet("solana", solana), {
    network: "solana",
    address: solana,
  });
  const bitcoin = "1BoatSLRHtKNngkdXEeobR76b53LETtpyT";
  assert.deepEqual(validateCollectedWallet("btc", bitcoin), {
    network: "btc",
    address: bitcoin,
  });
  assert.deepEqual(validateCollectedWallet(null, "not chain formatted"), {
    network: null,
    address: "not chain formatted",
  });
  assert.throws(() => validateCollectedWallet(null, "   "), /wallet address/i);
  assert.throws(() => validateCollectedWallet("solana", "not-a-wallet"), /Solana/);
});

test("encrypted wallets are request/member bound and never stored as plaintext", () => {
  const context = collectWalletContext("guild", 42, memberA);
  const cipher = encryptCollectedWallet(
    { address: "wallet-unvalidated", network: null },
    context,
    testSecret,
  );
  assert.ok(!cipher.includes("wallet-unvalidated"));
  assert.deepEqual(decryptCollectedWallet(cipher, context, testSecret), {
    address: "wallet-unvalidated",
    network: null,
  });
  assert.throws(
    () => decryptCollectedWallet(cipher, collectWalletContext("guild", 43, memberA), testSecret),
  );
});

test("historical v1 wallet ciphertext remains decryptable with the unchanged derivation", () => {
  const historicalCiphertext =
    "v1.AAECAwQFBgcICQoL.k4EpWePbFt1mkLRgp1wOaQ.-UmrlKvcGPV6nZULyyuX4F--u0GE0wfjJdjjqognQTL69B_u56xnCBFctcvlXMQIcw";
  assert.deepEqual(
    decryptCollectedWallet(
      historicalCiphertext,
      collectWalletContext("guild", 42, memberA),
      testSecret,
    ),
    { address: "historical-wallet-v1", network: null },
  );
});

test("authorized staff creates a request and only the selected members are pinged", async () => {
  const previous = process.env.SESSION_SECRET;
  process.env.SESSION_SECRET = testSecret;
  try {
    const state = { replies: [] as unknown[], publicPayload: null as unknown };
    const selected = request({ id: 71 });
    const mockChannel = {
      id: "channel",
      guildId: "guild",
      isTextBased: () => true,
      messages: {},
      permissionsFor: () => new PermissionsBitField([
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.ReadMessageHistory,
        PermissionFlagsBits.SendMessages,
        PermissionFlagsBits.EmbedLinks,
      ]),
      async send(payload: unknown) {
        state.publicPayload = payload;
        return { id: "message" };
      },
    };
    const botMember = { id: "bot" };
    const client = {
      guilds: {
        async fetch() {
          return {
            members: {
              async fetch(id: string) { return { id, user: { bot: false } }; },
              async fetchMe() { return botMember; },
            },
          };
        },
      },
    } as unknown as Client;
    const reqStore = store({
      async createRequest(input) { return { ...selected, ...input }; },
    });
    const interaction = {
      guildId: "guild",
      user: { id: "staff", username: "staff" },
      memberPermissions: staffPermissions,
      options: {
        getSubcommand: () => "wallet",
        getString: (name: string) => ({
          project_name: "Alpha Project",
          members: `<@${memberA}> <@${memberB}>`,
          deadline: null,
          chain: null,
        })[name] ?? null,
        getChannel: () => mockChannel,
      },
      channel: mockChannel,
      deferred: false,
      replied: false,
      async deferReply() { state.replies.push({ deferred: true }); },
      async editReply(payload: unknown) { state.replies.push(payload); },
    } as unknown as ChatInputCommandInteraction;
    await handleCollectWalletCommand(interaction, client, "guild", reqStore, logger);
    const publicPost = state.publicPayload as { content: string; allowedMentions: { users: string[] } };
    assert.equal(publicPost.content, `<@${memberA}> | <@${memberB}> submit your wallet for Alpha Project`);
    assert.deepEqual(publicPost.allowedMentions.users, [memberA, memberB]);
    assert.ok(state.replies.some((reply) => String(reply).includes("posted in")));
  } finally {
    if (previous === undefined) delete process.env.SESSION_SECRET;
    else process.env.SESSION_SECRET = previous;
  }
});

test("unauthorized members cannot create collection requests", async () => {
  const state: unknown[] = [];
  const interaction = {
    guildId: "guild",
    user: { id: memberA, username: "ali" },
    memberPermissions: noPermissions,
    options: { getSubcommand: () => "wallet" },
    deferred: false,
    replied: false,
    async reply(payload: unknown) { state.push(payload); },
  } as unknown as ChatInputCommandInteraction;
  let created = false;
  await handleCollectWalletCommand(
    interaction,
    {} as Client,
    "guild",
    store({ async createRequest(input) { created = true; return request(input); } }),
    logger,
  );
  assert.equal(created, false);
  assert.match(JSON.stringify(state), /authorized staff/i);
});

test("only eligible members can open the persistent submit modal", async () => {
  const fixture = interactionFixture(`${collectWalletPrefix}:submit:42`, false, memberA);
  const longNameRequest = request({ projectName: "A".repeat(100) });
  await handleCollectWalletButton(
    fixture.mock,
    {} as Client,
    "guild",
    store({ async getSubmissionAccess() { return { request: longNameRequest, state: "ready" }; } }),
    logger,
  );
  assert.ok(fixture.state.modal);
  const modal = fixture.state.modal as { toJSON(): { title: string; custom_id: string } };
  const serializedModal = modal.toJSON();
  assert.equal(serializedModal.title.length <= 45, true);
  assert.equal(serializedModal.custom_id, "alpha-collect-wallet:form:42");

  const denied = interactionFixture(`${collectWalletPrefix}:submit:42`, false, memberB);
  await handleCollectWalletButton(
    denied.mock,
    {} as Client,
    "guild",
    store({
      async getSubmissionAccess() {
        return { request: request(), state: "not_eligible" };
      },
    }),
    logger,
  );
  assert.equal(denied.state.modal, null);
  assert.match(JSON.stringify(denied.state.replies), /Only members mentioned/);
});

test("duplicate and expired requests are rejected before a wallet is stored", async () => {
  let stored = false;
  const duplicate = interactionFixture(`${collectWalletPrefix}:submit:42`, false, memberA);
  await handleCollectWalletButton(
    duplicate.mock,
    {} as Client,
    "guild",
    store({ async getSubmissionAccess() { return { request: request(), state: "duplicate" }; } }),
    logger,
  );
  assert.match(JSON.stringify(duplicate.state.replies), /already been submitted/);

  const modal = interactionFixture(`${collectWalletPrefix}:form:42`, false, memberA);
  const expiredRequest = request({ deadline: new Date(Date.now() - 1000) });
  await handleCollectWalletModal(
    modal.mock,
    {} as Client,
    "guild",
    store({
      async getRequest() { return expiredRequest; },
      async insertSubmission() { stored = true; return "submitted"; },
    }),
    logger,
  );
  assert.equal(stored, false);
  assert.match(JSON.stringify(modal.state.replies), /deadline has passed/);
});

test("scheduled maintenance expires due requests and disables the public submit button", async () => {
  const expiredRequest = request({ deadline: new Date(Date.now() - 1000) });
  let edited: { components?: Array<{ toJSON(): { components: Array<{ disabled?: boolean }> } }> } | undefined;
  let closed = false;
  const fakeClient = {
    channels: {
      async fetch() {
        return {
          isTextBased: () => true,
          messages: {
            async fetch() {
              return { async edit(payload: typeof edited) { edited = payload; } };
            },
          },
        };
      },
    },
  } as unknown as Client;
  const fakeStore = store({
    async listNeedsSync() { return [{ ...expiredRequest, submittedCount: 0 }]; },
    async getRequest() { return expiredRequest; },
    async submissionCount() { return 0; },
    async syncDisplayed(_guild, _id, _count, close) { closed = close; },
  });
  await synchronizeCollectWalletProgress(fakeClient, fakeStore, "guild", logger);
  assert.equal(closed, true);
  const button = edited?.components?.[0]?.toJSON().components[0];
  assert.equal(button?.disabled, true);

  const backlog = Array.from({ length: 100 }, (_, index) => ({
    ...expiredRequest,
    id: index + 1,
    submittedCount: 0,
  }));
  const retry = await synchronizeCollectWalletProgress(
    {} as Client,
    store({
      async listNeedsSync() { return backlog; },
      async getRequest() { return null; },
    }),
    "guild",
    logger,
  );
  assert.equal(retry, 60_000);
});

test("wallet modal stores encrypted value once and refreshes public progress", async () => {
  const previous = process.env.SESSION_SECRET;
  process.env.SESSION_SECRET = testSecret;
  try {
    const submittedRequest = request({ chain: null });
    let storedCiphertext = "";
    let editedPayload: unknown;
    let syncCount = 0;
    const fakeClient = {
      channels: {
        async fetch() {
          return {
            isTextBased: () => true,
            messages: {
              async fetch() {
                return { async edit(payload: unknown) { editedPayload = payload; } };
              },
            },
          };
        },
      },
    } as unknown as Client;
    const fixture = interactionFixture(`${collectWalletPrefix}:form:42`, false, memberA);
    const modal = {
      customId: `${collectWalletPrefix}:form:42`,
      guildId: "guild",
      user: { id: memberA, username: "ali" },
      memberPermissions: noPermissions,
      deferred: false,
      replied: false,
      async deferReply() { fixture.state.replies.push({ deferred: true }); },
      async editReply(payload: unknown) { fixture.state.replies.push(payload); },
      async reply(payload: unknown) { fixture.state.replies.push(payload); },
      async followUp(payload: unknown) { fixture.state.replies.push(payload); },
      fields: { getTextInputValue: () => "  arbitrary wallet text  " },
    } as unknown as ModalSubmitInteraction;
    await handleCollectWalletModal(
      modal,
      fakeClient,
      "guild",
      store({
        async getRequest() { return submittedRequest; },
        async hasSubmission() { return false; },
        async insertSubmission(_guild, _id, _user, _name, ciphertext) {
          storedCiphertext = ciphertext;
          return "submitted";
        },
        async submissionCount() { return 1; },
        async syncDisplayed(_guild, _id, count) { syncCount = count; },
      }),
      logger,
    );
    assert.ok(storedCiphertext);
    assert.deepEqual(
      decryptCollectedWallet(
        storedCiphertext,
        collectWalletContext("guild", 42, memberA),
        testSecret,
      ),
      { address: "arbitrary wallet text", network: null },
    );
    assert.equal(syncCount, 1);
    assert.ok(editedPayload);
    assert.match(JSON.stringify(fixture.state.replies), /saved privately/);
    assert.equal(JSON.stringify(fixture.state.replies).includes("arbitrary wallet text"), false);
  } finally {
    if (previous === undefined) delete process.env.SESSION_SECRET;
    else process.env.SESSION_SECRET = previous;
  }
});

test("only staff can view wallets, and lists are scoped to the selected request", async () => {
  const previous = process.env.SESSION_SECRET;
  process.env.SESSION_SECRET = testSecret;
  try {
    const req = request({ id: 51, projectName: "Project B" });
    const records = [
      encryptedSubmission(req, memberA, "wallet-project-b"),
      encryptedSubmission(req, memberB, "second-wallet-b"),
    ];
    let requestedId = 0;
    const staff = interactionFixture(`${collectWalletPrefix}:view:51`, true, "staff");
    await handleCollectWalletButton(
      staff.mock,
      {} as Client,
      "guild",
      store({
        async getRequest(_guild, id) { requestedId = id; return req; },
        async submissionCount() { return records.length; },
        async listSubmissions(_guild, id) {
          assert.equal(id, 51);
          return records;
        },
      }),
      logger,
    );
    assert.equal(requestedId, 51);
    assert.ok(staff.state.replies.some((payload) =>
      JSON.stringify(payload).includes("wallet-project-b")));
    assert.ok(staff.state.replies.some((payload) =>
      JSON.stringify(payload).includes("Project B — Wallet Submissions")));
    const display = JSON.stringify(staff.state.replies);
    assert.ok(display.includes(`<@${memberA}> • \`wallet-project-b\``));
    assert.ok(display.includes(`<@${memberB}> • \`second-wallet-b\``));
    assert.equal(display.includes("@ali"), false);
    assert.equal(display.includes("wallet-project-a"), false);

    const denied = interactionFixture(`${collectWalletPrefix}:view:51`, false, memberA);
    await handleCollectWalletButton(
      denied.mock,
      {} as Client,
      "guild",
      store({ async listSubmissions() { assert.fail("Unauthorized wallet read"); } }),
      logger,
    );
    assert.match(JSON.stringify(denied.state.replies), /authorized staff/i);
  } finally {
    if (previous === undefined) delete process.env.SESSION_SECRET;
    else process.env.SESSION_SECRET = previous;
  }
});

test("staff view pagination is ephemeral and bound to its opener", async () => {
  const previous = process.env.SESSION_SECRET;
  process.env.SESSION_SECRET = testSecret;
  try {
    const req = request({ id: 52 });
    const rows = Array.from({ length: 11 }, (_, index) =>
      encryptedSubmission(req, index % 2 ? memberA : memberB, `wallet-${index}`));
    const page = interactionFixture(
      `${collectWalletPrefix}:view-page:52:${memberA}:1`,
      true,
      memberA,
    );
    await handleCollectWalletButton(
      page.mock,
      {} as Client,
      "guild",
      store({
        async getRequest() { return req; },
        async submissionCount() { return 11; },
        async listSubmissions(_guild, _id, limit, offset) {
          const pageSize = limit ?? 10;
          const start = offset ?? 0;
          return rows.slice(start, start + pageSize);
        },
      }),
      logger,
    );
    const payload = page.state.replies.at(-1) as { embeds?: Array<{ data?: { description?: string } }> };
    assert.ok(JSON.stringify(payload).includes("wallet-10"));
    assert.equal(JSON.stringify(payload).includes("wallet-0"), false);
    assert.ok(payload.embeds?.[0]?.data?.description);
    const wrongStaff = interactionFixture(
      `${collectWalletPrefix}:view-page:52:${memberA}:1`,
      true,
      memberB,
    );
    await handleCollectWalletButton(
      wrongStaff.mock,
      {} as Client,
      "guild",
      store(),
      logger,
    );
    assert.match(JSON.stringify(wrongStaff.state.replies), /Only the staff member/);
  } finally {
    if (previous === undefined) delete process.env.SESSION_SECRET;
    else process.env.SESSION_SECRET = previous;
  }
});

test("wallet export is an XLSX workbook with one multiline row per submission", async () => {
  const rows = [
    { address: "0xabc", username: "ali", userId: memberA },
    { address: "So111", username: "guro", userId: memberB },
  ];
  const data = await buildCollectWalletWorkbook(rows);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(data as never);
  const sheet = workbook.getWorksheet("Wallets");
  assert.ok(sheet);
  assert.equal(sheet.rowCount, 3);
  assert.equal(sheet.getCell("A2").value, "0xabc\n@ali");
  assert.equal(sheet.getCell("A3").value, "So111\n@guro");
  assert.equal(sheet.getCell("A2").alignment?.wrapText, true);
});

test("staff export is private, request-specific, and empty exports create no file", async () => {
  const previous = process.env.SESSION_SECRET;
  process.env.SESSION_SECRET = testSecret;
  try {
    const req = request({ id: 61, projectName: "Project B" });
    const record = encryptedSubmission(req, memberA, "wallet-for-B");
    const client = {} as Client;
    const staff = interactionFixture(`${collectWalletPrefix}:export:61`, true, "staff");
    await handleCollectWalletButton(
      staff.mock,
      client,
      "guild",
      store({
        async getRequest(_guild, id) { assert.equal(id, 61); return req; },
        async listSubmissions(_guild, id) {
          assert.equal(id, 61);
          return [record];
        },
      }),
      logger,
    );
    const exportReply = staff.state.replies.at(-1) as {
      files?: Array<{ name?: string; attachment?: unknown }>;
    };
    assert.equal(exportReply.files?.length, 1);
    assert.match(exportReply.files?.[0]?.name ?? "", /^wallets-Project-B-61\.xlsx$/);
    assert.ok(staff.state.replies.some((payload) =>
      JSON.stringify(payload).includes("Project B wallet export")));

    const empty = interactionFixture(`${collectWalletPrefix}:export:61`, true, "staff");
    await handleCollectWalletButton(
      empty.mock,
      client,
      "guild",
      store({
        async getRequest() { return req; },
        async listSubmissions() { return []; },
      }),
      logger,
    );
    const emptyReply = empty.state.replies.at(-1) as { files?: unknown[] };
    assert.equal(emptyReply.files, undefined);
    assert.match(JSON.stringify(empty.state.replies), /no wallets/i);

    const unauthorized = interactionFixture(
      `${collectWalletPrefix}:export:61`,
      false,
      memberA,
    );
    await handleCollectWalletButton(
      unauthorized.mock,
      client,
      "guild",
      store({ async listSubmissions() { assert.fail("Unauthorized export"); } }),
      logger,
    );
    assert.match(JSON.stringify(unauthorized.state.replies), /authorized staff/i);
  } finally {
    if (previous === undefined) delete process.env.SESSION_SECRET;
    else process.env.SESSION_SECRET = previous;
  }
});
