import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
} from "discord.js";
import type {
  AlphaRaid,
  AlphaRaidSubmission,
} from "@workspace/db";
import { embedBorderColor } from "./embed-theme";

export const raidButtonPrefix = "alpha-raid";

function isRaidOpen(raid: AlphaRaid) {
  return raid.status === "active" && raid.endsAt.getTime() > Date.now();
}

export function buildRaidEmbed(raid: AlphaRaid) {
  const isOpen = isRaidOpen(raid);
  const deadline = Math.floor(raid.endsAt.getTime() / 1000);
  const handle = raid.postUrl.match(/\/([a-z0-9_]{1,15})\/status\//i)?.[1];
  const post = handle && handle.toLowerCase() !== "i" ? `@${handle}'s post` : "post";
  const taskLabels: Record<string, string> = {
    LIKE: "Like the post",
    COMMENT: "Leave a comment",
    REPOST: "Repost on X",
  };
  const tasks = raid.task.split("+").map(task => `▸  ${taskLabels[task] ?? task}`);
  const reward = raid.reward.toLocaleString("en-US");
  const remaining = raid.remainingPool.toLocaleString("en-US");
  const total = raid.totalPool.toLocaleString("en-US");

  return new EmbedBuilder()
    .setColor(isOpen ? 0x32c69b : 0x697280)
    .setAuthor({ name: `AlphaCollective   /   Raid #${raid.id}   ·   ${isOpen ? "LIVE" : "ENDED"}` })
    .setTitle(`View ${post} on X ↗`)
    .setURL(raid.postUrl)
    .setDescription([
      `**${reward} Alpha$** per approved member`,
      "",
      "**Tasks**",
      ...tasks,
    ].join("\n"))
    .addFields(
      { name: "Reward pool", value: `**${remaining}** of ${total} Alpha$ remaining` },
      {
        name: isOpen ? "Ends" : "Ended",
        value: `<t:${deadline}:R>  ·  <t:${deadline}:f>`,
      },
      ...(raid.assignRoleId
        ? [{ name: "Approval role", value: "Assigned after approval." }]
        : []),
    )
    .setFooter({
      text: isOpen
        ? "Complete every task, then select Verify Completion to submit proof."
        : "Submissions are closed.",
    });
}

export function buildActiveRaidsMessage(raids: AlphaRaid[]) {
  if (raids.length === 0) {
    return {
      content: "There are no active AlphaCollective raids right now.",
      embeds: [],
      components: [],
    };
  }
  const rows = raids.map((raid) => {
    const open = isRaidOpen(raid);
    return new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(`${raidButtonPrefix}:verify:${raid.id}`)
        .setLabel(open ? "Verify Completion" : "Raid Closed")
        .setEmoji(open ? "☑️" : "🔒")
        .setStyle(open ? ButtonStyle.Success : ButtonStyle.Secondary)
        .setDisabled(!open),
    );
  });
  return {
    embeds: raids.map(buildRaidEmbed),
    components: rows,
  };
}

