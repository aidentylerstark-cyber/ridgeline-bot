import {
  ChannelType,
  ComponentType,
  PermissionFlagsBits as V,
  PermissionsBitField,
  Routes,
  type APIChannel,
  type APIMessage,
  type APIRole,
  type APIUser,
  type REST,
  type RESTGetAPIChannelMessagesPinsResult,
} from 'discord.js';
import { categoryNameOf, slugOf } from '../rooms.js';

function hasGuide(message: Pick<APIMessage, 'components'>) {
  const controls =
    message.components
      ?.flatMap((part) => {
        if (part.type === ComponentType.Container) return part.components.filter((item) => item.type === ComponentType.ActionRow);
        return part.type === ComponentType.ActionRow ? [part] : [];
      })
      .flatMap((row) => row.components)
      .filter((c) => !c.disabled) ?? [];
  const genres = controls.find((c) => c.type === ComponentType.StringSelect && c.custom_id === 'roles:genres');
  const requests = controls.find((c) => c.type === ComponentType.StringSelect && c.custom_id === 'roles:request');
  return (
    genres?.type === ComponentType.StringSelect &&
    genres.options.length > 0 &&
    requests?.type === ComponentType.StringSelect &&
    ['artist', 'partner', 'employee', 'partnerstaff'].every((key) => requests.options.some((o) => o.value === key)) &&
    controls.some((c) => c.type === ComponentType.StringSelect && c.custom_id === 'guide:topics' && c.options.length > 0) &&
    ['guide:book', 'guide:promote'].every((key) => controls.some((c) => c.type === ComponentType.Button && 'custom_id' in c && c.custom_id === key))
  );
}

// HTTP monitors receive only a fixed service state. Detailed diagnostics stay in /status.
export type GuideHealth = 'ready' | 'unavailable' | 'layout' | 'access' | 'controls' | 'duplicate' | 'discord';
class FrontDeskIssue extends Error {
  constructor(
    message: string,
    readonly health: GuideHealth = 'unavailable',
  ) {
    super(message);
  }
}

// Read fresh Discord state, independently of the worker's cache and migration checkpoint.
// Only the public guide's pins are read. No message content or member data is logged.
export async function checkFrontDesk(rest: Pick<REST, 'get'>, guildId: string) {
  const bot = (await rest.get(Routes.user())) as APIUser;
  const channels = (await rest.get(Routes.guildChannels(guildId))) as APIChannel[];
  const roles = (await rest.get(Routes.guildRoles(guildId))) as APIRole[];
  const everyone = roles.find((role) => role.id === guildId);
  if (!everyone || !bot.bot) throw new FrontDeskIssue('Cannot verify guild permissions');
  const rooms = channels.filter((c) => c.type === ChannelType.GuildText);
  const guides = rooms.filter((c) => slugOf(c.name) === 'start-here');
  const guide = guides[0];
  if (
    guides.length !== 1 ||
    !channels.some((c) => c.type === ChannelType.GuildCategory && c.id === guide.parent_id && categoryNameOf(c.name) === 'FRONT DESK')
  )
    throw new FrontDeskIssue('Expected one Start Here in FRONT DESK', 'layout');
  const permissions = (room: typeof guide) => {
    const rule = room.permission_overwrites?.find((o) => o.id === guildId);
    return new PermissionsBitField(BigInt(everyone.permissions)).remove(BigInt(rule?.deny ?? 0)).add(BigInt(rule?.allow ?? 0));
  };
  if (!permissions(guide).has([V.ViewChannel, V.ReadMessageHistory])) throw new FrontDeskIssue('Guide is not readable by everyone', 'access');
  const pins = (await rest.get(Routes.channelMessagesPins(guide.id))) as RESTGetAPIChannelMessagesPinsResult;
  const matching = pins.items.filter(({ message }) => message.author.id === bot.id && !message.webhook_id && hasGuide(message));
  if (pins.has_more || matching.length !== 1) throw new FrontDeskIssue('Expected one complete bot guide in public pins', 'controls');
  for (const room of rooms) {
    const name = slugOf(room.name);
    if (name === 'role-request' || name === 'role-requests') {
      if (permissions(room).has(V.ViewChannel))
        throw new FrontDeskIssue(
          'Unexpected public role room — check #' + name + ' permissions',
          name === 'role-request' ? 'duplicate' : 'unavailable',
        );
    }
  }
}

// Return only fixed diagnostics, never raw Discord errors or message content.
export async function liveGuideStatus(rest: Pick<REST, 'get'>, guildId: string): Promise<{ ok: boolean; text: string; health: GuideHealth }> {
  try {
    await checkFrontDesk(rest, guildId);
    return { ok: true, health: 'ready', text: 'Verified one public #start-here with all five controls and no public role room.' };
  } catch (error) {
    if (error instanceof FrontDeskIssue) return { ok: false, health: error.health, text: error.message };
    const code = error && typeof error === 'object' && 'code' in error && typeof error.code === 'number' ? ' (Discord ' + error.code + ')' : '';
    return { ok: false, health: 'discord', text: 'Unable to read live channel permissions or guide pins' + code };
  }
}
