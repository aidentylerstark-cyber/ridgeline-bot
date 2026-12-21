import { holds, leader, privateAccess, privateRoom, roleFor, staffed } from './access.js';
import { allocate, read, save, serial } from './state.js';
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
  StringSelectMenuBuilder,
  TextInputBuilder,
  TextInputStyle,
  type Attachment,
  type ButtonInteraction,
  type Guild,
  type GuildMember,
  type Message,
  type MessageCreateOptions,
  type ModalSubmitInteraction,
  type Role,
  type TextChannel,
} from 'discord.js';
import { LEADERSHIP_ROLES, brand } from './config.js';
import { ICON_URL, iconFile } from './assets.js';
import { ARROW, findCategory } from './rooms.js';
import { cardMessage } from './cards.js';

/**
 * Pulsify Mail: tickets that read like email. A member composes a message to a department address;
 * the bot opens a private conversation room under PULSIFY MAIL, styled as an email thread, and archives
 * an email-style transcript to #mail-archive when it is closed.
 */
export const MAIL_ROOM = 'pulsify-mail';
export const ARCHIVE_ROOM = 'mail-archive';
export const MAIL_CATEGORY = 'PULSIFY MAIL';
export const MAIL_PREFIX = 'mail:';
const COMPOSE_BUTTON = 'mail:compose';
const COMPOSE_MODAL = 'mail:compose:submit';
const REPLY_BUTTON = 'mail:reply';
const REPLY_MODAL = 'mail:reply:submit';
const CLOSE_BUTTON = 'mail:close';
const CLOSE_MODAL = 'mail:close:submit';

const MAX_OPEN_PER_MEMBER = 3;
const MAX_FILE_BYTES = 8 * 1024 * 1024;
const INBOUND_COLOR = 0x8a9a90;

interface Department {
  name: string;
  address: string;
  blurb: string;
  /** Roles (besides leadership, who see everything) that read and answer this desk. */
  roles: string[];
  /** First-line reviewers when the desk is staffed. */
  notify: string[];
}

export const DEPARTMENTS: Record<string, Department> = {
  support: {
    name: 'Support',
    address: 'support@pulsify.world',
    blurb: 'Help with pulsify.world or this server',
    roles: ['Moderator'],
    notify: ['Moderator'],
  },
  artists: {
    name: 'Artist Relations',
    address: 'artists@pulsify.world',
    blurb: 'Artist pages, releases, drops and verification',
    roles: ['Moderator', 'Pulsify Employee'],
    notify: ['Pulsify Employee'],
  },
  merch: {
    name: 'Merch Shops',
    address: 'merch@pulsify.world',
    blurb: 'Opening or running a custom merch shop',
    roles: ['Pulsify Employee'],
    notify: ['Pulsify Employee'],
  },
  business: {
    name: 'Business',
    address: 'business@pulsify.world',
    blurb: 'Bookings, front-page placements and stream ads',
    roles: ['Pulsify Employee'],
    notify: ['Pulsify Employee'],
  },
  management: {
    name: 'Management',
    address: 'management@pulsify.world',
    blurb: 'Anything for the CEO, COO and President',
    roles: [],
    notify: LEADERSHIP_ROLES,
  },
};

interface Ticket {
  number: number;
  dept: string;
  openerId: string;
  subject: string;
}

const pad = (n: number) => String(n).padStart(4, '0');
const META = (t: Ticket) => `[mail:${pad(t.number)}:${t.dept}:${t.openerId}]`;

function readTicket(channel: TextChannel): Ticket | null {
  // The tag is always last in the topic; anchoring it means a subject typed to look like one is never read.
  const m = channel.topic?.match(/\[mail:(\d+):(\w+):(\d+)\]$/);
  if (!m || !DEPARTMENTS[m[2]]) return null;
  const subject = channel.topic?.match(/Subject: (.+?) · From: /)?.[1] ?? '(no subject)';
  return { number: Number(m[1]), dept: m[2], openerId: m[3], subject };
}

