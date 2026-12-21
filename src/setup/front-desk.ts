import {
  ChannelType,
  GuildFeature,
  MessageFlags,
  PermissionFlagsBits as V,
  Routes,
  type APIGuildOnboarding,
  type Guild,
  type Message,
  type MessageCreateOptions,
  type TextChannel,
} from 'discord.js';
import { cardMessage } from '../cards.js';
import { brand } from '../config.js';
import { guide, guideTopic, helpTopics } from '../community.js';
import { GENRE_SELECT, REQUEST_SELECT } from '../role-requests.js';
import { findCategory, findRoom, roomLabel, slugOf } from '../rooms.js';
import { welcomePanelMessage } from '../welcome.js';

function hasControl(message: Message, id: string) {
  return JSON.stringify(message.components).includes('"custom_id":"' + id + '"');
}
const roles = (m: Message) => hasControl(m, GENRE_SELECT) && hasControl(m, REQUEST_SELECT);
const combined = (m: Message) => roles(m) && hasControl(m, helpTopics) && hasControl(m, 'guide:book') && hasControl(m, 'guide:promote');

async function pinned(room: TextChannel, match: (m: Message) => boolean) {
  const pins = await room.messages.fetchPins();
  const matches = pins.items.map((p) => p.message).filter((m) => m.author.id === room.client.user.id && !m.webhookId && match(m));
  if (matches.length > 1 || pins.hasMore) throw new Error('Ambiguous front desk pins');
  return matches[0] as Message | undefined;
}

const guidePin = (room: TextChannel) => pinned(room, (m) => hasControl(m, helpTopics) || roles(m));
const panelFor = (room: TextChannel) => guide(room.guild, room.permissionsFor(room.client.user)?.has(V.AttachFiles));
const replace = (message: Message, panel: MessageCreateOptions) =>
  message.edit({ components: panel.components, files: panel.files, attachments: [], allowedMentions: { parse: [] } });

// Only explicit setup can create a new pin. Migration always edits the original message.
export async function installGuide(room: TextChannel) {
  const current = await guidePin(room);
  const panel = panelFor(room);
  if (current) await replace(current, panel);
  else await (await room.send({ ...panel, flags: MessageFlags.IsComponentsV2 | MessageFlags.SuppressNotifications })).pin();
}

function frontRoom(guild: Guild, parentId: string, slug: string) {
  const room = findRoom(guild, slug);
  if (!room && !guild.channels.cache.some((c) => slugOf(c.name) === slug)) return;
  if (
    room?.type !== ChannelType.GuildText ||
    room.parentId !== parentId ||
    slugOf(room.name) !== slug ||
    !room.permissionsFor(guild.roles.everyone)?.has([V.ViewChannel, V.ReadMessageHistory])
  )
    throw new Error('Check public front desk room ' + slug);
  return room;
}

