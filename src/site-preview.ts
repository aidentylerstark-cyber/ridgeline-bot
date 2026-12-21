import {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  EmbedBuilder,
  MessageFlags,
  PermissionFlagsBits as V,
  type Message,
  type PartialMessage,
} from 'discord.js';
import { setTimeout as wait } from 'node:timers/promises';
import { bannerFile } from './assets.js';
import { brand, config } from './config.js';
import { download } from './download.js';
import { read, save, serial } from './state.js';

const origin = brand.links.website;
const pages = new Map([
  ['/', 'Pulsify · The Sound of Los Santos'],
  ['/stream', 'Pulse Radio · Station 327'],
  ['/charts', 'The Pulsify 10'],
  ['/events', 'Pulsify Events'],
  ['/friday', 'Pulsify Your Friday'],
]);
const record = /^\/(?:artists\/[a-z0-9-]+(?:\/(?:(?:tracks|albums)\/)?[a-z0-9-]+)?|(?:tracks|albums|playlists)\/[a-z0-9-]+)$/i;

// Only one plain, public link. Never forward query strings, login links, hidden links or fragments.
export function sharedPage(content: string) {
  if (content.includes('`') || content.includes('||')) return;
  const urls = content.match(/https?:\/\/[^\s<>]+/gi);
  if (!urls || urls.length !== 1 || content.includes('<' + urls[0]) || content.includes('](' + urls[0])) return;
  const match = urls[0].replace(/[.,!?;)]+$/, '').match(/^https?:\/\/(?:www\.)?pulsify\.world(\/[a-z0-9/-]*)?(?:[?#].*)?$/i);
  if (!match) return;
  const path = match[1]?.replace(/\/$/, '') || '/';
  if (path.length <= 300 && (pages.has(path) || record.test(path))) return origin + path;
}

function meta(html: string, property: string) {
  const tags = html.matchAll(/<meta\s+property="og:([\w:]+)"\s+content="([^"]*)"/gi);
  const value = [...tags].find((tag) => tag[1] === property)?.[2] ?? '';
  return value
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&#x27;', "'")
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&')
    .trim();
}

export async function siteCard(url: string) {
  if (url === origin) url += '/';
  if (sharedPage(url) !== url) return;
  const path = url.slice(origin.length);
  let title = pages.get(path);
  let image = bannerFile();
  let player: string | undefined;
  if (!title) {
    const html = (await download(url, 512 * 1024)).toString('utf8');
    title = meta(html, 'title');
    // A missing or private release can return the homepage with HTTP 200.
    if (!title || meta(html, 'url') !== url) return;
    const artwork = meta(html, 'image');
    const expected = origin + '/api/cards/page' + path + '.png';
    if (!artwork.startsWith(expected) || !/^(?:\?v=[\w-]{1,80})?$/.test(artwork.slice(expected.length))) return;
    const png = await download(artwork, 7 * 1024 * 1024);
    if (png.length < 24 || png.readUInt32BE(0) !== 0x89504e47 || png.readUInt32BE(16) !== 1200 || png.readUInt32BE(20) !== 630) return;
    image = new AttachmentBuilder(png, { name: 'pulsify-card.png', description: title.slice(0, 200) });
    if (meta(html, 'video:url') === origin + '/embed' + path) player = origin + '/embed' + path;
  }
  const embed = new EmbedBuilder()
    .setColor(brand.color)
    .setTitle(title.slice(0, 250))
    .setURL(url)
    .setImage('attachment://' + image.name);
  const buttons = new ActionRowBuilder<ButtonBuilder>();
  if (player) buttons.addComponents(new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel('Play on Pulsify').setURL(player));
  buttons.addComponents(
    new ButtonBuilder()
      .setStyle(ButtonStyle.Link)
      .setLabel(player ? 'View page' : 'Open Pulsify')
      .setURL(url),
  );
  return { embeds: [embed], components: [buttons], files: [image], allowedMentions: { parse: [] as never[], repliedUser: false } };
}

function eligible(message: Message, suppressedByBot = false) {
  if (
    message.guildId !== config.guildId ||
    !message.guild ||
    message.author.bot ||
    message.webhookId ||
    message.system ||
    (message.flags.has(MessageFlags.SuppressEmbeds) && !suppressedByBot) ||
    message.attachments.size ||
    message.mentions.has(message.client.user)
  )
    return;
  const channel = message.channel;
  if (channel.type !== ChannelType.GuildText && channel.type !== ChannelType.PublicThread) return;
  const parent = channel.type === ChannelType.PublicThread ? channel.parent : channel;
  const perms = channel.permissionsFor(message.client.user);
  if (
    !parent?.permissionsFor(message.guild.roles.everyone)?.has([V.ViewChannel, V.SendMessages]) ||
    !perms?.has([
      V.EmbedLinks,
      V.AttachFiles,
      V.ReadMessageHistory,
      V.ManageMessages,
      channel.type === ChannelType.PublicThread ? V.SendMessagesInThreads : V.SendMessages,
    ])
  )
    return;
  return sharedPage(message.content);
}

const cooldown = new Map<string, { id: string; until: number }>();
const key = (id: string) => 'preview:' + id;
type Preview = { id: string; suppressed: boolean };

function savedPreview(sourceId: string): Preview | undefined {
  const saved = read<string | Preview>(key(sourceId));
  // Older releases saved only the reply ID and automatically hid duplicate thumbnails.
  return typeof saved === 'string' ? { id: saved, suppressed: true } : saved || undefined;
}

async function ownReply(message: Message | PartialMessage, id: string) {
  const reply = await message.channel.messages.fetch({ message: id, force: true }).catch((e: { code?: number }) => {
    if (e.code !== 10008) throw e;
  });
  if (reply?.author.id === message.client.user.id && reply.reference?.messageId === message.id) return reply;
}

// The caller holds the lock for this source message.
async function discard(message: Message | PartialMessage) {
  const saved = savedPreview(message.id);
  if (!saved) return;
  const reply = await ownReply(message, saved.id);
  if (reply)
    await reply.delete().catch((e: { code?: number }) => {
      if (e.code !== 10008) throw e;
    });
  save(key(message.id), null);
}

function canRender(message: Message, url: string, suppressed: boolean) {
  return (
    eligible(message, suppressed) === url &&
    message.embeds.length <= 1 &&
    message.embeds.every((e) => !e.image && !e.video && !!e.url && sharedPage(e.url) === url)
  );
}

const revisions = new Map<string, symbol>();

export async function previewShare(message: Message, edited = false) {
  if (message.guildId !== config.guildId || message.author.bot || message.webhookId) return;
  const prior = edited ? savedPreview(message.id) : undefined;
  const url = eligible(message, prior?.suppressed);
  if (!url) {
    if (edited) await removePreview(message);
    return;
  }
  const last = cooldown.get(message.author.id);
  if (!prior && last && last.until > Date.now() && (!edited || last.id !== message.id)) return;
  cooldown.set(message.author.id, { id: message.id, until: Date.now() + 8000 });
  if (cooldown.size > 2000) cooldown.delete(cooldown.keys().next().value!);

  // Discord also sends updates for thumbnail generation. Coalesce rapid edits and
  // never let an older download replace a newer link or resurrect a deleted post.
  const revision = Symbol();
  const original = message.content;
  revisions.set(message.id, revision);
  const current = () => revisions.get(message.id) === revision;
  try {
    await wait(3500);
    if (!current()) return;
    await serial(key(message.id), async () => {
      if (!current()) return;
      const saved = savedPreview(message.id);
      if (saved && !edited) return;
      const first = await message.fetch(true);
      if (!current() || first.content !== original) return;
      const suppressed = saved?.suppressed ?? false;
      if (!canRender(first, url, suppressed)) return discard(message);
      const reply = saved && (await ownReply(first, saved.id));
      if (!current()) return;
      if (reply?.embeds[0]?.url === url) return;
      const card = await siteCard(url).catch(async (error) => {
        if (current() && saved) await discard(message);
        throw error;
      });
      if (!current()) return;
      const fresh = await message.fetch(true);
      if (!current() || fresh.content !== original) return;
      if (!card || !canRender(fresh, url, suppressed)) return discard(message);
      const posted = reply
        ? await reply.edit({ ...card, attachments: [] })
        : await fresh.reply({
            ...card,
            flags: MessageFlags.SuppressNotifications,
            nonce: edited ? fresh.id.slice(-10) + '-' + fresh.editedTimestamp : fresh.id,
            enforceNonce: true,
          });
      const state = { id: posted.id, suppressed: suppressed && fresh.flags.has(MessageFlags.SuppressEmbeds) };
      save(key(message.id), state);
      if (current() && fresh.embeds.length && !state.suppressed) {
        await fresh.suppressEmbeds(true);
        save(key(message.id), { ...state, suppressed: true });
      }
    });
  } finally {
    if (current()) revisions.delete(message.id);
  }
}

export async function removePreview(message: Message | PartialMessage) {
  if (message.guildId !== config.guildId || message.author?.bot) return;
  revisions.delete(message.id);
  await serial(key(message.id), () => discard(message));
}