const rolesNamed = (guild: Guild, names: string[]) => names.map((n) => roleFor(guild, n)).filter((r): r is Role => Boolean(r));

function isStaffFor(member: GuildMember, dept: string): boolean {
  if (leader(member)) return true;
  return DEPARTMENTS[dept].roles.some((name) => holds(member, name));
}

const mailCategory = (guild: Guild) => findCategory(guild, MAIL_CATEGORY);
const openTickets = (guild: Guild) =>
  guild.channels.cache.filter(
    (c): c is TextChannel => c.type === ChannelType.GuildText && c.parentId === mailCategory(guild)?.id && Boolean(readTicket(c)),
  );

function deskRoute(guild: Guild, dept: Department) {
  const active = dept.notify.filter((name) => staffed(guild, name));
  return active.length && dept.roles.length ? active.join(' and ') : 'Leadership';
}

export function mailQueue(guild: Guild) {
  const tickets = openTickets(guild).sort((a, b) => readTicket(a)!.number - readTicket(b)!.number);
  const lines = ['**Open mail** · ' + tickets.size];
  for (const room of tickets.values()) {
    const ticket = readTicket(room)!;
    const dept = DEPARTMENTS[ticket.dept];
    if (!privateAccess(room, dept.roles, ticket.openerId)) {
      lines.push('Check permissions for mail #' + pad(ticket.number));
    } else {
      lines.push('<#' + room.id + '> · ' + dept.name + ' · ' + deskRoute(guild, dept));
    }
    if (lines.length === 21 && tickets.size > 20) {
      lines.push('Showing the oldest 20. See PULSIFY MAIL for the rest.');
      break;
    }
  }
  return lines.join('\n');
}

async function nextNumber(guild: Guild) {
  let floor = 0;
  if (read<number>('mail:counter') === undefined) {
    for (const c of openTickets(guild).values()) floor = Math.max(floor, readTicket(c)!.number);
    const archive = privateRoom(guild, ARCHIVE_ROOM);
    if (!archive) throw new Error('A restricted mail archive is required');
    let before: string | undefined;
    for (;;) {
      const page = await archive.messages.fetch({ limit: 100, before });
      for (const m of page.values()) {
        if (m.author.id !== guild.client.user.id) continue;
        const text = m.embeds[0]?.title ?? JSON.stringify(m.components);
        const number = text.match(/Pulsify Mail #(\d{1,12})/)?.[1];
        if (number) floor = Math.max(floor, Number(number));
      }
      if (page.size < 100) break;
      before = page.lastKey();
    }
  }
  return allocate('mail:counter', floor);
}

/** Re-upload a sender's attachments so they live with the conversation. */
async function carryFiles(files: ReadonlyMap<string, Attachment> | null | undefined): Promise<AttachmentBuilder[]> {
  const out: AttachmentBuilder[] = [];
  for (const file of files?.values() ?? []) {
    if (file.size > MAX_FILE_BYTES) throw new Error('Attachment exceeds 8 MiB');
    const name = out.length + 1 + '-' + file.name.replace(/[^\w.-]/g, '_');
    out.push(new AttachmentBuilder(await download(file.url), { name }));
  }
  return out;
}

const actionRow = () =>
  new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId(REPLY_BUTTON).setStyle(ButtonStyle.Primary).setLabel('Reply').setEmoji('↩️'),
    new ButtonBuilder().setCustomId(CLOSE_BUTTON).setStyle(ButtonStyle.Secondary).setLabel('Close conversation').setEmoji('🔒'),
  );

interface Email {
  from: string;
  to: string;
  subject: string;
  body: string;
  outbound: boolean;
  files: AttachmentBuilder[];
  signature?: string;
  headline: string;
}

