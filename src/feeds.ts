import {
  AttachmentBuilder,
  ChannelType,
  ComponentType,
  escapeMarkdown,
  MessageFlags,
  PermissionFlagsBits as V,
  type Guild,
  type TextChannel,
} from 'discord.js';
import { brand } from './config.js';
import { artworkUrl, musicArtwork, renderChart, renderRadio, type MusicTrack } from './music-image.js';
import { cardMessage, type Card } from './cards.js';
import { findRoom, slugOf } from './rooms.js';
import { read, save, serial } from './state.js';

export const feeds = {
  'out-now': 'New singles, EPs and albums from Pulsify.',
  'the-pulsify-10': 'The final weekly top ten on Pulsify.',
  'on-air': 'Now playing on Station 327. This card updates in place.',
};
type Feed = keyof typeof feeds;
type Release = MusicTrack & { id: number; releasedAt: string; albumId?: number; kind?: string };
type Station = { onAir: boolean; current: Release | null; next: Release | null };
type Chart = { number: number; weekStart: string; entries: { rank: number; track: Release }[] };

async function api<T>(path: string): Promise<T> {
  const res = await fetch(brand.links.website + '/api/' + path, { signal: AbortSignal.timeout(10000) });
  if (!res.ok) throw new Error('Pulsify returned ' + res.status);
  return (await res.json()) as T;
}
const clean = (s: string) => escapeMarkdown(s.replace(/[\r\n]+/g, ' ').slice(0, 80));
function title(r: Release) {
  return clean(r.title) + ' · ' + clean(r.artistName) + (r.isExplicit ? ' (explicit)' : '');
}

interface MusicPost {
  card: Card;
  name: string;
  art?: string;
  render: (image?: Buffer) => Promise<Buffer>;
}

// Render only after deduplication. The text and links remain available without images.
export async function musicMessage(post: MusicPost, attach = true) {
  if (attach) {
    try {
      const png = await post.render(await musicArtwork(post.art));
      const file = new AttachmentBuilder(png, { name: post.name, description: post.card.title });
      return cardMessage({ ...post.card, image: 'attachment://' + post.name }, [file]);
    } catch {
      console.warn('[Pulsify] Artwork unavailable for', post.name);
    }
  }
  return cardMessage(post.card);
}

export async function radio() {
  const station = await api<Station>('station/now-playing');
  if (typeof station.onAir !== 'boolean') throw new Error('Missing radio status');
  const track = station.onAir ? station.current : null;
  return {
    name: 'station-327.png',
    art: artworkUrl(track, 'coverUrl') ?? artworkUrl(track, 'artistAvatarUrl'),
    render: (image?: Buffer) => renderRadio(track, station.onAir, image),
    card: {
      eyebrow: '📻 Pulse Radio · ' + brand.stationDial,
      title: !station.onAir ? 'Off air' : station.current ? title(station.current) : 'Live on Pulsify',
      description:
        (station.onAir && station.next ? 'Up next · ' + title(station.next) + '\n\n' : '') + '[Listen on Pulsify](' + brand.links.stream + ')',
      color: brand.color,
    },
  };
}

export async function chartCard() {
  const [latest] = await api<{ weekStart: string }[]>('charts/editions');
  if (!latest || !/^\d{4}-\d{2}-\d{2}$/.test(latest.weekStart)) throw new Error('No published chart');
  const chart = await api<Chart>('charts/editions/' + latest.weekStart);
  if (!chart.entries.length || chart.weekStart !== latest.weekStart) throw new Error('Chart not ready');
  const lines = chart.entries.slice(0, 10).map((e) => '**' + e.rank + '**  ' + title(e.track));
  return {
    key: chart.weekStart,
    name: 'pulsify-10.png',
    art: artworkUrl(chart.entries.find((e) => e.rank === 1)?.track ?? null, 'artistAvatarUrl'),
    render: (image?: Buffer) => renderChart(chart.number, image),
    card: {
      color: brand.color,
      eyebrow: '🏆 The Pulsify 10 · Edition ' + chart.number,
      title: 'Week of ' + chart.weekStart,
      description: lines.join('\n') + '\n\n[See the chart](' + brand.links.charts + '/weeks/' + chart.weekStart + ')',
    },
  };
}

export async function releases() {
  const [albums, singles] = await Promise.all([api<Release[]>('albums?limit=50'), api<Release[]>('tracks?standalone=true&limit=50')]);
  const rows = [...albums.map((a) => ({ ...a, path: 'albums/' })), ...singles.filter((t) => !t.albumId).map((t) => ({ ...t, path: 'tracks/' }))];
  return rows
    .filter((r) => Number.isSafeInteger(r.id) && Date.parse(r.releasedAt) <= Date.now())
    .sort((a, b) => Date.parse(b.releasedAt) - Date.parse(a.releasedAt))
    .map((r) => ({
      key: r.path + r.id,
      at: Date.parse(r.releasedAt),
      line: '[' + title(r) + '](' + brand.links.website + '/' + r.path + r.id + ')',
    }));
}

