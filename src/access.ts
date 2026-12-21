import { ChannelType, OverwriteType, PermissionFlagsBits as V, type Guild, type GuildMember, type Role, type TextChannel } from 'discord.js';
import { config, LEADERSHIP_ROLES } from './config.js';
import { findCategory, findRoom, slugOf } from './rooms.js';
import { inspecting, read, save } from './state.js';

export function setting(name: string) {
  return name
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_')
    .replace(/^_|_$/g, '');
}

// Never retarget a saved binding when a role or room disappears or is renamed.
export function boundId(kind: 'ROLE' | 'CHANNEL', name: string) {
  return process.env[setting(name) + '_' + kind + '_ID']?.trim() || read<string>(kind + ':' + name);
}

export function roleFor(guild: Guild, name: string): Role | undefined {
  const id = boundId('ROLE', name);
  const matches = guild.roles.cache.filter((r) => r.name === name && !r.managed && r.id !== guild.id);
  const role = matches.size === 1 ? matches.first() : undefined;
  if (!role || (id && id !== role.id)) return;
  if (!id) {
    // Staff authority must be explicitly bound, never inferred from a display name.
    if ([...LEADERSHIP_ROLES, 'Moderator', 'GTA:W Staff', 'Pulsify Employee'].includes(name)) return;
    if (role.permissions.bitfield !== 0n) return;
    if (!inspecting()) save('ROLE:' + name, role.id);
  }
  return role;
}
export function assignable(guild: Guild, name: string) {
  const role = roleFor(guild, name);
  return role?.editable && role.permissions.bitfield === 0n ? role : undefined;
}
export function holds(member: GuildMember, name: string) {
  const role = roleFor(member.guild, name);
  return !!role && member.roles.cache.has(role.id);
}
export function staffed(guild: Guild, name: string) {
  const role = roleFor(guild, name);
  return !!role && guild.members.cache.some((m) => !m.user.bot && m.roles.cache.has(role.id));
}

export const leader = (member: GuildMember) => member.id === member.guild.ownerId || LEADERSHIP_ROLES.some((name) => holds(member, name));
export const moderator = (member: GuildMember) => leader(member) || holds(member, 'Moderator');

export function privateAccess(room: TextChannel, allowed: string[], memberId?: string) {
  const guild = room.guild;
  const rules = room.permissionOverwrites.cache;
  if (guild.id !== config.guildId || !rules.get(guild.id)?.deny.has(V.ViewChannel)) return false;
  const permitted = new Set([...allowed, ...LEADERSHIP_ROLES].map((name) => roleFor(guild, name)?.id).filter(Boolean));
  return rules.every(
    (o) =>
      !o.allow.has(V.ViewChannel) ||
      (o.type === OverwriteType.Role ? permitted.has(o.id) : o.id === guild.client.user.id || o.id === memberId || o.id === guild.ownerId),
  );
}

export function privateRoom(guild: Guild, name: string): TextChannel | undefined {
  const room = findRoom(guild, name);
  const id = boundId('CHANNEL', name);
  const category = findCategory(guild, name === 'employee-records' ? 'BUSINESS' : 'BACK OFFICE');
  if (!category || room?.type !== ChannelType.GuildText || slugOf(room.name) !== name || room.parentId !== category.id || (id && room.id !== id)) return;
  if (!privateAccess(room, name === 'employee-records' || name === 'mail-archive' ? [] : ['Moderator'])) return;
  if (!id && !inspecting()) save('CHANNEL:' + name, room.id);
  return room;
}

export function publicLogSource(guild: Guild, id: string) {
  const channel = guild.channels.cache.get(id);
  if (channel?.type !== ChannelType.GuildText || !channel.permissionsFor(guild.roles.everyone)?.has(V.ViewChannel)) return false;
  return (process.env.PUBLIC_LOG_CHANNEL_IDS ?? '')
    .split(',')
    .map((s) => s.trim())
    .includes(id);
}
