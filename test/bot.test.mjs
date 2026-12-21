import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { Collection, MessageFlags, PermissionFlagsBits as V, PermissionsBitField, Events } from 'discord.js';
import { EventEmitter } from 'node:events';

const dir = mkdtempSync('.test-bot-');
after(() => rmSync(dir, { recursive: true, force: true }));
Object.assign(process.env, {
  DISCORD_TOKEN: 'offline',
  BOT_DATA_DIR: dir,
  GUILD_ID: '123456789012345678',
  MODERATOR_ROLE_ID: '2',
  PULSIFY_EMPLOYEE_ROLE_ID: '3',
  PUBLIC_LOG_CHANNEL_IDS: 'public',
});
const { claimWorker, save, read } = await import('../dist/state.js');
const { config } = await import('../dist/config.js');
const { privateRoom, publicLogSource, leader, assignable } = await import('../dist/access.js');
const { handleMailModal, openConversation, transcript } = await import('../dist/mail.js');
const { handleSheetSubmit } = await import('../dist/employees.js');
const { handleReviewButton, handleRequestSubmit } = await import('../dist/role-requests.js');
const { handleMemberJoin } = await import('../dist/welcome.js');
const { validateBusiness, businessRoleOf } = await import('../dist/partners.js');
const { registerLogging } = await import('../dist/logs.js');
const { commandDefinitions, handleCommand } = await import('../dist/commands.js');
const { FAQ, faqReply } = await import('../dist/faq.js');
const { ICON_PATH } = await import('../dist/assets.js');
const { download } = await import('../dist/download.js');
const picture = readFileSync(ICON_PATH);
globalThis.fetch = async () => new Response(picture);
const map = (...items) => new Collection(items.map((o) => [o.id, o]));
const bits = (...p) => new PermissionsBitField(p);
const wire = (msg) => msg.components.map((c) => c.toJSON());
const role = (id, name) => ({ id, name, editable: true, permissions: bits() });
const moderator = role('2', 'Moderator'),
  employee = role('3', 'Pulsify Employee');
const category = (id, name) => ({ id, type: 4, name, isThread: () => false });
const guild = {
  id: config.guildId,
  ownerId: 'owner',
  memberCount: 4,
  client: { user: { id: 'bot' } },
  roles: { cache: map(moderator, employee, role('4', 'Artist')) },
  channels: {
    cache: map(category('M', 'PULSIFY MAIL'), category('B', 'BACK OFFICE'), category('E', 'BUSINESS')),
    fetch: async (id) => guild.channels.cache.get(id),
  },
  members: { cache: map(), fetch: async (id) => guild.members.cache.get(id.user ?? id) },
};
const member = (id, ...roles) => {
  const m = {
    id,
    guild,
    user: { id, username: 'sample', tag: 'sample', createdTimestamp: 1 },
    roles: { cache: map(...roles) },
    displayName: 'Sample',
    displayAvatarURL: () => 'https://cdn.discordapp.com/sample.png',
    toString: () => '<@' + id + '>',
  };
  guild.members.cache.set(id, m);
  return m;
};
const sender = member('100'),
  staff = member('101', moderator);
sender.send = async () => {
  throw new Error('DMs disabled');
};
const overwrite = (id, allow, deny, type = 0) => ({ id, allow: bits(...allow), deny: bits(...deny), type });
function room(id, name, parentId = 'B') {
  const c = {
    id,
    name,
    guild,
    parentId,
    client: guild.client,
    type: 0,
    isThread: () => false,
    isSendable: () => true,
    permissionsFor: () => bits(V.ViewChannel),
    messages: { fetch: async () => map() },
    permissionOverwrites: { cache: map(overwrite(guild.id, [], [V.ViewChannel])), set: async () => true },
  };
  guild.channels.cache.set(id, c);
  return c;
}
const review = room('r', 'role-requests'),
  archive = room('a', 'mail-archive');
