import { feeds, feedRoom } from './feeds.js';
import { ChannelType, PermissionFlagsBits as V, type Guild } from 'discord.js';
import { roleFor, privateRoom, setting } from './access.js';
import { LEADERSHIP_ROLES } from './config.js';
import { findRoom } from './rooms.js';
import { businessRoleOf, listPartners } from './partners.js';
import { hasVolume, inspectState, read } from './state.js';

export function diagnostics(guild: Guild): string[] {
  return inspectState(() => checkConfiguration(guild));
}

function checkConfiguration(guild: Guild): string[] {
  const issues: string[] = [];
  if (read('frontDesk:v2') === 'review')
    issues.push('Check public front desk permissions, onboarding links and bot pins. The role panel merge needs review.');
  const bot = guild.members.me;
  const needed = [
    [V.ManageRoles, 'Manage Roles'],
    [V.ManageChannels, 'Manage Channels'],
    [V.ManageMessages, 'Manage Messages'],
    [V.ManageThreads, 'Manage Threads'],
    [V.PinMessages, 'Pin Messages'],
    [V.ViewAuditLog, 'View Audit Log'],
    [V.ManageGuild, 'Manage Server'],
  ] as const;
  // Check explicit grants even while Administrator masks missing permissions.
  const missing = needed.filter(([bit]) => !bot?.permissions.has(bit, false)).map(([, label]) => label);
  if (bot?.permissions.has(V.Administrator)) {
    issues.push(
      'Bot has Administrator.' +
        (missing.length ? ' Before removing it, grant ' + missing.join(', ') + '.' : ' Review channel overrides before removal.'),
    );
  } else if (missing.length) {
    issues.push('Bot missing ' + missing.join(', ') + '.');
  }
  for (const name of [...LEADERSHIP_ROLES, 'Moderator', 'Pulsify Employee']) {
    if (!roleFor(guild, name)) issues.push('Verify ' + setting(name) + '_ROLE_ID');
  }
  for (const role of guild.roles.cache.values()) {
    if (!role.managed && role.permissions.has(V.Administrator) && !LEADERSHIP_ROLES.some((n) => roleFor(guild, n)?.id === role.id))
      issues.push('Review administrator role ' + role.id);
  }
  issues.push(...privateRoomIssues(guild));
  for (const name of ['site-updates', 'verified-partners', 'tuning-in', 'pulsify-mail', 'start-here']) {
    const type = name === 'verified-partners' ? ChannelType.GuildForum : ChannelType.GuildText;
    if (findRoom(guild, name)?.type !== type) issues.push('Check #' + name);
  }
  for (const partner of listPartners(guild)) {
    if (!businessRoleOf(partner)) issues.push('Review PARTNER_ROLE_' + partner.room.id);
  }
  for (const name of Object.keys(feeds) as (keyof typeof feeds)[]) {
    if (!feedRoom(guild, name)) issues.push('Check visibility and activation of #' + name);
    else {
      const last = read<number>('feedSuccess:' + name);
      if (!last || Date.now() - last > (name === 'on-air' ? 5 : name === 'out-now' ? 20 : 90) * 60000) issues.push('Check sync for #' + name);
    }
  }
  if (process.env.RAILWAY_ENVIRONMENT_ID && !hasVolume()) issues.push('Verify persistent storage before cutover');
  return issues;
}

export function privateRoomIssues(guild: Guild) {
  return inspectState(() => {
    const issues: string[] = [];
    const bot = guild.members.me;
    for (const name of [
      'role-requests',
      'reports',
      'employee-records',
      'mail-archive',
      'message-log',
      'member-log',
      'mod-log',
      'voice-log',
      'server-log',
    ]) {
      const room = privateRoom(guild, name);
      if (!room || !bot || !room.permissionsFor(bot).has([V.ViewChannel, V.SendMessages, V.AttachFiles, V.ReadMessageHistory]))
        issues.push('#' + name + ' missing, unsafe, or inaccessible');
    }
    return issues;
  });
}

export function statusText(guild: Guild) {
  return inspectState(() => formatStatus(guild));
}

function formatStatus(guild: Guild) {
  const issues = checkConfiguration(guild);
  const lines = [
    '**Pulsify server check**',
    guild.memberCount + ' members · ' + guild.channels.cache.size + ' channels',
    issues.length ? issues.length + ' checks need attention' : 'All configured checks passed',
    ...issues.map((s) => '• ' + s),
  ];
  return lines.join('\n').slice(0, 1950);
}
