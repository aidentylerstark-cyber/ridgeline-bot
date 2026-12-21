import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MessageFlags, PermissionsBitField } from 'discord.js';

Object.assign(process.env, { GUILD_ID: '123456789012345678', BOT_DATA_DIR: ':memory:', DISCORD_TOKEN: 'offline' });
const { sharedPage, siteCard, previewShare, removePreview } = await import('../dist/site-preview.js');
const url = 'https://pulsify.world/artists/aiden/more-than-december';
const cardUrl = 'https://pulsify.world/api/cards/page/artists/aiden/more-than-december.png?v=abc-123';
const player = 'https://pulsify.world/embed/artists/aiden/more-than-december';

test('only public single links are previewed and tracking parameters stay out of requests', () => {
  assert.equal(sharedPage('Listen ' + url + '?ref=private'), url);
  assert.equal(
    sharedPage('https://www.pulsify.world/artists/don-shkreli/tracks/kriminal/'),
    'https://pulsify.world/artists/don-shkreli/tracks/kriminal',
  );
  assert.equal(sharedPage('https://pulsify.world'), 'https://pulsify.world/');
  for (const link of [
    '<' + url + '>',
    '||' + url + '||',
    '`' + url + '`',
    '[text](' + url + ')',
    url + ' https://example.org',
    'https://pulsify.world@elsewhere.invalid/tracks/1',
    'https://pulsify.world.invalid/tracks/1',
    'https://pulsify.world/login?secret',
    'https://pulsify.world/api/tracks/1',
    url + '/../private',
  ])
    assert.equal(sharedPage(link), undefined, link);
});

const page = (image = cardUrl, target = url) =>
  new Response(
    '<meta property="og:title" content="A &amp; B" />' +
      '<meta property="og:url" content="' +
      target +
      '" />' +
      '<meta property="og:image" content="' +
      image +
      '" />' +
      '<meta property="og:video:url" content="' +
      player +
      '" />',
  );
const png = Buffer.alloc(32);
png.writeUInt32BE(0x89504e47);
png.writeUInt32BE(1200, 16);
png.writeUInt32BE(630, 20);
test('private, mismatched and external preview assets are never fetched', async () => {
  for (const res of [new Response('homepage'), page('https://example.org/bad.png'), page(cardUrl, url + '2'), page(cardUrl + '&secret=123')]) {
    let count = 0;
    globalThis.fetch = async (input, options) => {
      assert.equal(input, url);
      assert.equal(options.redirect, 'error');
      count++;
      return res;
    };
    assert.equal(await siteCard(url), undefined);
    assert.equal(count, 1);
  }
});

test('a silent, full-size card links to the official player and the release page, with owner-safe cleanup', async () => {
  globalThis.fetch = async (input) => {
    if (input === url) return page();
    assert.equal(input, cardUrl);
    return new Response(png);
  };
  const bot = { id: 'bot', bot: true };
  const order = [];
  const preview = { id: 'reply', author: bot, reference: { messageId: '123' }, delete: async () => order.push('cleanup') };
  const message = {
    author: { id: 'listener' },
    client: { user: bot },
    guild: { roles: { everyone: {} } },
    guildId: process.env.GUILD_ID,
    flags: { has: () => false },
    attachments: new Map(),
    mentions: { has: () => false },
    channel: { type: 0, permissionsFor: () => new PermissionsBitField(PermissionsBitField.All), messages: { fetch: async () => preview } },
    id: '123',
    content: url,
    embeds: [{ url, thumbnail: { width: 1200 } }],
    fetch: async () => message,
    reply: async (body) => {
      assert.ok(body.flags & MessageFlags.SuppressNotifications);
      assert.deepEqual(body.allowedMentions, { parse: [], repliedUser: false });
      assert.deepEqual(
        body.components[0].toJSON().components.map((b) => b.url),
        [player, url],
      );
      const embed = body.embeds[0].toJSON();
      assert.equal(embed.title, 'A & B');
      assert.equal(embed.image.url, 'attachment://' + body.files[0].name);
      order.push('post');
      return preview;
    },
    suppressEmbeds: async () => order.push('hide thumbnail'),
  };
  await previewShare({ ...message, flags: { has: () => true } });
  await previewShare({ ...message, channel: { type: 12 } });
  await previewShare({ ...message, channel: { type: 0, permissionsFor: () => new PermissionsBitField() } });
  assert.deepEqual(order, []);
  await Promise.all([
    previewShare(message),
    previewShare(message),
    previewShare({ ...message, id: 'other-id', author: { id: 'other' }, fetch: async () => ({ ...message, content: 'changed' }) }),
    previewShare({ ...message, id: 'native-id', author: { id: 'native' }, fetch: async () => ({ ...message, embeds: [{ url, image: {} }] }) }),
  ]);
  await removePreview(message);
  await removePreview(message);
  assert.deepEqual(order, ['post', 'hide thumbnail', 'cleanup']);
});

