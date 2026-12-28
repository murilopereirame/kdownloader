import { type ChildProcess, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { chmod, lstat, mkdir, readdir, realpath, rename, rm, statfs } from 'node:fs/promises';
import path from 'node:path';
import { archiveOf, missingParts } from '../shared/parts.js';
import type { UnpackStatus } from '../shared/types.js';
import { type Db, transaction } from './db.js';
import { UserError } from './errors.js';

/** Adds " (1)" and so on until nothing has that name. */
export function freeName(dir: string, name: string, taken: (candidate: string) => boolean = () => false): string {
  const { name: stem, ext } = path.parse(name);
  let candidate = name;
  for (let i = 1; existsSync(path.join(dir, candidate)) || taken(candidate); i++) candidate = `${stem} (${i})${ext}`;
  return candidate;
}

class WrongPassword extends Error {}
class Cancelled extends Error {}
/** The message is shown to the person. */
class UnpackError extends Error {}

interface PackageRow {
  id: number;
  user_id: number;
  dir: string;
  own_dir: number;
  password: string | null;
  delete_archives: number;
}

interface Job {
  id: number;
  progress: number;
  child: ChildProcess | null;
  cancelled: boolean;
  finished: Promise<void>;
}

function explain(output: string): string {
  if (/no space left|disk full/i.test(output)) return 'The disk is full';
  if (/missing volume|unexpected end/i.test(output)) return 'The last part is missing, or a file is incomplete';
  if (/data error|crc failed|headers error/i.test(output)) return 'A part is damaged or missing';
  if (/cannot open the file as|can't open as archive|is not archive/i.test(output)) return "This file can't be opened as an archive";
  if (/unsupported method/i.test(output)) return "7-Zip doesn't know how this archive was packed";
  return '7-Zip could not unpack this archive';
}

/** Unpacks finished archives, one at a time. */
export class Unpacker {
  #timer: NodeJS.Timeout | null = null;
  #current: Job | null = null;

  constructor(private db: Db) {}

  async start(): Promise<void> {
    // Whatever was running when the app stopped starts over.
    const rows = this.db.prepare(`SELECT * FROM packages WHERE unpack = 'running'`).all() as unknown as PackageRow[];
    for (const row of rows) {
      await rm(this.#workDir(row), { recursive: true, force: true });
      this.#set(row.id, 'pending');
    }
    this.#timer = setInterval(() => this.#next(), 1000);
  }

  async stop(): Promise<void> {
    if (this.#timer) clearInterval(this.#timer);
    const current = this.#current;
    if (!current) return;
    await this.#kill(current);
    this.db.prepare(`UPDATE packages SET unpack = 'pending' WHERE id = ? AND unpack = 'running'`).run(current.id);
  }

  progress(packageId: number): number {
    return this.#current?.id === packageId ? this.#current.progress : 0;
  }

  /** Asks to unpack an archive that wasn't, or to try again. */
  request(packageId: number, password: string): void {
    const names = this.#names(packageId);
    if (!archiveOf(names)) throw new UserError('There is no archive to unpack.');
    const { changes } = this.db
      .prepare(
        `UPDATE packages SET unpack = 'pending', unpack_error = NULL, password = COALESCE(?, password)
         WHERE id = ? AND unpack IN ('none', 'failed', 'password')`,
      )
      .run(password || null, packageId);
    if (!changes) throw new UserError('This archive is already being unpacked.', 409);
    this.#next();
  }

  /** Stops unpacking a package that is about to go. Returns what was unpacked from it. */
  async cancel(packageId: number): Promise<string[]> {
    this.db.prepare(`UPDATE packages SET unpack = 'none' WHERE id = ? AND unpack = 'pending'`).run(packageId);
    if (this.#current?.id === packageId) await this.#kill(this.#current);
    const row = this.db.prepare('SELECT outputs FROM packages WHERE id = ?').get(packageId);
    return row ? (JSON.parse(row.outputs as string) as string[]) : [];
  }

  passwords(userId: number): string[] {
    const rows = this.db.prepare('SELECT password FROM passwords WHERE user_id = ? ORDER BY id').all(userId);
    return rows.map((row) => row.password as string);
  }

  savePasswords(userId: number, passwords: string[]): void {
    transaction(this.db, () => {
      this.db.prepare('DELETE FROM passwords WHERE user_id = ?').run(userId);
      const add = this.db.prepare('INSERT OR IGNORE INTO passwords (user_id, password) VALUES (?, ?)');
      for (const password of passwords) add.run(userId, password);
    });
  }

  async #kill(current: Job): Promise<void> {
    current.cancelled = true;
    current.child?.kill('SIGKILL');
    await current.finished;
  }

  #names(packageId: number): string[] {
    return this.db
      .prepare('SELECT name FROM files WHERE package_id = ?')
      .all(packageId)
      .map((row) => row.name as string);
  }

  #set(id: number, status: UnpackStatus, error: string | null = null): void {
    this.db.prepare('UPDATE packages SET unpack = ?, unpack_error = ? WHERE id = ?').run(status, error, id);
  }

  /** Next to the archive, so moving the result is instant. */
  #workDir(row: PackageRow): string {
    return path.join(row.dir, `.unpacking-${row.id}`);
  }

  #next(): void {
    if (this.#current) return;
    const rows = this.db
      .prepare(
        `SELECT * FROM packages p WHERE unpack = 'pending'
         AND NOT EXISTS (SELECT 1 FROM files f WHERE f.package_id = p.id AND f.status != 'done') ORDER BY id`,
      )
      .all() as unknown as PackageRow[];
    const row = rows.find((candidate) => !missingParts(this.#names(candidate.id)));
    if (!row) return;
    this.#set(row.id, 'running');
    const current: Job = { id: row.id, progress: 0, child: null, cancelled: false, finished: Promise.resolve() };
    this.#current = current;
    current.finished = this.#unpack(row)
      // Cleaned up before the result shows, so nothing half-done is left in the folder by then.
      .finally(() => rm(this.#workDir(row), { recursive: true, force: true }).catch((error) => console.error(error)))
      .catch((error: Error) => {
        if (error instanceof Cancelled) return;
        if (error instanceof WrongPassword) return this.#set(row.id, 'password');
        if (!(error instanceof UnpackError)) console.error(error);
        this.#set(row.id, 'failed', error instanceof UnpackError ? error.message : 'Could not save the unpacked files');
      })
      .finally(() => (this.#current = null));
  }

  async #unpack(row: PackageRow): Promise<void> {
    const names = this.#names(row.id);
    const name = archiveOf(names);
    if (!name || !existsSync(path.join(row.dir, name))) throw new UnpackError('The archive is no longer there');
    const archive = path.join(row.dir, name);
    const work = this.#workDir(row);
    const candidates = new Set(['', ...(row.password ? [row.password] : []), ...this.passwords(row.user_id)]);
    for (const password of candidates) {
      try {
        const { encrypted, size } = await this.#list(archive, password);
        if (encrypted && !password) continue;
        const disk = await statfs(row.dir);
        if (size > disk.bavail * disk.bsize) throw new UnpackError('Not enough free space to unpack this');
        await rm(work, { recursive: true, force: true });
        await mkdir(work);
        await this.#run(['x', '-y', '-bso0', '-bse2', '-bsp1', `-o${work}`, '--', archive], password);
      } catch (error) {
        if (error instanceof WrongPassword) continue;
        throw error;
      }
      await this.#finish(row, name, work, names);
      if (password) {
        this.db.prepare('INSERT OR IGNORE INTO passwords (user_id, password) VALUES (?, ?)').run(row.user_id, password);
      }
      return;
    }
    throw new WrongPassword();
  }

  async #finish(row: PackageRow, name: string, work: string, names: string[]): Promise<void> {
    await this.#tidy(await realpath(work), work);
    if (this.#current?.cancelled) throw new Cancelled();
    const outputs: string[] = [];
    if (row.own_dir) {
      for (const entry of await readdir(work)) {
        const target = path.join(row.dir, freeName(row.dir, entry));
        await rename(path.join(work, entry), target);
        outputs.push(target);
      }
    } else {
      const target = path.join(row.dir, freeName(row.dir, path.parse(name).name));
      await rename(work, target);
      outputs.push(target);
    }
    this.db.prepare('UPDATE packages SET outputs = ? WHERE id = ?').run(JSON.stringify(outputs), row.id);
    if (row.delete_archives) {
      for (const file of names) await rm(path.join(row.dir, file), { force: true });
    }
    this.#set(row.id, 'done');
  }

  /** Drops links that lead out of the folder, and makes sure the owner can open and delete everything. */
  async #tidy(root: string, dir: string): Promise<void> {
    await chmod(dir, 0o755);
    for (const entry of await readdir(dir)) {
      const at = path.join(dir, entry);
      const stat = await lstat(at);
      if (stat.isSymbolicLink()) {
        const target = await realpath(at).catch(() => null);
        if (!target?.startsWith(root + path.sep)) await rm(at);
      } else if (stat.isDirectory()) await this.#tidy(root, at);
      else if (stat.isFile()) await chmod(at, 0o644 | (stat.mode & 0o111));
      else await rm(at);
    }
  }

  async #list(archive: string, password: string): Promise<{ encrypted: boolean; size: number }> {
    const output = await this.#run(['l', '-slt', '-bse2', '-bsp0', '--', archive], password);
    // What comes before the line of dashes is about the archive itself.
    const entries = output.slice(output.indexOf('\n----------'));
    let size = 0;
    for (const match of entries.matchAll(/^Size = (\d+)$/gm)) size += Number(match[1]);
    return { encrypted: /^Encrypted = \+$/m.test(entries), size };
  }

  /** The password goes in through stdin, since command lines are visible to other processes. */
  #run(args: string[], password: string): Promise<string> {
    return new Promise((resolve, reject) => {
      const current = this.#current!;
      if (current.cancelled) return reject(new Cancelled());
      const child = spawn('7z', args, { env: { PATH: process.env.PATH, LC_ALL: 'C.UTF-8' }, stdio: 'pipe' });
      current.child = child;
      let output = '';
      let errors = '';
      let wrong = false;
      const listing = args[0] === 'l';
      child.stdin.on('error', () => {});
      child.stdin.end(`${password}\n`);
      child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
        if (listing) output += chunk;
        else current.progress = Number([...chunk.matchAll(/(\d+)%/g)].at(-1)?.[1] ?? current.progress);
      });
      child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
        errors = (errors + chunk).slice(-20_000);
        if (wrong || !/wrong password/i.test(errors)) return;
        wrong = true;
        // It would go on and fail for every other file too.
        child.kill('SIGKILL');
      });
      child.on('error', reject);
      child.on('close', (code) => {
        current.child = null;
        if (current.cancelled) reject(new Cancelled());
        else if (wrong) reject(new WrongPassword());
        // 1 stands for warnings that don't affect the files.
        else if (code === 0 || code === 1) resolve(output);
        else reject(new UnpackError(explain(errors)));
      });
    });
  }
}
