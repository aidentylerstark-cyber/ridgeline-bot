import { assignable, holds, leader, moderator, privateRoom, staffed } from './access.js';
import { entries, read, save, serial } from './state.js';
import { download } from './download.js';
import {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  ComponentType,
  ContainerBuilder,
  FileUploadBuilder,
  LabelBuilder,
  MessageFlags,
  ModalBuilder,
  StringSelectMenuBuilder,
  TextInputBuilder,
  TextInputStyle,
  type ButtonInteraction,
  type Guild,
  type GuildMember,
  type ModalSubmitInteraction,
  type StringSelectMenuInteraction,
  type TextChannel,
} from 'discord.js';
import { brand, config } from './config.js';
import { buildCard } from './cards.js';

import {
  LOGO_NAME,
  PARTNER_ROLE,
  validateBusiness,
  findPartner,
  joinPartner,
  listPartners,
  logoFromComponents,
  openPartnerRoom,
  showcasePartner,
  type Partner,
} from './partners.js';

function artistSlugFrom(text: string) {
  return text
    .trim()
    .match(/^(?:https?:\/\/)?(?:merch\.)?pulsify\.world\/artists\/([a-z0-9-]+)\/?(?:[?#]\S*)?$/i)?.[1]
    ?.toLowerCase();
}

export const REVIEW_ROOM = 'role-requests';
export const GENRE_SELECT = 'roles:genres';
export const REQUEST_SELECT = 'roles:request';
export const REQUEST_MODAL_PREFIX = 'roles:modal:';
export const REVIEW_PREFIX = 'rolereq:';
const PENDING_COLOR = 0x5b8def;
const PENDING_LINE = '-# ⏳ Waiting for a decision';

// Named exactly as the site's shelves; must match the roles built by setup:onboarding.
export const GENRES = [
  'Hip-Hop',
  'R&B & Soul',
  'Gospel',
  'Funk & Disco',
  'Rock',
  'Pop',
  'Electronic',
  'Latin',
  'Country',
  'Jazz & Blues',
  'Reggae & Dancehall',
  'Classical & Score',
];

type Approver = 'moderators' | 'leadership';
interface Requestable {
  role: string;
  /** Shown in the menu and on the card when it differs from the role name. */
  title?: string;
  emoji: string;
  blurb: string;
  approver: Approver;
  /** The form label: Discord allows at most 45 characters. */
  question: string;
  placeholder: string;
  /** A short first question asked before the main one (e.g. the business name). */
  lead?: { label: string; placeholder: string };
  /** Ask for an optional logo, shown on the review card and in the partner gallery. */
  logo?: boolean;
  /** Ask which existing partner business they work for; approval adds them to that business's room. */
  pickBusiness?: boolean;
}

const titleOf = (r: Requestable) => r.title ?? r.role;
const PARTNER_ROOM_FIELD = 'Partner room';

/** Roles members can ask for. Approval rules: moderators (or leadership) for Artist; CEO, COO and President only for the rest. */
const REQUESTABLE: Record<string, Requestable> = {
  artist: {
    role: 'Artist',
    emoji: '🎤',
    blurb: 'You put records out on Pulsify',
    approver: 'moderators',
    question: 'Your artist page on Pulsify',
    placeholder: 'https://pulsify.world/artists/your-name',
  },
  employee: {
    role: 'Pulsify Employee',
    emoji: '💼',
    blurb: 'You work for Pulsify',
    approver: 'leadership',
    question: 'Your position, and who brought you on',
    placeholder: 'e.g. Merch coordinator, brought on by Chaylen Young',
  },
  partner: {
    role: PARTNER_ROLE,
    emoji: '🤝',
    blurb: 'You represent a business that works with Pulsify',
    approver: 'leadership',
    lead: { label: 'The business you represent', placeholder: 'e.g. Vanilla Unicorn' },
    logo: true,
    question: 'What it does, and your position there',
    placeholder: 'e.g. Strip club on Strawberry Ave. I am the owner and want to run ads on the Pulsify stream.',
  },
  partnerstaff: {
    role: PARTNER_ROLE,
    title: 'Partner Employee',
    emoji: '🪪',
    blurb: 'You work for a business that is already a Verified Partner',
    approver: 'leadership',
    pickBusiness: true,
    question: 'Your position at the business',
    placeholder: 'e.g. Manager, brought on by the owner',
  },
};

const APPROVER_LABEL: Record<Approver, string> = { moderators: 'a moderator', leadership: 'the CEO, COO or President' };

/** Shared by the pinned guide and its private /help and /verify versions. */
export function addRoleControls(container: ContainerBuilder) {
  return container
    .addTextDisplayComponents((t) =>
      t.setContent(
        '### 🎧 Choose your genres\nSelect all your favourites at once. A new selection replaces the old one. Clear the menu to remove them all.',
      ),
    )
    .addActionRowComponents((row: ActionRowBuilder<StringSelectMenuBuilder>) =>
      row.addComponents(
        new StringSelectMenuBuilder()
          .setCustomId(GENRE_SELECT)
          .setPlaceholder('Choose your genres')
          .setMinValues(0)
          .setMaxValues(GENRES.length)
          .addOptions(GENRES.map((g) => ({ label: g, value: g }))),
      ),
    )
    .addTextDisplayComponents((t) =>
      t.setContent(
        '### ✅ Get verified or request access\nArtists, have your Pulsify page link ready. Moderators or leadership review artists. Leadership reviews business and employee access. Staff can see your application. Check your decision privately with `/my-requests`, even with DMs off.',
      ),
    )
    .addActionRowComponents((row: ActionRowBuilder<StringSelectMenuBuilder>) =>
      row.addComponents(
        new StringSelectMenuBuilder()
          .setCustomId(REQUEST_SELECT)
          .setPlaceholder('Artist, business partner or employee')
          .addOptions(Object.entries(REQUESTABLE).map(([key, r]) => ({ label: titleOf(r), value: key, description: r.blurb, emoji: r.emoji }))),
      ),
    );
}

export async function handleGenreSelect(interaction: StringSelectMenuInteraction): Promise<void> {
  const member = interaction.member as GuildMember | null;
  if (!member) return void (await interaction.reply({ content: 'Use this inside the server.', flags: MessageFlags.Ephemeral }));
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const picked = new Set(interaction.values);
  const genreRoles = GENRES.map((name) => assignable(member.guild, name));
  if (genreRoles.some((r) => !r) || interaction.values.some((name) => !GENRES.includes(name)))
    return void (await interaction.editReply('Genre roles need a setup check. No changes made.'));
  try {
    for (const role of genreRoles) {
      if (!role) continue;
      if (picked.has(role.name) && !member.roles.cache.has(role.id)) await member.roles.add(role, 'Picked genre');
      if (!picked.has(role.name) && member.roles.cache.has(role.id)) await member.roles.remove(role, 'Unpicked genre');
    }
    await interaction.editReply(picked.size ? `Your sound: **${[...picked].join(', ')}**.` : 'Your genres are cleared.');
  } catch (err) {
    console.error('[Discord Bot] Genre roles failed:', err instanceof Error ? err.name : 'unknown error');
    await interaction.editReply("Couldn't update your genres just now. Try again in a moment.");
  }
}

export async function handleRequestSelect(interaction: StringSelectMenuInteraction): Promise<void> {
  const key = interaction.values[0];
  const req = REQUESTABLE[key];
  const member = interaction.member as GuildMember | null;
  if (!req || !member) return void (await interaction.reply({ content: "That role can't be requested.", flags: MessageFlags.Ephemeral }));
  if (holds(member, req.role)) {
    return void (await interaction.reply({ content: `You already have **${req.role}**.`, flags: MessageFlags.Ephemeral }));
  }
  const partners = req.pickBusiness ? listPartners(member.guild) : [];
  const useText = partners.length > 25;
  if (req.pickBusiness && !partners.length) {
    return void (await interaction.reply({
      content: `There are no verified partners yet. If your business wants to partner with ${brand.name}, request **${PARTNER_ROLE}** instead.`,
      flags: MessageFlags.Ephemeral,
    }));
  }
  await interaction.showModal(
    new ModalBuilder()
      .setCustomId(`${REQUEST_MODAL_PREFIX}${key}`)
      .setTitle(`Request ${titleOf(req)}`)
      .addLabelComponents(
        ...(useText
          ? [
              new LabelBuilder()
                .setLabel('Exact business name')
                .setTextInputComponent(
                  new TextInputBuilder().setCustomId('business-name').setStyle(TextInputStyle.Short).setMaxLength(100).setRequired(true),
                ),
            ]
          : req.pickBusiness
            ? [
                new LabelBuilder()
                  .setLabel('The business you work for')
                  .setDescription(`Not listed? It isn't a partner yet: request ${PARTNER_ROLE} instead.`)
                  .setStringSelectMenuComponent(
                    new StringSelectMenuBuilder()
                      .setCustomId('business')
                      .setPlaceholder('Choose the business')
                      .addOptions(partners.slice(0, 25).map((p) => ({ label: p.business.slice(0, 100), value: p.room.id }))),
                  ),
              ]
            : []),
        ...(req.lead
          ? [
              new LabelBuilder()
                .setLabel(req.lead.label)
                .setTextInputComponent(
                  new TextInputBuilder()
                    .setCustomId('lead')
                    .setStyle(TextInputStyle.Short)
                    .setPlaceholder(req.lead.placeholder)
                    .setMaxLength(60)
                    .setRequired(true),
                ),
            ]
          : []),
        new LabelBuilder()
          .setLabel(req.question)
          .setTextInputComponent(
            new TextInputBuilder()
              .setCustomId('answer')
              .setStyle(TextInputStyle.Paragraph)
              .setPlaceholder(req.placeholder)
              .setMaxLength(300)
              .setRequired(true),
          ),
        ...(req.logo
          ? [
              new LabelBuilder()
                .setLabel('Business logo')
                .setDescription('Optional. Shown in the verified partners gallery (PNG or JPG)')
                .setFileUploadComponent(new FileUploadBuilder().setCustomId('logo').setMinValues(0).setMaxValues(1).setRequired(false)),
            ]
          : []),
      ),
  );
}

export function requestStatus(userId: string) {
  const lines: string[] = [];
  for (const [key, request] of Object.entries(REQUESTABLE)) {
    const suffix = userId + ':' + key;
    const pending = read<string>('pending:' + suffix);
    const card = pending || read<string>('latest:' + suffix);
    if (!card) continue;
    const decision = read<{ approved: boolean; at: number }>('decision:' + card);
    const status = decision
      ? (decision.approved ? 'Approved' : 'Denied') + ' · <t:' + Math.floor(decision.at / 1000) + ':d>'
      : pending
        ? 'Waiting for review'
        : 'Review card removed. Use `/verify` to apply again.';
    lines.push('**' + titleOf(request) + '** · ' + status);
  }
  return lines.length ? lines.join('\n') : 'No role requests on file. Use `/verify` to start one.';
}

export function pendingReviews(guild: Guild) {
  const room = privateRoom(guild, REVIEW_ROOM);
  if (!room) return 'Role review room needs a permissions check.';
  const cards = entries<string | null>('pending:').filter(([, id]) => id && !read('decision:' + id));
  const route = staffed(guild, 'Moderator') ? 'Moderators and leadership' : 'Leadership covering artist requests';
  return '**Role requests** · ' + cards.length + ' waiting in <#' + room.id + '>\n' + route;
}

// Called under the same per-application lock as submissions and decisions.
// A late deletion must never clear a newer request or undo a recorded decision.
function closeMissingReview(suffix: string, cardId: string) {
  const key = 'pending:' + suffix;
  if (read(key) !== cardId) return;
  save('latest:' + suffix, cardId);
  save(key, null);
}

async function verifyReview(room: TextChannel, suffix: string, cardId: string) {
  if (read('pending:' + suffix) !== cardId) return;
  if (!read('decision:' + cardId)) {
    try {
      await room.messages.fetch({ message: cardId, force: true, cache: false });
      return;
    } catch (error) {
      // Unknown Message is definitive. Network failures and missing access are not.
      if ((error as { code?: number })?.code !== 10008) throw error;
    }
  }
  closeMissingReview(suffix, cardId);
}

export async function reconcileReviews(guild: Guild, deletion?: { channelId: string; ids: ReadonlySet<string> }) {
  if (guild.id !== config.guildId) return;
  const room = privateRoom(guild, REVIEW_ROOM);
  if (!room || (deletion && deletion.channelId !== room.id)) return;
  let failed = 0;
  for (const [suffix, cardId] of entries<string | null>('pending:')) {
    if (!cardId || (deletion && !deletion.ids.has(cardId))) continue;
    try {
      await serial('pending:' + suffix, async () => {
        if (deletion) closeMissingReview(suffix, cardId);
        else await verifyReview(room, suffix, cardId);
      });
    } catch {
      failed++;
    }
  }
  if (failed) throw new Error('Could not verify pending reviews');
  return true;
}

function reviewRoom(member: GuildMember): TextChannel | undefined {
  return privateRoom(member.guild, REVIEW_ROOM);
}

/** A still-open review card for this member and role, if one exists. */
async function findPending(member: GuildMember, key: string) {
  const room = reviewRoom(member);
  if (!room) return undefined;
  let before: string | undefined;
  const id = `${REVIEW_PREFIX}approve:${key}:${member.id}`;
  for (;;) {
    const recent = await room.messages.fetch({ limit: 100, before });
    const pending = recent.find(
      (m) =>
        m.author.id === room.client.user.id &&
        m.components.some((row) => {
          const json = JSON.stringify(row.toJSON());
          return json.includes(JSON.stringify(id)) && !json.includes('"disabled":true');
        }),
    );
    if (pending && !read('decision:' + pending.id)) return pending;
    if (recent.size < 100) return;
    before = recent.lastKey();
  }
}

const reviewButtons = (key: string, userId: string, disabled = false) =>
  new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`${REVIEW_PREFIX}approve:${key}:${userId}`)
      .setStyle(ButtonStyle.Success)
      .setLabel('Approve')
      .setEmoji('✅')
      .setDisabled(disabled),
    new ButtonBuilder()
      .setCustomId(`${REVIEW_PREFIX}deny:${key}:${userId}`)
      .setStyle(ButtonStyle.Danger)
      .setLabel('Deny')
      .setEmoji('✖️')
      .setDisabled(disabled),
  );

export async function handleRequestSubmit(interaction: ModalSubmitInteraction): Promise<void> {
  const key = interaction.customId.slice(REQUEST_MODAL_PREFIX.length);
  const req = REQUESTABLE[key];
  const member = interaction.member as GuildMember | null;
  if (!req || !member) return void (await interaction.reply({ content: "That role can't be requested.", flags: MessageFlags.Ephemeral }));
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const pendingKey = 'pending:' + member.id + ':' + key;
  return serial(pendingKey, async () => {
    const room = reviewRoom(member);
    if (!room) return void (await interaction.editReply('Role requests are not set up yet. Ask a moderator.'));

    const saved = read<string>(pendingKey);
    if (saved) await verifyReview(room, member.id + ':' + key, saved);
    if (!read<string>(pendingKey)) {
      const recovered = await findPending(member, key);
      if (recovered) save(pendingKey, recovered.id);
    }
    if (holds(member, req.role) || read<string>(pendingKey))
      return void (await interaction.editReply('You already have this role or an open request.'));
    const answer = interaction.fields.getTextInputValue('answer').trim();
    const lead = req.lead ? interaction.fields.getTextInputValue('lead').trim() : undefined;
    // Joining a partner: the business they picked. Verifying a new one: whether that business is already a partner.
    const typed = interaction.fields.fields.has('business-name') ? interaction.fields.getTextInputValue('business-name').trim() : undefined;
    const picked = req.pickBusiness
      ? listPartners(member.guild).find((p) =>
          typed !== undefined ? p.business === typed : p.room.id === interaction.fields.getStringSelectValues('business')[0],
        )
      : undefined;
    if (key === 'artist' && !artistSlugFrom(answer)) return void (await interaction.editReply('Please use your full Pulsify artist page link.'));
    if (!answer || (req.lead && !lead)) return void (await interaction.editReply('Please complete all required fields.'));
    if (req.pickBusiness && !picked) return void (await interaction.editReply('That business is no longer a verified partner.'));
    const known = picked ?? (lead ? findPartner(member.guild, lead) : undefined);
    // The upload link expires, so the logo is re-attached to the review card where approval can pick it up.
    const upload = req.logo ? interaction.fields.getUploadedFiles('logo', false)?.first() : undefined;
    let logo: AttachmentBuilder | undefined;
    if (upload) {
      if (!upload.contentType?.startsWith('image/') || upload.size > 8 * 1024 * 1024) {
        return void (await interaction.editReply('The logo needs to be an image (PNG or JPG) under 8 MB. Pick the role again to retry.'));
      }
      const res = await download(upload.url);
      const ext =
        upload.name
          .split('.')
          .pop()
          ?.toLowerCase()
          .replace(/[^a-z]/g, '') || 'png';
      logo = new AttachmentBuilder(res, { name: `${LOGO_NAME}.${ext}` });
    }
    const approver = req.approver === 'moderators' && !staffed(member.guild, 'Moderator') ? 'leadership' : req.approver;
    const card = buildCard({
      color: PENDING_COLOR,
      eyebrow: `${req.emoji} Role request · ${titleOf(req)}`,
      title: member.displayName,
      description: `${member} (${member.user.username}) asks for **${req.role}**${picked ? ` as part of **${picked.business}**` : ''}.`,
      thumbnail: member.displayAvatarURL({ size: 256 }),
      fields: [
        ...(req.lead && lead ? [{ name: req.lead.label, value: lead }] : []),
        ...(picked ? [{ name: 'Business', value: picked.business, inline: true }] : []),
        ...(known
          ? [{ name: PARTNER_ROOM_FIELD, value: `<#${known.room.id}>${picked ? '' : ' · already a partner: approving adds them to this room'}` }]
          : []),
        { name: req.question, value: answer },
        {
          name: 'Who can approve',
          value: approver === 'leadership' ? 'CEO, COO or President' : 'Moderators, CEO, COO or President',
          inline: true,
        },
        {
          name: 'In the server since',
          value: member.joinedTimestamp ? `<t:${Math.floor(member.joinedTimestamp / 1000)}:D>` : 'unknown',
          inline: true,
        },
        { name: 'Account created', value: `<t:${Math.floor(member.user.createdTimestamp / 1000)}:D>`, inline: true },
      ],
      image: logo ? `attachment://${logo.name}` : undefined,
    })
      .addActionRowComponents(reviewButtons(key, member.id))
      .addTextDisplayComponents((t) => t.setContent(`${PENDING_LINE} · requested <t:${Math.floor(Date.now() / 1000)}:f>`));
    try {
      const posted = await room.send({
        components: [card],
        files: logo ? [logo] : [],
        flags: MessageFlags.IsComponentsV2 | MessageFlags.SuppressNotifications,
        allowedMentions: { parse: [] },
      });
      save(pendingKey, posted.id);
      await interaction.editReply(
        `Your **${titleOf(req)}** request is with ${APPROVER_LABEL[approver]}. Check the result privately with \`/my-requests\`.`,
      );
    } catch (err) {
      console.error('[Discord Bot] Role request failed:', err instanceof Error ? err.name : 'unknown error');
      await interaction.editReply("Couldn't send your request just now. Try again in a moment.");
    }
  });
}

// By role, not Administrator: GTA:W Staff are admins too, but these requests stay with leadership (LEADERSHIP_ROLES).

function canDecide(reviewer: GuildMember, approver: Approver): boolean {
  return approver === 'leadership' ? leader(reviewer) : moderator(reviewer);
}

export async function handleReviewButton(interaction: ButtonInteraction): Promise<void> {
  const [, action, key, userId] = interaction.customId.split(':');
  const req = REQUESTABLE[key];
  const reviewer = interaction.member as GuildMember | null;
  if (
    !req ||
    !reviewer ||
    !interaction.guild ||
    !['approve', 'deny'].includes(action) ||
    interaction.message.author.id !== interaction.client.user.id ||
    interaction.channelId !== reviewRoom(reviewer)?.id ||
    userId === reviewer.id
  ) {
    return void (await interaction.reply({ content: 'This request is no longer valid.', flags: MessageFlags.Ephemeral }));
  }
  if (!canDecide(reviewer, req.approver)) {
    return void (await interaction.reply({
      content: `Only ${APPROVER_LABEL[req.approver]} can decide **${req.role}** requests.`,
      flags: MessageFlags.Ephemeral,
    }));
  }

  // One decision per card: a double click, or the CEO, COO and President pressing at once, arrives as separate clicks.
  // The card must still be waiting, and nobody else may be deciding it right now.
  const cardId = interaction.message.id;
  if (
    deciding.has(cardId) ||
    read('decision:' + cardId) ||
    !JSON.stringify(interaction.message.components.map((c) => c.toJSON())).includes(PENDING_LINE)
  ) {
    return void (await interaction.reply({ content: 'This request has already been decided.', flags: MessageFlags.Ephemeral }).catch(() => {}));
  }
  deciding.add(cardId);
  try {
    await interaction.deferUpdate();
    await serial('pending:' + userId + ':' + key, () => decide(interaction, req, reviewer, action, userId, key));
  } finally {
    deciding.delete(cardId);
  }
}

/** Cards being decided right now (see above). */
const deciding = new Set<string>();

async function decide(
  interaction: ButtonInteraction,
  req: Requestable,
  reviewer: GuildMember,
  action: string,
  userId: string,
  key: string,
): Promise<void> {
  if (!interaction.guild) return;
  const failed = (content: string) => interaction.followUp({ content, flags: MessageFlags.Ephemeral }).then(() => undefined);

  const current = await interaction.guild.members.fetch({ user: reviewer.id, force: true });
  if (!canDecide(current, req.approver)) return failed('Review access changed.');
  const pendingKey = 'pending:' + userId + ':' + key;
  const pending = read<string>(pendingKey);
  if (
    (pending && pending !== interaction.message.id) ||
    (!pending && read('latest:' + userId + ':' + key)) ||
    read('decision:' + interaction.message.id)
  )
    return failed('Please use the current review card.');
  const approved = action === 'approve';
  const member = await interaction.guild.members.fetch(userId).catch(() => undefined);
  const json = interaction.message.components[0]?.toJSON() as unknown as Record<string, unknown> | undefined;
  // Partner Employee: the business they picked, read back off the card. It must still be a partner to join it.
  const pickedRoomId = req.pickBusiness && json ? answerOnCard(json, PARTNER_ROOM_FIELD)?.match(/<#(\d+)>/)?.[1] : undefined;
  const picked: Partner | undefined = pickedRoomId ? listPartners(interaction.guild).find((p) => p.room.id === pickedRoomId) : undefined;
  if (approved && req.pickBusiness && !picked) {
    return failed('That business is no longer a verified partner, so there is no room to add them to.');
  }
  if (approved && req.role === 'Artist' && (!json || !artistSlugFrom(answerOnCard(json, req.question) ?? '')))
    return failed('Ask the applicant for their Pulsify artist page before approval.');
  if (approved && req.role === PARTNER_ROLE && !json) return failed('Invalid partner card.');
  if (approved) {
    const role = assignable(interaction.guild, req.role);
    if (!member || !role) {
      return failed(member ? `The **${req.role}** role doesn't exist any more.` : 'That member has left the server.');
    }
    try {
      if (req.role !== PARTNER_ROLE) await member.roles.add(role, `Role request approved by ${reviewer.user.username}`);
    } catch (err) {
      console.error('[Discord Bot] Role grant failed:', err instanceof Error ? err.name : 'unknown error');
      return failed(`Couldn't give **${req.role}**. Is the bot's role above it?`);
    }
  }
  // Keep the verified artist identity independent of any shop or inventory.
  if (approved && member && json && req.role === 'Artist') {
    const slug = artistSlugFrom(answerOnCard(json, req.question) ?? '');
    if (slug) save('artist:' + slug, { id: member.id, at: Date.now(), by: reviewer.id });
  }
  // Partners: a new business gets its own private room with the CEO, COO and President plus a gallery card;
  // someone from a business that is already a partner joins its room and its card.
  let partnerRoom: TextChannel | undefined;
  if (approved && member && json && (picked || req.lead)) {
    const details = ''; // Review answers remain in the staff room.
    try {
      await serial('partner-provision', async () => {
        if (picked) {
          await joinPartner(picked, member, reviewer, details);
          partnerRoom = picked.room;
        } else if (req.lead) {
          const business = answerOnCard(json, req.lead.label) ?? '';
          validateBusiness(member.guild, business);
          const logo = await logoFromComponents(json);
          const { partner } = await openPartnerRoom(member, business, details, reviewer, logo);
          partnerRoom = partner.room;
          await showcasePartner(partner, '', logo);
        }
        await member.roles.add(assignable(member.guild, PARTNER_ROLE)!, 'Partner provisioned');
      });
    } catch (err) {
      console.error('[Discord Bot] Partner provisioning failed:', err instanceof Error ? err.message : 'unknown error');
      return failed('Setup incomplete. Check role collisions, bindings and permissions, then retry this card.');
    }
  }
  save('decision:' + interaction.message.id, { approved, reviewer: reviewer.id, at: Date.now() });
  save('latest:' + userId + ':' + key, interaction.message.id);
  save(pendingKey, null);

  // Re-colour the card, lock its buttons and replace the waiting line with the decision.
  const walk = (node: Record<string, unknown>) => {
    if (node.type === ComponentType.Button) node.disabled = true;
    if (node.type === ComponentType.TextDisplay && typeof node.content === 'string' && node.content.startsWith(PENDING_LINE)) {
      node.content = `-# ${approved ? '✅ Approved' : '✖️ Denied'} by ${reviewer.displayName} · <t:${Math.floor(Date.now() / 1000)}:f>${partnerRoom ? ` · room ${partnerRoom}` : ''}`;
    }
    (node.components as Record<string, unknown>[] | undefined)?.forEach(walk);
    if (node.accessory) walk(node.accessory as Record<string, unknown>);
  };
  if (json) {
    json.accent_color = approved ? 0x00ff66 : 0xe5484d;
    walk(json);
  }
  try {
    await interaction.editReply({ components: json ? [new ContainerBuilder(json as never)] : [] });
  } catch (err) {
    console.error('[Discord Bot] Could not update role request card:', err instanceof Error ? err.name : 'unknown error');
    await interaction
      .followUp({ content: `${approved ? 'Approved' : 'Denied'}, but the card could not be updated.`, flags: MessageFlags.Ephemeral })
      .catch(() => {});
  }

  await member
    ?.send(
      approved
        ? `Your **${titleOf(req)}** request in the ${brand.name} server was approved. Welcome aboard.` +
            (partnerRoom ? ` Your business's private room with the CEO, COO and President: ${partnerRoom}` : '')
        : `Your **${titleOf(req)}** request in the ${brand.name} server wasn't approved this time. Questions? Ask a moderator.`,
    )
    .catch(() => {}); // DMs closed; the decision still stands
  console.log(
    `[Pulsify] ${req.role} request for ${member?.user.username ?? userId} ${approved ? 'approved' : 'denied'} by ${reviewer.user.username}`,
  );
}

/** The answer under a `**label**` heading on a review card, if the card has one. */
function answerOnCard(node: Record<string, unknown>, label: string): string | undefined {
  if (node.type === ComponentType.TextDisplay && typeof node.content === 'string' && node.content.startsWith(`**${label}**\n`)) {
    return node.content.slice(label.length + 5).trim();
  }
  for (const child of [
    ...((node.components as Record<string, unknown>[] | undefined) ?? []),
    ...(node.accessory ? [node.accessory as Record<string, unknown>] : []),
  ]) {
    const found = answerOnCard(child, label);
    if (found) return found;
  }
  return undefined;
}
