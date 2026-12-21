import { inspectState } from './state.js';
import { handleAudit } from './audit.js';
import { liveGuideStatus } from './setup/check-front-desk.js';
import { previewSetup } from './setup/owner.js';
import { communityCommands, communityAction } from './community.js';
import { statusText } from './diagnostics.js';
import { pendingReviews, requestStatus } from './role-requests.js';
import { mailQueue } from './mail.js';
import { leader, moderator } from './access.js';
import { MessageFlags, PermissionFlagsBits, SlashCommandBuilder, type ChatInputCommandInteraction } from 'discord.js';
import { joinCardMessage, linkButtons, welcomePanelMessage } from './welcome.js';
import { FAQ, faqIndexReply, faqReply, findFaq } from './faq.js';
import { brand } from './config.js';
import { UPDATES_ROOM, handleUpdateCommand } from './updates.js';

export const commandDefinitions = [
  ...communityCommands,
  new SlashCommandBuilder().setName('my-requests').setDescription('Privately check your latest role requests and decisions'),
  new SlashCommandBuilder()
    .setName('queue')
    .setDescription('Check open mail and pending role requests privately (leadership)')
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),
  new SlashCommandBuilder()
    .setName('setup')
    .setDescription('Preview Pulsify community setup (server owner only)')
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),
  new SlashCommandBuilder()
    .setName('audit')
    .setDescription('Private, read-only server access and sync report (administrators only)')
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),
  new SlashCommandBuilder()
    .setName('status')
    .setDescription('Pulsify configuration and sync health (staff only)')
    .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers),
  new SlashCommandBuilder().setName('links').setDescription(`Get the ${brand.name} website and merch shop links`),
  new SlashCommandBuilder()
    .setName('faq')
    .setDescription(`Answers to common ${brand.name} questions`)
    .addStringOption((o) =>
      o
        .setName('topic')
        .setDescription('Pick a question')
        .setRequired(true)
        .addChoices(...FAQ.slice(0, 25).map((e) => ({ name: e.question, value: e.id }))),
    ),
  new SlashCommandBuilder()
    .setName('preview-join')
    .setDescription('See the #tuning-in join card, only to you')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),
  new SlashCommandBuilder()
    .setName('update')
    .setDescription(`Post a site update in #${UPDATES_ROOM} (leadership)`)
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),
].map((c) => c.toJSON());

export async function handleCommand(interaction: ChatInputCommandInteraction): Promise<void> {
  if (communityCommands.some((c) => c.name === interaction.commandName)) return communityAction(interaction, interaction.commandName);
  switch (interaction.commandName) {
    case 'my-requests':
      await interaction.reply({ content: requestStatus(interaction.user.id), flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
      return;
    case 'queue': {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const guild = interaction.guild;
      const member = await guild?.members.fetch({ user: interaction.user.id, force: true });
      const content =
        guild && member && leader(member) ? inspectState(() => pendingReviews(guild) + '\n\n' + mailQueue(guild)) : 'Leadership only.';
      await interaction.editReply({ content, allowedMentions: { parse: [] } });
      return;
    }
    case 'setup':
      return previewSetup(interaction);
    case 'audit':
      return handleAudit(interaction);
    case 'status': {
      const guild = interaction.guild;
      const member = guild?.members.cache.get(interaction.user.id);
      if (!guild || !member || !inspectState(() => moderator(member))) {
        await interaction.reply({ content: 'Staff only.', flags: MessageFlags.Ephemeral });
        return;
      }
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const guide = await liveGuideStatus(interaction.client.rest, guild.id);
      await interaction.editReply({
        content: ('**Live front desk** · ' + guide.text + '\n\n' + statusText(guild)).slice(0, 1990),
        allowedMentions: { parse: [] },
      });
      return;
    }

    case 'links': {
      const panel = welcomePanelMessage(interaction.guild);
      await interaction.reply({ components: panel.components, files: panel.files, flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral });
      return;
    }

    case 'faq': {
      const entry = findFaq(interaction.options.getString('topic', true));
      const answer = entry ? faqReply(entry, interaction.guild) : faqIndexReply(interaction.guild);
      await interaction.reply({ ...answer, components: [...(answer.components ?? []), linkButtons()] });
      return;
    }

    case 'preview-join': {
      const member = interaction.guild?.members.cache.get(interaction.user.id) ?? (await interaction.guild?.members.fetch(interaction.user.id));
      if (!member) {
        await interaction.reply({ content: 'Run this inside the server.', flags: MessageFlags.Ephemeral });
        return;
      }
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const card = await joinCardMessage(member);
      await interaction.editReply({ components: card.components, files: card.files, flags: MessageFlags.IsComponentsV2 });
      return;
    }

    case 'update':
      await handleUpdateCommand(interaction);
      return;

    default:
      await interaction.reply({ content: 'Unknown command.', flags: MessageFlags.Ephemeral });
  }
}
