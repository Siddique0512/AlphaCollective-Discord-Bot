import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { test, after } from "node:test";
import { drizzle } from "drizzle-orm/node-postgres";
import { pool } from "@workspace/db";
import * as dbSchema from "@workspace/db/schema";
import { recordChatReward } from "./chat-reward-service";
import { type ChatRewardMessage } from "./chat-reward-policy";
import { maxAlphaBalance } from "./owner-balance-commands";

after(() => pool.end());
const general = "1505079951676801132";
const alpha = "1510311541403287593";
const wins = "1510671295401033738";
const tables = ["alpha_balances", "alpha_balance_transactions", "alpha_auctions",
  "alpha_auction_bids", "alpha_chat_reward_progress", "alpha_chat_reward_messages"];
const message = (id: string, channelId = general, userId = "member"): ChatRewardMessage => ({
  messageId: id, channelId, userId, guildId: "isolated", content: "A valid chat message", bot: false,
});

test("PostgreSQL chat rewards: isolated tables, restart persistence, concurrency and rollback", async t => {
  assert.notEqual(process.env.NODE_ENV, "production", "Never run fixture writes in production");
  // Dedicated, uniquely named scratch schema. Every fixture query uses that
  // schema; no real member rows, balances, or public sequences are touched.
  const schema = `chat_reward_test_${randomUUID().replaceAll("-", "")}`;
  const control = await pool.connect();
  const clients: Array<typeof control> = [];
  let created = false;
  try {
    await control.query(`CREATE SCHEMA "${schema}"`);
    created = true;
    for (const table of tables) {
      await control.query(`CREATE TABLE "${schema}".${table} (LIKE public.${table} INCLUDING ALL)`);
    }
    await control.query(`CREATE SEQUENCE "${schema}".journal_id`);
    await control.query(`ALTER TABLE "${schema}".alpha_balance_transactions
      ALTER COLUMN id SET DEFAULT nextval('"${schema}".journal_id'::regclass)`);
    for (let i = 0; i < 3; i++) {
      const connection = await pool.connect();
      clients.push(connection);
      await connection.query("SELECT set_config('search_path', $1, false)", [`"${schema}",pg_catalog`]);
    }
    const databases = clients.map(connection => drizzle(connection, { schema: dbSchema }));
    const reset = () => control.query(`TRUNCATE ${tables.map(table => `"${schema}".${table}`).join(",")}`);
    const rows = async (table: typeof tables[number]) => {
      assert.ok(tables.includes(table));
      return (await control.query(`SELECT * FROM "${schema}".${table}`)).rows;
    };
    const send = (id: string, channel = general, user = "member", worker = 0) =>
      recordChatReward(message(id, channel, user), "isolated", databases[worker]!);

    await t.test("each channel pays its exact rate and retains all unused progress", async () => {
      for (const [channel, divisor, reward] of [[general, 5, 1], [alpha, 3, 1], [wins, 1, 2]] as const) {
        await reset();
        for (let i = 0; i < 17; i++) await send(String(i), channel);
        assert.equal((await rows("alpha_balances"))[0].balance, Math.floor(17 / divisor) * reward);
        assert.equal((await rows("alpha_chat_reward_progress"))[0].pending_messages, 17 % divisor);
        assert.equal((await rows("alpha_chat_reward_messages")).length, 17);
        assert.equal((await rows("alpha_balance_transactions")).length, Math.floor(17 / divisor));
      }
    });

    await t.test("members and channels cannot share progress", async () => {
      await reset();
      for (let i = 0; i < 4; i++) await send(`a${i}`);
      for (let i = 0; i < 2; i++) await send(`b${i}`, alpha);
      for (let i = 0; i < 4; i++) await send(`c${i}`, general, "another-member");
      assert.equal((await rows("alpha_balances")).length, 0);
      await send("earned", general);
      assert.equal((await rows("alpha_balances"))[0].balance, 1);
      const progress = await rows("alpha_chat_reward_progress");
      assert.equal(progress.find(row => row.user_id === "another-member").pending_messages, 4);
      assert.equal(progress.find(row => row.channel_id === alpha).pending_messages, 2);
    });

    await t.test("concurrent duplicate deliveries credit exactly once, including after replay", async () => {
      await reset();
      const results = await Promise.all(databases.map(database =>
        recordChatReward(message("same", wins), "isolated", database)));
      assert.equal(results.filter(result => result.status === "counted").length, 1);
      assert.equal(results.filter(result => result.status === "duplicate").length, 2);
      assert.equal((await send("same", wins)).status, "duplicate");
      assert.equal((await rows("alpha_balances"))[0].balance, 2);
      assert.equal((await rows("alpha_balance_transactions")).length, 1);
      assert.equal((await rows("alpha_chat_reward_messages")).length, 1);
    });

    await t.test("simultaneous new messages do not lose progress or overwrite balance credits", async () => {
      await reset();
      await Promise.all(databases.map(async (_, worker) => {
        for (let i = 0; i < 10; i++) await send(`${worker}:${i}`, general, "member", worker);
      }));
      assert.equal((await rows("alpha_balances"))[0].balance, 6);
      assert.equal((await rows("alpha_chat_reward_progress"))[0].pending_messages, 0);
      assert.equal((await rows("alpha_chat_reward_messages")).length, 30);
      await Promise.all([send("general-extra", general, "member", 0),
        send("wins-extra", wins, "member", 1), send("alpha-extra", alpha, "member", 2)]);
      assert.equal((await rows("alpha_balances"))[0].balance, 8);
    });

    await t.test("a separate Node process resumes persisted progress and prevents old-ID rewards", async () => {
      await reset();
      for (let i = 0; i < 4; i++) await send(`before-restart-${i}`);
      const code = `
        import { pool } from "@workspace/db";
        import { drizzle } from "drizzle-orm/node-postgres";
        import { recordChatReward } from "./src/chat-reward-service.ts";
        const connection = await pool.connect();
        try {
          await connection.query("SELECT set_config('search_path', $1, false)", [${JSON.stringify(`"${schema}",pg_catalog`)}]);
          const database = drizzle(connection);
          const duplicate = await recordChatReward(${JSON.stringify(message("before-restart-0"))}, "isolated", database);
          const next = await recordChatReward(${JSON.stringify(message("after-restart"))}, "isolated", database);
          console.log(JSON.stringify({ duplicate: duplicate.status, next }));
        } finally { connection.release(); await pool.end(); }
      `;
      const result = await new Promise<{ code: number | null; output: string }>((resolve, reject) => {
        const child = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", code], {
          cwd: new URL("..", import.meta.url), stdio: ["ignore", "pipe", "ignore"],
        });
        let output = "";
        child.stdout.on("data", chunk => { output += String(chunk); });
        child.on("error", reject);
        child.on("close", code => resolve({ code, output }));
      });
      assert.equal(result.code, 0, "Isolated restart worker must finish successfully");
      const data = JSON.parse(result.output);
      assert.equal(data.duplicate, "duplicate");
      assert.equal(data.next.reward, 1);
      assert.equal(data.next.pendingMessages, 0);
      assert.equal((await rows("alpha_balances"))[0].balance, 1);
      assert.equal((await rows("alpha_chat_reward_messages")).length, 5);
    });

    await t.test("journal failure rolls back balance, message ID and progress, allowing safe retry", async () => {
      await reset();
      for (let i = 0; i < 4; i++) await send(`progress-${i}`);
      await control.query(`ALTER TABLE "${schema}".alpha_balance_transactions
        ADD CONSTRAINT reject_test_reward CHECK (actor_id <> 'system:chat-rewards')`);
      await assert.rejects(send("retry"));
      assert.equal((await rows("alpha_balances")).length, 0);
      assert.equal((await rows("alpha_chat_reward_messages")).length, 4);
      assert.equal((await rows("alpha_chat_reward_progress"))[0].pending_messages, 4);
      await control.query(`ALTER TABLE "${schema}".alpha_balance_transactions DROP CONSTRAINT reject_test_reward`);
      assert.equal((await send("retry")).reward, 1);
      assert.equal((await send("retry")).status, "duplicate");
      assert.equal((await rows("alpha_balances"))[0].balance, 1);
    });

    await t.test("maximum total balance includes reserved auction bids and rolls back safely", async () => {
      await reset();
      await control.query(`INSERT INTO "${schema}".alpha_balances(guild_id,user_id,balance) VALUES ('isolated','member',$1)`,
        [maxAlphaBalance - 1]);
      // Supply explicit IDs: never advance copied defaults referring to public sequences.
      await control.query(`INSERT INTO "${schema}".alpha_auctions
        (id,guild_id,creator_id,title,project_x,description,spots,spot_type,ends_at,min_bid,min_increment,channel_id)
        VALUES (1,'isolated','staff','Test','Test','Test',1,'WL',now()+interval '1 hour',1,1,'origin')`);
      await control.query(`INSERT INTO "${schema}".alpha_auction_bids
        (id,auction_id,user_id,amount) VALUES (1,1,'member',1)`);
      await assert.rejects(send("overflow", wins), /maximum Alpha/);
      assert.equal((await rows("alpha_balances"))[0].balance, maxAlphaBalance - 1);
      assert.equal((await rows("alpha_chat_reward_messages")).length, 0);
      assert.equal((await rows("alpha_chat_reward_progress")).length, 0);
      assert.equal((await rows("alpha_balance_transactions")).length, 0);
    });

    await t.test("invalid messages make no database writes", async () => {
      await reset();
      for (const patch of [{ content: "too short" }, { bot: true }, { guildId: "other" },
        { channelId: "other" }, { webhookId: "webhook" }, { system: true }]) {
        const result = await recordChatReward({ ...message("invalid"), ...patch }, "isolated", databases[0]!);
        assert.equal(result.status, "ignored");
      }
      assert.equal((await rows("alpha_chat_reward_messages")).length, 0);
      assert.equal((await rows("alpha_chat_reward_progress")).length, 0);
      assert.equal((await rows("alpha_balances")).length, 0);
    });
  } finally {
    for (const connection of clients) {
      await connection.query("RESET search_path").catch(() => {});
      connection.release();
    }
    if (created) await control.query(`DROP SCHEMA "${schema}" CASCADE`);
    control.release();
  }
});
