import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Collection, MessageFlags, PermissionFlagsBits as V, PermissionsBitField } from 'discord.js';
process.env.DISCORD_TOKEN = 'offline';
process.env.BOT_DATA_DIR = ':memory:';
delete process.env.START_HERE_CHANNEL_ID;
const { mergeFrontDesk, installGuide } = await import('../dist/setup/front-desk.js');
const { guide, communityAction } = await import('../dist/community.js');
const { GENRES } = await import('../dist/role-requests.js');
const permissions = (...values) => new PermissionsBitField(values);

function fixture() {
  const changes = [];
  const guild = {
    id: 'guild',
    client: { user: { id: 'bot' } },
    roles: { everyone: { id: 'guild' } },
    features: [],
    channels: { cache: new Collection(), fetch: async () => guild.channels.cache },
  };
  guild.channels.cache.set('front', { type: 4, id: 'front', name: '🛎️ FRONT DESK' });
  function room(slug, components) {
    const message = {
      components,
      author: guild.client.user,
      edit: async (p) => {
        assert.deepEqual(p.allowedMentions, { parse: [] });
        assert.deepEqual(p.attachments, []);
        changes.push('edited ' + slug);
        message.components = p.components.map((c) => c.toJSON());
        return message;
      },
      pin: () => assert.fail('unexpected pin'),
    };
    const channel = {
      id: slug,
      type: 0,
      name: '🧭➤' + slug,
      parentId: 'front',
      guild,
      client: guild.client,
      isThread: () => false,
      send: () => assert.fail('unexpected send'),
      delete: () => assert.fail('unexpected delete'),
      visible: true,
      permissionsFor: () => (channel.visible ? permissions(V.ViewChannel, V.AttachFiles, V.ReadMessageHistory) : permissions()),
      permissionOverwrites: {
        cache: new Collection(),
        edit: async (role, fields) => {
          assert.equal(role, guild.roles.everyone);
          assert.deepEqual(fields, { ViewChannel: false });
          changes.push('hidden ' + slug);
          channel.visible = false;
        },
      },
      edit: async ({ name }) => {
        changes.push('renamed ' + slug);
        channel.name = name;
        return channel;
      },
      messages: { fetchPins: async () => ({ items: [{ message }] }) },
      message,
    };
    guild.channels.cache.set(slug, channel);
    return channel;
  }
  const start = room('start-here', [{ custom_id: 'guide:topics' }]);
  const old = room('role-request', [{ custom_id: 'roles:genres' }, { custom_id: 'roles:request' }]);
  const welcome = room('welcome', [{ content: 'Find your way around' }]);
  const staff = room('role-requests', [{ custom_id: 'rolereq:existing' }]);
  staff.parentId = 'office';
  staff.messages.fetchPins = () => assert.fail('staff queue should never be accessed');
  return { changes, guild, start, old, welcome };
}

test('one branded panel exposes all role choices, FAQ and business forms with private shortcuts', async () => {
  const { guild } = fixture();
  const panel = guide(guild, true);
  const parts = panel.components[0].toJSON().components;
  assert.ok(parts.length <= 10);
  const menus = parts.flatMap((p) => p.components ?? []);
  assert.deepEqual(
    menus.map((m) => m.custom_id),
    ['roles:genres', 'roles:request', 'guide:book', 'guide:promote', 'guide:topics'],
  );
  assert.deepEqual(
    menus[0].options.map((o) => o.value),
    GENRES,
  );
  assert.equal(menus[0].min_values, 0);
  assert.equal(menus[0].max_values, GENRES.length);
  assert.deepEqual(
    menus[1].options.map((o) => o.value),
    ['artist', 'employee', 'partner', 'partnerstaff'],
  );
  for (const key of ['help', 'verify']) {
    let reply;
    await communityAction(
      {
        guild,
        reply: async (m) => {
          reply = m;
        },
      },
      key,
    );
    assert.ok(reply.flags & MessageFlags.Ephemeral);
    assert.deepEqual(reply.components[0].toJSON().components, parts.slice(1));
  }
});