test('rapid link edits refresh one owned reply, even after the bot hid the original thumbnail', async () => {
  const { save, read } = await import('../dist/state.js');
  const owner = { id: 'bot', bot: true };
  const actions = [];
  const original = 'https://pulsify.world/tracks/100';
  const source = 'edit-test';
  const preview = {
    id: 'previous-reply',
    author: owner,
    reference: { messageId: source },
    embeds: [{ url: original }],
    edit: async (body) => {
      assert.deepEqual(body.attachments, []);
      assert.equal(body.embeds[0].toJSON().url, url);
      assert.equal(body.components[0].toJSON().components[0].url, player);
      assert.deepEqual(body.allowedMentions, { parse: [], repliedUser: false });
      actions.push('edited');
      return preview;
    },
    delete: async () => actions.push('deleted'),
  };
  const message = {
    id: source,
    content: url,
    author: { id: 'editor' },
    guild: { roles: { everyone: {} } },
    guildId: process.env.GUILD_ID,
    client: { user: owner },
    system: false,
    flags: { has: (flag) => flag === MessageFlags.SuppressEmbeds },
    attachments: new Map(),
    mentions: { has: () => false },
    embeds: [],
    channel: {
      type: 0,
      permissionsFor: () => new PermissionsBitField(PermissionsBitField.All),
      messages: {
        fetch: async ({ message }) => {
          assert.equal(message, preview.id);
          return preview;
        },
      },
    },
    fetch: async () => message,
    reply: async () => assert.fail('should edit the original reply'),
  };
  globalThis.fetch = async (input) => {
    if (input === url) return page();
    assert.equal(input, cardUrl);
    return new Response(png);
  };
  save('preview:' + source, { id: preview.id, suppressed: true });
  await Promise.all([
    previewShare({ ...message, content: 'https://pulsify.world/tracks/101' }, true),
    previewShare(message, true),
    previewShare(
      { ...message, id: 'manually-suppressed', author: { id: 'other-editor' }, fetch: async () => assert.fail('manually suppressed') },
      true,
    ),
  ]);
  assert.deepEqual(actions, ['edited']);
  assert.deepEqual(read('preview:' + source), { id: preview.id, suppressed: true });
  await previewShare({ ...message, content: 'removed link' }, true);
  assert.deepEqual(actions, ['edited', 'deleted']);
  assert.equal(read('preview:' + source), null);
});

test('deletion during the preview delay cancels publishing and never deletes an unrelated reply', async () => {
  const { save } = await import('../dist/state.js');
  const bot = { id: 'bot', bot: true };
  const message = {
    id: 'rapid-delete',
    content: url,
    author: { id: 'delete-user' },
    guild: { roles: { everyone: {} } },
    guildId: process.env.GUILD_ID,
    client: { user: bot },
    flags: { has: () => false },
    attachments: new Map(),
    mentions: { has: () => false },
    embeds: [],
    channel: {
      type: 0,
      permissionsFor: () => new PermissionsBitField(PermissionsBitField.All),
      messages: {
        fetch: async () => ({
          id: 'incorrect-id',
          author: bot,
          reference: { messageId: 'another-message' },
          delete: async () => assert.fail('wrong message'),
        }),
      },
    },
    fetch: async () => assert.fail('source was deleted'),
  };
  save('preview:' + message.id, 'incorrect-id');
  await Promise.all([previewShare(message, true), removePreview(message)]);
});