// Preserve existing prompts, answers, assigned roles and unrelated defaults. Only swap the retired room ID.
async function moveLinks(guild: Guild, oldId: string, newId: string, progress: Progress) {
  const swap = (ids: string[]) => [...new Set(ids.map((id) => (id === oldId ? newId : id)))];
  progress('onboarding');
  const route = Routes.guildOnboarding(guild.id);
  const data = guild.features.includes(GuildFeature.Community)
    ? ((await guild.client.rest.get(route).catch((e) => {
        if (e.status !== 404) throw e;
        return undefined;
      })) as APIGuildOnboarding | undefined)
    : undefined;
  // Onboarding replaces the legacy welcome screen. Discord can reject writes to
  // the retired screen even when its feature flag remains in the guild payload.
  if (!data?.enabled) {
    if (!guild.features.includes(GuildFeature.WelcomeScreenEnabled)) return;
    progress('welcome');
    const screen = await guild.fetchWelcomeScreen().catch((e) => {
      if (e.code !== 10069) throw e;
      return undefined;
    });
    if (!screen?.welcomeChannels.has(oldId)) return;
    const welcomeChannels = screen.welcomeChannels
      .filter((c) => c.channelId !== oldId || !screen.welcomeChannels.has(newId))
      .map((c) => ({
        channel: c.channelId === oldId ? newId : c.channelId,
        description: c.description,
        emoji: c.emoji?.id ?? c.emoji?.name ?? undefined,
      }));
    progress('welcome-update');
    await guild.editWelcomeScreen({ welcomeChannels });
    return;
  }
  const answerRooms = data.prompts.flatMap((p) => p.options.map((o) => o.channel_ids));
  const replaceDefaults = data.default_channel_ids.includes(oldId);
  const replaceAnswers = answerRooms.some((ids) => ids.includes(oldId));
  if (!replaceDefaults && !replaceAnswers) return;
  progress('onboarding-update');
  const prompts = data.prompts.map((p) => ({
    ...p,
    options: p.options.map(({ emoji, ...o }) => ({
      ...o,
      channel_ids: swap(o.channel_ids),
      emoji_id: emoji?.id,
      emoji_name: emoji?.name,
      emoji_animated: emoji?.animated,
    })),
  }));
  const defaults = swap(data.default_channel_ids);
  // Deduplicating two existing defaults must not drop a live seven-room setup below Discord's minimum.
  if (data.default_channel_ids.length === 7 && defaults.length === 6) {
    const replacement = ['house-rules', 'welcome', 'tuning-in']
      .map((slug) => findRoom(guild, slug))
      .find(
        (room) =>
          room?.type === ChannelType.GuildText &&
          !defaults.includes(room.id) &&
          room.permissionsFor(guild.roles.everyone)?.has([V.ViewChannel, V.ReadMessageHistory]),
      );
    if (replacement) defaults.push(replacement.id);
  }
  try {
    await guild.client.rest.put(route, {
      body: { ...(replaceAnswers && { prompts }), ...(replaceDefaults && { default_channel_ids: defaults }) },
      reason: 'Move role choices to Start Here',
    });
  } catch (error) {
    // Discord validates the entire onboarding configuration even for a link change.
    // Only fall back after a definitive rejection, never an uncertain network failure.
    if (!(error && typeof error === 'object' && 'status' in error && (error.status === 400 || error.status === 403))) throw error;
    const destinations = [data.default_channel_ids, ...answerRooms];
    if (destinations.every((ids) => !ids.includes(newId))) return 'keep-original';
    progress('onboarding-conflict');
    throw error;
  }
}

// Fixed rollout phases for diagnosing a stalled duplicate. No Discord data belongs here.
export type GuidePhase =
  | 'layout'
  | 'pin'
  | 'identity'
  | 'visibility'
  | 'redirect'
  | 'onboarding'
  | 'onboarding-update'
  | 'welcome'
  | 'welcome-update'
  | 'archive'
  | 'onboarding-conflict'
  | 'reuse'
  | 'transfer';
type Progress = (step: GuidePhase) => void;

/** Edit only recognised bot pins. Never create a room, send, re-pin, delete history or touch the staff queue. */
export async function mergeFrontDesk(guild: Guild, progress: Progress = () => {}) {
  progress('layout');
  const front = findCategory(guild, 'FRONT DESK');
  if (!front) throw new Error('Check FRONT DESK');
  const start = frontRoom(guild, front.id, 'start-here');
  const previous = findRoom(guild, 'role-request');
  // On a host with fresh state, a previously archived channel may still be visible to the bot.
  const legacy =
    previous?.type === ChannelType.GuildText && !previous.permissionsFor(guild.roles.everyone)?.has(V.ViewChannel)
      ? undefined
      : frontRoom(guild, front.id, 'role-request');
  if (!start && process.env.START_HERE_CHANNEL_ID?.trim()) throw new Error('Check configured Start Here');
  const target = start ?? legacy;
  if (!target) throw new Error('Missing front desk panel');
  progress('pin');
  const current = await guidePin(target);
  if (!current || (!start && !roles(current))) throw new Error('Missing recognised guide pin');
  if (!combined(current)) {
    const updated = await replace(current, panelFor(target));
    if (!combined(updated)) throw new Error('Guide update incomplete');
  }
  // A server with only the original role panel keeps all old links and its channel ID.
  if (!start) {
    await target.edit({ name: roomLabel('start-here'), topic: guideTopic, reason: 'Combine the Pulsify front desk' });
    await guild.channels.fetch();
  }

  await refreshWelcome(guild, front.id).catch(() => console.warn('[Pulsify] Check welcome pin separately'));
  if (!start || !legacy) return;
  await retireRolePanel(guild, legacy, start, progress);
}