export function buildRaidEntriesMessage(
  raid: AlphaRaid,
  result: {
    entries: Array<{
      id: number;
      raidId: number;
      userId: string;
      proofUrl: string | null;
      repostUrl: string | null;
      likeProof: string | null;
      status: string;
      submittedAt: Date;
    }>;
    total: number;
    page: number;
    pageCount: number;
  },
) {
  const embed = new EmbedBuilder()
    .setColor(embedBorderColor)
    .setTitle(`👥 Raid #${raid.id} Entries`)
    .setDescription(
      `**Original post:** [View on X](${raid.postUrl})\n\n${
        result.entries.length
        ? result.entries
            .map((entry) => {
              const status =
                entry.status === "reward_paid"
                  ? "Reward Paid"
                  : entry.status[0]!.toUpperCase() + entry.status.slice(1);
              const proofLinks = [
                entry.proofUrl ? `[View Comment](${entry.proofUrl})` : null,
                entry.repostUrl ? `[View Repost](${entry.repostUrl})` : null,
                entry.likeProof ? `Like account: **${entry.likeProof}**` : null,
              ].filter(Boolean).join(" · ");
              return `<@${entry.userId}> • ${proofLinks || "Like proof pending staff verification"}\nStatus: **${status}**`;
            })
            .join("\n\n")
        : "No entries have been submitted for this raid yet."
      }`,
    )
    .setFooter({
      text: `Raid #${raid.id} · Page ${result.page + 1}/${result.pageCount} · ${result.total} entries`,
    });
  const components =
    result.entries
      .filter((entry) => entry.status === "pending")
      .map((entry) =>
        new ActionRowBuilder<ButtonBuilder>().addComponents(
          new ButtonBuilder()
            .setCustomId(
              `${raidButtonPrefix}:approve:${raid.id}:${entry.id}:${result.page}`,
            )
            .setLabel("Approve")
            .setEmoji("✅")
            .setStyle(ButtonStyle.Success),
          new ButtonBuilder()
            .setCustomId(
              `${raidButtonPrefix}:reject:${raid.id}:${entry.id}:${result.page}`,
            )
            .setLabel("Reject")
            .setEmoji("❌")
            .setStyle(ButtonStyle.Danger),
        ),
      );
  if (result.pageCount > 1) {
    components.push(
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
          .setCustomId(
            `${raidButtonPrefix}:entries-page:${raid.id}:${result.page - 1}`,
          )
          .setLabel("Prev")
          .setEmoji("◀")
          .setStyle(ButtonStyle.Secondary)
          .setDisabled(result.page === 0),
        new ButtonBuilder()
          .setCustomId(
            `${raidButtonPrefix}:entries-page:${raid.id}:${result.page + 1}`,
          )
          .setLabel("Next")
          .setEmoji("▶")
          .setStyle(ButtonStyle.Secondary)
          .setDisabled(result.page >= result.pageCount - 1),
      ),
    );
  }
  return {
    embeds: [embed],
    components,
    allowedMentions: { users: [] },
  };
}

export function buildProofPrompt(raid: AlphaRaid) {
  const requiresComment = raid.task.includes("COMMENT");
  const requiresRepost = raid.task.includes("REPOST");
  const tasks = raid.task.split("+").join(" + ");
  const proofInstructions =
    raid.task === "LIKE"
      ? "Enter the X username used to like the post. Staff will verify the like manually."
      : [
          requiresComment ? "a direct link to your comment" : null,
          requiresRepost ? "a direct link to your repost" : null,
        ]
          .filter(Boolean)
          .join(" and ");
  const embed = new EmbedBuilder()
    .setColor(embedBorderColor)
    .setTitle("📋 Submit Your Proof")
    .setDescription(
      `**Tasks:** ${tasks}\n**X post:** [View post](${raid.postUrl})\n**Proof required:** ${proofInstructions}\n**Estimated reward:** ${raid.reward.toLocaleString()} Alpha$`,
    )
    .addFields({
      name: "Review",
      value:
        "Your proof stays Pending until staff checks the selected tasks on X. A link or username alone does not earn a reward.",
    });
  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`${raidButtonPrefix}:submit:${raid.id}`)
      .setLabel(raid.task === "LIKE" ? "Submit Like Proof" : "Submit Proof")
      .setEmoji("🔗")
      .setStyle(ButtonStyle.Primary),
  );
  return { embeds: [embed], components: [row] };
}

export function buildRaidProofModal(raid: Pick<AlphaRaid, "id" | "task">) {
  const modal = new ModalBuilder()
    .setCustomId(`${raidButtonPrefix}:proof:${raid.id}`)
    .setTitle("Submit Your X Task Proof");
  const inputs: TextInputBuilder[] = [];
  if (raid.task === "LIKE") {
    inputs.push(
      new TextInputBuilder()
        .setCustomId("like_proof")
        .setLabel("X username used to like the post")
        .setStyle(TextInputStyle.Short)
        .setPlaceholder("@username")
        .setMaxLength(16)
        .setRequired(true),
    );
  }
  if (raid.task.includes("COMMENT")) {
    inputs.push(
      new TextInputBuilder()
        .setCustomId("proof_url")
        .setLabel("Direct link to your comment on X")
        .setStyle(TextInputStyle.Short)
        .setPlaceholder("https://x.com/username/status/123456")
        .setMaxLength(500)
        .setRequired(true),
    );
  }
  if (raid.task.includes("REPOST")) {
    inputs.push(
      new TextInputBuilder()
        .setCustomId("repost_url")
        .setLabel("Direct link to your repost on X")
        .setStyle(TextInputStyle.Short)
        .setPlaceholder("https://x.com/username/status/123456")
        .setMaxLength(500)
        .setRequired(true),
    );
  }
  modal.addComponents(
    ...inputs.map((input) =>
      new ActionRowBuilder<TextInputBuilder>().addComponents(input),
    ),
  );
  return modal;
}

