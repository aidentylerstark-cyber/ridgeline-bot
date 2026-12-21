import { AsyncLocalStorage } from 'node:async_hooks';
import { existsSync, mkdirSync, realpathSync } from 'node:fs';
import { isAbsolute, join, relative } from 'node:path';
import { DatabaseSync, type StatementSync } from 'node:sqlite';
import { config } from './config.js';

const dir = process.env.BOT_DATA_DIR || process.env.RAILWAY_VOLUME_MOUNT_PATH || '.data';
const stateFile = join(dir, config.guildId + '-state.sqlite');
const lookup = 'SELECT value FROM state WHERE key = ?';
const audit = new AsyncLocalStorage<{ db?: DatabaseSync; get?: StatementSync }>();
export const inspecting = () => audit.getStore() !== undefined;

// A BOT_DATA_DIR override outside the volume is still ephemeral.
export function hasVolume() {
  const mount = process.env.RAILWAY_VOLUME_MOUNT_PATH;
  if (!mount || !isAbsolute(mount) || mount === '/' || !existsSync(mount) || !existsSync(dir)) return false;
  const path = relative(realpathSync(mount), realpathSync(dir));
  return !isAbsolute(path) && path !== '..' && !path.startsWith('../');
}

function database(name: string) {
  if (inspecting()) throw new Error('Read-only inspection');
  if (dir === ':memory:') return new DatabaseSync(dir);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return new DatabaseSync(join(dir, config.guildId + '-' + name + '.sqlite'));
}

// A separate SQLite file holds the OS lock until the worker exits, including on crashes.
export function claimWorker() {
  if (process.env.BOT_REQUIRE_VOLUME === 'true' && !hasVolume())
    throw new Error('Persistent bot volume unavailable. Refusing to initialize temporary storage.');
  const lock = database('worker');
  try {
    lock.exec('BEGIN EXCLUSIVE');
  } catch {
    lock.close();
    throw new Error('Another Pulsify worker holds the data directory');
  }
  try {
    // Verify the state file can be opened and written before connecting to Discord.
    const returning = read<number>('worker:started') !== undefined;
    save('worker:started', Date.now());
    if (process.env.RAILWAY_ENVIRONMENT_ID)
      console.log('[Pulsify] Storage', hasVolume() ? 'volume' : 'ephemeral', returning ? 'restored' : 'initialized');
  } catch (error) {
    lock.close();
    throw error;
  }
  return () => lock.close();
}

// Imports alone must never initialize a volume. Open the worker's writer on first use.
function openWriter() {
  const db = database('state');
  db.exec('PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS state (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
  return {
    db,
    get: db.prepare(lookup),
    put: db.prepare('INSERT OR REPLACE INTO state VALUES (?, ?)'),
  };
}
let writer: ReturnType<typeof openWriter> | undefined;
const writable = () => (writer ??= openWriter());

// Only the synchronous report builder runs in this scope. Concurrent bot tasks keep their own access.
export function inspectState<T>(inspect: (available: boolean) => T): T {
  const current = audit.getStore();
  if (current) return inspect(!!current.db);
  const db = dir === ':memory:' ? writer?.db : existsSync(stateFile) ? new DatabaseSync(stateFile, { readOnly: true }) : undefined;
  try {
    if (!db?.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='state'").get()) return audit.run({}, () => inspect(false));
    return audit.run({ db, get: db.prepare(lookup) }, () => inspect(true));
  } finally {
    if (dir !== ':memory:') db?.close();
  }
}

export function read<T>(key: string): T | undefined {
  const row = (audit.getStore() ?? writable()).get?.get(key);
  return row ? (JSON.parse(String(row.value)) as T) : undefined;
}
export function save(key: string, value: unknown) {
  if (inspecting()) throw new Error('Read-only inspection');
  writable().put.run(key, JSON.stringify(value));
}
export function entries<T>(prefix: string): [string, T][] {
  const db = (audit.getStore() ?? writable()).db;
  if (!db) return [];
  return db
    .prepare('SELECT key,value FROM state WHERE substr(key,1,length(?))=?')
    .all(prefix, prefix)
    .map((row) => [String(row.key).slice(prefix.length), JSON.parse(String(row.value)) as T]);
}
export function allocate(key: string, floor: number): number {
  const next = Math.max(read<number>(key) ?? 0, floor) + 1;
  save(key, next);
  return next;
}

const queues = new Map<string, Promise<void>>();
export async function serial<T>(key: string, action: () => Promise<T>): Promise<T> {
  const result = (queues.get(key) ?? Promise.resolve()).then(action);
  const tail = result.then(
    () => {},
    () => {},
  );
  queues.set(key, tail);
  try {
    return await result;
  } finally {
    if (queues.get(key) === tail) queues.delete(key);
  }
}