/** One email in a conversation: header block, body, attachments, and the Reply / Close buttons. */
function emailMessage(email: Email, mentions: { users?: string[]; desk?: string } = {}): MessageCreateOptions {
  const container = new ContainerBuilder()
    .setAccentColor(email.outbound ? brand.color : INBOUND_COLOR)
    .addTextDisplayComponents((t) => t.setContent(`-# ${email.headline}`))
    .addTextDisplayComponents((t) =>
      t.setContent(
        `**From:** ${email.from}\n` +
          `**To:** ${email.to}\n` +
          `**Subject:** ${email.subject}\n` +
          `**Date:** <t:${Math.floor(Date.now() / 1000)}:F>`,
      ),
    )
    .addSeparatorComponents((s) => s.setDivider(true).setSpacing(SeparatorSpacingSize.Small))
    .addTextDisplayComponents((t) => t.setContent(email.body + (email.signature ? `\n\n${email.signature}` : '')));

  const images = email.files.filter((f) => /\.(png|jpe?g|gif|webp)$/i.test(f.name ?? ''));
  const others = email.files.filter((f) => !images.includes(f));
  if (images.length)
    container.addMediaGalleryComponents((g) => g.addItems(...images.map((f) => (item: any) => item.setURL(`attachment://${f.name}`))));
  for (const f of others) container.addFileComponents((file) => file.setURL(`attachment://${f.name}`));

  container.addActionRowComponents(actionRow());
  const mentionLine = mentions.desk ?? mentions.users?.map((id) => `<@${id}>`).join(' ');
  return {
    components: mentionLine
      ? [new ContainerBuilder().addTextDisplayComponents((t) => t.setContent(`-# 📨 New mail for ${mentionLine}`)), container]
      : [container],
    files: email.files,
    flags: MessageFlags.IsComponentsV2 | (mentions.desk ? MessageFlags.SuppressNotifications : 0),
    allowedMentions: { users: mentions.users ?? [], roles: [] },
  };
}

const memberAddress = (member: GuildMember) => `**${member.displayName}** (@${member.user.username})`;
const deskAddress = (dept: Department) => `**Pulsify ${dept.name}** <${dept.address}>`;

/** The pinned inbox panel in #pulsify-mail. */
export function mailPanelMessage(): MessageCreateOptions {
  const container = new ContainerBuilder()
    .setAccentColor(brand.color)
    .addSectionComponents((s) =>
      s
        .addTextDisplayComponents((t) =>
          t.setContent(
            '## 📧 Pulsify Mail\n' +
              'Write to the right desk at Pulsify and the conversation opens with that team. Leadership and server administrators can also read it. Closed mail is restricted to them. ' +
              'Replies land right here in the server, like an inbox.',
          ),
        )
        .setThumbnailAccessory((th) => th.setURL(ICON_URL).setDescription('Pulsify')),
    )
    .addSeparatorComponents((s) => s.setDivider(true).setSpacing(SeparatorSpacingSize.Small))
    .addTextDisplayComponents((t) =>
      t.setContent(
        '**Our desks**\n' +
          Object.values(DEPARTMENTS)
            .map((d) => `\`${d.address}\` · ${d.blurb}`)
            .join('\n') +
          `\n\nPress **Compose**, pick who it's to, add a subject and your message, and attach a file if you need to. ` +
          `Prefer the phone? Call Pulsify on **${brand.phone}**.`,
      ),
    )
    .addActionRowComponents((row: ActionRowBuilder<ButtonBuilder>) =>
      row.addComponents(new ButtonBuilder().setCustomId(COMPOSE_BUTTON).setStyle(ButtonStyle.Success).setLabel('Compose').setEmoji('✉️')),
    )
    .addTextDisplayComponents((t) => t.setContent(`-# ${brand.footer}`));
  return { components: [container], files: [iconFile()], flags: MessageFlags.IsComponentsV2 };
}