const form = (m, channel, customId, content = 'sample') => ({
  member: m,
  user: m.user,
  guild,
  client: guild.client,
  channel,
  channelId: channel.id,
  customId,
  inCachedGuild: () => true,
  deferReply: async () => {},
  editReply: async () => {},
  fields: { fields: map(), getUploadedFiles: () => null, getTextInputValue: () => content },
});

test('one worker per directory, state survives a new process', () => {
  const release = claimWorker();
  assert.throws(() => claimWorker(), /Another/);
  save('survives', 123);
  release();
  const child = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      "import {read,claimWorker} from './dist/state.js';const done=claimWorker();if(read('survives')!==123)process.exit(2);done()",
    ],
    { env: process.env },
  );
  assert.equal(child.status, 0);
});

test('privileged names alone do not grant authority, ambiguous rooms and unexpected viewers fail closed', () => {
  const ceo = role('reviewed-ceo', 'CEO');
  guild.roles.cache.set(ceo.id, ceo);
  assert.equal(leader(member('103', ceo)), false);
  assert.equal(leader(member('owner')), true);
  assert.equal(privateRoom(guild, 'mail-archive'), archive);
  room('dup', 'mail-archive');
  assert.equal(privateRoom(guild, 'mail-archive'), undefined);
  guild.channels.cache.delete('dup');
  archive.permissionOverwrites.cache.set('2', overwrite('2', [V.ViewChannel], []));
  assert.equal(privateRoom(guild, 'mail-archive'), undefined);
  archive.permissionOverwrites.cache.delete('2');
  const privileged = role('77', 'Example');
  privileged.permissions = bits(V.Administrator);
  guild.roles.cache.set('77', privileged);
  assert.equal(assignable(guild, 'Example'), undefined);
  assert.throws(() => validateBusiness(guild, 'Example'));
  assert.throws(() => validateBusiness(guild, 'CEO'));
  assert.equal(businessRoleOf({ room: review, business: 'Example' }), undefined);
});

test('only explicitly enabled public rooms can send message text into logs', async () => {
  const events = new EventEmitter();
  registerLogging(events);
  const log = room('log', 'message-log');
  let posts = 0;
  log.send = async (m) => {
    wire(m);
    posts++;
  };
  const edit = events.listeners(Events.MessageUpdate)[0];
  const pub = room('public', 'the-lobby');
  for (const channel of [archive, pub])
    await edit(
      { content: 'before' },
      {
        channel,
        channelId: channel.id,
        guild,
        content: 'after',
        author: { ...sender.user, displayAvatarURL: sender.displayAvatarURL },
        createdTimestamp: Date.now(),
        url: 'https://example.org',
      },
    );
  assert.equal(posts, 1);
  pub.permissionsFor = () => bits();
  assert.equal(publicLogSource(guild, 'public'), false);
});

test('mail keeps opening and reply text, rechecks authorization, and preserves originals on failures', async () => {
  const history = map();
  let seq = 0,
    closed = 0,
    archiveText = '',
    writes = 0,
    notice;
  guild.channels.create = async (spec) => {
    const c = room('ticket', spec.name, 'M');
    c.topic = spec.topic;
    c.messages.fetch = async () => new Collection([...history].reverse());
    c.send = async (m) =>
      history.set(++seq, { author: { bot: true }, flags: { has: () => true }, components: wire(m).map((o) => ({ toJSON: () => o })) });
    c.edit = async (opts) => {
      assert.ok(opts.topic.includes('[closed:'));
      assert.deepEqual(
        opts.permissionOverwrites.map((o) => o.id),
        [guild.id, 'bot'],
      );
      closed++;
    };
    return c;
  };
  const c = await openConversation(sender, 'support', 'Sample', 'opening text');
  async function submit(m, action, body) {
    const i = form(m, c, 'mail:' + action + ':submit', body);
    i.editReply = async (msg) => {
      notice = msg;
    };
    await handleMailModal(i);
  }
  await submit(staff, 'reply', 'staff response');
  await submit(sender, 'reply', 'member reply');
  await submit(member('104'), 'reply', 'unauthorized');
  assert.match(notice, /access/);
  guild.channels.cache.delete('a');
  await submit(sender, 'close', 'closing note');
  assert.equal(closed, 0);
  assert.match(notice, /stays open/);
  guild.channels.cache.set('a', archive);
  archive.send = async () => {
    throw new Error('simulated write failure');
  };
  await submit(sender, 'close', 'closing note');
  assert.equal(closed, 0);
  assert.match(notice, /preserved/);
  let verified;
  archive.send = async (m) => {
    writes++;
    archiveText = m.files[0].attachment.toString();
    verified = { id: 'receipt', author: guild.client.user, components: wire(m) };
    return verified;
  };
  archive.messages.fetch = async () => verified;
  await submit(sender, 'close', 'closing note');
  assert.equal(closed, 1);
  assert.equal(writes, 1);
  for (const word of ['opening text', 'staff response', 'member reply', 'closing note']) assert.ok(archiveText.includes(word));
  assert.ok(!archiveText.includes('unauthorized'));
  assert.match(notice, /Only leadership/);
});

