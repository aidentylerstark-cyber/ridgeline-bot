import {
  ChannelType,
  SnowflakeUtil,
  MessageFlags,
  type Collection,
  type GuildMember,
  type GuildBasedChannel,
  PermissionFlagsBits as V,
  type ChatInputCommandInteraction,
  type Guild,
} from 'discord.js';
import { privateAccess, setting } from './access.js';
import { config, LEADERSHIP_ROLES } from './config.js';
import { diagnostics } from './diagnostics.js';
import { feeds, feedRoom } from './feeds.js';
import { DEPARTMENTS, MAIL_CATEGORY, MAIL_ROOM } from './mail.js';
import { businessRoleOf, listPartners, partnerAccess, PARTNER_CATEGORY } from './partners.js';
import { categoryNameOf, slugOf } from './rooms.js';
import { liveGuideStatus } from './setup/check-front-desk.js';
import { inspectState, read } from './state.js';

const timestamp = (ms?: number) => (ms && Number.isFinite(new Date(ms).getTime()) ? new Date(ms).toISOString() : 'unknown');
const label = (s: string) => JSON.stringify(s.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' '));

function roleInventory(guild: Guild, roster?: Collection<string, GuildMember>) {
  const inventory: string[] = [];
  const roles = guild.roles.cache;
  const adminIds = roster?.filter((m) => m.permissions.has(V.Administrator)).map((m) => m.id);
  inventory.push(
    'Owner ' + guild.ownerId,
    'Administrators including owner and bots: ' + (adminIds?.join(', ') ?? 'unknown'),
    'Administrators bypass channel restrictions.',
    '',
    'ROLES AND BASE PERMISSIONS',
  );
  for (const role of roles.values()) {
    const staff = role.permissions.has(V.Administrator) || [...LEADERSHIP_ROLES, 'Moderator', 'Pulsify Employee'].includes(role.name);
    const holders = staff && roster ? roster.filter((m) => m.roles.cache.has(role.id)).map((m) => m.id) : undefined;
    inventory.push(
      label(role.name) +
        ' ' +
        setting(role.name) +
        '_ROLE_ID=' +
        role.id +
        (role.managed ? ' (managed)' : '') +
        ' | ' +
        (role.permissions.toArray().join(', ') || 'none') +
        (staff ? ' | holders ' + (holders?.join(', ') || (roster ? 'none' : 'unknown')) : ''),
    );
  }

  return inventory;
}

function channelInventory(guild: Guild, channels: Collection<string, GuildBasedChannel | null>, issues: string[], inventory: string[]) {
  const partners = new Map(listPartners(guild).map((p) => [p.room.id, p]));
  const inactive: string[] = [];
  const seen = new Map<string, string>();
  let closed = 0,
    open = 0;
  inventory.push('', 'CHANNELS AND PERMISSION OVERRIDES', 'R = role, M = member. Private mail and partner channel names are omitted.');
  for (const room of channels.values()) {
    if (!room) {
      issues.push('Discord returned an unknown channel type. Channel coverage is incomplete.');
      continue;
    }
    if (room.isThread()) continue;
    const parent = room.parent ? categoryNameOf(room.parent.name) : '';
    const slug = slugOf(room.name);
    const category = room.type === ChannelType.GuildCategory;
    const topic = room.type === ChannelType.GuildText ? room.topic : undefined;
    const ticket = topic?.match(/\[(mail|closed):\d+:(\w+):(\d+)\]$/);
    const isClosed = parent === 'CLOSED MAIL' || ticket?.[1] === 'closed' || /^closed-\d+$/.test(slug);
    // The public compose panel shares a category with private conversation rooms.
    const isOpen = !isClosed && (!!ticket || (parent === MAIL_CATEGORY && slug !== MAIL_ROOM));
    const partner = parent === PARTNER_CATEGORY || /\[partner:\d+\]$/.test(topic ?? '');
    const visible = room.permissionsFor(guild.roles.everyone)?.has(V.ViewChannel);
    const name = isClosed
      ? 'closed mail'
      : isOpen
        ? 'open mail'
        : partner
          ? 'partner'
          : category
            ? label(categoryNameOf(room.name))
            : setting(slug) + '_CHANNEL_ID';
    inventory.push(
      name +
        '=' +
        room.id +
        ' | ' +
        ChannelType[room.type] +
        ' | parent ' +
        (room.parentId ?? '-') +
        ' | everyone ' +
        (visible ? 'visible' : 'hidden'),
    );
    for (const rule of room.permissionOverwrites.cache.values()) {
      const target = rule.type === 0 ? 'R' : 'M';
      const id = (isOpen || isClosed || partner) && target === 'M' ? '[private]' : rule.id;
      inventory.push(
        '  ' + target + ' ' + id + ' | allow ' + (rule.allow.toArray().join(', ') || '-') + ' | deny ' + (rule.deny.toArray().join(', ') || '-'),
      );
    }
    if (isClosed) {
      closed++;
      if (room.type !== ChannelType.GuildText || !privateAccess(room, []))
        issues.unshift('Review closed mail access immediately in channel ' + room.id + '.');
    } else if (isOpen) {
      open++;
      const dept = ticket && Object.hasOwn(DEPARTMENTS, ticket[2]) ? DEPARTMENTS[ticket[2]] : undefined;
      if (room.type !== ChannelType.GuildText || !dept || !privateAccess(room, dept.roles, ticket?.[3]))
        issues.unshift('Check open mail access and ticket metadata in channel ' + room.id + '.');
    } else if (partner) {
      const p = partners.get(room.id);
      if (!p || !partnerAccess(p, businessRoleOf(p))) issues.unshift('Review partner access and binding in channel ' + room.id);
    } else if (room.type === ChannelType.GuildText && visible) {
      const last = room.lastMessageId ? SnowflakeUtil.timestampFrom(room.lastMessageId) : undefined;
      if (!last || Date.now() - last > 90 * 86400000) inactive.push(name + '=' + room.id + ' | ' + timestamp(last));
    }
    const key = category ? 'category:' + categoryNameOf(room.name) : 'room:' + slug;
    const first = seen.get(key);
    if (first) issues.push('Duplicate ' + (category ? 'category' : 'channel') + ' name in ' + first + ' and ' + room.id);
    else seen.set(key, room.id);
    if (slug === 'start-here-archive' && visible) issues.push('Public Start Here archive ' + room.id);
  }

  for (const p of partners.values()) {
    const matches = guild.roles.cache.filter(
      (r) => r.name === p.business && p.room.permissionOverwrites.cache.get(r.id)?.allow.has(V.ViewChannel),
    );
    inventory.push('PARTNER_ROLE_' + p.room.id + ' candidates ' + [...matches.keys()].join(', '));
  }

  if (inactive.length)
    inventory.push(
      '',
      'PUBLIC TEXT CHANNELS TO REVIEW FOR ACTIVITY',
      'No last message ID or older than 90 days. Read-only information channels may be intentionally quiet.',
      ...inactive,
    );
  return { open, closed };
}

