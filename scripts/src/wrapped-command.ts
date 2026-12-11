import {
  AttachmentBuilder,
  MessageFlags,
  PermissionFlagsBits,
  REST,
  Routes,
  SlashCommandBuilder,
  type APIApplicationCommand,
  type ChatInputCommandInteraction,
  type Client,
} from "discord.js";
import type { pool } from "@workspace/db";
import type { Logger } from "pino";
import {
  aggregateWrapped,
  getWrappedWindow,
  parseWrappedAsOfDate,
  validateWrappedTimeZone,
} from "./wrapped-domain";
import { collectWrappedData } from "./wrapped-data";
import { renderWrappedImagePack } from "./wrapped-renderer";

export const wrappedCommandName = "wrapped";
export const wrappedPermission = PermissionFlagsBits.Administrator;

export interface WrappedCommandServices {
  collect: typeof collectWrappedData;
  aggregate: typeof aggregateWrapped;
  render: typeof renderWrappedImagePack;
  now: () => Date;
  timezone: () => string;
}

const defaultServices: WrappedCommandServices = {
  collect: collectWrappedData,
  aggregate: aggregateWrapped,
  render: renderWrappedImagePack,
  now: () => new Date(),
  timezone: () => validateWrappedTimeZone(process.env.ALPHA_WRAPPED_TIMEZONE),
};

export function wrappedCommand() {
  return new SlashCommandBuilder()
    .setName(wrappedCommandName)
    .setDescription("Generate the admin-only AlphaCollective Wrapped 2026 PNG pack.")
    .setDefaultMemberPermissions(wrappedPermission)
    .addSubcommand((subcommand) =>
      subcommand
        .setName("generate")
        .setDescription("Create a private downloadable Wrapped image pack.")
        .addStringOption((option) =>
          option
            .setName("as_of_date")
            .setDescription("Last included date in 2026 (YYYY-MM-DD); defaults to today.")
            .setMinLength(10)
            .setMaxLength(10),
        ),
    )
    .toJSON();
}

export async function registerWrappedCommand(
  token: string,
  clientId: string,
  guildId: string,
) {
  const rest = new REST({ version: "10" }).setToken(token);
  const route = Routes.applicationGuildCommands(clientId, guildId);
  const commands = (await rest.get(route)) as APIApplicationCommand[];
  const existing = commands.find(
    (command) => command.name === wrappedCommandName && command.type === 1,
  );
  const body = wrappedCommand();
  if (!existing) {
    await rest.post(route, { body });
    return;
  }
  await rest.patch(
    Routes.applicationGuildCommand(clientId, guildId, existing.id),
    { body },
  );
}

export function isWrappedAdmin(
  interaction: Pick<ChatInputCommandInteraction, "guildId" | "memberPermissions">,
  configuredGuildId: string,
) {
  return (
    interaction.guildId === configuredGuildId &&
    Boolean(interaction.memberPermissions?.has(wrappedPermission))
  );
}

function sanitizedErrorCode(error: unknown) {
  if (!error || typeof error !== "object") return undefined;
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" && /^[A-Z0-9_]{1,32}$/.test(code)
    ? code
    : undefined;
}

export async function handleWrappedCommand(
  interaction: ChatInputCommandInteraction,
  client: Client,
  configuredGuildId: string,
  databasePool: Pick<typeof pool, "connect">,
  logger: Pick<Logger, "error">,
  services: Partial<WrappedCommandServices> = {},
) {
  const runtime = { ...defaultServices, ...services };
  if (!isWrappedAdmin(interaction, configuredGuildId)) {
    await interaction.reply({
      content: "This command is limited to server administrators.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }
  if (interaction.options.getSubcommand(false) !== "generate") {
    await interaction.reply({
      content: "Use /wrapped generate to create the image pack.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  let asOfDate: string;
  let timezone: string;
  try {
    asOfDate = parseWrappedAsOfDate(
      interaction.options.getString("as_of_date", false) ?? undefined,
      runtime.now(),
    );
    timezone = runtime.timezone();
  } catch (error) {
    await interaction.reply({
      content: error instanceof Error ? error.message : "Check the Wrapped date and timezone configuration.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  try {
    const window = getWrappedWindow(asOfDate);
    const input = await runtime.collect(
      client,
      databasePool,
      configuredGuildId,
      window.start,
      window.endExclusive,
      timezone,
      async (completed, total) => {
        if (total > 0 && (completed === total || completed % 20 === 0)) {
          await interaction.editReply({
            content: `Reading permitted text-channel history: ${completed}/${total} channels. This response is private.`,
          });
        }
      },
    );
    const report = runtime.aggregate(input);
    const pack = await runtime.render(report);
    const cover = pack.images[0];
    if (!cover) throw new Error("Wrapped image renderer returned no cover page.");
    const sourceStates = report.sourceAudit.reduce(
      (summary, source) => {
        summary[source.state]++;
        return summary;
      },
      { complete: 0, partial: 0, unavailable: 0 },
    );
    const content = [
      `Generated ${pack.images.length} PNG pages for AlphaCollective Wrapped 2026 through ${asOfDate} (${timezone}).`,
      `Coverage: ${sourceStates.complete} complete, ${sourceStates.partial} partial, ${sourceStates.unavailable} unavailable sources.`,
      "The ZIP contains all PNG pages, the source manifest, and the metric methodology. All-Year Members remains provisional until the year is complete.",
    ].join("\n");
    await interaction.editReply({
      content,
      files: [
        new AttachmentBuilder(pack.archive, {
          name: `alphacollective-wrapped-2026-through-${asOfDate}.zip`,
          description: "AlphaCollective Wrapped 2026 image pack, source manifest, and methodology.",
        }),
        new AttachmentBuilder(cover.buffer, {
          name: cover.fileName,
          description: "AlphaCollective Wrapped 2026 Community Overview.",
        }),
      ],
    });
  } catch (error) {
    logger.error(
      {
        code: sanitizedErrorCode(error),
        guildId: configuredGuildId,
        userId: interaction.user.id,
      },
      "AlphaCollective Wrapped export failed.",
    );
    await interaction.editReply({
      content: "The Wrapped export could not be completed. No database changes were made. Check bot channel permissions and retry.",
      files: [],
    }).catch(() => undefined);
  }
}
