import { leader } from './access.js';
import { download } from './download.js';
import {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  ContainerBuilder,
  FileUploadBuilder,
  LabelBuilder,
  MessageFlags,
  ModalBuilder,
  PermissionFlagsBits,
  SeparatorSpacingSize,
  TextInputBuilder,
  TextInputStyle,
  type ChatInputCommandInteraction,
  type Guild,
  type GuildMember,
  type ModalSubmitInteraction,
  type TextChannel,
} from 'discord.js';
import { brand } from './config.js';
import { ICON_URL, iconFile } from './assets.js';
import { findCategory, findRoom, roomLabel } from './rooms.js';
import { linkRooms } from './cards.js';

/**
 * #site-updates on FRONT DESK: what is new on pulsify.world. Read-only for members; leadership writes an
 * update with /update (a form: headline, what's new, optional link and image) and the bot posts it as a card.
 */
export const UPDATES_ROOM = 'site-updates';
export const UPDATE_MODAL = 'update:post';
const CATEGORY = 'FRONT DESK';
const TOPIC = `What's new on pulsify.world: features, fixes and changes, posted by ${brand.name}. Read-only.`;
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

/** Who posts updates: verified leadership. */
const canPost = (member: GuildMember | undefined) => Boolean(member && leader(member));

export function updatesRoom(guild: Guild): TextChannel | undefined {
  const room = findRoom(guild, UPDATES_ROOM);
  return room?.type === ChannelType.GuildText ? room : undefined;
}

/** The room, created read-only under FRONT DESK if it isn't there yet. An existing room is left as it is. */
export async function ensureUpdatesRoom(guild: Guild): Promise<TextChannel> {
  const existing = updatesRoom(guild);
  if (existing) return existing;
  const V = PermissionFlagsBits;
  const room = await guild.channels.create({
    name: roomLabel(UPDATES_ROOM),
    type: ChannelType.GuildText,
    parent: findCategory(guild, CATEGORY)?.id,
    topic: TOPIC,
    permissionOverwrites: [
      {
        id: guild.id,
        allow: [V.ViewChannel, V.ReadMessageHistory, V.AddReactions],
        deny: [V.SendMessages, V.CreatePublicThreads, V.CreatePrivateThreads],
      },
      { id: guild.client.user.id, allow: [V.ViewChannel, V.ReadMessageHistory, V.SendMessages, V.EmbedLinks, V.AttachFiles, V.ManageMessages] },
    ],
    reason: 'Site updates room',
  });
  console.log(`[Pulsify] Created #${room.name}`);
  return room;
}

function updateModal(): ModalBuilder {
  return new ModalBuilder()
    .setCustomId(UPDATE_MODAL)
    .setTitle('Post a site update')
    .addLabelComponents(
      new LabelBuilder()
        .setLabel('Headline')
        .setTextInputComponent(
          new TextInputBuilder()
            .setCustomId('title')
            .setStyle(TextInputStyle.Short)
            .setMaxLength(100)
            .setRequired(true)
            .setPlaceholder('e.g. Playlists are here'),
        ),
      new LabelBuilder()
        .setLabel("What's new")
        .setDescription('Markdown works: **bold**, - lists, #room names.')
        .setTextInputComponent(new TextInputBuilder().setCustomId('body').setStyle(TextInputStyle.Paragraph).setMaxLength(3000).setRequired(true)),
      new LabelBuilder()
        .setLabel('Link')
        .setDescription(`Optional: the page to send people to. Adds a "See it" button.`)
        .setTextInputComponent(
          new TextInputBuilder()
            .setCustomId('link')
            .setStyle(TextInputStyle.Short)
            .setMaxLength(300)
            .setRequired(false)
            .setPlaceholder(brand.links.website),
        ),
      new LabelBuilder()
        .setLabel('Image')
        .setDescription('Optional: one screenshot or picture, up to 8 MB')
        .setFileUploadComponent(new FileUploadBuilder().setCustomId('image').setMinValues(0).setMaxValues(1).setRequired(false)),
    );
}

