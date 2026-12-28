import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export type Db = DatabaseSync;

/** The built-in route that uses the normal connection. */
export const DIRECT = 1;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin', 'user'))
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS routes (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('direct', 'http', 'socks5', 'vpn')),
  host TEXT,
  port INTEGER,
  username TEXT,
  password TEXT,
  env_key TEXT UNIQUE,
  renamed INTEGER NOT NULL DEFAULT 0,
  exit_ip TEXT,
  location TEXT,
  checked_at INTEGER,
  check_error TEXT
);
INSERT OR IGNORE INTO routes (id, name, type) VALUES (${DIRECT}, 'Direct', 'direct');
CREATE TABLE IF NOT EXISTS sites (
  host TEXT PRIMARY KEY,
  route_id INTEGER NOT NULL REFERENCES routes(id) ON DELETE RESTRICT
);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS packages (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  dir TEXT NOT NULL,
  own_dir INTEGER NOT NULL,
  route_id INTEGER NOT NULL REFERENCES routes(id) ON DELETE RESTRICT
);
CREATE TABLE IF NOT EXISTS files (
  id INTEGER PRIMARY KEY,
  package_id INTEGER NOT NULL REFERENCES packages(id) ON DELETE CASCADE,
  url TEXT NOT NULL,
  name TEXT NOT NULL,
  status TEXT NOT NULL,
  error TEXT,
  total INTEGER NOT NULL DEFAULT 0,
  done INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS files_by_package ON files(package_id);
CREATE INDEX IF NOT EXISTS files_by_status ON files(status);
`;

/** Changes since the first release. Each one runs once, and `user_version` counts them. */
const MIGRATIONS = [
  `ALTER TABLE packages ADD COLUMN unpack TEXT NOT NULL DEFAULT 'none';
   ALTER TABLE packages ADD COLUMN unpack_error TEXT;
   ALTER TABLE packages ADD COLUMN password TEXT;
   ALTER TABLE packages ADD COLUMN delete_archives INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE packages ADD COLUMN outputs TEXT NOT NULL DEFAULT '[]';
   CREATE TABLE passwords (
     id INTEGER PRIMARY KEY,
     user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     password TEXT NOT NULL,
     UNIQUE (user_id, password)
   );`,
  // Where a page led last time, and when to ask a site again that wanted a break.
  `ALTER TABLE files ADD COLUMN link TEXT;
   ALTER TABLE files ADD COLUMN retry_at INTEGER;`,
  // For links with a password. Some sites only tell the name of the file once they have it.
  `ALTER TABLE files ADD COLUMN link_password TEXT;
   ALTER TABLE files ADD COLUMN unnamed INTEGER NOT NULL DEFAULT 0;`,
  // `notified` holds the events a download was in at the last look. Older downloads start with all, so they stay quiet.
  `CREATE TABLE webhooks (
     id INTEGER PRIMARY KEY,
     user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     name TEXT NOT NULL,
     url TEXT NOT NULL,
     headers TEXT NOT NULL,
     body TEXT NOT NULL,
     events TEXT NOT NULL,
     enabled INTEGER NOT NULL,
     last_at INTEGER,
     last_error TEXT
   );
   ALTER TABLE packages ADD COLUMN notified TEXT NOT NULL DEFAULT '';
   UPDATE packages SET notified = 'captcha password finished failed';`,
];

function migrate(db: Db): void {
  const { user_version: version } = db.prepare('PRAGMA user_version').get() as { user_version: number };
  MIGRATIONS.slice(version).forEach((sql, i) =>
    transaction(db, () => {
      db.exec(sql);
      db.exec(`PRAGMA user_version = ${version + i + 1}`);
    }),
  );
}

export function openDb(dataDir: string): Db {
  mkdirSync(dataDir, { recursive: true });
  const db = new DatabaseSync(path.join(dataDir, 'kdownloader.db'));
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  db.exec(SCHEMA);
  migrate(db);
  return db;
}

export function transaction<T>(db: Db, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