export function feedRoom(guild: Guild, key: Feed) {
  const room = findRoom(guild, key);
  if (room?.type !== ChannelType.GuildText || slugOf(room.name) !== key || !room.permissionsFor(guild.roles.everyone)?.has('ViewChannel'))
    return;
  // Only opt in through explicit channel IDs or the dedicated setup command.
  if (process.env[key.toUpperCase().replaceAll('-', '_') + '_CHANNEL_ID']?.trim() !== room.id && read<string>('feedRoom:' + key) !== room.id)
    return;
  return room;
}

// A fresh disk or interrupted save must not duplicate cards. Only adopt this bot's
// own top-level cards in the configured public feed. Never guess after a failed fetch.
async function recoverCard(room: TextChannel, key: 'on-air' | 'the-pulsify-10') {
  if (!room.permissionsFor(room.client.user)?.has([V.ViewChannel, V.ReadMessageHistory]))
    throw new Error('Need message history to recover music posts');
  const page = await room.messages.fetch({ limit: 100, cache: false });
  const own = page.filter((m) => m.author.id === room.client.user.id && !m.webhookId);
  const matches = [];
  for (const message of own.values()) {
    const container = message.components[0]?.toJSON();
    if (container?.type !== ComponentType.Container) continue;
    const heading = container.components[0];
    if (heading?.type !== ComponentType.TextDisplay) continue;
    if (key === 'on-air' && heading.content.startsWith('-# 📻 Pulse Radio · ' + brand.stationDial + '\n')) matches.push(message.id);
    if (key === 'the-pulsify-10' && heading.content.startsWith('-# 🏆 The Pulsify 10 · Edition ')) {
      const week = heading.content.match(/\n### Week of (\d{4}-\d{2}-\d{2})\n/)?.[1];
      if (week) matches.push(week);
    }
  }
  if (key === 'on-air' && matches.length > 1) throw new Error('Multiple radio cards need review');
  if (!matches.length && (page.size === 100 || own.size)) throw new Error('Cannot identify the existing music card');
  return matches.sort().at(-1);
}

function silent(payload: ReturnType<typeof cardMessage>) {
  return { ...payload, flags: MessageFlags.IsComponentsV2 | MessageFlags.SuppressNotifications };
}

async function publish(room: TextChannel, key: Feed) {
  const prefix = 'feed:' + room.id + ':' + key;
  const attach = room.permissionsFor(room.client.user)?.has('AttachFiles') ?? false;
  if (key === 'on-air') {
    const post = await radio();
    const previous = read<{ id: string; content: string; checked: number }>(prefix);
    const content = JSON.stringify([post.card, post.art, attach]);
    if (previous?.content === content && Date.now() - previous.checked < 600000) return;
    const id = previous?.id ?? (await recoverCard(room, key));
    const payload = await musicMessage(post, attach);
    const message = id
      ? await room.messages
          .edit(id, { components: payload.components, files: payload.files, attachments: [], allowedMentions: { parse: [] } })
          .catch((error: { code?: number }) => {
            if (error.code !== 10008) throw error;
            // Recheck history on the next tick before replacing a deleted card.
            save(prefix, null);
            throw new Error('Radio card removed. Rechecking history next minute.');
          })
      : await room.send(silent(payload));
    save(prefix, { id: message.id, content, checked: Date.now() });
  } else if (key === 'the-pulsify-10') {
    const post = await chartCard();
    const saved = read<string>(prefix);
    if (saved && saved >= post.key) return;
    const last = await recoverCard(room, key);
    if (last && last >= post.key) {
      save(prefix, last);
      return;
    }
    await room.send(silent(await musicMessage(post, attach)));
    save(prefix, post.key);
  } else {
    const items = await releases();
    if (!items.length) return;
    const seen = read<string[]>(prefix);
    // On first activation remember the current catalog without reposting it.
    const fresh = seen
      ? items
          .filter((i) => !seen.includes(i.key) && Date.now() - i.at < 3 * 86400000)
          .reverse()
          .slice(0, 6)
      : [];
    if (fresh.length)
      await room.send(
        silent(
          cardMessage({
            color: brand.color,
            eyebrow: '💿 New on Pulsify',
            title: 'Out now',
            description: fresh.map((i) => i.line).join('\n'),
          }),
        ),
      );
    save(prefix, seen ? [...new Set([...seen, ...fresh.map((i) => i.key)])].slice(-500) : items.map((i) => i.key));
  }
}

export async function runFeed(guild: Guild, key: Feed) {
  return serial('feed:' + key, async () => {
    const room = feedRoom(guild, key);
    if (!room) return;
    await publish(room, key);
    save('feedSuccess:' + key, Date.now());
  });
}

export function startFeeds(guild: Guild) {
  for (const key of Object.keys(feeds) as Feed[]) {
    let reported = false;
    const run = () => {
      if (!guild.available || !guild.client.isReady()) return;
      if (!feedRoom(guild, key)) {
        if (!reported) console.warn('[Pulsify] Feed inactive', key);
        reported = true;
        return;
      }
      void runFeed(guild, key)
        .then(() => {
          if (!reported) console.log('[Pulsify] Feed checked', key);
          reported = true;
        })
        .catch((err) => {
          reported = false;
          console.warn('[Pulsify] Feed failed', key, err.message);
        });
    };
    run();
    setInterval(run, key === 'on-air' ? 60000 : key === 'out-now' ? 300000 : 1800000).unref();
  }
}
