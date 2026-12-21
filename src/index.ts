import { liveGuideStatus, type GuideHealth } from './setup/check-front-desk.js';
import { mergeFrontDesk, type GuidePhase } from './setup/front-desk.js';
import { applySetup } from './setup/owner.js';
import { communityAction, helpTopics, helpSelection } from './community.js';
import { privateRoomIssues } from './diagnostics.js';
import { startFeeds } from './feeds.js';
import { previewShare, removePreview } from './site-preview.js';
import { checkForumStarter, flagPublicPost } from './moderation.js';
import { claimWorker, read, save, serial } from './state.js';
import { createServer } from 'node:http';
import { Client, Events, GatewayIntentBits, MessageFlags, Partials, type Guild } from 'discord.js';
import { config, PULSIFY_GUILD_ID } from './config.js';
import { commandDefinitions, handleCommand } from './commands.js';
import { catchUpWelcomes, handleMemberJoin } from './welcome.js';
import { faqIndexReply, faqReply, matchFaq } from './faq.js';
import { registerLogging } from './logs.js';
import { syncDividers } from './role-sections.js';
import { MAIL_PREFIX, handleMailButton, handleMailModal } from './mail.js';
import { OPEN_SHEET_BUTTON, SHEET_MODAL, UPDATE_SHEET_BUTTON, handleOpenSheet, handleSheetSubmit } from './employees.js';
import {
  GENRE_SELECT,
  REQUEST_MODAL_PREFIX,
  REQUEST_SELECT,
  REVIEW_PREFIX,
  handleGenreSelect,
  handleRequestSelect,
  handleRequestSubmit,
  handleReviewButton,
  reconcileReviews,
} from './role-requests.js';
import { onPartnerRolesChanged } from './partners.js';
import { UPDATE_MODAL, handleUpdateSubmit } from './updates.js';

const release = claimWorker();
let initialized = false;
let guideHealth: GuideHealth = 'unavailable';
let checkedAt = 0;
let phase: GuidePhase | undefined;
let stopping = false;
const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMembers, // privileged: enable "Server Members Intent" in the Developer Portal
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent, // privileged: enable "Message Content Intent"
    GatewayIntentBits.GuildModeration, // bans, for #mod-log
    GatewayIntentBits.GuildInvites, // which invite a member joined with
    GatewayIntentBits.GuildVoiceStates, // #voice-log
    GatewayIntentBits.GuildExpressions, // emoji and sticker changes
    GatewayIntentBits.GuildWebhooks, // webhook changes
  ],
  // Partials let the logs see deletes/edits of messages sent before the bot started.
  partials: [Partials.GuildMember, Partials.Message, Partials.Channel],
});

registerLogging(client);

async function loadMembers(guild: Guild): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await guild.members.fetch();
      return;
    } catch (err) {
      const wait = (err as { data?: { retry_after?: number } }).data?.retry_after;
      if (!wait || attempt >= 3) throw err;
      console.warn(`[Discord Bot] Member list rate limited; trying again in ${Math.ceil(wait)}s`);
      await new Promise((resolve) => setTimeout(resolve, wait * 1000 + 500));
    }
  }
}

client.once(Events.ClientReady, async (c) => {
  console.log(`[Discord Bot] Logged in as ${c.user.tag}`);
  const guild = c.guilds.cache.get(config.guildId);
  if (!guild) return shutdown(1, 'Configured server is unavailable');
  try {
    await loadMembers(guild);
    await guild.commands.set(commandDefinitions);
    console.log('[Pulsify] Commands registered:', commandDefinitions.length);
    // One-time, edit-only consolidation on the existing Pulsify server. No setup or feed provisioning.
    const upgrading = guild.id === PULSIFY_GUILD_ID && read('frontDesk:v2') !== 'complete';
    if (guild.id === PULSIFY_GUILD_ID) {
      let migrationFailed = false;
      if (upgrading) {
        try {
          await mergeFrontDesk(guild, (step) => {
            phase = step;
          });
        } catch (error) {
          migrationFailed = true;
          console.warn('[Pulsify] Check front desk pins and permissions', error instanceof Error ? error.name : 'unknown');
        }
      }
      const checkGuide = async () => {
        const result = await liveGuideStatus(c.rest, guild.id);
        guideHealth = result.health;
        checkedAt = Date.now();
        return result;
      };
      const result = await checkGuide();
      setInterval(() => {
        if (ready()) void checkGuide();
      }, 300_000).unref();
      if (upgrading) save('frontDesk:v2', !migrationFailed && result.ok ? 'complete' : 'review');
      console.log('[Pulsify] Front desk verification', result.text);
    }
    // Keep permissions warnings private. A broken staff room should not disable public help.
    let checkingReviews = false;
    const checkRooms = () => {
      if (!checkingReviews) {
        checkingReviews = true;
        const startup = !initialized;
        void reconcileReviews(guild)
          .then((verified) => {
            if (verified && startup) console.log('[Pulsify] Pending review check complete');
          })
          .catch(reviewError)
          .finally(() => {
            checkingReviews = false;
          });
      }
      const count = privateRoomIssues(guild).length;
      if (count) console.warn('[Pulsify] Restricted destinations needing review', count);
      else if (!initialized) console.log('[Pulsify] Restricted destinations verified');
    };
    checkRooms();
    setInterval(() => {
      if (ready()) checkRooms();
    }, 900000).unref();
    initialized = true;
    startFeeds(guild);
    await catchUpWelcomes(guild, true).catch(() => console.warn('[Pulsify] Welcome catch-up unavailable'));
    const checkpoint = () => {
      if (ready()) save('lastOnline', Date.now());
    };
    checkpoint();
    setInterval(checkpoint, 60_000).unref();
  } catch (err) {
    console.error('[Pulsify] Startup failed:', err instanceof Error ? err.message : 'unknown error');
    shutdown(1, 'Startup incomplete');
  }
});