function syncInventory(guild: Guild, issues: string[]) {
  return Object.keys(feeds).map((key) => {
    const room = feedRoom(guild, key as keyof typeof feeds);
    const bot = guild.members.me;
    if (room && (!bot || !room.permissionsFor(bot).has([V.ViewChannel, V.SendMessages]))) issues.push('Bot cannot post in #' + key);
    return '#' + key + ' | ' + (room?.id ?? 'unavailable') + ' | ' + timestamp(read<number>('feedSuccess:' + key));
  });
}

export async function serverAudit(guild: Guild) {
  if (guild.id !== config.guildId) throw new Error('Unexpected server');
  const [roles, channels, members, guide] = await Promise.all([
    guild.roles.fetch(),
    guild.channels.fetch(),
    guild.members.fetch().catch(() => undefined),
    liveGuideStatus(guild.client.rest, guild.id),
  ]);
  // A deleted channel or role left in cache could make a stale binding look valid.
  if (guild.roles.cache.some((r) => !roles.has(r.id)) || guild.channels.cache.some((c) => !c.isThread() && !channels.has(c.id)))
    throw new Error('Channel or role inventory changed during inspection');

  return inspectState((available) => {
    const issues = diagnostics(guild);
    const roster = members && members.size === guild.memberCount ? members : undefined;
    if (!roster) issues.unshift('Incomplete member list. Administrator and staff holders could not be verified.');
    if (!available) issues.unshift('No saved state available. Verify bindings and sync times on the worker volume.');
    if (!guide.ok) issues.unshift(guide.text);

    const inventory = roleInventory(guild, roster);
    const { open, closed } = channelInventory(guild, channels, issues, inventory);
    const sync = syncInventory(guild, issues);
    const summary =
      channels.size + ' channels and categories · ' + roles.size + ' roles · ' + open + ' open and ' + closed + ' closed mail rooms';
    const report = [
      'PULSIFY • PRIVATE SERVER AUDIT • ' + timestamp(Date.now()),
      'Guild ' + guild.id,
      summary,
      guide.text,
      '',
      'CHECKS NEEDING ATTENTION (' + issues.length + ')',
      ...issues.map((s) => '- ' + s),
      '',
      'LAST SUCCESSFUL SYNC (UTC)',
      ...sync,
      'Sync times record successful checks. Message delivery and button actions were not tested.',
      'Threads and message histories excluded. Only public guide pins were checked.',
      '',
      ...inventory,
    ].join('\n');
    return { summary, issues, report };
  });
}

export async function handleAudit(i: ChatInputCommandInteraction) {
  const guild = i.guild;
  if (!guild || guild.id !== config.guildId || (guild.ownerId !== i.user.id && !i.memberPermissions?.has(V.Administrator))) {
    await i.reply({ content: 'Server administrators only.', flags: MessageFlags.Ephemeral });
    return;
  }
  await i.deferReply({ flags: MessageFlags.Ephemeral });
  const result = await serverAudit(guild);
  const requester = await guild.members.fetch({ user: i.user.id, force: true, cache: false });
  if (!requester.permissions.has(V.Administrator)) {
    await i.editReply('Server administrators only.');
    return;
  }
  await i.editReply({
    content:
      '**Pulsify server audit**\n' + result.summary + '\n' + result.issues.length + ' checks need attention. Keep the attached report private.',
    allowedMentions: { parse: [] },
    files: [{ name: 'pulsify-audit.txt', attachment: Buffer.from(result.report) }],
  });
}
