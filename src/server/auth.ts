import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import type { Role, UserView } from '../shared/types.js';
import { type Db, transaction } from './db.js';
import { UserError } from './errors.js';

const scryptAsync = promisify(scrypt) as (password: string, salt: Buffer, length: number) => Promise<Buffer>;
export const SESSION_DAYS = 30;
const MAX_FAILURES = 10;
const FAILURE_WINDOW = 15 * 60_000;

export interface User {
  id: number;
  username: string;
  role: Role;
}

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  return `${salt.toString('hex')}:${(await scryptAsync(password, salt, 64)).toString('hex')}`;
}

async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [salt, hash] = stored.split(':') as [string, string];
  return timingSafeEqual(await scryptAsync(password, Buffer.from(salt, 'hex'), 64), Buffer.from(hash, 'hex'));
}

export class Auth {
  #failures = new Map<string, { count: number; until: number }>();
  /** Checked when the username is unknown, so both cases take the same time. */
  #decoy = hashPassword(randomBytes(16).toString('hex'));

  constructor(private db: Db) {}

  needsSetup(): boolean {
    return !this.db.prepare('SELECT 1 FROM users LIMIT 1').get();
  }

  async setup(username: string, password: string): Promise<User> {
    const hash = await this.#validate(username, password);
    return transaction(this.db, () => {
      if (!this.needsSetup()) throw new UserError('KDownloader is already set up. Sign in instead.', 409);
      return this.#insert(username, hash, 'admin');
    });
  }

  async create(username: string, password: string, role: Role): Promise<User> {
    const hash = await this.#validate(username, password);
    if (this.db.prepare('SELECT 1 FROM users WHERE username = ?').get(username)) {
      throw new UserError('That name is already taken.', 409);
    }
    return this.#insert(username, hash, role);
  }

  async setPassword(userId: number, password: string): Promise<void> {
    const hash = await this.#validate('ok', password);
    this.db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hash, userId);
    this.db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
  }

  list(): UserView[] {
    return this.db
      .prepare(
        `SELECT u.id, u.username, u.role, COUNT(p.id) AS downloads
         FROM users u LEFT JOIN packages p ON p.user_id = u.id GROUP BY u.id ORDER BY u.id`,
      )
      .all() as unknown as UserView[];
  }

  remove(userId: number): void {
    this.db.prepare('DELETE FROM users WHERE id = ?').run(userId);
  }

  async login(username: string, password: string, address: string): Promise<string> {
    const failures = this.#failures.get(address);
    if (failures && failures.until < Date.now()) this.#failures.delete(address);
    else if (failures && failures.count >= MAX_FAILURES) {
      throw new UserError('Too many attempts. Try again in 15 minutes.', 429);
    }
    const row = this.db.prepare('SELECT id, password_hash FROM users WHERE username = ?').get(username) as
      | { id: number; password_hash: string }
      | undefined;
    const ok = await verifyPassword(password, row?.password_hash ?? (await this.#decoy));
    if (!row || !ok) {
      const count = (this.#failures.get(address)?.count ?? 0) + 1;
      this.#failures.set(address, { count, until: Date.now() + FAILURE_WINDOW });
      throw new UserError('Wrong name or password.', 401);
    }
    this.#failures.delete(address);
    return this.startSession(row.id);
  }

  startSession(userId: number): string {
    const token = randomBytes(32).toString('base64url');
    this.db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(Date.now());
    this.db
      .prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)')
      .run(sha256(token), userId, Date.now() + SESSION_DAYS * 86_400_000);
    return token;
  }

  endSession(token: string): void {
    this.db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha256(token));
  }

  userFor(token: string | undefined): User | null {
    if (!token) return null;
    const user = this.db
      .prepare(
        `SELECT u.id, u.username, u.role FROM sessions s JOIN users u ON u.id = s.user_id
         WHERE s.token_hash = ? AND s.expires_at > ?`,
      )
      .get(sha256(token), Date.now());
    return (user as unknown as User) ?? null;
  }

  async #validate(username: string, password: string): Promise<string> {
    // The name is also the person's folder.
    if (!/^[a-z0-9][a-z0-9_-]{0,31}$/i.test(username)) {
      throw new UserError('Use 1 to 32 letters, digits, "-" or "_" for the name.');
    }
    if (password.length < 8) throw new UserError('Use at least 8 characters for the password.');
    return hashPassword(password);
  }

  #insert(username: string, hash: string, role: Role): User {
    const { lastInsertRowid } = this.db
      .prepare('INSERT INTO users (username, password_hash, role) VALUES (?, ?, ?)')
      .run(username, hash, role);
    return { id: Number(lastInsertRowid), username, role };
  }
}