/** `/update`: open the form. */
export async function handleUpdateCommand(interaction: ChatInputCommandInteraction): Promise<void> {
  const member = interaction.guild?.members.cache.get(interaction.user.id);
  if (!canPost(member)) {
    await interaction.reply({ content: 'Only Pulsify leadership can post site updates.', flags: MessageFlags.Ephemeral });
    return;
  }
  await interaction.showModal(updateModal());
}

/** A full https link from what was typed ("pulsify.world/charts" works too); undefined when it isn't one. */
function linkFrom(text: string): string | undefined {
  try {
    const url = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`);
    return url.protocol === 'https:' && url.hostname.includes('.') ? url.toString() : undefined;
  } catch {
    return undefined;
  }
}

/** The form came back: post the card in #site-updates. */
export async function handleUpdateSubmit(interaction: ModalSubmitInteraction): Promise<void> {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const guild = interaction.guild;
  const member = await guild?.members.fetch({ user: interaction.user.id, force: true }).catch(() => undefined);
  if (!guild || !canPost(member)) return void (await interaction.editReply('Only Pulsify leadership can post site updates.'));

  const title = interaction.fields.getTextInputValue('title').trim();
  const body = interaction.fields.getTextInputValue('body').trim();
  const typedLink = interaction.fields.getTextInputValue('link').trim();
  const link = typedLink ? linkFrom(typedLink) : undefined;
  // Nothing is posted on a bad link or image, so the text is handed back to paste into a new form.
  const tryAgain = (problem: string) =>
    interaction.editReply({
      content: problem + ' Your draft is attached.',
      files: [new AttachmentBuilder(Buffer.from([title, body, typedLink].join('\n\n')), { name: 'draft.txt' })],
      allowedMentions: { parse: [] },
    });
  if (typedLink && !link)
    return void (await tryAgain(`\`${typedLink.slice(0, 100)}\` isn't a link I can use; it should look like \`${brand.links.website}/charts\`.`));

  const files = [iconFile()];
  let image: string | undefined;
  const upload = interaction.fields.getUploadedFiles('image', false)?.first();
  if (upload) {
    if (!upload.contentType?.startsWith('image/')) return void (await tryAgain('That attachment is not an image.'));
    if (upload.size > MAX_IMAGE_BYTES) return void (await tryAgain('That image is over 8 MB.'));
    const res = await download(upload.url).catch(() => undefined);
    if (!res) return void (await tryAgain("The image couldn't be read."));
    image = `update-${upload.name.replace(/[^\w.-]/g, '_')}`;
    files.push(new AttachmentBuilder(res, { name: image }));
  }

  const container = new ContainerBuilder()
    .setAccentColor(brand.color)
    .addSectionComponents((s) =>
      s
        .addTextDisplayComponents((t) => t.setContent(`-# 🆕 Site update · pulsify.world\n## ${title}`))
        .setThumbnailAccessory((th) => th.setURL(ICON_URL)),
    )
    .addSeparatorComponents((s) => s.setDivider(true).setSpacing(SeparatorSpacingSize.Small))
    .addTextDisplayComponents((t) => t.setContent(linkRooms(body, guild)));
  if (image) container.addMediaGalleryComponents((g) => g.addItems((i) => i.setURL(`attachment://${image}`).setDescription(title)));
  if (link) {
    container.addActionRowComponents((row: ActionRowBuilder<ButtonBuilder>) =>
      row.addComponents(new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel('See it').setURL(link)),
    );
  }
  container.addTextDisplayComponents((t) =>
    t.setContent(`-# Posted by ${member!.displayName} · <t:${Math.floor(Date.now() / 1000)}:D> · ${brand.name}`),
  );

  try {
    const room = updatesRoom(guild);
    if (!room) return void (await tryAgain('The site updates room needs setup.'));
    const post = await room.send({ components: [container], files, flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } });
    await interaction.editReply(`Posted in ${room}: ${post.url}`);
  } catch (err) {
    console.error('[Discord Bot] Site update failed to post:', err instanceof Error ? err.name : 'unknown error');
    await tryAgain("The update couldn't be posted just now.");
  }
}
