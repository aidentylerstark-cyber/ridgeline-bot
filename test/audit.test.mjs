import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { Client, ClientUser, MessageFlags, PermissionFlagsBits as V, PermissionsBitField } from 'discord.js';

const dir = mkdtempSync('.test-bot-');
after(() => rmSync(dir, { recursive: true, force: true }));
const data = join(dir, 'volume');
const id = '123456789012345678';
const file = join(data, id + '-state.sqlite');
Object.assign(process.env, { GUILD_ID: id, DISCORD_TOKEN: 'offline', BOT_DATA_DIR: data, MODERATOR_ROLE_ID: '2' });
delete process.env.REPORTS_CHANNEL_ID;
const { inspectState, save, read, claimWorker, entries } = await import('../dist/state.js');
const { serverAudit } = await import('../dist/audit.js');
const { statusText } = await import('../dist/diagnostics.js');
const { commandDefinitions, handleCommand } = await import('../dist/commands.js');
const { privateRoom, roleFor } = await import('../dist/access.js');
const bits = (...values) => new PermissionsBitField(values);
const role = (id, name, ...permissions) => ({ id, name, permissions: String(bits(...permissions).bitfield), position: 1 });
const allow = (id, type = 0) => ({ id, type, allow: String(V.ViewChannel), deny: '0' });
const hidden = { id, type: 0, deny: String(V.ViewChannel), allow: '0' };
const room = (id, name, parent_id, permission_overwrites = [], topic = null) => ({ id, name, type: 0, parent_id, permission_overwrites, topic });

async function fixture(t) {
  const client = new Client({ intents: [] });
  t.after(() => client.destroy());
  const bot = { id: '11', username: 'bot', bot: true };
  client.user = new ClientUser(client, bot);
  const roles = [
    role(id, '@everyone', V.ViewChannel, V.ReadMessageHistory),
    role('2', 'Moderator'),
    role('3', 'Admin', V.Administrator),
    role('4', 'Artist'),
    role('5', 'Bot', V.ManageChannels, V.ManageRoles, V.SendMessages, V.AttachFiles),
  ];
  const channels = [
    { ...room('10', 'BACK OFFICE', null), type: 4 },
    room('20', 'reports', '10', [hidden, allow('2'), allow(bot.id, 1)]),
    room('21', 'closed-0001', null, [hidden, allow('2')], 'Confidential subject [closed:0001:support:713424]'),
    room('22', 'closed-0002', null, [hidden], '[closed:0002:support:713424]'),
    room('23', 'secret-name', null, [hidden, allow('2'), allow('713424', 1)], '[mail:0003:support:713424]'),
    { ...room('30', 'PULSIFY MAIL', null), type: 4 },
    room('31', '📧➤pulsify-mail', '30'),
    room('24', 'test', null),
    room('25', '🧭➤test', null),
    room('26', 'on-air', null),
    { ...room('27', 'PARTNERS', null), type: 4 },
    room('28', 'business-name', '27', [hidden, allow('2')], 'Private line between Demo and Pulsify leadership [partner:39203]'),
    { ...room('29', 'old-public-room', null), last_message_id: '123456789012345678' },
  ];
  const members = [
    { user: bot, roles: ['5'] },
    { user: { id: '12', username: 'Owner' }, roles: [] },
    { user: { id: '13', username: 'Admin' }, roles: ['3'] },
    { user: { id: '14', username: 'Mod' }, roles: ['2'] },
  ];
  const responses = {
    ['/guilds/' + id]: { id, name: 'Offline', owner_id: '12', roles, members, member_count: members.length, features: [] },
    ['/guilds/' + id + '/channels']: channels,
    ['/guilds/' + id + '/roles']: roles,
    '/users/@me': bot,
    ['/guilds/' + id + '/members/13']: members[2],
  };
  const writes = [];
  for (const method of ['post', 'put', 'patch', 'delete']) client.rest[method] = async (...args) => writes.push([method, args]);
  t.after(() => assert.deepEqual(writes, []));
  client.rest.get = async (path) => {
    assert.ok(Object.hasOwn(responses, path), path);
    return structuredClone(responses[path]);
  };
  const guild = await client.guilds.fetch(id);
  const fetch = guild.members.fetch.bind(guild.members);
  guild.members.fetch = async (options) => (options ? fetch(options) : guild.members.cache);
  return { guild, responses, channels };
}