client.on(Events.GuildMemberAdd, (member) => {
  handleMemberJoin(member).catch((err) => console.error('[Discord Bot] Member join error:', err instanceof Error ? err.name : 'unknown error'));
});

// Keep each member's section dividers in step with their roles.
client.on(Events.GuildMemberUpdate, (before, after) => {
  if (after.guild.id !== config.guildId || before.roles.cache.equals(after.roles.cache)) return;
  serial('roles:' + after.id, () => syncDividers(after)).catch((err) =>
    console.error('[Discord Bot] Role section sync failed:', err instanceof Error ? err.name : 'unknown error'),
  );
  // Business roles, the partner tag and the gallery cards stay in step.
  if (!before.partial)
    serial('roles:' + after.id, () => onPartnerRolesChanged(before, after)).catch((err: unknown) =>
      console.error('[Discord Bot] Partner role sync failed:', err instanceof Error ? err.name : 'unknown error'),
    );
});

client.on(Events.InteractionCreate, async (interaction) => {
  if (interaction.guildId !== config.guildId || !interaction.inCachedGuild() || stopping) return;
  if (!initialized) {
    if (interaction.isRepliable())
      await interaction.reply({ content: 'Pulsify is starting up. Try again shortly.', flags: MessageFlags.Ephemeral }).catch(() => {});
    return;
  }
  try {
    if (interaction.isButton()) {
      if (interaction.customId.startsWith('setup:')) return await applySetup(interaction);
      if (interaction.customId.startsWith('guide:')) return await communityAction(interaction, interaction.customId.slice(6));
      if (interaction.customId === OPEN_SHEET_BUTTON || interaction.customId === UPDATE_SHEET_BUTTON) return await handleOpenSheet(interaction);
      if (interaction.customId.startsWith(REVIEW_PREFIX)) return await handleReviewButton(interaction);
      if (interaction.customId.startsWith(MAIL_PREFIX)) return await handleMailButton(interaction);
      return await interaction.reply({ content: "That button isn't active any more.", flags: MessageFlags.Ephemeral });
    }
    if (interaction.isStringSelectMenu()) {
      if (interaction.customId === helpTopics) return await helpSelection(interaction);
      if (interaction.customId === GENRE_SELECT) return await handleGenreSelect(interaction);
      if (interaction.customId === REQUEST_SELECT) return await handleRequestSelect(interaction);
      return await interaction.reply({ content: "That menu isn't active any more.", flags: MessageFlags.Ephemeral });
    }
    if (interaction.isModalSubmit()) {
      if (interaction.customId === SHEET_MODAL) return await handleSheetSubmit(interaction);
      if (interaction.customId === UPDATE_MODAL) return await handleUpdateSubmit(interaction);
      if (interaction.customId.startsWith(REQUEST_MODAL_PREFIX)) return await handleRequestSubmit(interaction);
      if (interaction.customId.startsWith(MAIL_PREFIX)) return await handleMailModal(interaction);
      return await interaction.reply({ content: "That form isn't active any more.", flags: MessageFlags.Ephemeral });
    }
  } catch (err) {
    console.error('[Discord Bot] Interaction failed:', err instanceof Error ? err.name : 'unknown error');
    if (interaction.isRepliable() && interaction.deferred && !interaction.replied) {
      const content = 'Could not finish that action. Please check its status before trying again.';
      if (interaction.isButton() && interaction.customId.startsWith(REVIEW_PREFIX))
        await interaction.followUp({ content, flags: MessageFlags.Ephemeral }).catch(() => {});
      else await interaction.editReply({ content }).catch(() => {});
    } else if (interaction.isRepliable() && !interaction.replied) {
      await interaction.reply({ content: 'Something went wrong. Please try again in a moment.', flags: MessageFlags.Ephemeral }).catch(() => {});
    }
    return;
  }
  if (!interaction.isChatInputCommand()) return;
  try {
    await handleCommand(interaction);
  } catch (err) {
    console.error(`[Discord Bot] /${interaction.commandName} failed:`, err instanceof Error ? err.name : 'unknown error');
    const content = 'Something went wrong — please try again in a moment.';
    try {
      if (interaction.deferred || interaction.replied) await interaction.editReply(content);
      else await interaction.reply({ content, flags: MessageFlags.Ephemeral });
    } catch {
      // interaction token expired; nothing more we can do
    }
  }
});

