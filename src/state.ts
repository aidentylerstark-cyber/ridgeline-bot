import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { config } from './config.js';

const dir = process.env.BOT_DATA_DIR || process.env.RAILWAY_VOLUME_MOUNT_PATH || '.data';
function database(name: string) {
  if (dir === ':memory:') return new DatabaseSync(dir);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return new DatabaseSync(join(dir, config.guildId + '-' + name + '.sqlite'));
}

// A separate SQLite file holds the OS lock until the worker exits, including on crashes.
export function claimWorker() {
  const lock = database('worker');
  try {
    lock.exec('BEGIN EXCLUSIVE');
  } catch {
    lock.close();
    throw new Error('Another Pulsify worker holds the data directory');
  }
  return () => lock.close();
}

const db = database('state');
db.exec('PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS state (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
const get = db.prepare('SELECT value FROM state WHERE key = ?');
const put = db.prepare('INSERT OR REPLACE INTO state VALUES (?, ?)');
export function read<T>(key: string): T | undefined {
  const row = get.get(key);
  return row ? (JSON.parse(String(row.value)) as T) : undefined;
}
export function save(key: string, value: unknown) {
  put.run(key, JSON.stringify(value));
}
export function entries<T>(prefix: string): [string, T][] {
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