test('inspection with missing storage creates no files, even for safe unbound rooms', async (t) => {
  const { guild } = await fixture(t);
  const { report } = await serverAudit(guild);
  assert.match(report, /No saved state/);
  assert.doesNotMatch(statusText(guild), /#reports missing/);
  assert.equal(existsSync(data), false);
});

test('bot permission check detects missing grants before and after removing Administrator', async (t) => {
  const { guild, responses } = await fixture(t);
  const bot = responses['/guilds/' + id + '/roles'].find(r => r.id === '5');
  bot.permissions = String(V.Administrator);
  await guild.roles.fetch();
  assert.match(statusText(guild), /Bot has Administrator.*Manage Roles.*Manage Server/);
  bot.permissions = String(V.ManageRoles | V.ManageChannels);
  await guild.roles.fetch();
  assert.match(statusText(guild), /Bot missing Manage Messages.*Pin Messages.*Manage Server/);
  bot.permissions = String(V.ManageRoles | V.ManageChannels | V.ManageMessages | V.ManageThreads | V.PinMessages | V.ViewAuditLog | V.ManageGuild);
  await guild.roles.fetch();
  assert.doesNotMatch(statusText(guild), /Bot missing|Bot has Administrator/);
});

test('the CLI ignores apply flags and does not initialize a worker or database', async (t) => {
  const { guild } = await fixture(t);
  const lines = [];
  t.mock.method(console, 'log', line => lines.push(line));
  t.mock.method(Client.prototype, 'login', async function () {
    this.guilds.fetch = async () => guild;
    this.emit('clientReady', this);
    return 'offline';
  });
  process.argv.push('--apply=' + id);
  try {
    await import('../dist/setup/audit-permissions.js');
  } finally {
    process.argv.pop();
  }
  assert.match(lines.join('\n'), /PRIVATE SERVER AUDIT/);
  assert.equal(existsSync(data), false);
});

test('audit detects access and sync problems, keeps private content out and never writes', async (t) => {
  const { guild } = await fixture(t);
  save('feedRoom:on-air', '26');
  save('feedSuccess:on-air', 1);
  const before = readFileSync(file);
  const result = await serverAudit(guild);
  assert.match(result.report, /1 open and 2 closed mail rooms/);
  assert.match(result.report, /PULSIFY_MAIL_CHANNEL_ID=31/);
  assert.match(result.report, /Administrators including owner and bots: 12, 13/);
  assert.match(result.report, /Review closed mail access immediately in channel 21/);
  assert.doesNotMatch(result.report, /access immediately in channel 22|Check open mail|Confidential|713424|SECRET_NAME/);
  assert.match(result.report, /Duplicate channel name in 24 and 25/);
  assert.match(result.report, /Check sync for #on-air/);
  assert.match(result.report, /Review partner access and binding in channel 28/);
  assert.doesNotMatch(result.report, /BUSINESS_NAME|39203/);
  assert.match(result.report, /OLD_PUBLIC_ROOM_CHANNEL_ID=29 .*2015-/);
  assert.doesNotMatch(result.report, /#reports missing/);
  assert.match(result.report, /REPORTS_CHANNEL_ID=20/);
  statusText(guild);
  inspectState(() => {
    assert.equal(privateRoom(guild, 'reports').id, '20');
    assert.equal(roleFor(guild, 'Artist').id, '4');
    assert.deepEqual(entries('feedRoom:'), [['on-air', '26']]);
    assert.throws(() => save('key', 1), /Read-only/);
    assert.throws(() => claimWorker(), /Read-only/);
  });
  assert.deepEqual(readdirSync(data), [id + '-state.sqlite']);
  assert.deepEqual(readFileSync(file), before);
  assert.equal(read('CHANNEL:reports'), undefined);
  assert.equal(read('ROLE:Artist'), undefined);
  privateRoom(guild, 'reports');
  assert.equal(read('CHANNEL:reports'), '20');
});

test('unsafe reporting destination and missing roster cannot produce a clean report', async (t) => {
  const { guild, channels } = await fixture(t);
  channels[1].permission_overwrites = [];
  guild.members.fetch = async () => {
    throw new Error('private error details');
  };
  const { report } = await serverAudit(guild);
  assert.match(report, /#reports missing, unsafe, or inaccessible/);
  assert.match(report, /Incomplete member list/);
  assert.doesNotMatch(report, /private error details/);
});

test('only current admins receive the private attachment and no mentions', async (t) => {
  assert.equal(commandDefinitions.find((c) => c.name === 'audit').default_member_permissions, String(V.Administrator));
  const { guild, responses } = await fixture(t);
  const replies = [];
  const i = {
    guild,
    commandName: 'audit',
    user: { id: '13' },
    memberPermissions: bits(V.Administrator),
    reply: async (p) => replies.push(p),
    deferReply: async (p) => replies.push(p),
    editReply: async (p) => replies.push(p),
  };
  await handleCommand({ ...i, memberPermissions: bits(V.ModerateMembers) });
  assert.deepEqual(replies.pop(), { content: 'Server administrators only.', flags: MessageFlags.Ephemeral });
  await handleCommand({ ...i, guild: { id: 'other' } });
  assert.equal(replies.pop().flags, MessageFlags.Ephemeral);
  await handleCommand(i);
  assert.deepEqual(replies.shift(), { flags: MessageFlags.Ephemeral });
  const answer = replies.shift();
  assert.deepEqual(answer.allowedMentions, { parse: [] });
  assert.match(answer.files[0].attachment.toString(), /PRIVATE SERVER AUDIT/);
  responses['/guilds/' + id + '/members/13'].roles = [];
  await handleCommand(i);
  assert.equal(replies.pop(), 'Server administrators only.');
});