test('transcript paginates and keeps attachment references and order', async () => {
  const messages = Array.from({ length: 101 }, (_, i) => ({
    id: String(101 - i),
    author: { username: 'tester' },
    createdAt: new Date(),
    content: 'msg-' + (101 - i),
    attachments: map({ id: 'file', url: 'https://cdn.discordapp.com/test' }),
  }));
  const text = await transcript(
    { messages: { fetch: async ({ before }) => map(...(before ? messages.slice(100) : messages.slice(0, 100))) } },
    { number: 3, dept: 'support', subject: 'test' },
  );
  assert.ok(text.indexOf('msg-1\n') < text.indexOf('msg-101\n'));
  assert.equal(text.match(/\[attachment\]/g).length, 101);
});

test('concurrent employee filings have distinct numbers and an update edits the same message', async () => {
  const records = room('emp', 'employee-records', 'E');
  const saved = map();
  let edits = 0;
  records.messages.fetch = async (opts) => (opts.message ? saved.get(opts.message) : saved);
  records.send = async (m) => {
    const post = {
      id: String(saved.size + 1),
      author: guild.client.user,
      components: m.components,
      edit: async (payload) => {
        edits++;
        post.components = payload.components;
        return post;
      },
    };
    saved.set(post.id, post);
    return post;
  };
  async function file(m) {
    const i = form(m, records, 'employee-sheet:submit');
    i.fields.getUploadedFiles = () => ({
      first: () => ({ size: picture.length, contentType: 'image/png', url: m.displayAvatarURL(), name: 'sample.png' }),
    });
    await handleSheetSubmit(i);
  }
  const one = member('105', employee);
  await Promise.all([file(one), file(member('106', employee))]);
  assert.deepEqual(
    saved.map((m) => JSON.stringify(wire(m)).match(/Employee No\. (\d+)/)[1]),
    ['0001', '0002'],
  );
  await file(one);
  assert.equal(saved.size, 2);
  assert.equal(edits, 1);
});

test('only authorized staff decide reviews, duplicate submissions and repeat decisions are ignored', async () => {
  const applicant = member('107');
  let posted = 0,
    granted = 0,
    card;
  applicant.roles.add = async () => granted++;
  applicant.send = sender.send;
  const checkStatus = async (user) => {
    let result;
    await handleCommand({ commandName: 'my-requests', user, guild, reply: async (m) => result = m });
    assert.equal(result.flags, MessageFlags.Ephemeral);
    return result.content;
  };
  review.messages.fetch = async (o) => (o.message ? card : map());
  review.send = async (m) => {
    posted++;
    card = { id: 'decision', components: m.components, author: guild.client.user };
    wire(m);
    return card;
  };
  const request = form(applicant, review, 'roles:modal:artist', 'https://pulsify.world/artists/demo');
  await Promise.all([handleRequestSubmit(request), handleRequestSubmit(request)]);
  assert.equal(posted, 1);
  assert.match(await checkStatus(applicant.user), /Waiting for review/);
  assert.match(await checkStatus(sender.user), /No role requests/);
  const click = (m) =>
    handleReviewButton({
      ...form(m, review, 'rolereq:approve:artist:107'),
      message: card,
      deferUpdate: async () => {},
      reply: async () => {},
      editReply: async (m) => wire(m),
    });
  await click(sender);
  assert.equal(granted, 0);
  await click(staff);
  await click(staff);
  assert.equal(granted, 1);
  assert.equal(read('artist:demo').id, applicant.id);
  assert.match(await checkStatus(applicant.user), /Artist.*Approved/);
  assert.ok(!(await checkStatus(applicant.user)).includes(staff.id));
});