export function composeModal(subject?: string): ModalBuilder {
  return new ModalBuilder()
    .setCustomId(COMPOSE_MODAL)
    .setTitle(subject ?? 'New message · Pulsify Mail')
    .addLabelComponents(
      new LabelBuilder().setLabel('To').setStringSelectMenuComponent(
        new StringSelectMenuBuilder()
          .setCustomId('to')
          .setPlaceholder('Choose a desk')
          .setRequired(true)
          .addOptions(
            Object.entries(DEPARTMENTS).map(([key, d]) => ({
              label: `${d.name} · ${d.address}`,
              value: key,
              description: d.blurb,
              default: !!subject && key === 'business',
            })),
          ),
      ),
      new LabelBuilder()
        .setLabel('Subject')
        .setTextInputComponent(
          new TextInputBuilder(subject ? { value: subject + ' · ' } : {})
            .setCustomId('subject')
            .setStyle(TextInputStyle.Short)
            .setMaxLength(80)
            .setRequired(true)
            .setPlaceholder('e.g. Booking an artist for Friday night'),
        ),
      new LabelBuilder().setLabel('Message').setTextInputComponent(
        new TextInputBuilder()
          .setCustomId('body')
          .setStyle(TextInputStyle.Paragraph)
          .setMaxLength(2000)
          .setRequired(true)
          .setPlaceholder(
            subject === 'Booking'
              ? 'Artist or act, event, date and time zone, venue, budget and contact'
              : subject
                ? 'Business or artist, link, placement, dates, budget and contact'
                : 'How can we help?',
          ),
      ),
      new LabelBuilder()
        .setLabel('Attachment')
        .setDescription('Optional: up to 3 files, 8 MB each')
        .setFileUploadComponent(new FileUploadBuilder().setCustomId('files').setMinValues(0).setMaxValues(3).setRequired(false)),
    );
}

function replyModal(subject: string): ModalBuilder {
  return new ModalBuilder()
    .setCustomId(REPLY_MODAL)
    .setTitle(`Re: ${subject}`.slice(0, 45))
    .addLabelComponents(
      new LabelBuilder()
        .setLabel('Message')
        .setTextInputComponent(new TextInputBuilder().setCustomId('body').setStyle(TextInputStyle.Paragraph).setMaxLength(2000).setRequired(true)),
      new LabelBuilder()
        .setLabel('Attachment')
        .setDescription('Optional: up to 3 files, 8 MB each')
        .setFileUploadComponent(new FileUploadBuilder().setCustomId('files').setMinValues(0).setMaxValues(3).setRequired(false)),
    );
}

function closeModal(): ModalBuilder {
  return new ModalBuilder()
    .setCustomId(CLOSE_MODAL)
    .setTitle('Close this conversation')
    .addLabelComponents(
      new LabelBuilder()
        .setLabel('Closing note')
        .setDescription('Optional. Saved for leadership and server administrators.')
        .setTextInputComponent(new TextInputBuilder().setCustomId('note').setStyle(TextInputStyle.Paragraph).setMaxLength(500).setRequired(false)),
    );
}