export function buildSubmissionReceipt(
  submission: AlphaRaidSubmission,
  raid: AlphaRaid,
) {
  return new EmbedBuilder()
    .setColor(embedBorderColor)
    .setTitle("Proof Submitted")
    .setDescription(
      `Submission **#${submission.id}** for Raid **#${raid.id}** is **Pending** staff review.\n\n${[
        submission.proofUrl ? `[View your comment](${submission.proofUrl})` : null,
        submission.repostUrl ? `[View your repost](${submission.repostUrl})` : null,
        submission.likeProof ? `X account: ${submission.likeProof}` : null,
      ].filter(Boolean).join("\n")}\nEstimated reward: **${raid.reward.toLocaleString()} Alpha$**`,
    )
    .setFooter({ text: "Staff will review your proof. You will receive a private update." });
}

export function buildRaidApprovalDm(amount: number, balance: number) {
  return new EmbedBuilder()
    .setColor(embedBorderColor)
    .setTitle("🏆 Raid Reward Approved!")
    .addFields(
      { name: "Reward", value: `+${amount.toLocaleString()} Alpha$` },
      { name: "New Balance", value: `${balance.toLocaleString()} Alpha$` },
    )
    .setFooter({ text: "AlphaCollective — keep raiding!" });
}

export function buildRaidRejectionDm(reason?: string | null) {
  const text =
    "Your AlphaCollective raid submission was rejected. Your proof did not meet the raid requirements, so no Alpha$ reward was issued. Please check the task requirements before participating in another raid.";
  return new EmbedBuilder()
    .setColor(embedBorderColor)
    .setTitle("Raid Proof Rejected")
    .setDescription(reason ? `${text}\n\nStaff note: ${reason}` : text);
}

export function buildPendingReviewMessage(
  submissions: Array<{
    id: number;
    raidId: number;
    userId: string;
    proofUrl: string;
    submittedAt: Date;
    postUrl: string;
    reward: number;
    task: string;
  }>,
) {
  const embed = new EmbedBuilder()
    .setColor(embedBorderColor)
    .setTitle("Pending Raid Proofs")
    .setDescription(
      submissions.length
        ? submissions
            .map(
              (submission) =>
                `**Submission #${submission.id} · Raid #${submission.raidId}**\nMember: <@${submission.userId}> · ${submission.task} · ${submission.reward.toLocaleString()} Alpha$\n[Original X post](${submission.postUrl}) · [Submitted comment](${submission.proofUrl})\nSubmitted <t:${Math.floor(submission.submittedAt.getTime() / 1000)}:R>`,
            )
            .join("\n\n")
        : "There are no pending proof submissions.",
    )
    .setFooter({
      text: "Open both links on X and verify the commenter, reply target, and task before using /raid approve.",
    });
  return { embeds: [embed], components: [] };
}

export function buildRaidStatusMessage(
  submissions: Array<{
    id: number;
    raidId: number;
    status: string;
    proofUrl: string;
    submittedAt: Date;
    reviewedAt: Date | null;
    reviewReason: string | null;
    paidAt: Date | null;
    reward: number;
  }>,
) {
  const embed = new EmbedBuilder()
    .setColor(embedBorderColor)
    .setTitle("Your Raid Submissions")
    .setDescription(
      submissions.length
        ? submissions
            .map((submission) => {
              const status =
                submission.status === "reward_paid"
                  ? "Reward Paid"
                  : submission.status[0]!.toUpperCase() +
                    submission.status.slice(1);
              return `**Raid #${submission.raidId} · Submission #${submission.id}** — **${status}**\n${submission.reward.toLocaleString()} Alpha$ · [Proof link](${submission.proofUrl})\n${submission.reviewReason ? `Note: ${submission.reviewReason}\n` : ""}Submitted <t:${Math.floor(submission.submittedAt.getTime() / 1000)}:R>`;
            })
            .join("\n\n")
        : "You have no raid proof submissions yet.",
    );
  return { embeds: [embed], components: [] };
}