test('deleted reviews leave the queue, preserve decisions and allow a fresh application', async () => {
  const { reconcileReviews, pendingReviews, requestStatus } = await import('../dist/role-requests.js');
  const deleted = (channelId, ...ids) => reconcileReviews(guild, {channelId,ids:new Set(ids)});
  const oldFetch = review.messages.fetch;
  const oldSend = review.send;
  const applicant = member('201');
  try {
    save('pending:201:artist', 'removed');
    save('pending:202:partner', 'removed-too');
    save('pending:203:employee', 'kept');
    await deleted('other-room', 'removed');
    assert.match(pendingReviews(guild), /3 waiting/);
    await deleted(review.id, 'removed', 'removed-too');
    assert.match(pendingReviews(guild), /1 waiting/);
    assert.match(requestStatus('201'), /removed.*verify/);
    assert.match(requestStatus('202'), /removed/);
    assert.match(requestStatus('203'), /Waiting for review/);
    review.messages.fetch = async () => map();
    review.send = async () => ({id:'replacement'});
    await handleRequestSubmit(form(applicant, review, 'roles:modal:artist', 'https://pulsify.world/artists/aiden'));
    await deleted(review.id, 'removed');
    assert.equal(read('pending:201:artist'), 'replacement');
    assert.match(requestStatus('201'), /Waiting for review/);
    save('decision:replacement', {approved:false, at: Date.now()});
    await deleted(review.id, 'replacement');
    assert.match(requestStatus('201'), /Denied/);
  } finally {
    review.messages.fetch = oldFetch;
    review.send = oldSend;
    save('pending:203:employee', null);
  }
});

test('offline review reconciliation clears only confirmed unknown messages and tolerates a partial outage', async () => {
  const { reconcileReviews, requestStatus } = await import('../dist/role-requests.js');
  const oldFetch = review.messages.fetch;
  try {
    for (const id of ['301','302','303','304']) save('pending:' + id + ':artist', id);
    review.messages.fetch = async ({ message, force, cache }) => {
      assert.ok(force && !cache);
      if (message === '301') throw Object.assign(new Error('Missing access'), {code:50001});
      if (message === '302') throw Object.assign(new Error('Unknown message'), {code:10008});
      if (message === '303') throw new Error('Timeout');
      return { id:message };
    };
    await assert.rejects(reconcileReviews(guild), /verify pending/);
    assert.match(requestStatus('302'), /removed/);
    for (const id of ['301','303','304']) assert.match(requestStatus(id), /Waiting for review/);
  } finally {
    for (const id of ['301','302','303','304']) save('pending:' + id + ':artist', null);
    review.messages.fetch = oldFetch;
  }
});

