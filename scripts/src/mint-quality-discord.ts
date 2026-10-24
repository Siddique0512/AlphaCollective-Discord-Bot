import { MessageFlags, PermissionFlagsBits, REST, Routes, SlashCommandBuilder,
  escapeMarkdown, type APIApplicationCommand, type ChatInputCommandInteraction } from "discord.js";
import { pool } from "@workspace/db";
import { MintQualityStore } from "./mint-quality-store";
import type { QualityPolicy } from "./mint-quality";

export function mintQualityCommand() {
  return new SlashCommandBuilder().setName("mintquality")
    .setDescription("Administrator-only mint quality settings and decision history.")
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator).setDMPermission(false)
    .addSubcommand(sub => sub.setName("settings").setDescription("Show the active safety thresholds."))
    .addSubcommand(sub => sub.setName("review").setDescription("View recent rejections and manual-review reasons."))
    .addSubcommand(sub => sub.setName("configure").setDescription("Change quality thresholds; mandatory checks cannot be bypassed.")
      .addIntegerOption(o => o.setName("minimum_score").setDescription("Minimum quality score, at least 65/100.").setMinValue(65).setMaxValue(100))
      .addIntegerOption(o => o.setName("minimum_age_hours").setDescription("Minimum collection age in hours.").setMinValue(1).setMaxValue(8760))
      .addIntegerOption(o => o.setName("minimum_holders").setDescription("Minimum distinct holders.").setMinValue(2).setMaxValue(1_000_000))
      .addNumberOption(o => o.setName("maximum_top_holder_pct").setDescription("Maximum single-wallet share (%).").setMinValue(0.01).setMaxValue(100))
      .addNumberOption(o => o.setName("maximum_top10_pct").setDescription("Maximum top ten wallets' combined share (%).").setMinValue(0.01).setMaxValue(100))
      .addIntegerOption(o => o.setName("evidence_max_age_minutes").setDescription("Maximum age of security evidence, at most 60 minutes.").setMinValue(1).setMaxValue(60)));
}
export async function registerMintQualityCommand(token: string, applicationId: string, guildId: string) {
  const rest = new REST({ version: "10" }).setToken(token);
  const route = Routes.applicationGuildCommands(applicationId, guildId);
  const commands = await rest.get(route) as APIApplicationCommand[];
  const existing = commands.find(command => command.name === "mintquality");
  const body = mintQualityCommand().toJSON();
  // Additive registration, never bulk PUT or delete unrelated commands.
  if (existing) await rest.patch(Routes.applicationGuildCommand(applicationId, guildId, existing.id), { body });
  else await rest.post(route, { body });
}
export function isMintQualityAdmin(interaction: Pick<ChatInputCommandInteraction, "guildId" | "memberPermissions">,
  guildId: string) {
  return interaction.guildId === guildId &&
    interaction.memberPermissions?.has(PermissionFlagsBits.Administrator) === true;
}
export async function handleMintQualityCommand(interaction: ChatInputCommandInteraction, guildId: string,
  store = new MintQualityStore(pool, guildId)) {
  if (!isMintQualityAdmin(interaction, guildId)) {
    await interaction.reply({ content: "Only server administrators can manage mint quality checks.",
      flags: MessageFlags.Ephemeral });
    return;
  }
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const sub = interaction.options.getSubcommand();
  if (sub === "review") {
    const rows = await store.recent();
    const content = rows.length ? rows.map(row =>
      `**${escapeMarkdown(String(row.collection_slug ?? "Configuration"))}** · ${row.decision} · ${row.score ?? "—"}/100\n` +
      `ID: \`${row.audit_id}\`\n${escapeMarkdown(JSON.stringify(row.reasons)).slice(0, 650)}`).join("\n\n") :
      "No quality decisions recorded yet.";
    await interaction.editReply({ content: content.slice(0, 1950), allowedMentions: { parse: [] } });
    return;
  }
  let policy: QualityPolicy;
  if (sub === "configure") {
    const patch: Partial<QualityPolicy> = {};
    const options = {
      minScore: interaction.options.getInteger("minimum_score"),
      minAgeHours: interaction.options.getInteger("minimum_age_hours"),
      minHolders: interaction.options.getInteger("minimum_holders"),
      maxTopHolderPct: interaction.options.getNumber("maximum_top_holder_pct"),
      maxTop10HolderPct: interaction.options.getNumber("maximum_top10_pct"),
      maxEvidenceAgeMinutes: interaction.options.getInteger("evidence_max_age_minutes"),
    };
    for (const [key, value] of Object.entries(options)) if (value !== null) patch[key as keyof QualityPolicy] = value;
    try { policy = await store.configure(patch, interaction.user.id); }
    catch {
      await interaction.editReply("Settings were not saved. Supply valid thresholds; top-ten share must not be below single-holder share. A database failure also prevents saving.");
      return;
    }
  } else policy = await store.policy();
  await interaction.editReply({ content:
    `**Mint quality thresholds**\n\`\`\`json\n${JSON.stringify(policy, null, 2)}\n\`\`\`\n` +
    "All mandatory evidence must pass. Missing data requires manual review and never triggers a public alert. " +
    "These commands cannot approve, bypass, or send an alert. Automated checks are not a scam-free guarantee.",
    allowedMentions: { parse: [] } });
}
