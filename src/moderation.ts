import { ChannelType, MessageFlags, type Message, type ThreadChannel } from 'discord.js';
import { privateRoom } from './access.js';
import { config } from './config.js';
import { cardMessage } from './cards.js';

const activity = new Map<string, { times: number[]; recent: string[]; lastAlert: number }>();
export function reviewReason(author: string, text: string, now = Date.now(), edited = false): string | undefined {
  const state = activity.get(author) ?? { times: [], recent: [], lastAlert: 0 };
  if (!edited) {
    const keep = state.times.filter((t) => now - t < 12000).length;
    state.times = [...state.times.slice(state.times.length - keep), now].slice(-10);
    state.recent = [...state.recent.slice(state.recent.length - keep), text.trim().toLowerCase()].slice(-10);
  }
  activity.delete(author);
  activity.set(author, state);
  if (activity.size > 2000) activity.delete(activity.keys().next().value!);
  if (now - state.lastAlert < 60000) return;
  let reason: string | undefined;
  if (state.times.length >= 7) reason = 'At least seven messages in twelve seconds';
  else if (!edited && text.trim().length >= 8 && state.recent.filter((x) => x === text.trim().toLowerCase()).length >= 3)
    reason = 'Repeated message';
  else if ((text.match(/<@!?\d+>/g)?.length ?? 0) >= 6) reason = 'Many mentions in one message';
  for (const link of text.match(/https?:\/\/[^\s<>]+/gi) ?? []) {
    try {
      const url = new URL(link);
      const host = url.hostname.toLowerCase();
      if (
        url.username ||
        url.password ||
        host.includes('xn--') ||
        (/pulsify|discord|nitro/.test(host) && !/(^|\.)(pulsify\.world|discord\.com|discord\.gg|discordapp\.com|discordapp\.net)$/.test(host)) ||
        /\.(exe|scr|bat|cmd|msi)$/i.test(url.pathname)
      )
        reason = 'Link needs a staff check';
    } catch {
      /* Ignore incomplete links. */
    }
  }
  if (reason) state.lastAlert = now;
  return reason;
}

// Discord can deliver both threadCreate and messageCreate for the same forum starter.
const starters = new Set<string>();

export async function checkForumStarter(thread: ThreadChannel) {
  if (
    thread.guild.id !== config.guildId ||
    thread.type !== ChannelType.PublicThread ||
    thread.parent?.type !== ChannelType.GuildForum ||
    !thread.parent.permissionsFor(thread.guild.roles.everyone)?.has('ViewChannel') ||
    starters.has(thread.id)
  )
    return;
  const message = await thread.fetchStarterMessage();
  if (message) await flagPublicPost(message);
}

export async function flagPublicPost(message: Message, edited = false) {
  const guild = message.guild;
  if (!guild || guild.id !== config.guildId || message.author.bot || message.webhookId) return;
  const channel = message.channel;
  const source = channel.type === ChannelType.PublicThread ? channel.parent : channel;
  if (
    !source ||
    (source.type !== ChannelType.GuildText && source.type !== ChannelType.GuildForum) ||
    !source.permissionsFor(guild.roles.everyone)?.has('ViewChannel')
  )
    return;
  const dest = privateRoom(guild, 'reports');
  if (!dest || dest.id === source.id) return;
  let text = message.content;
  if (channel.type === ChannelType.PublicThread && source.type === ChannelType.GuildForum && message.id === channel.id) {
    if (!edited && starters.has(message.id)) return;
    starters.add(message.id);
    if (starters.size > 2000) starters.delete(starters.values().next().value!);
    text = channel.name + '\n' + text;
  }
  const reason = reviewReason(message.author.id, text, Date.now(), edited);
  if (!reason) return;
  // Staff inspect the original in context. Never copy a URL, ping, delete, or sanction.
  await dest.send({
    ...cardMessage({
      color: 0xffb020,
      eyebrow: 'Staff review · no action taken',
      title: reason,
      description: '<@' + message.author.id + '> in <#' + message.channelId + '> · [Review message](' + message.url + ')',
      timestamp: true,
    }),
    flags: MessageFlags.IsComponentsV2 | MessageFlags.SuppressNotifications,
  });
}
