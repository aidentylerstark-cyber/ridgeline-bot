import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  MessageFlags,
  SlashCommandBuilder,
  StringSelectMenuBuilder,
  type ButtonInteraction,
  type ChatInputCommandInteraction,
  type Guild,
  type StringSelectMenuInteraction,
} from 'discord.js';
import { BANNER_URL, bannerFile } from './assets.js';
import { brand } from './config.js';
import { cardMessage, linkRooms } from './cards.js';
import { FAQ, faqReply } from './faq.js';
import { composeModal } from './mail.js';
import { chartCard, musicMessage, radio, releases } from './feeds.js';
import { addRoleControls } from './role-requests.js';

export const communityCommands = [
  new SlashCommandBuilder().setName('help').setDescription('Your private Pulsify guide and help menu'),
  new SlashCommandBuilder().setName('radio').setDescription('See what is playing on Station 327'),
  new SlashCommandBuilder().setName('charts').setDescription('See the latest completed Pulsify 10'),
  new SlashCommandBuilder().setName('releases').setDescription('Browse recent singles, EPs and albums'),
  new SlashCommandBuilder().setName('verify').setDescription('Request Artist or Partner verification for staff review'),
  new SlashCommandBuilder()
    .setName('book')
    .setDescription('Send a booking enquiry or go to the artist’s booking page')
    .addStringOption((o) => o.setName('artist').setDescription('Artist page slug, for example aiden').setMaxLength(100)),
  new SlashCommandBuilder().setName('promote').setDescription('Request a placement, stream ad or campaign through Pulsify Mail'),
];
export const helpTopics = 'guide:topics';
export const guideTopic = 'Pick genres, request verification or employee access, book an artist, request promotion and get help.';

export function guide(guild: Guild | null, banner = false) {
  const panel = new ContainerBuilder().setAccentColor(brand.color);
  if (banner)
    panel.addMediaGalleryComponents((g) => g.addItems((item) => item.setURL(BANNER_URL).setDescription('Pulsify · The Sound of Los Santos')));
  panel.addTextDisplayComponents((t) =>
    t.setContent(
      linkRooms(
        '## Welcome to Pulsify\nRead #house-rules, set your character name as your nickname and introduce yourself in #the-lobby. Share photos in #the-gallery. Try `/radio`, `/charts` or `/releases` to hear what’s new.',
        guild,
      ),
    ),
  );
  addRoleControls(panel)
    .addTextDisplayComponents((t) => t.setContent('### Bookings & promotion\nSend a private enquiry to the business desk.'))
    .addActionRowComponents((row: ActionRowBuilder<ButtonBuilder>) =>
      row.addComponents(
        new ButtonBuilder().setCustomId('guide:book').setLabel('Book an artist').setStyle(ButtonStyle.Success),
        new ButtonBuilder().setCustomId('guide:promote').setLabel('Request promotion').setStyle(ButtonStyle.Secondary),
      ),
    )
    .addTextDisplayComponents((t) =>
      t.setContent(
        linkRooms(
          '### Help & FAQs\nPick a topic for a private answer or contact the team in #pulsify-mail. Keep real personal details out of Discord.',
          guild,
        ),
      ),
    )
    .addActionRowComponents((row: ActionRowBuilder<StringSelectMenuBuilder>) =>
      row.addComponents(
        new StringSelectMenuBuilder()
          .setCustomId(helpTopics)
          .setPlaceholder('Choose a help topic')
          .addOptions(FAQ.slice(0, 25).map((f) => ({ label: f.question, value: f.id }))),
      ),
    );
  return {
    components: [panel],
    files: banner ? [bannerFile()] : [],
    flags: MessageFlags.IsComponentsV2 as const,
    allowedMentions: { parse: [] as never[] },
  };
}

export async function helpSelection(i: StringSelectMenuInteraction) {
  const entry = FAQ.find((f) => f.id === i.values[0]);
  const panel = entry ? faqReply(entry, i.guild) : guide(i.guild);
  await i.reply({ ...panel, flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral });
}

export async function communityAction(i: ChatInputCommandInteraction | ButtonInteraction, key: string) {
  if (key === 'promote') return void (await i.showModal(composeModal('Promotion')));
  if (key === 'book') {
    const slug = i.isChatInputCommand() ? i.options.getString('artist')?.toLowerCase().trim() : undefined;
    if (!slug) return void (await i.showModal(composeModal('Booking')));
    if (!/^[a-z0-9-]+$/.test(slug))
      return void (await i.reply({
        content: 'Enter an artist slug such as aiden, or leave it blank to contact the desk.',
        flags: MessageFlags.Ephemeral,
      }));
    return void (await i.reply({
      content:
        '[Check artist booking availability](' + brand.links.website + '/book/' + slug + ') · Run `/book` without an artist to contact Pulsify.',
      flags: MessageFlags.Ephemeral,
    }));
  }
  if (key === 'verify' || key === 'help') {
    const panel = guide(i.guild);
    return void (await i.reply({ ...panel, flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral }));
  }
  if (!['radio', 'charts', 'releases'].includes(key))
    return void (await i.reply({ content: 'Use /help to open the guide.', flags: MessageFlags.Ephemeral }));
  await i.deferReply({ flags: MessageFlags.Ephemeral });
  const payload =
    key === 'releases'
      ? cardMessage({
          color: brand.color,
          title: 'Out now',
          description:
            (await releases())
              .slice(0, 8)
              .map((i) => i.line)
              .join('\n') || 'No releases yet.',
        })
      : await musicMessage(key === 'radio' ? await radio() : await chartCard(), i.appPermissions?.has('AttachFiles') ?? true);
  await i.editReply({ components: payload.components, files: payload.files, flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } });
}