async function refreshWelcome(guild: Guild, parentId: string, relink = false) {
  const welcome = frontRoom(guild, parentId, 'welcome');
  if (welcome) {
    const intro = await pinned(welcome, (m) => JSON.stringify(m.components).includes('Find your way around'));
    if (intro && (relink || !JSON.stringify(intro.components).includes('pick genres, request roles, book an artist'))) {
      await replace(intro, welcomePanelMessage(guild));
    }
  }
}

async function retireRolePanel(guild: Guild, legacy: TextChannel, start: TextChannel, progress: Progress) {
  progress('identity');
  // Archive only the read-only public panel created by the bot. Keep custom access arrangements intact.
  const redirect = 'Choose your genres and request roles in <#' + start.id + '>.';
  const oldPin = await pinned(legacy, (m) => roles(m) || JSON.stringify(m.components).includes(redirect));
  const originalTopic = legacy.topic?.startsWith('Pick your sound: choose the genres you listen to and get their roles instantly.');
  if (!oldPin && !originalTopic) throw new Error('Review old role panel identity');
  progress('visibility');
  if (
    legacy.permissionsFor(guild.roles.everyone)?.has(V.SendMessages) ||
    legacy.permissionOverwrites.cache.some((o) => {
      if (o.id === guild.id || o.id === guild.client.user.id || !o.allow.has(V.ViewChannel)) return false;
      // An administrator already bypasses overwrites, so this is not an extra audience.
      return !guild.roles.cache?.get(o.id)?.permissions.has(V.Administrator);
    })
  )
    throw new Error('Review old role panel');
  // If Discord refuses an onboarding edit, old links still lead to the working controls.
  progress('redirect');
  if (oldPin && roles(oldPin)) await replace(oldPin, cardMessage({ color: brand.color, description: redirect }));
  if ((await moveLinks(guild, legacy.id, start.id, progress)) === 'keep-original') {
    progress('reuse');
    if (
      !oldPin ||
      process.env.START_HERE_CHANNEL_ID?.trim() ||
      process.env.ROLE_REQUEST_CHANNEL_ID?.trim() ||
      start.permissionsFor(guild.roles.everyone)?.has(V.SendMessages) ||
      start.permissionOverwrites.cache.some((o) => o.id !== guild.id && o.id !== guild.client.user.id) ||
      findRoom(guild, 'start-here-archive')
    )
      throw new Error('Check the configured guide before reusing the onboarding room');
    await reuseOnboardingRoom(guild, legacy, oldPin, start, progress);
    return;
  }
  progress('archive');
  await legacy.permissionOverwrites.edit(
    guild.roles.everyone,
    { ViewChannel: false },
    { reason: 'Retire duplicate role panel after verifying Start Here' },
  );
}

// Keep Discord's original onboarding destination when it is the only linked room.
// Upgrade its own pin and verify the replacement before archiving the unlinked copy.
async function reuseOnboardingRoom(guild: Guild, legacy: TextChannel, pin: Message, start: TextChannel, progress: Progress) {
  if (!combined(await replace(pin, panelFor(legacy)))) throw new Error('Incomplete replacement guide');
  const reason = 'Keep the original Discord onboarding link and consolidate Start Here';
  const original = { name: legacy.name, topic: legacy.topic };
  const overrides = start.permissionOverwrites.cache.filter((o) => o.id !== guild.id).map((o) => o);
  const everyone = start.permissionOverwrites.cache.get(guild.id);
  const deny = (everyone?.deny.bitfield ?? 0n) | V.ViewChannel;
  const allow = (everyone?.allow.bitfield ?? 0n) & ~V.ViewChannel;
  progress('transfer');
  await legacy.edit({ name: roomLabel('start-here'), topic: guideTopic, reason });
  try {
    await start.edit({
      name: 'start-here-archive',
      permissionOverwrites: [...overrides, { id: guild.id, type: 0, allow, deny }],
      reason,
    });
  } catch (err) {
    // Re-read before rolling back so a timeout after success cannot leave no visible guide.
    const actual = await guild.channels.fetch(start.id, { force: true });
    if (actual?.name === start.name && slugOf(actual.name) === 'start-here') await legacy.edit({ ...original, reason });
    throw err;
  }
  await guild.channels.fetch();
  await refreshWelcome(guild, legacy.parentId!, true);
}
