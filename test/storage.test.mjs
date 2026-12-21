import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

test('a Railway volume retains bindings and feed state and a missing mount cannot create a new production store', (t) => {
  const volume = resolve(mkdtempSync('.test-bot-'));
  t.after(() => rmSync(volume, { recursive: true, force: true }));
  const env = {
    ...process.env,
    DISCORD_TOKEN: 'offline',
    GUILD_ID: '123456789012345678',
    RAILWAY_ENVIRONMENT_ID: 'testing',
    RAILWAY_VOLUME_MOUNT_PATH: volume,
    BOT_REQUIRE_VOLUME: 'true',
    BOT_DATA_DIR: '',
  };
  const run = (code, overrides = {}) =>
    spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `
    import { claimWorker, save, read } from './dist/state.js';
    import assert from 'node:assert/strict';
    const done = claimWorker();
    ${code}
    done();
  `,
      ],
      { env: { ...env, ...overrides }, encoding: 'utf8' },
    );
  const first = run("save('ROLE:Moderator','42'); save('feed:11:on-air',{id:'55'});");
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, /volume initialized/);
  const second = run("assert.equal(read('ROLE:Moderator'),'42'); assert.equal(read('feed:11:on-air').id,'55');");
  assert.equal(second.status, 0, second.stderr);
  assert.match(second.stdout, /volume restored/);
  const missing = resolve(volume, 'missing');
  for (const overrides of [
    { RAILWAY_VOLUME_MOUNT_PATH: missing },
    { BOT_DATA_DIR: process.cwd() },
    { RAILWAY_VOLUME_MOUNT_PATH: '', BOT_DATA_DIR: volume },
  ]) {
    const failure = run('', overrides);
    assert.notEqual(failure.status, 0);
    assert.match(failure.stderr, /Persistent bot volume unavailable/);
  }
  assert.equal(existsSync(missing), false);
});