client.on(Events.ThreadCreate, (thread, newlyCreated) => {
  if (newlyCreated) void checkForumStarter(thread).catch(() => console.warn('[Pulsify] Could not check forum starter'));
});
const reviewError = () => console.warn('[Pulsify] Pending review check incomplete. Will retry.');
const previewError = () => console.warn('[Pulsify] Could not update a site preview');
client.on(Events.MessageDelete, (message) => {
  if (message.guild && (!message.author || message.author.id === client.user?.id))
    void reconcileReviews(message.guild, { channelId: message.channelId, ids: new Set([message.id]) }).catch(reviewError);
  void removePreview(message).catch(previewError);
});
client.on(Events.MessageBulkDelete, (messages, channel) => {
  if (channel.guild.id !== config.guildId) return;
  void reconcileReviews(channel.guild, { channelId: channel.id, ids: new Set(messages.keys()) }).catch(reviewError);
  for (const message of messages.values()) void removePreview(message).catch(previewError);
});
client.on(Events.MessageUpdate, (before, after) => {
  if (!after.partial && before.content !== after.content && (!before.partial || after.editedTimestamp))
    void previewShare(after, true).catch(previewError);
  if (!after.partial) void flagPublicPost(after, true).catch(() => console.warn('[Pulsify] Could not submit edited message for review'));
});
client.on(Events.MessageCreate, async (message) => {
  if (message.author.bot || message.guildId !== config.guildId || !client.user) return;

  void flagPublicPost(message).catch(() => console.warn('[Pulsify] Could not submit message for review'));
  void previewShare(message).catch(previewError);
  const mentioned = message.mentions.users.has(client.user.id);
  const inSupportChannel = config.supportChannelId === message.channelId;
  if (!mentioned && !inSupportChannel) return;

  const question = message.content.replace(new RegExp(`<@!?${client.user.id}>`, 'g'), '').trim();
  if (!question) {
    await message.reply({ ...faqIndexReply(message.guild), allowedMentions: { repliedUser: false } }).catch(() => {});
    return;
  }

  const entry = matchFaq(question);
  // In the support channel, stay quiet on unmatched chatter; only an @mention gets the topic list.
  if (!entry && !mentioned) return;

  try {
    await message.reply({ ...(entry ? faqReply(entry, message.guild) : faqIndexReply(message.guild)), allowedMentions: { repliedUser: false } });
  } catch (err) {
    console.error('[Discord Bot] Support reply failed:', err instanceof Error ? err.name : 'unknown error');
  }
});

process.on('unhandledRejection', (err) =>
  console.error('[Discord Bot] Unhandled rejection:', err instanceof Error ? err.name : 'unknown error'),
);

function ready() {
  return initialized && !stopping && client.isReady() && !!client.guilds.cache.get(config.guildId)?.available;
}
const server = createServer((req, res) => {
  if (req.url === '/ready/guide') {
    const state = ready() && Date.now() - checkedAt < 600_000 ? guideHealth : 'unavailable';
    // A stalled rollout reports only the last fixed step, never Discord responses.
    const health = state === 'duplicate' && phase ? 'duplicate-' + phase : state;
    return res.writeHead(state === 'ready' ? 200 : 503, { 'Cache-Control': 'no-store', 'Content-Type': 'text/plain' }).end(health);
  }
  if (req.url === '/live') return res.writeHead(200).end('alive');
  if (req.url !== '/' && req.url !== '/ready') return res.writeHead(404).end();
  return ready() ? res.writeHead(200).end('ready') : res.writeHead(503).end('unavailable');
}).listen(config.port);

function shutdown(code: number, reason: string) {
  if (stopping) return;
  stopping = true;
  console.log('[Pulsify]', reason);
  server.close();
  setTimeout(() => process.exit(code), 9000).unref();
  void client.destroy().finally(() => process.exit(code));
}
process.once('exit', release);
process.once('SIGINT', () => shutdown(0, 'Stopping'));
process.once('SIGTERM', () => shutdown(0, 'Stopping'));
client.on(Events.Error, (err) => console.error('[Discord]', err.message));

client.login(config.token).catch((err) => {
  const hint = /disallowed intents/i.test(err.message)
    ? 'enable Server Members Intent and Message Content Intent in the Developer Portal (Bot page)'
    : 'check DISCORD_TOKEN';
  console.error(`[Discord Bot] Login failed — ${hint}:`, err.message);
  process.exit(1);
});