test('only leadership sees private open work and unstaffed desks fall back without revealing subjects', async () => {
  const c = room('waiting', 'ticket', 'M');
  c.topic = 'Subject: private · From: sample [mail:0020:business:100]';
  const check = async (m) => {
    let response;
    await handleCommand({
      commandName: 'queue', guild, user: m.user,
      deferReply: async (opts) => assert.equal(opts.flags, MessageFlags.Ephemeral),
      editReply: async (opts) => response = opts.content,
    });
    return response;
  };
  assert.equal(await check(staff), 'Leadership only.');
  const owner = member(guild.ownerId);
  const previous = guild.members.cache;
  guild.members.cache = map(owner, sender);
  let result;
  try {
    result = await check(owner);
  } finally {
    guild.members.cache = previous;
  }
  assert.match(result, /<#waiting> · Business · Leadership/);
  assert.doesNotMatch(result, /private|<@/);
  guild.channels.cache.delete(c.id);
});

test('public forum starters, titles, edits and replies get silent review, with no private thread reporting', async () => {
  const { checkForumStarter, flagPublicPost } = await import('../dist/moderation.js');
  const reports = room('reports', 'reports');
  const alerts = [];
  reports.send = async (m) => {
    assert.ok(m.flags & MessageFlags.SuppressNotifications);
    assert.deepEqual(m.allowedMentions.parse, []);
    alerts.push(JSON.stringify(wire(m)));
  };
  const bad = 'https://discord-test.invalid/offer';
  const parent = { type: 15, id: 'gallery', permissionsFor: () => bits(V.ViewChannel) };
  const thread = { type: 11, id: 'starter', guild, parent, name: bad };
  const post = { id: thread.id, author: { id: 'artist1' }, content: 'hi', channel: thread, channelId: thread.id, guild, url: 'https://discord.com/channels/1/2/3' };
  thread.fetchStarterMessage = async () => post;
  await checkForumStarter(thread);
  await flagPublicPost(post);
  assert.equal(alerts.length, 1);
  const reply = { ...post, author: { id: 'artist2' }, id: 'reply', content: bad };
  await flagPublicPost({ ...reply, channel: { ...thread, type: 12 } });
  await flagPublicPost({ ...reply, channel: { ...thread, parent: null } });
  await flagPublicPost({ ...reply, channel: { ...thread, parent: { ...parent, permissionsFor: () => bits() } } });
  await flagPublicPost({ ...reply, webhookId: 'webhook' });
  assert.equal(alerts.length, 1);
  await flagPublicPost(reply);
  await flagPublicPost({ ...reply, author: { id: 'artist3' } }, true);
  assert.equal(alerts.length, 3);
  assert.ok(alerts.every(a => !a.includes(bad)));
});

test('welcome deduplication distinguishes a rejoin, renders artwork and keeps public help available', async () => {
  assert.deepEqual(commandDefinitions.map((c) => c.name).sort(), [
    'audit',
    'book',
    'charts',
    'faq',
    'help',
    'links',
    'my-requests',
    'preview-join',
    'promote',
    'queue',
    'radio',
    'releases',
    'setup',
    'status',
    'update',
    'verify',
  ]);
  FAQ.forEach((f) => wire(faqReply(f, guild)));
  let count = 0;
  guild.systemChannel = {
    isSendable: () => true,
    isTextBased: () => true,
    send: async (m) => {
      wire(m);
      assert.ok(m.files[0].attachment.length > 500);
      count++;
    },
  };
  await handleMemberJoin({ ...sender, joinedTimestamp: 1 });
  await handleMemberJoin({ ...sender, joinedTimestamp: 1 });
  await handleMemberJoin({ ...sender, joinedTimestamp: 2 });
  assert.equal(count, 2);
});

test('merch is manual and the public storefront and mail desk remain available', async () => {
  const { DEPARTMENTS } = await import('../dist/mail.js');
  const { brand } = await import('../dist/config.js');
  assert.equal(DEPARTMENTS.merch.address, 'merch@pulsify.world');
  assert.equal(brand.links.merch, 'https://merch.pulsify.world');
  assert.ok(!commandDefinitions.some(c => c.name === 'merch'));
  for (const file of ['index', 'commands', 'role-requests'])
    assert.doesNotMatch(readFileSync('dist/' + file + '.js', 'utf8'), /syncMerch|startMerchSync|onArtistRoleChanged|merch\.js/);
});

test('attachment limits are enforced even without a length header', async () => {
  globalThis.fetch = async () => new Response(picture);
  await assert.rejects(download(sender.displayAvatarURL(), 4), /too large/);
  await assert.rejects(download('https://example.org/file'), /Unexpected/);
});

test('readiness waits for Discord and startup does not provision server infrastructure', () => {
  const child = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
    import { Client } from 'discord.js';
    import { Server } from 'node:http';
    import assert from 'node:assert/strict';
    Client.prototype.login=async function(){return 'offline'};
    const listen=Server.prototype.listen;
    let server;
    Server.prototype.listen=function(){server=this;return listen.call(this,0,'127.0.0.1')};
    await import('./dist/index.js');
    if(!server.listening)await new Promise(resolve=>server.once('listening',resolve));
    const get=async path=>(await fetch('http://127.0.0.1:'+server.address().port+path)).status;
    assert.equal(await get('/ready'),503);
    assert.equal(await get('/ready/guide'),503);
    assert.equal(await get('/'),503);
    assert.equal(await get('/live'),200);
    process.exit(0);
  `,
    ],
    { env: process.env, timeout: 10000 },
  );
  assert.equal(child.status, 0, child.stderr?.toString());
});

test('private guide, booking, and promotion forms serialize with the right desk', async () => {
  const { guide, communityAction } = await import('../dist/community.js');
  assert.ok(JSON.stringify(wire(guide(guild))).includes('guide:topics'));
  for (const action of ['book', 'promote']) {
    let modal;
    await communityAction(
      {
        isChatInputCommand: () => false,
        showModal: async (m) => {
          modal = m.toJSON();
        },
      },
      action,
    );
    assert.equal(modal.custom_id, 'mail:compose:submit');
    assert.equal(modal.components[0].component.options.find((o) => o.default).value, 'business');
    assert.ok(modal.components[1].component.value.startsWith(action === 'book' ? 'Booking' : 'Promotion'));
  }
});

test('staff alerts point to the original without copying links, rate-limit repeats and ignore private rooms', async () => {
  const { flagPublicPost, reviewReason } = await import('../dist/moderation.js');
  const reports = room('reports', 'reports'),
    pub = room('new-public', 'public');
  const alerts = [];
  reports.send = async (m) => alerts.push(JSON.stringify(wire(m)));
  const bad = 'https://discord-test.invalid/offer';
  const post = { author: sender.user, content: bad, url: 'https://discord.com/channels/1/2/3', guild };
  archive.permissionsFor = () => bits();
  await flagPublicPost({ ...post, channel: archive, channelId: archive.id });
  assert.equal(alerts.length, 0);
  await flagPublicPost({ ...post, channel: pub, channelId: pub.id });
  await flagPublicPost({ ...post, channel: pub, channelId: pub.id });
  assert.equal(alerts.length, 1);
  assert.ok(!alerts[0].includes(bad));
  assert.ok(alerts[0].includes(post.url));
  assert.equal(reviewReason('other', 'https://merch.pulsify.world'), undefined);
  for (let n = 0; n < 2; n++) assert.equal(reviewReason('spam', 'identical post'), undefined);
  assert.equal(reviewReason('spam', 'identical post'), 'Repeated message');
});

test('feeds skip old releases, publish one new release and one chart, and edit the same radio card', async () => {
  const { runFeed } = await import('../dist/feeds.js');
  let sends = 0,
    edits = 0;
  const initial = { id: 1, releasedAt: new Date(Date.now() - 5000).toISOString(), title: 'One', artistName: 'Pulsify' };
  const tracks = [initial];
  globalThis.fetch = async (url) => {
    if (url.includes('station/')) return Response.json({ onAir: true, current: tracks[0], next: null });
    if (url.includes('editions/')) return Response.json({ weekStart: '2026-10-05', number: 1, entries: [{ rank: 1, track: initial }] });
    if (url.includes('editions')) return Response.json([{ weekStart: '2026-10-05' }]);
    return Response.json(url.includes('tracks?') ? tracks : []);
  };
  for (const key of ['out-now', 'the-pulsify-10', 'on-air']) {
    const feed = room(key, key);
    feed.permissionsFor = () => bits(V.ViewChannel, V.ReadMessageHistory, V.AttachFiles);
    feed.send = async (m) => {
      assert.ok(m.flags & MessageFlags.SuppressNotifications);
      assert.deepEqual(m.allowedMentions, { parse: [] });
      const serialized = JSON.stringify(wire(m));
      if (key !== 'out-now') {
        assert.equal(m.files.length, 1);
        assert.ok(serialized.includes('attachment://' + m.files[0].name));
      }
      sends++;
      return { id: 'posted' };
    };
    feed.messages.edit = async (id, m) => {
      assert.equal(id, 'posted');
      assert.deepEqual(m.attachments, []);
      assert.equal(m.files[0].name, 'station-327.png');
      assert.match(JSON.stringify(wire(m)), /New song/);
      edits++;
      return { id };
    };
    await runFeed(guild, key);
    save('feedRoom:' + key, feed.id);
    await runFeed(guild, key);
    await runFeed(guild, key);
  }
  assert.equal(sends, 2);
  tracks.unshift({ ...initial, id: 2, title: 'New song' });
  await runFeed(guild, 'out-now');
  await runFeed(guild, 'out-now');
  await runFeed(guild, 'on-air');
  assert.equal(sends, 3);
  assert.equal(edits, 1);
});

test('owner preview is private, targets the expected rooms and rejects stale and unauthorized clicks', async () => {
  const { previewSetup, applySetup } = await import('../dist/setup/owner.js');
  const { MessageFlags } = await import('discord.js');
  guild.channels.cache.set('front', category('front', 'FRONT DESK'));
  guild.channels.cache.set('floor', category('floor', 'THE FLOOR'));
  for (const key of ['out-now', 'the-pulsify-10', 'on-air']) guild.channels.cache.get(key).parentId = 'floor';
  guild.roles.fetch = async () => guild.roles.cache;
  guild.fetch = async () => guild;
  let response;
  const i = {
    id: 'preview',
    guild,
    user: sender.user,
    reply: async (m) => {
      response = m;
    },
    deferReply: async (m) => assert.equal(m.flags, MessageFlags.Ephemeral),
    editReply: async (m) => {
      response = m;
    },
  };
  await previewSetup(i);
  assert.match(response.content, /Only the server owner/);
  i.user = { id: guild.ownerId };
  await previewSetup(i);
  assert.match(response.content, /Create #start-here/);
  assert.equal(response.allowedMentions.parse.length, 0);
  const customId = wire(response)[0].components[0].custom_id;
  await applySetup({ ...i, customId, user: sender.user });
  assert.match(response.content, /fresh preview/);
  room('guide', 'start-here', 'front');
  await applySetup({ ...i, customId, deferUpdate: async () => {} });
  assert.match(response.content, /settings changed/);
});

test('reviewed setup applies once, restricts archive access and pins one guide', async () => {
  const { previewSetup, applySetup } = await import('../dist/setup/owner.js');
  let receipt,
    acl,
    pins = 0;
  const start = guild.channels.cache.get('guide');
  start.messages.fetchPins = async () => ({ items: [] });
  start.permissionsFor = () => bits(V.ViewChannel, V.AttachFiles);
  start.send = async (p) => {
    assert.equal(p.files[0].name, 'pulsify-banner.jpg');
    assert.match(JSON.stringify(wire(p)), /attachment:\/\/pulsify-banner.jpg/);
    return { pin: async () => pins++ };
  };
  archive.permissionOverwrites.set = async (rules) => {
    acl = rules;
  };
  const owner = {
    id: 'apply',
    guild,
    user: { id: guild.ownerId },
    deferUpdate: async () => {},
    deferReply: async () => {},
    editReply: async (m) => {
      receipt = m;
    },
    reply: async (m) => {
      receipt = m;
    },
  };
  await previewSetup(owner);
  const customId = wire(receipt)[0].components[0].custom_id;
  await applySetup({ ...owner, customId });
  assert.match(receipt.content, /Setup applied/);
  assert.deepEqual(
    acl.map((o) => o.id),
    [guild.id, 'bot', 'reviewed-ceo'],
  );
  assert.equal(pins, 1);
  await applySetup({ ...owner, customId });
  assert.match(receipt.content, /fresh preview/);
  assert.equal(pins, 1);
});

test('skyline, welcome and staff pass render with missing images and long names', async () => {
  const { default: sharp } = await import('sharp');
  const { welcomePanelMessage } = await import('../dist/welcome.js');
  const { renderEmployeeBadge } = await import('../dist/employee-badge.js');
  const { renderJoinCard } = await import('../dist/join-card-image.js');
  const panel = welcomePanelMessage();
  assert.match(JSON.stringify(wire(panel)), /attachment:\/\/pulsify-banner.jpg/);
  const banner = await sharp(panel.files[0].attachment).metadata();
  assert.deepEqual([banner.width, banner.height], [1600, 900]);
  const name = 'Very long name '.repeat(5);
  const join = await sharp(await renderJoinCard({ name, position: 10000, avatarUrl: 'invalid' })).metadata();
  assert.deepEqual([join.width, join.height], [1440, 360]);
  const input = { name, position: 'Artist Relations', employeeNo: 12, photo: Buffer.from('invalid') };
  const badge = await renderEmployeeBadge(input);
  const info = await sharp(badge).metadata();
  assert.deepEqual([info.width, info.height], [1100, 620]);
  assert.deepEqual(await renderEmployeeBadge({ ...input, phone: 'private', routing: 'private' }), badge);
});

test('music cards only fetch approved Pulsify artwork and keep text links when images fail', async (t) => {
  const { musicMessage, radio, chartCard } = await import('../dist/feeds.js');
  const { artworkUrl } = await import('../dist/music-image.js');
  const { communityAction } = await import('../dist/community.js');
  const track = {
    id: 1,
    title: 'Example',
    artistName: 'Pulsify',
    hasSensitiveArtwork: false,
    isExplicit: false,
    coverUrl: '/api/storage/files/cover.jpg',
    artistAvatarUrl: '/api/storage/files/artist.webp',
  };
  for (const overrides of [
    { hasSensitiveArtwork: true },
    { hasSensitiveArtwork: undefined },
    { isExplicit: true },
    { coverUrl: 'https://other.example/api/storage/files/cover.png' },
    { coverUrl: '/api/station/stream' },
  ])
    assert.equal(artworkUrl({ ...track, ...overrides }, 'coverUrl'), undefined);
  const downloads = [];
  let onAir = true;
  t.mock.method(globalThis, 'fetch', async (url) => {
    if (url.includes('station/')) return Response.json({ onAir, current: track, next: null });
    if (url.includes('editions/')) return Response.json({ weekStart: '2026-11-02', number: 2, entries: [{ rank: 1, track }] });
    if (url.includes('editions')) return Response.json([{ weekStart: '2026-11-02' }]);
    downloads.push(url);
    return url.endsWith('.jpg') ? new Response(picture) : new Response('missing', { status: 404 });
  });
  const station = await radio();
  const chart = await chartCard();
  const text = await musicMessage(station, false);
  assert.match(JSON.stringify(wire(text)), /Listen on Pulsify/);
  assert.equal(text.files.length, 0);
  assert.deepEqual(downloads, []);
  for (const key of ['radio', 'charts']) {
    let reply;
    await communityAction(
      {
        deferReply: async () => {},
        editReply: async (m) => {
          reply = m;
        },
      },
      key,
    );
    const body = JSON.stringify(wire(reply));
    assert.ok(body.includes('attachment://' + reply.files[0].name));
    assert.match(body, /Example/);
    assert.deepEqual(reply.allowedMentions.parse, []);
  }
  assert.deepEqual(downloads, ['https://pulsify.world' + track.coverUrl, 'https://pulsify.world' + track.artistAvatarUrl]);
  onAir = false;
  const offline = await musicMessage(await radio());
  assert.match(JSON.stringify(wire(offline)), /Off air/);
  assert.doesNotMatch(JSON.stringify(wire(offline)), /Example/);
  assert.equal(downloads.length, 2);
  const failed = await musicMessage({
    ...chart,
    art: undefined,
    render: async () => {
      throw new Error();
    },
  });
  assert.equal(failed.files.length, 0);
  assert.match(JSON.stringify(wire(failed)), /See the chart/);
});
