import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  MessageFlags,
  SlashCommandBuilder,
  StringSelectMenuBuilder,
  type ButtonInteraction,
  type ChatInputCommandInteraction,
  type Guild,
  type StringSelectMenuInteraction,
} from 'discord.js';
import { brand } from './config.js';
import { cardMessage, linkRooms } from './cards.js';
import { FAQ, faqReply } from './faq.js';
import { composeModal } from './mail.js';
import { chartCard, musicMessage, radio, releases } from './feeds.js';
import { rolePanelMessage } from './role-requests.js';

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
export function guideButtons() {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    ...[
      ['help', 'Start here'],
      ['verify', 'Get verified'],
      ['book', 'Bookings'],
      ['promote', 'Promotion'],
    ].map(([key, label]) =>
      new ButtonBuilder()
        .setCustomId('guide:' + key)
        .setLabel(label)
        .setStyle(key === 'help' ? ButtonStyle.Success : ButtonStyle.Secondary),
    ),
  );
}

export function guide(guild: Guild | null) {
  const panel = cardMessage({
    color: brand.color,
    eyebrow: 'Pulsify · Los Santos',
    title: 'Start here',
    description: linkRooms(
      [
        '**1. Get settled**  Read #house-rules and set your character name as your server nickname.',
        '**2. Pick your sound**  Choose genres in #role-request and say hello in #the-lobby.',
        '**3. Listen**  Try `/radio`, `/charts` or `/releases` for music from the city.',
        '**Artists and businesses**  Use the buttons below for verification, bookings or promotion. Staff review requests before approval.',
        '**Need help?**  Pick a topic below or write to a desk in #pulsify-mail. Keep real personal details out of Discord.',
      ].join('\n\n'),
      guild,
    ),
  });
  const topics = new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId(helpTopics)
      .setPlaceholder('Choose a help topic')
      .addOptions(FAQ.slice(0, 25).map((f) => ({ label: f.question, value: f.id }))),
  );
  return { ...panel, components: [...panel.components!, guideButtons(), topics] };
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
    const panel = key === 'verify' ? rolePanelMessage() : guide(i.guild);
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
