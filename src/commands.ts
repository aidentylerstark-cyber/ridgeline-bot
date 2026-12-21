import { inspectState } from './state.js';
import { handleAudit } from './audit.js';
import { liveGuideStatus } from './setup/check-front-desk.js';
import { previewSetup } from './setup/owner.js';
import { communityCommands, communityAction } from './community.js';
import { statusText } from './diagnostics.js';
import { moderator, assignable } from './access.js';
import { MessageFlags, PermissionFlagsBits, SlashCommandBuilder, type ChatInputCommandInteraction } from 'discord.js';
import { joinCardMessage, linkButtons, welcomePanelMessage } from './welcome.js';
import { FAQ, faqIndexReply, faqReply, findFaq } from './faq.js';
import { brand } from './config.js';
import { MERCH_ROOM, artistName, artistSlugFrom, setArtistLink } from './merch.js';
import { UPDATES_ROOM, handleUpdateCommand } from './updates.js';

export const commandDefinitions = [
  ...communityCommands,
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
    .setName('merch')
    .setDescription(`Tag artists on their #${MERCH_ROOM} posts (staff)`)
    .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
    .addSubcommand((s) =>
      s
        .setName('link')
        .setDescription('Tag a member as the artist behind a Pulsify artist page')
        .addUserOption((o) => o.setName('member').setDescription('The artist').setRequired(true))
        .addStringOption((o) => o.setName('page').setDescription('Their artist page, e.g. https://pulsify.world/artists/aiden').setRequired(true)),
    )
    .addSubcommand((s) =>
      s
        .setName('unlink')
        .setDescription('Stop tagging anyone on an artist page')
        .addStringOption((o) => o.setName('page').setDescription('The artist page, e.g. https://pulsify.world/artists/aiden').setRequired(true)),
    ),
  new SlashCommandBuilder()
    .setName('update')
    .setDescription(`Post a site update in #${UPDATES_ROOM} (leadership)`)
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),
].map((c) => c.toJSON());

const isStaff = moderator;

export async function handleCommand(interaction: ChatInputCommandInteraction): Promise<void> {
  if (communityCommands.some((c) => c.name === interaction.commandName)) return communityAction(interaction, interaction.commandName);
  switch (interaction.commandName) {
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

    case 'merch': {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const staff = interaction.guild && (await interaction.guild.members.fetch({ user: interaction.user.id, force: true }).catch(() => undefined));
      if (!interaction.guild || !staff || !isStaff(staff)) {
        await interaction.editReply('Only verified moderators and leadership can do that.');
        return;
      }
      const page = interaction.options.getString('page', true);
      const slug = artistSlugFrom(page) ?? (/^[a-z0-9-]+$/i.test(page.trim()) ? page.trim().toLowerCase() : undefined);
      if (!slug) {
        await interaction.editReply('Enter a Pulsify artist page or artist slug.');
        return;
      }
      if (interaction.options.getSubcommand() === 'unlink') {
        await setArtistLink(interaction.guild, slug, null, staff.id);
        await interaction.editReply(`**${slug}** is no longer tagged with anyone.`);
        return;
      }
      const artist = await interaction.guild.members.fetch(interaction.options.getUser('member', true).id).catch(() => undefined);
      if (!artist) {
        await interaction.editReply("That member isn't in the server.");
        return;
      }
      const name = await artistName(slug);
      if (!name) {
        await interaction.editReply(`There's no artist at \`pulsify.world/artists/${slug}\`. Check the link.`);
        return;
      }
      const role = assignable(interaction.guild, 'Artist');
      if (!role) return void (await interaction.editReply('Check the Artist role and hierarchy first.'));
      const giveRole = Boolean(role && !artist.roles.cache.has(role.id));
      if (role && giveRole) await artist.roles.add(role, `Linked to ${name} by ${staff.user.username}`);
      await setArtistLink(interaction.guild, slug, artist.id, staff.id);
      await interaction.editReply(
        `${artist} is now the artist behind **${name}**${giveRole ? ' and has the Artist role' : ''}. ` +
          `Their #${MERCH_ROOM} post is tagged with them as soon as their shop has something on the shelf.`,
      );
      return;
    }

    case 'update':
      await handleUpdateCommand(interaction);
      return;

    default:
      await interaction.reply({ content: 'Unknown command.', flags: MessageFlags.Ephemeral });
  }
}