export async function handleMailButton(interaction: ButtonInteraction): Promise<void> {
  const member = interaction.member as GuildMember | null;
  if (!member || !interaction.guild) return;

  if (interaction.customId === COMPOSE_BUTTON) {
    const mine = openTickets(interaction.guild).filter((c) => readTicket(c)?.openerId === member.id);
    if (mine.size >= MAX_OPEN_PER_MEMBER) {
      await interaction.reply({
        content: `You already have ${mine.size} open conversations: ${mine.map((c) => `${c}`).join(', ')}. Close one before starting another.`,
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    await interaction.showModal(composeModal());
    return;
  }

  const channel = interaction.channel as TextChannel | null;
  const ticket = channel ? readTicket(channel) : null;
  if (!ticket) {
    await interaction.reply({ content: 'This conversation is no longer open.', flags: MessageFlags.Ephemeral });
    return;
  }
  if (member.id !== ticket.openerId && !isStaffFor(member, ticket.dept)) {
    await interaction.reply({ content: 'Only the sender and the desk can use this conversation.', flags: MessageFlags.Ephemeral });
    return;
  }
  if (interaction.customId === REPLY_BUTTON) return void (await interaction.showModal(replyModal(ticket.subject)));
  if (interaction.customId === CLOSE_BUTTON) return void (await interaction.showModal(closeModal()));
  await interaction.reply({ content: "That button isn't active any more.", flags: MessageFlags.Ephemeral });
}

export async function handleMailModal(interaction: ModalSubmitInteraction): Promise<void> {
  if ([COMPOSE_MODAL, REPLY_MODAL, CLOSE_MODAL].includes(interaction.customId)) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    if (!interaction.guild || !interaction.inCachedGuild()) return void (await interaction.editReply('Use this in Pulsify.'));
    if (interaction.customId === COMPOSE_MODAL) return serial('compose:' + interaction.user.id, () => compose(interaction));
    return serial('ticket:' + interaction.channelId, async () => {
      const guild = interaction.guild!;
      const room = await guild.channels.fetch(interaction.channelId!, { force: true });
      const member = await guild.members.fetch({ user: interaction.user.id, force: true });
      const ticket = room?.type === ChannelType.GuildText ? readTicket(room) : null;
      if (
        !ticket ||
        room?.type !== ChannelType.GuildText ||
        room.parentId !== mailCategory(guild)?.id ||
        !room.permissionsFor(member).has(PermissionFlagsBits.ViewChannel) ||
        !privateAccess(room, DEPARTMENTS[ticket.dept].roles, ticket.openerId) ||
        (member.id !== ticket.openerId && !isStaffFor(member, ticket.dept))
      ) {
        await interaction.editReply('This conversation is closed or your access has changed.');
        return;
      }
      if (interaction.customId === CLOSE_MODAL) return close(interaction, member, room, ticket);
      return reply(interaction, member, room, ticket);
    });
  }
  await interaction.reply({ content: "That form isn't active any more.", flags: MessageFlags.Ephemeral });
}

/** Open a conversation room for `member` to `deptKey` and post their first email. */
export async function openConversation(
  member: GuildMember,
  deptKey: string,
  subject: string,
  body: string,
  files: AttachmentBuilder[] = [],
): Promise<TextChannel> {
  const guild = member.guild;
  const dept = DEPARTMENTS[deptKey];
  const category = mailCategory(guild);
  if (!dept || !category) throw new Error('Pulsify Mail is not set up');
  if (!body.trim() || !subject.replace(/[[\]]/g, '').trim()) throw new Error('Subject and message are required');
  if (rolesNamed(guild, dept.roles).length !== dept.roles.length) throw new Error('Desk roles are not configured');
  // Square brackets are the ticket tag's; keep them out of the subject.
  subject = subject.replace(/[[\]]/g, '');
  const ticket: Ticket = { number: await nextNumber(guild), dept: deptKey, openerId: member.id, subject };
  const V = PermissionFlagsBits;
  const participant = [V.ViewChannel, V.SendMessages, V.ReadMessageHistory, V.AttachFiles, V.EmbedLinks];
  const channel = await guild.channels.create({
    name: `✉️${ARROW}${pad(ticket.number)}`,
    type: ChannelType.GuildText,
    parent: category.id,
    topic: `Pulsify Mail #${pad(ticket.number)} · To: ${dept.address} · Subject: ${subject} · From: ${member.displayName} ${META(ticket)}`,
    permissionOverwrites: [
      { id: guild.id, deny: [V.ViewChannel] },
      { id: member.id, allow: participant },
      ...rolesNamed(guild, LEADERSHIP_ROLES).map((r) => ({ id: r.id, allow: participant })),
      ...rolesNamed(guild, dept.roles).map((r) => ({ id: r.id, allow: participant })),
      { id: guild.client.user.id, allow: [...participant, V.ManageChannels, V.ManageMessages] },
    ],
  });

  await channel.send(
    emailMessage(
      {
        headline: `📨 Pulsify Mail · #${pad(ticket.number)} · New conversation`,
        from: memberAddress(member),
        to: deskAddress(dept),
        subject,
        body,
        outbound: false,
        files,
      },
      { desk: deskRoute(guild, dept) },
    ),
  );
  await channel.send({
    components: [
      new ContainerBuilder().addTextDisplayComponents((t) =>
        t.setContent(
          `-# 🔐 Visible to you, Pulsify ${dept.name}, leadership and server administrators. Press **Reply** to write back, or just type here. ` +
            'Either side can close it with **Close conversation**; only leadership and server administrators can read closed mail.',
        ),
      ),
    ],
    flags: MessageFlags.IsComponentsV2 | MessageFlags.SuppressNotifications,
    allowedMentions: { parse: [] },
  });
  console.log(`[Pulsify] Mail #${pad(ticket.number)} to ${dept.address} from ${member.user.username}`);
  return channel;
}

async function compose(interaction: ModalSubmitInteraction): Promise<void> {
  const member = interaction.member as GuildMember;
  const guild = interaction.guild!;
  const deptKey = interaction.fields.getStringSelectValues('to')[0];
  const dept = DEPARTMENTS[deptKey];
  const category = mailCategory(guild);
  if (!dept || !category || !privateRoom(guild, ARCHIVE_ROOM)) {
    await interaction.editReply('Pulsify Mail is not set up yet. Ask a moderator.');
    return;
  }
  if (rolesNamed(guild, dept.roles).length !== dept.roles.length)
    return void (await interaction.editReply('This desk needs a role setup check. Please contact Management.'));
  const subject = interaction.fields.getTextInputValue('subject').trim();
  const body = interaction.fields.getTextInputValue('body').trim();
  // Checked again here: a form opened earlier, or on another device, gets past the button's check.
  const mine = openTickets(guild).filter((c) => readTicket(c)?.openerId === member.id);
  if (mine.size >= MAX_OPEN_PER_MEMBER) {
    await interaction.editReply(
      `You already have ${mine.size} open conversations: ${mine.map((c) => `${c}`).join(', ')}. Close one before starting another.`,
    );
    return;
  }

  try {
    const files = await carryFiles(interaction.fields.getUploadedFiles('files', false));
    const channel = await openConversation(member, deptKey, subject, body, files);
    await interaction.editReply(`Sent to **${dept.address}**. Your conversation is open in ${channel}.`);
  } catch (err) {
    console.error('[Discord Bot] Pulsify Mail compose failed:', err instanceof Error ? err.name : 'unknown error');
    await interaction.editReply("Your message couldn't be sent just now. Try again in a moment.");
  }
}

async function reply(interaction: ModalSubmitInteraction, member: GuildMember, channel: TextChannel, ticket: Ticket): Promise<void> {
  const dept = DEPARTMENTS[ticket.dept];
  const fromDesk = member.id !== ticket.openerId;
  const opener = await interaction.guild!.members.fetch(ticket.openerId).catch(() => undefined);

  try {
    const files = await carryFiles(interaction.fields.getUploadedFiles('files', false));
    await channel.send(
      emailMessage(
        {
          headline: `↩️ Pulsify Mail · #${pad(ticket.number)} · ${fromDesk ? `Reply from Pulsify ${dept.name}` : 'Reply'}`,
          from: fromDesk ? `**${member.displayName}** · Pulsify ${dept.name} <${dept.address}>` : memberAddress(member),
          to: fromDesk ? (opener ? memberAddress(opener) : 'the sender') : deskAddress(dept),
          subject: `Re: ${ticket.subject}`,
          body: interaction.fields.getTextInputValue('body').trim(),
          outbound: fromDesk,
          files,
          signature: fromDesk ? `— ${member.displayName}\n-# Pulsify ${dept.name} · ${dept.address} · ${brand.phone}` : undefined,
        },
        fromDesk ? { users: [ticket.openerId] } : { desk: deskRoute(interaction.guild!, dept) },
      ),
    );
    await interaction.editReply('Sent.');
  } catch (err) {
    console.error('[Discord Bot] Pulsify Mail reply failed:', err instanceof Error ? err.name : 'unknown error');
    await interaction.editReply("Your reply couldn't be sent just now. Try again in a moment.");
  }
}

/** Every text block inside a Components V2 message, flattened. */
function texts(message: Message): string {
  const out: string[] = [];
  const walk = (node: unknown) => {
    if (!node || typeof node !== 'object') return;
    const n = node as { content?: unknown; components?: unknown[]; items?: { media?: { url?: string } }[]; file?: { url?: string } };
    if (typeof n.content === 'string') out.push(n.content);
    n.items?.forEach((i) => i.media?.url && out.push(`[attachment] ${i.media.url}`));
    if (n.file?.url) out.push(`[attachment] ${n.file.url}`);
    n.components?.forEach(walk);
  };
  for (const c of message.components) {
    const block = c.toJSON();
    const first = 'components' in block ? block.components[0] : undefined;
    if (first && 'content' in first && first.content.startsWith('-# 📨 New mail for')) continue;
    walk(block);
  }
  return out.join('\n');
}

const plain = (text: string) =>
  text
    .replace(/<t:(\d+):\w>/g, (_, s) => new Date(Number(s) * 1000).toUTCString())
    .replace(/\*\*|__|^-# /gm, '')
    .trim();

export async function transcript(channel: TextChannel, ticket: Ticket): Promise<string> {
  const all: Message[] = [];
  let before: string | undefined;
  for (;;) {
    const page = await channel.messages.fetch({ limit: 100, before });
    all.push(...page.values());
    if (page.size < 100) break;
    before = page.last()!.id;
  }
  const dept = DEPARTMENTS[ticket.dept];
  const lines = [
    `PULSIFY MAIL · CONVERSATION #${pad(ticket.number)}`,
    `To: ${dept.address}`,
    `Subject: ${ticket.subject}`,
    `Exported: ${new Date().toUTCString()}`,
    '',
  ];
  for (const m of all.reverse()) {
    if (m.author.bot && m.flags.has(MessageFlags.IsComponentsV2)) {
      const text = plain(texts(m));
      if (text.startsWith('🔐')) continue;
      lines.push('─'.repeat(60), text, '');
    } else if (!m.author.bot) {
      const files = m.attachments.map((a) => `[attachment] ${a.url}`).join('\n');
      lines.push(`[${m.createdAt.toUTCString()}] ${m.member?.displayName ?? m.author.username}: ${m.content}${files ? `\n${files}` : ''}`, '');
    }
  }
  return lines.join('\n');
}

async function close(interaction: ModalSubmitInteraction, member: GuildMember, channel: TextChannel, ticket: Ticket) {
  const guild = channel.guild;
  const archive = privateRoom(guild, ARCHIVE_ROOM);
  if (!archive || archive.id === channel.id) {
    await interaction.editReply('No restricted archive is available. This conversation stays open. Ask leadership to check #mail-archive.');
    return;
  }

  const note = interaction.fields.getTextInputValue('note').trim();
  const dept = DEPARTMENTS[ticket.dept];
  const V = PermissionFlagsBits;
  const original = channel.permissionOverwrites.cache.map((o) => ({ id: o.id, type: o.type, allow: o.allow.bitfield, deny: o.deny.bitfield }));
  const blocked = V.SendMessages | V.CreatePublicThreads | V.CreatePrivateThreads | V.SendMessagesInThreads;
  const locked = original.map((o) => (o.id === guild.client.user.id ? o : { ...o, allow: o.allow & ~blocked, deny: o.deny | blocked }));
  const key = 'mail:archive:' + channel.id;
  let frozen = false;
  let closed = false;
  try {
    await channel.permissionOverwrites.set(locked, 'Freeze mail while exporting');
    frozen = true;
    const text = await transcript(channel, ticket);
    const fresh = await guild.channels.fetch(archive.id, { force: true });
    if (!fresh || privateRoom(guild, ARCHIVE_ROOM)?.id !== archive.id) throw new Error('Archive access changed');
    const closing = 'Closed by ' + member.displayName + ' on ' + new Date().toUTCString() + (note ? '\nClosing note: ' + note : '');
    const file = () => new AttachmentBuilder(Buffer.from(text + '\n' + closing + '\n'), { name: 'pulsify-mail-' + pad(ticket.number) + '.txt' });
    const payload = cardMessage(
      {
        color: brand.color,
        eyebrow: '📁 Pulsify Mail #' + pad(ticket.number) + ' · ' + dept.name,
        title: ticket.subject,
        description: 'Original conversation and files: ' + channel.toString(),
        fields: [
          { name: 'From', value: '<@' + ticket.openerId + '>' },
          { name: 'Closed by', value: member.toString() },
        ],
        timestamp: true,
      },
      [file()],
    );
    const prior = read<string>(key);
    const receipt = prior
      ? await archive.messages.edit(prior, { components: payload.components, files: [file()], attachments: [], allowedMentions: { parse: [] } })
      : await archive.send({ ...payload, nonce: channel.id, enforceNonce: true });
    save(key, receipt.id);
    const verified = await archive.messages.fetch({ message: receipt.id, force: true });
    if (verified.author.id !== guild.client.user.id || !JSON.stringify(verified.components).includes('pulsify-mail-'))
      throw new Error('Could not verify transcript');
    // Retain the room and files. Never destroy the only copy of an attachment.
    const closedCategory = findCategory(guild, 'CLOSED MAIL');
    await channel.edit({
      topic: (channel.topic ?? '').replace(/\[mail:/, '[closed:'),
      name: 'closed-' + pad(ticket.number),
      parent: closedCategory && closedCategory.children.cache.size < 50 ? closedCategory.id : null,
      permissionOverwrites: [
        { id: guild.id, deny: [V.ViewChannel, V.SendMessages] },
        { id: guild.client.user.id, allow: [V.ViewChannel, V.ReadMessageHistory, V.ManageChannels] },
        ...rolesNamed(guild, LEADERSHIP_ROLES).map((role) => ({ id: role.id, allow: [V.ViewChannel, V.ReadMessageHistory], deny: [V.SendMessages] })),
      ],
      reason: 'Archived mail ' + receipt.id,
    });
    closed = true;
    await interaction.editReply('Archived and locked. Only leadership and server administrators have access to closed mail.');
  } catch (err) {
    console.error('[Pulsify] Mail closure failed', err instanceof Error ? err.message : 'unknown error');
    if (frozen && !closed) {
      // A network error can arrive after Discord committed the final edit. Never reopen a closed room.
      const current = await guild.channels.fetch(channel.id, { force: true }).catch(() => null);
      if (current?.type !== ChannelType.GuildText || !readTicket(current))
        return void (await interaction.editReply('Unable to confirm the final room state. Ask leadership to check the archive.'));
      const restored = await current.permissionOverwrites.set(original, 'Mail archive rollback').catch(() => undefined);
      if (!restored) return void (await interaction.editReply('The conversation is preserved but may be locked. Ask leadership to restore access.'));
    }
    await interaction.editReply(closed ? 'Archived and locked.' : 'Closure failed. The original conversation is preserved. Please retry.');
  }
}
