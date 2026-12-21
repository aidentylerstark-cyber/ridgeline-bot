import { ChannelType, type Message } from 'discord.js';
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
  else if (!edited && text.trim().length >= 8 && state.recent.filter((x) => x === text.trim().toLowerCase()).length >= 3) reason = 'Repeated message';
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

export async function flagPublicPost(message: Message, edited = false) {
  const guild = message.guild;
  if (
    !guild ||
    guild.id !== config.guildId ||
    message.author.bot ||
    message.webhookId ||
    message.channel.type !== ChannelType.GuildText ||
    !message.channel.permissionsFor(guild.roles.everyone)?.has('ViewChannel')
  )
    return;
  const dest = privateRoom(guild, 'reports');
  if (!dest || dest.id === message.channelId) return;
  const reason = reviewReason(message.author.id, message.content, Date.now(), edited);
  if (!reason) return;
  // Staff inspect the original in context. Never copy a URL, ping, delete, or sanction.
  await dest.send(
    cardMessage({
      color: 0xffb020,
      eyebrow: 'Staff review · no action taken',
      title: reason,
      description: '<@' + message.author.id + '> in <#' + message.channelId + '> · [Review message](' + message.url + ')',
      timestamp: true,
    }),
  );
}
