import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Collection, PermissionsBitField, PermissionFlagsBits as V } from 'discord.js';
Object.assign(process.env, {
  GUILD_ID: '123456789012345678',
  DISCORD_TOKEN: 'offline',
  BOT_DATA_DIR: ':memory:',
  ON_AIR_CHANNEL_ID: 'radio',
  THE_PULSIFY_10_CHANNEL_ID: 'chart',
  OUT_NOW_CHANNEL_ID: 'releases',
});
const { runFeed, radio, chartCard, musicMessage, feedRoom } = await import('../dist/feeds.js');
const { read, save } = await import('../dist/state.js');
const track = { title: 'Live', artistName: 'Demo' };
const weekStart = '2026-12-14';
globalThis.fetch = async (url) =>
  Response.json(
    url.includes('now-playing')
      ? { onAir: true, current: track }
      : url.endsWith('editions')
        ? [{ weekStart }]
        : { weekStart, number: 15, entries: [{ rank: 1, track }] },
  );

const bot = { id: 'bot' };
const guild = { channels: { cache: new Collection() }, roles: { everyone: {} } };
function channel(id, name, messages) {
  const room = {
    id,
    name,
    type: 0,
    client: { user: bot },
    isThread: () => false,
    permissionsFor: () => new PermissionsBitField([V.ViewChannel, V.ReadMessageHistory]),
    messages: { fetch: async () => new Collection(messages.map((m) => [m.id, m])) },
    send: () => assert.fail('Recovery must not send a new post'),
  };
  guild.channels.cache.set(id, room);
  return room;
}
async function card(id, post) {
  return { id, author: bot, components: (await musicMessage(post, false)).components };
}

test('a fresh store adopts the original public radio card and chart without reposting', async () => {
  const original = await card('original', await radio());
  const room = channel('radio', '📻➤on-air', [{ ...original, id: 'other', author: { id: 'someone' } }, original]);
  let edits = 0;
  room.messages.edit = async (id, msg) => {
    assert.equal(id, 'original');
    assert.deepEqual(msg.allowedMentions, { parse: [] });
    edits++;
    return { id };
  };
  channel('chart', 'the-pulsify-10', [await card('edition15', await chartCard())]);
  for (const key of ['on-air', 'the-pulsify-10']) await Promise.all([runFeed(guild, key), runFeed(guild, key)]);
  assert.equal(edits, 1);
  assert.equal(read('feed:radio:on-air').id, 'original');
  assert.equal(read('feed:chart:the-pulsify-10'), weekStart);
});

test('ambiguous history, missing access and renamed channels fail safely', async () => {
  save('feed:radio:on-air', null);
  const original = await card('original', await radio());
  const room = channel('radio', 'on-air', [original, { ...original, id: 'duplicate' }]);
  await assert.rejects(runFeed(guild, 'on-air'), /Multiple radio/);
  room.messages.fetch = async () => {
    throw Error('history unavailable');
  };
  await assert.rejects(runFeed(guild, 'on-air'), /history unavailable/);
  room.permissionsFor = () => new PermissionsBitField([V.ViewChannel]);
  await assert.rejects(runFeed(guild, 'on-air'), /Need message history/);
  room.name = 'renamed';
  assert.equal(feedRoom(guild, 'on-air'), undefined);
});