test('edits the existing pin silently, moves links and retires the public duplicate only once', async () => {
  const { guild, changes, welcome, start } = fixture();
  guild.features = ['COMMUNITY', 'WELCOME_SCREEN_ENABLED'];
  guild.fetchWelcomeScreen = async () => ({
    welcomeChannels: new Collection([['role-request', { channelId: 'role-request', description: 'Genres' }]]),
  });
  guild.editWelcomeScreen = async ({ welcomeChannels }) => assert.equal(welcomeChannels[0].channel, start.id);
  guild.client.rest = {
    get: async () => ({
      default_channel_ids: ['welcome', 'role-request', 'start-here'],
      prompts: [{ options: [{ channel_ids: ['role-request', 'lobby'], role_ids: ['listener'] }] }],
      enabled: true,
      mode: 0,
    }),
    put: async (_, { body }) => {
      assert.deepEqual(body.default_channel_ids, ['welcome', 'start-here']);
      assert.deepEqual(body.prompts[0].options[0].channel_ids, ['start-here', 'lobby']);
      assert.deepEqual(body.prompts[0].options[0].role_ids, ['listener']);
      changes.push('links');
    },
  };
  await mergeFrontDesk(guild);
  await mergeFrontDesk(guild);
  assert.deepEqual(changes, ['edited start-here', 'edited welcome', 'edited role-request', 'links', 'hidden role-request']);
  assert.doesNotMatch(JSON.stringify(welcome.message.components), /role-request/);
  assert.match(JSON.stringify(welcome.message.components), /<#start-here>/);
  await installGuide(start);
  assert.equal(changes.at(-1), 'edited start-here');
});

test('a single legacy panel is upgraded and renamed in place without sending or pinning', async () => {
  const { guild, changes, old } = fixture();
  guild.channels.cache.delete('start-here');
  await mergeFrontDesk(guild);
  assert.deepEqual(changes, ['edited role-request', 'renamed role-request', 'edited welcome']);
  assert.equal(old.name, '🧭➤start-here');
  assert.match(JSON.stringify(old.message.components), /guide:topics/);
});

test('unrelated pins, failed edits, custom access, ambiguous rooms and rejected onboarding never hide the role panel', async () => {
  for (const setup of [
    ({ start }) => {
      start.message.author = { id: 'someone' };
    },
    ({ start }) => {
      start.message.edit = async () => start.message;
    },
    ({ start }) => {
      start.message.edit = async () => {
        throw new Error('no access');
      };
    },
    ({ start, guild }) => guild.channels.cache.set('duplicate', { ...start, id: 'duplicate' }),
    ({ old }) => old.permissionOverwrites.cache.set('vip', { id: 'vip', allow: permissions(V.ViewChannel) }),
    ({ guild }) => {
      guild.features = ['COMMUNITY'];
      guild.client.rest = {
        get: async () => {
          throw new Error('unavailable');
        },
      };
    },
  ]) {
    const f = fixture();
    setup(f);
    await assert.rejects(mergeFrontDesk(f.guild));
    assert.equal(f.old.visible, true);
  }
});

test('the live check only reads public guide pins and fails on a duplicate room or disabled control', async () => {
  const { checkFrontDesk, liveGuideStatus } = await import('../dist/setup/check-front-desk.js');
  const { guild } = fixture();
  const hidden = [{ id: 'guild', deny: String(V.ViewChannel), allow: '0' }];
  const channels = [
    { id: 'front', type: 4, name: '🛎️ FRONT DESK' },
    { id: 'guide', type: 0, name: '🧭➤start-here', parent_id: 'front' },
    { id: 'staff', type: 0, name: 'role-requests', permission_overwrites: hidden },
    { id: 'old', type: 0, name: 'role-request', permission_overwrites: hidden },
  ];
  const message = { author: guild.client.user, components: guide(guild, true).components.map((c) => c.toJSON()) };
  const data = {
    '/users/@me': { id: 'bot', bot: true },
    '/guilds/guild/channels': channels,
    '/guilds/guild/roles': [{ id: 'guild', permissions: String(V.ViewChannel | V.ReadMessageHistory) }],
    '/channels/guide/messages/pins': { items: [{ message }], has_more: false },
  };
  const rest = {
    get: async (path) => {
      assert.ok(Object.hasOwn(data, path));
      return data[path];
    },
  };
  await checkFrontDesk(rest, guild.id);
  assert.equal((await liveGuideStatus(rest, guild.id)).health, 'ready');
  channels[3].permission_overwrites = [];
  await assert.rejects(checkFrontDesk(rest, guild.id), /public role/);
  assert.equal((await liveGuideStatus(rest, guild.id)).health, 'duplicate');
  channels[3].permission_overwrites = hidden;
  message.components[0].components.find((c) => c.components?.[0]?.custom_id === 'roles:request').components[0].disabled = true;
  await assert.rejects(checkFrontDesk(rest, guild.id), /complete bot guide/);
  assert.equal((await liveGuideStatus(rest, guild.id)).health, 'controls');
});

test('live diagnostics never display private Discord error details', async () => {
  const { liveGuideStatus } = await import('../dist/setup/check-front-desk.js');
  const result = await liveGuideStatus(
    {
      get: async () => {
        throw Object.assign(new Error('private message content'), { code: 50013 });
      },
    },
    'guild',
  );
  assert.equal(result.ok, false);
  assert.match(result.text, /50013/);
  assert.doesNotMatch(result.text, /private message/);
});

test('a disabled onboarding draft and unrelated welcome pin cannot strand the duplicate guide', async () => {
  const { guild, welcome, old, changes } = fixture();
  guild.features = ['COMMUNITY'];
  welcome.messages.fetchPins = async () => {
    throw new Error('no access');
  };
  guild.client.rest = {
    get: async () => ({ enabled: false, default_channel_ids: [old.id], prompts: [] }),
    put: async () => assert.fail('never rewrite inactive onboarding'),
  };
  await mergeFrontDesk(guild);
  assert.equal(old.visible, false);
  assert.deepEqual(changes, ['edited start-here', 'edited role-request', 'hidden role-request']);
});

test('a read-only legacy room with the original bot topic can be retired after its pin was removed', async () => {
  const { guild, old } = fixture();
  old.messages.fetchPins = async () => ({ items: [] });
  await assert.rejects(mergeFrontDesk(guild), /Review old role panel/);
  old.topic = 'Pick your sound: choose the genres you listen to and get their roles instantly. Request a role: Artist';
  await mergeFrontDesk(guild);
  assert.equal(old.visible, false);
});

test('active onboarding supersedes a stale welcome feature and keeps the minimum number of default rooms', async () => {
  const { guild, old } = fixture();
  guild.features = ['COMMUNITY', 'WELCOME_SCREEN_ENABLED'];
  guild.fetchWelcomeScreen = async () => assert.fail('do not rewrite the superseded welcome screen');
  guild.client.rest = {
    get: async () => ({ enabled: true, mode: 0, default_channel_ids: [old.id, 'start-here', '1', '2', '3', '4', '5'], prompts: [] }),
    put: async (_, { body }) => assert.deepEqual(body.default_channel_ids, ['start-here', '1', '2', '3', '4', '5', 'welcome']),
  };
  await mergeFrontDesk(guild);
  assert.equal(old.visible, false);
});

test('legacy welcome screen points to Start Here when onboarding is unavailable', async () => {
  const { guild, old, start } = fixture();
  guild.features = ['WELCOME_SCREEN_ENABLED'];
  guild.fetchWelcomeScreen = async () => ({ welcomeChannels: new Collection([[old.id, { channelId: old.id, description: 'Roles' }]]) });
  let target;
  guild.editWelcomeScreen = async ({ welcomeChannels }) => {
    target = welcomeChannels[0].channel;
  };
  await mergeFrontDesk(guild);
  assert.equal(target, start.id);
});

test('a rejected link-only update can reuse the original linked room and archive the unlinked copy without posting', async () => {
  const { guild, start, old, welcome, changes } = fixture();
  guild.features = ['COMMUNITY'];
  guild.client.rest = {
    get: async () => ({ enabled: true, default_channel_ids: [old.id], prompts: [] }),
    put: async (_, { body }) => {
      assert.deepEqual(body, { default_channel_ids: [start.id] });
      throw Object.assign(new Error('invalid onboarding'), { status: 400 });
    },
  };
  start.edit = async ({ name, permissionOverwrites }) => {
    assert.equal(old.name, '🧭➤start-here');
    assert.match(JSON.stringify(old.message.components), /guide:topics/);
    assert.ok(permissionOverwrites.find((o) => o.id === guild.id).deny & V.ViewChannel);
    start.name = name;
  };
  await mergeFrontDesk(guild);
  assert.equal(start.name, 'start-here-archive');
  assert.match(JSON.stringify(welcome.message.components), /<#role-request>/);
  assert.ok(changes.includes('renamed role-request'));
});
