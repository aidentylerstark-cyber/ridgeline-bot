import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  MessageFlags,
  PermissionFlagsBits as V,
  type ButtonInteraction,
  type ChatInputCommandInteraction,
  type Guild,
} from 'discord.js';
import { boundId, roleFor } from '../access.js';
import { LEADERSHIP_ROLES } from '../config.js';
import { feeds, runFeed } from '../feeds.js';
import { findCategory, findRoom, slugOf } from '../rooms.js';
import { save, serial } from '../state.js';
import { installCommunity } from './community-rooms.js';

const keys = Object.keys(feeds) as (keyof typeof feeds)[];
let pending: { id: string; plan: string; expires: number } | undefined;
type Binding = { name: string; id: string };

export function planSetup(guild: Guild) {
  const bindings: Binding[] = [];
  const lines = ['**Pulsify setup preview**', 'Verify these role IDs and their members. No roles are granted or removed.'];
  for (const name of [...LEADERSHIP_ROLES, 'Moderator', 'Pulsify Employee']) {
    const roles = guild.roles.cache.filter((r) => r.name === name && !r.managed);
    const role = roles.first();
    if (!role) {
      lines.push('• Missing ' + name + ' — skipped');
      continue;
    }
    const previous = boundId('ROLE', name);
    if (roles.size !== 1 || (previous && role.id !== previous)) throw new Error('Conflicting role IDs for ' + name);
    bindings.push({ name, id: role.id });
    lines.push('• ' + name + ' <@&' + role.id + '> (' + role.id + ')');
  }
  const office = findCategory(guild, 'BACK OFFICE');
  const archive = findRoom(guild, 'mail-archive');
  const bound = boundId('CHANNEL', 'mail-archive');
  if (
    !office ||
    archive?.type !== ChannelType.GuildText ||
    archive.parentId !== office.id ||
    (bound && archive.id !== bound) ||
    slugOf(archive.name) !== 'mail-archive'
  )
    throw new Error('Verify the mail archive in BACK OFFICE before proceeding.');
  lines.push(
    '**Replace permissions** on <#' + archive.id + '> with leadership, server administrators and bot access only. This includes past transcripts.',
  );
  for (const name of ['start-here', ...keys]) {
    const category = findCategory(guild, name === 'start-here' ? 'FRONT DESK' : 'THE FLOOR');
    if (!category) throw new Error('Check FRONT DESK and THE FLOOR.');
    const room = findRoom(guild, name);
    const configured = process.env[name.toUpperCase().replaceAll('-', '_') + '_CHANNEL_ID']?.trim();
    if (
      room
        ? room.type !== ChannelType.GuildText ||
          room.parentId !== category.id ||
          !room.permissionsFor(guild.roles.everyone).has(V.ViewChannel) ||
          slugOf(room.name) !== name
        : configured || guild.channels.cache.some((c) => slugOf(c.name) === name)
    )
      throw new Error('Review #' + name + ' before setup.');
    lines.push('• ' + (room ? 'Use <#' + room.id + '>' : 'Create #' + name + ' in ' + category.name + ' (' + category.id + ')'));
  }
  lines.push(
    'Pin the guide and enable new releases, weekly charts and radio. The chart and radio cards will be posted now. Alerts go to a restricted #reports when available.',
  );
  return { bindings, archive, plan: lines.join('\n') };
}

export async function previewSetup(i: ChatInputCommandInteraction) {
  if (!i.guild || i.user.id !== i.guild.ownerId)
    return void (await i.reply({ content: 'Only the server owner can review this setup.', flags: MessageFlags.Ephemeral }));
  const guild = i.guild;
  await i.deferReply({ flags: MessageFlags.Ephemeral });
  await Promise.all([guild.channels.fetch(), guild.roles.fetch()]);
  let preview;
  try {
    preview = planSetup(guild);
  } catch (e) {
    return void (await i.editReply(e instanceof Error ? e.message : 'Run /status first.'));
  }
  const id = 'setup:' + i.id;
  pending = { id, plan: preview.plan, expires: Date.now() + 300000 };
  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setStyle(ButtonStyle.Primary).setLabel('Apply reviewed setup').setCustomId(id),
  );
  await i.editReply({ content: preview.plan, components: [row], allowedMentions: { parse: [] } });
}

export async function applySetup(i: ButtonInteraction) {
  const guild = i.guild;
  if (!guild || guild.ownerId !== i.user.id || !pending || pending.id !== i.customId || pending.expires < Date.now())
    return void (await i.reply({ content: 'Ask the server owner to run /setup for a fresh preview.', flags: MessageFlags.Ephemeral }));
  const previous = pending.plan;
  pending = undefined;
  await i.deferUpdate();
  await serial('setup', async () => {
    try {
      await Promise.all([guild.channels.fetch(), guild.roles.fetch(), guild.fetch()]);
      const { bindings, archive, plan } = planSetup(guild);
      if (guild.ownerId !== i.user.id || plan !== previous)
        return void (await i.editReply({ content: 'Server settings changed. Run /setup again.', components: [] }));
      for (const role of bindings) save('ROLE:' + role.name, role.id);
      await archive.permissionOverwrites.set(
        [
          { id: guild.id, deny: [V.ViewChannel] },
          { id: guild.client.user.id, allow: [V.ViewChannel, V.SendMessages, V.AttachFiles, V.ReadMessageHistory] },
          ...LEADERSHIP_ROLES.flatMap((name) => {
            const role = roleFor(guild, name);
            return role ? [{ id: role.id, allow: [V.ViewChannel, V.ReadMessageHistory], deny: [V.SendMessages] }] : [];
          }),
        ],
        'Owner approved restricted Pulsify Mail archive',
      );
      save('CHANNEL:mail-archive', archive.id);
      await installCommunity(guild);
      const results = await Promise.allSettled(keys.map((key) => runFeed(guild, key)));
      const failed = keys.filter((_, i) => results[i].status === 'rejected');
      await i.editReply({
        components: [],
        content: 'Setup applied. Check /status.' + (failed.length ? ' Retrying feeds on schedule: ' + failed.join(', ') : ''),
      });
    } catch {
      await i.editReply({
        components: [],
        content: 'Setup could not finish. Some steps may have completed. Check bot permissions and /status, then preview again.',
      });
    }
  });
}
