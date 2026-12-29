import { mkdirSync } from 'node:fs';
import { rm, rmdir, statfs } from 'node:fs/promises';
import path from 'node:path';
import type { DownloadsView, FileStatus, FileView, PackageView, PageInput, Settings, UnpackStatus } from '../shared/types.js';
import { type Aria2, Aria2Stuck, type Transfer } from './aria2.js';
import type { User } from './auth.js';
import type { Browser, BrowserPage } from './browser.js';
import { type Db, transaction } from './db.js';
import { Flusher } from './flusher.js';
import { UserError } from './errors.js';
import { archiveOf, belongsTo, groupParts, missingParts, partOf } from '../shared/parts.js';
import { fileNameFrom, safeFolder, safeName } from './names.js';
import { type Network, RouteUnavailable } from './network.js';
import { type Peek, peek } from './probe.js';
import type { Relay } from './relay.js';
import type { Sites } from './sites/index.js';
import { type DirectLink, NeedsBrowser, NeedsPassword, SiteError, SiteWait } from './sites/site.js';
import { freeName, type Unpacker } from './unpack.js';

const DEFAULTS: Settings = { maxActive: 3, connections: 8 };
/** aria2 codes for answers from the site itself. Another try or route won't change them soon. */
const SITE_ERRORS: Record<string, string> = {
  '3': 'File not found',
  '4': 'File not found',
  '8': "The site can't resume this file",
  '9': 'The disk is full',
  '13': 'A file with this name already exists',
  '14': 'Could not write to the folder',
  '15': 'Could not write to the folder',
  '16': 'Could not write to the folder',
  '17': 'Could not write to the folder',
  '18': 'Could not create the folder',
  '24': 'The site wants a login',
};
/** Codes for trouble on this side, or a site that can't do what's needed. A new link would not help. */
const LINK_IS_FINE = new Set(['8', '9', '13', '14', '15', '16', '17', '18']);
const STALL_TICKS = 10;
const ROUTE_RETRY_MS = 10_000;
/** A page nobody looks at any more is closed after this time. */
const PAGE_IDLE_MS = 45_000;
const MAX_PAGES = 3;
/** How long a link that somebody solved a captcha for counts as new. */
const FRESH_MS = 120_000;
/** How long a site gets fewer connections after it broke off a download with several. */
const CAREFUL_MS = 10 * 60_000;
/** How often a link from a captcha may fail before somebody has to solve a new one. */
const MAX_DOUBTS = 3;

interface FileRow {
  id: number;
  package_id: number;
  url: string;
  name: string;
  status: FileStatus;
  dir: string;
  route_id: number;
  total: number;
  done: number;
  /** The direct link a page led to last time, as JSON. */
  link: string | null;
  /** The password of the link itself, not of an archive in it. */
  link_password: string | null;
  /** 1 while the name is made up, because the site only tells it when the download starts. */
  unnamed: number;
}

interface PackageRow {
  id: number;
  dir: string;
  own_dir: number;
  unpack: UnpackStatus;
}

/** A page that somebody is looking at to solve a captcha. */
interface Looking {
  page: BrowserPage;
  seen: number;
}

interface Live {
  gid: string;
  path: string;
  done: number;
  speed: number;
  connections: number;
  stalled: number;
  /** The most connections it may use. */
  split: number;
  /** Bytes at the start, for a link that came from a page. */
  from: number | null;
}

export interface NewFile {
  url: string;
  name: string;
  /** Bytes, or 0 when the site didn't say. */
  size: number;
  linkPassword?: string;
  unnamed?: boolean;
}

export interface UnpackChoice {
  unpack: boolean;
  password: string;
  deleteArchives: boolean;
}

const FILE_ROW = `SELECT f.id, f.package_id, f.url, f.name, f.status, f.total, f.done, f.link, f.link_password, f.unnamed, p.dir, p.route_id
  FROM files f JOIN packages p ON p.id = f.package_id`;

export class Downloads {
  #live = new Map<number, Live>();
  /** Files being started or stopped right now. The scheduler leaves them alone. */
  #busy = new Map<number, Promise<void>>();
  /** Stops the search for a direct link. */
  #preparing = new Map<number, AbortController>();
  #looking = new Map<number, Looking>();
  /** When somebody solved the captcha for a file that didn't start yet. */
  #fresh = new Map<number, number>();
  /** How often the link of a file failed since the last progress. */
  #doubts = new Map<number, number>();
  /** Routes and sites where a download with several connections broke off. They get fewer for some time. */
  #careful = new Map<string, { connections: number; until: number }>();
  #timer: NodeJS.Timeout | null = null;
  #flusher = new Flusher(
    () =>
      new Map(
        [...this.#live].map(([id, { gid, path, done }]) => [id, { path, done, limit: (speed: number) => this.aria2.limit(gid, speed) }]),
      ),
  );
  #ticking: Promise<void> | null = null;
  #lastRouteRetry = 0;

  constructor(
    private db: Db,
    private aria2: Aria2,
    private network: Network,
    private unpacker: Unpacker,
    private sites: Sites,
    private browser: Browser,
    private relay: Relay,
    private root: string,
  ) {}

  start(): void {
    this.requeueActive();
    this.#timer = setInterval(() => {
      void this.tick();
      void this.#flusher.run();
    }, 1000);
  }

  async stop(): Promise<void> {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = null;
    await this.#ticking;
    for (const controller of this.#preparing.values()) controller.abort();
    await this.browser.stop();
    await Promise.all(this.#busy.values());
  }

  /** After a restart no transfer is running, whatever the database says. */
  requeueActive(): void {
    this.#live.clear();
    this.db.exec(`UPDATE files SET status = 'queued' WHERE status IN ('active', 'preparing')`);
  }

  settings(): Settings {
    const rows = this.db.prepare('SELECT key, value FROM settings').all() as { key: string; value: number }[];
    return { ...DEFAULTS, ...Object.fromEntries(rows.map((row) => [row.key, row.value])) };
  }

  saveSettings(settings: Settings): void {
    const save = this.db.prepare(
      'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value',
    );
    save.run('maxActive', settings.maxActive);
    save.run('connections', settings.connections);
  }

  userDir(user: User): string {
    return path.join(this.root, user.username.toLowerCase());
  }

  add(user: User, items: { file: NewFile; routeId: number }[], folder: string, choice: UnpackChoice): void {
    const base = path.join(this.userDir(user), ...safeFolder(folder));
    mkdirSync(base, { recursive: true });
    const clean = items.map(({ file, routeId }) => ({ ...file, name: safeName(file.name), routeId }));
    transaction(this.db, () => {
      const addPackage = this.db.prepare(
        `INSERT INTO packages (user_id, name, dir, own_dir, route_id, unpack, password, delete_archives)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const routeId of new Set(clean.map((item) => item.routeId))) {
        for (const group of groupParts(clean.filter((item) => item.routeId === routeId))) {
          // The parts of an archive have to keep their names, so each set gets its own folder.
          const ownDir = group.items.length > 1 || !!partOf(group.items[0]!.name);
          const names = group.items.map((item) => item.name);
          // The file to open may be the one that's still missing.
          const mayUnpack = group.items.some((item) => item.unnamed) || !!(archiveOf(names) ?? missingParts(names));
          const unpack = choice.unpack && mayUnpack ? 'pending' : 'none';
          const dir = ownDir ? path.join(base, this.#freeName(base, safeName(group.name))) : base;
          const { lastInsertRowid } = addPackage.run(
            user.id,
            group.name,
            dir,
            ownDir ? 1 : 0,
            routeId,
            unpack,
            choice.password || null,
            choice.deleteArchives ? 1 : 0,
          );
          for (const item of group.items) this.#insert(Number(lastInsertRowid), { ...item, name: this.#freeName(dir, item.name) });
        }
      }
    });
    void this.tick();
  }

  #insert(packageId: number, file: NewFile): void {
    this.db
      .prepare(`INSERT INTO files (package_id, url, name, total, link_password, unnamed, status) VALUES (?, ?, ?, ?, ?, ?, 'queued')`)
      .run(packageId, file.url, file.name, file.size, file.linkPassword || null, file.unnamed ? 1 : 0);
  }

  /** Puts the real name on a file that had none. Until then nothing of it is on disk. */
  #giveName(row: FileRow, { name, size }: { name: string; size: number }): void {
    transaction(this.db, () => {
      const pack = this.db.prepare('SELECT * FROM packages WHERE id = ?').get(row.package_id) as unknown as PackageRow;
      const files = () =>
        this.db.prepare('SELECT id, name, unnamed, status FROM files WHERE package_id = ?').all(pack.id) as unknown as Pick<
          FileRow,
          'id' | 'name' | 'unnamed' | 'status'
        >[];
      const real = safeName(name);
      const part = partOf(real);
      if (files().every((file) => file.unnamed)) {
        // The first name decides on the folder. The parts of an archive get one of their own.
        const base = pack.own_dir ? path.dirname(pack.dir) : pack.dir;
        pack.dir = part ? path.join(base, this.#freeName(base, safeName(part.stem))) : base;
        pack.own_dir = part ? 1 : 0;
        this.db.prepare('UPDATE packages SET dir = ?, own_dir = ? WHERE id = ?').run(pack.dir, pack.own_dir, pack.id);
      }
      // A new link for a part that failed takes its place.
      const old = files().find((file) => file.id !== row.id && file.status === 'failed' && file.name.toLowerCase() === real.toLowerCase());
      if (old) this.db.prepare('DELETE FROM files WHERE id = ?').run(old.id);
      this.db.prepare('UPDATE files SET name = ?, total = ?, unnamed = 0 WHERE id = ?').run(old ? real : this.#freeName(pack.dir, real), size, row.id);
      const all = files();
      if (all.some((file) => file.unnamed)) return;
      // With every name known, files that turn out not to belong together go their own way in the list.
      groupParts(all.map(({ id, name }) => ({ id, name }))).forEach((group, i) => {
        const names = group.items.map((file) => file.name);
        const unpack = pack.unpack === 'pending' && !(archiveOf(names) ?? missingParts(names)) ? 'none' : pack.unpack;
        if (!i) return void this.db.prepare('UPDATE packages SET name = ?, unpack = ? WHERE id = ?').run(group.name, unpack, pack.id);
        const { lastInsertRowid } = this.db
          .prepare(
            `INSERT INTO packages (user_id, name, dir, own_dir, route_id, unpack, password, delete_archives)
             SELECT user_id, ?, dir, own_dir, route_id, ?, password, delete_archives FROM packages WHERE id = ?`,
          )
          .run(group.name, unpack, pack.id);
        for (const file of group.items) this.db.prepare('UPDATE files SET package_id = ? WHERE id = ?').run(lastInsertRowid, file.id);
      });
    });
  }

  /** Tries files that wait for the password of their link again, with a new one. */
  setLinkPassword(user: User, packageId: number, password: string): void {
    const waiting = this.#rows(user, packageId, `f.status = 'password'`);
    if (!waiting.length) throw new UserError('No file here waits for a password.', 409);
    // The rest of the package most likely has the same password.
    const old = new Set(waiting.map((row) => row.link_password));
    const save = this.db.prepare('UPDATE files SET link_password = ? WHERE id = ?');
    for (const row of this.#rows(user, packageId, `f.status != 'done'`)) if (old.has(row.link_password)) save.run(password, row.id);
    for (const row of waiting) this.#setStatus(row.id, 'queued');
    void this.tick();
  }

  #freeName(dir: string, name: string): string {
    const taken = (candidate: string) =>
      !!this.db
        .prepare(
          `SELECT 1 FROM files f JOIN packages p ON p.id = f.package_id
           WHERE (p.dir = ? AND f.name = ? COLLATE NOCASE AND f.status != 'done') OR (p.own_dir = 1 AND p.dir = ?)`,
        )
        .get(dir, candidate, path.join(dir, candidate));
    return freeName(dir, name, taken);
  }

  async view(user: User): Promise<DownloadsView> {
    const packages = this.db
      .prepare(
        `SELECT p.id, p.name, p.dir, p.unpack, p.unpack_error, r.name AS route FROM packages p JOIN routes r ON r.id = p.route_id
         WHERE p.user_id = ? ORDER BY p.id DESC`,
      )
      .all(user.id) as {
      id: number;
      name: string;
      dir: string;
      unpack: UnpackStatus;
      unpack_error: string | null;
      route: string;
    }[];
    const files = this.db
      .prepare(
        `SELECT f.id, f.package_id, f.name, f.url, f.status, f.error, f.retry_at AS retryAt, f.unnamed, f.total, f.done
         FROM files f JOIN packages p ON p.id = f.package_id WHERE p.user_id = ? ORDER BY f.id`,
      )
      .all(user.id) as unknown as (Omit<FileView, 'speed' | 'connections'> & { package_id: number; unnamed: number })[];
    const byPackage = new Map<number, FileView[]>();
    const unnamed = new Set<number>();
    for (const { package_id, unnamed: noName, ...file } of files) {
      if (noName) unnamed.add(package_id);
      const live = this.#live.get(file.id);
      const list = byPackage.get(package_id) ?? [];
      list.push({ ...file, speed: live?.speed ?? 0, connections: live?.connections ?? 0 });
      byPackage.set(package_id, list);
    }
    const disk = await statfs(this.root).catch(() => null);
    return {
      packages: packages.map((row): PackageView => {
        const files = byPackage.get(row.id) ?? [];
        const names = files.map((file) => file.name);
        return {
          id: row.id,
          name: row.name,
          folder: row.dir,
          route: row.route,
          archive: !!archiveOf(names),
          // A part may be among the files that have no name yet.
          missing: unnamed.has(row.id) ? null : missingParts(names),
          unpack: { status: row.unpack, progress: this.unpacker.progress(row.id), error: row.unpack_error },
          files,
        };
      }),
      freeBytes: disk ? disk.bavail * disk.bsize : 0,
    };
  }

  #ownPackage(user: User, packageId: number): { id: number; dir: string; own_dir: number } {
    const row = this.db.prepare('SELECT id, dir, own_dir FROM packages WHERE id = ? AND user_id = ?').get(packageId, user.id);
    if (!row) throw new UserError('That download is no longer in your list.', 404);
    return row as { id: number; dir: string; own_dir: number };
  }

  /** Without a package this pauses everything in the person's list. */
  async pause(user: User, packageId?: number): Promise<void> {
    if (packageId !== undefined) this.#ownPackage(user, packageId);
    const rows = this.#rows(user, packageId, `f.status IN ('queued', 'preparing', 'active', 'waiting_route', 'waiting_site', 'captcha', 'password')`);
    for (const row of rows) this.#setStatus(row.id, 'paused');
    await Promise.all(rows.map((row) => this.#stopTransfer(row.id)));
  }

  resume(user: User, packageId?: number): void {
    if (packageId !== undefined) this.#ownPackage(user, packageId);
    // "Resume all" leaves failed files alone. Resuming one download tries them again.
    const statuses = packageId === undefined ? `f.status = 'paused'` : `f.status IN ('paused', 'failed', 'waiting_route', 'waiting_site', 'captcha', 'password')`;
    for (const row of this.#rows(user, packageId, statuses)) this.#setStatus(row.id, 'queued');
    void this.tick();
  }

  /** The route of a package in the person's list. Links for it may only be checked through this route. */
  routeOf(user: User, packageId: number): number {
    this.#ownPackage(user, packageId);
    return this.db.prepare('SELECT route_id FROM packages WHERE id = ?').get(packageId)!.route_id as number;
  }

  /** Adds missing parts to a split archive. A part that failed gets the new link. */
  addParts(user: User, packageId: number, files: NewFile[]): void {
    this.#ownPackage(user, packageId);
    const rows = this.#rows(user, packageId, '1');
    const names = rows.map((row) => row.name);
    const clean = files.map((file) => ({ ...file, name: safeName(file.name) }));
    for (const file of clean) {
      // The name shows whether it fits once the download starts.
      if (file.unnamed) continue;
      if (!belongsTo(file.name, names)) throw new UserError(`${file.name} is not a part of this archive.`);
      const same = rows.find((row) => row.name.toLowerCase() === file.name.toLowerCase());
      if (same && same.status !== 'failed') throw new UserError(`${file.name} is already in the list.`);
    }
    if (new Set(clean.map((file) => file.name.toLowerCase())).size < clean.length) {
      throw new UserError('Two of the links lead to the same part.');
    }
    transaction(this.db, () => {
      for (const file of clean) {
        const same = rows.find((row) => row.name.toLowerCase() === file.name.toLowerCase());
        if (same) this.db.prepare(`UPDATE files SET url = ?, link = NULL, link_password = ?, status = 'queued', error = NULL WHERE id = ?`).run(file.url, file.linkPassword || null, same.id);
        else this.#insert(packageId, file);
      }
      // An earlier try may have failed because of what was missing.
      this.db
        .prepare(`UPDATE packages SET unpack = 'pending', unpack_error = NULL WHERE id = ? AND unpack = 'failed'`)
        .run(packageId);
    });
    void this.tick();
  }

  unpack(user: User, packageId: number, password: string): void {
    this.#ownPackage(user, packageId);
    this.unpacker.request(packageId, password);
  }

  async remove(user: User, packageId: number, deleteFiles: boolean): Promise<void> {
    const pack = this.#ownPackage(user, packageId);
    const rows = this.#rows(user, packageId, '1');
    for (const row of rows) if (row.status !== 'done') this.#setStatus(row.id, 'paused');
    await Promise.all(rows.map((row) => this.#stopTransfer(row.id)));
    for (const row of rows) {
      const finished = this.db.prepare('SELECT status FROM files WHERE id = ?').get(row.id)?.status === 'done';
      if (finished && !deleteFiles) continue;
      await rm(path.join(row.dir, row.name), { force: true });
      await rm(path.join(row.dir, `${row.name}.aria2`), { force: true });
    }
    const outputs = await this.unpacker.cancel(packageId);
    if (deleteFiles) for (const output of outputs) await rm(output, { recursive: true, force: true });
    // Only goes when it's empty.
    if (pack.own_dir) await rmdir(pack.dir).catch(() => {});
    this.db.prepare('DELETE FROM packages WHERE id = ?').run(packageId);
  }

  /** Stops everything a person has running, before their account goes. */
  async stopUser(user: { id: number }): Promise<void> {
    await this.pause(user as User);
    const packages = this.db.prepare('SELECT id FROM packages WHERE user_id = ?').all(user.id) as { id: number }[];
    for (const { id } of packages) await this.unpacker.cancel(id);
  }

  #rows(user: { id: number }, packageId: number | undefined, where: string): FileRow[] {
    return this.db
      .prepare(`${FILE_ROW} WHERE p.user_id = ? AND (? IS NULL OR p.id = ?) AND ${where} ORDER BY f.id`)
      .all(user.id, packageId ?? null, packageId ?? null) as unknown as FileRow[];
  }

  #setStatus(id: number, status: FileStatus, error: string | null = null): void {
    this.db.prepare('UPDATE files SET status = ?, error = ?, retry_at = NULL WHERE id = ?').run(status, error, id);
  }

  #status(id: number): FileStatus | undefined {
    return this.db.prepare('SELECT status FROM files WHERE id = ?').get(id)?.status as FileStatus | undefined;
  }

  async #exclusive(id: number, work: () => Promise<void>): Promise<void> {
    while (this.#busy.has(id)) await this.#busy.get(id);
    const running = work()
      .catch((error) => console.error(error))
      .finally(() => this.#busy.delete(id));
    this.#busy.set(id, running);
    await running;
  }

  /** Asks the site again after some time, at most a day. */
  #waitForSite(id: number, message: string, seconds: number): void {
    this.db
      .prepare(`UPDATE files SET status = 'waiting_site', error = ?, retry_at = ? WHERE id = ?`)
      .run(message, Date.now() + Math.min(seconds, 86_400) * 1000, id);
  }

  #saveLink(id: number, link: DirectLink | null): void {
    this.db.prepare('UPDATE files SET link = ? WHERE id = ?').run(link && JSON.stringify(link), id);
  }

  #stopTransfer(id: number): Promise<void> {
    this.#preparing.get(id)?.abort();
    void this.#looking.get(id)?.page.close();
    return this.#exclusive(id, async () => {
      const live = this.#live.get(id);
      if (!live) return;
      this.#live.delete(id);
      const done = await this.aria2.remove(live.gid);
      if (done) this.db.prepare('UPDATE files SET done = ? WHERE id = ?').run(done, id);
    });
  }

  tick(): Promise<void> {
    this.#ticking ??= this.#tick()
      // aria2 says it in the log once, and the next tick asks again.
      .catch((error) => void (error instanceof Aria2Stuck || console.error(error)))
      .finally(() => (this.#ticking = null));
    return this.#ticking;
  }

  async #tick(): Promise<void> {
    await this.#update();
    await this.#retryRoutes();
    this.db
      .prepare(`UPDATE files SET status = 'queued', error = NULL, retry_at = NULL WHERE status = 'waiting_site' AND retry_at <= ?`)
      .run(Date.now());
    for (const { page, seen } of this.#looking.values()) if (Date.now() - seen > PAGE_IDLE_MS) void page.close();
    await this.#schedule();
  }

  async #update(): Promise<void> {
    const watched = [...this.#live.entries()];
    let transfers: Map<string, Transfer | null>;
    try {
      transfers = await this.aria2.status(watched.map(([, live]) => live.gid));
    } catch (error) {
      for (const [, live] of watched) live.speed = 0;
      throw error;
    }
    const save = this.db.prepare('UPDATE files SET total = ?, done = ? WHERE id = ?');
    await Promise.all(
      watched.map(async ([id, live]) => {
        // Paused or removed while aria2 was answering.
        if (this.#live.get(id) !== live) return;
        const transfer = transfers.get(live.gid);
        if (!transfer) {
          this.#live.delete(id);
          this.#setStatus(id, 'queued');
          return;
        }
        live.speed = transfer.speed;
        live.done = transfer.done;
        live.connections = transfer.connections;
        if (transfer.total) save.run(transfer.total, transfer.done, id);
        if (transfer.status === 'complete') {
          this.#live.delete(id);
          this.#setStatus(id, 'done');
          await this.aria2.forget(live.gid);
        } else if (transfer.status === 'error') {
          await this.#failed(id, live, transfer);
        } else {
          live.stalled = transfer.speed > 0 ? 0 : live.stalled + 1;
          if (live.stalled > 0 && live.stalled % STALL_TICKS === 0) await this.#checkStalled(id, live);
        }
      }),
    );
  }

  #row(id: number): FileRow | undefined {
    return this.db.prepare(`${FILE_ROW} WHERE f.id = ?`).get(id) as unknown as FileRow | undefined;
  }

  async #failed(id: number, live: Live, transfer: Transfer): Promise<void> {
    const row = this.#row(id);
    const known = SITE_ERRORS[transfer.errorCode ?? ''];
    const routeDown = !!row && !known && !(await this.network.canReach(row.route_id, row.url));
    if (this.#live.get(id) !== live) return;
    this.#live.delete(id);
    await this.aria2.forget(live.gid);
    if (routeDown) return this.#setStatus(id, 'waiting_route');
    if (row && live.from !== null && !LINK_IS_FINE.has(transfer.errorCode ?? '')) {
      const reason = `${transfer.errorMessage || 'no reason given'} (aria2 error ${transfer.errorCode})`;
      console.error(`${row.name} broke off at ${transfer.done} of ${transfer.total} bytes with up to ${live.split} connections: ${reason}`);
      const tooMany = live.split > 1;
      // When aria2 was stuck, the site didn't break it off.
      if (tooMany && !this.aria2.wasStuck) {
        this.#careful.set(this.#place(row), { connections: Math.floor(live.split / 2), until: Date.now() + CAREFUL_MS });
      }
      // The link may still work. It's checked before the next start, and only replaced when it doesn't.
      if (transfer.done > live.from) this.#doubts.delete(id);
      if (tooMany || transfer.done > live.from) return this.#setStatus(id, 'queued');
      if (this.#mayTryAgain(row)) return this.#waitForSite(id, 'The site does not answer to the link', 20);
      this.#saveLink(id, null);
    }
    this.#setStatus(id, 'failed', known ?? (transfer.errorMessage?.slice(0, 200) || 'The connection was lost'));
  }

  /** A dropped VPN often just goes silent, long before aria2 gives up. */
  async #checkStalled(id: number, live: Live): Promise<void> {
    const row = this.#row(id);
    if (!row || (await this.network.canReach(row.route_id, row.url)) || this.#live.get(id) !== live) return;
    this.#setStatus(id, 'waiting_route');
    await this.#stopTransfer(id);
  }

  async #retryRoutes(): Promise<void> {
    if (Date.now() - this.#lastRouteRetry < ROUTE_RETRY_MS) return;
    this.#lastRouteRetry = Date.now();
    const rows = this.db.prepare(`${FILE_ROW} WHERE f.status = 'waiting_route'`).all() as unknown as FileRow[];
    const checks = new Map<string, Promise<boolean>>();
    await Promise.all(
      rows.map(async (row) => {
        const key = `${row.route_id} ${new URL(row.url).host}`;
        if (!checks.has(key)) checks.set(key, this.network.canReach(row.route_id, row.url));
        if ((await checks.get(key)) && this.#status(row.id) === 'waiting_route') this.#setStatus(row.id, 'queued');
      }),
    );
  }

  async #schedule(): Promise<void> {
    const { maxActive, connections } = this.settings();
    let free = maxActive - this.#live.size - this.#busy.size;
    for (const [id, at] of this.#fresh) if (Date.now() - at > FRESH_MS) this.#fresh.delete(id);
    if (free <= 0 && !this.#fresh.size) return;
    // Files with a link go first, because links from a captcha don't last.
    const rows = this.db
      .prepare(`${FILE_ROW} WHERE f.status = 'queued' ORDER BY f.link IS NULL, f.id`)
      .all() as unknown as FileRow[];
    const taken = new Set([...this.#live.keys(), ...this.#busy.keys()].map((id) => this.#turn(this.#row(id))));
    for (const row of rows) {
      const turn = this.#turn(row);
      // Links from a captcha run out while they wait, so these start even when every place is taken.
      if (free <= 0 && !this.#fresh.has(row.id)) continue;
      if (this.#busy.has(row.id) || (turn && taken.has(turn))) continue;
      taken.add(turn);
      free--;
      // Finding a link can take a minute, and the other downloads go on meanwhile.
      void this.#exclusive(row.id, () => this.#begin(row, connections));
    }
  }

  /** Files with the same turn have to go one after the other. */
  #turn(row: FileRow | undefined): string | null {
    const site = row && this.sites.for(row.url);
    return site?.oneAtATime ? this.#place(row!) : null;
  }

  /** Whether another file from the same site is downloading through the same route. */
  #othersFrom(row: FileRow): boolean {
    return [...this.#live.keys()].some((id) => {
      const other = id === row.id ? undefined : this.#row(id);
      return !!other && this.#place(other) === this.#place(row);
    });
  }

  /** The most connections to use for a site that broke off a download before. */
  #mostFor(row: FileRow): number {
    const careful = this.#careful.get(this.#place(row));
    return careful && careful.until > Date.now() ? careful.connections : 16;
  }

  #place(row: FileRow): string {
    return `${row.route_id} ${new URL(row.url).hostname}`;
  }

  async #begin(row: FileRow, connections: number): Promise<void> {
    if (this.#status(row.id) !== 'queued') return;
    const site = this.sites.for(row.url);
    const controller = new AbortController();
    this.#preparing.set(row.id, controller);
    try {
      let link: DirectLink = { url: row.url, headers: {} };
      if (site) {
        this.#setStatus(row.id, 'preparing');
        link = await this.#findLink(row, controller.signal);
        if (this.#status(row.id) !== 'preparing') return;
        if (site.once) link = await this.#openOnce(row, link, controller.signal);
        else this.#saveLink(row.id, link);
        if (row.unnamed && link.file) {
          this.#giveName(row, link.file);
          row = this.#row(row.id)!;
        }
      }
      const proxy = site?.once ? null : await this.network[site ? 'siteProxyFor' : 'proxyFor'](row.route_id);
      mkdirSync(row.dir, { recursive: true });
      const split = Math.min(connections, site?.connections ?? 16, site ? this.#mostFor(row) : 16);
      const gid = await this.aria2.add(link, row.dir, row.name, split, proxy);
      if (this.#status(row.id) !== (site ? 'preparing' : 'queued')) return void (await this.aria2.remove(gid));
      this.#live.set(row.id, { gid, path: path.join(row.dir, row.name), done: row.done, speed: 0, connections: 0, stalled: 0, split, from: site ? row.done : null });
      this.#setStatus(row.id, 'active');
    } catch (error) {
      // Paused or removed meanwhile.
      if (!['queued', 'preparing'].includes(this.#status(row.id) ?? '')) return;
      if (controller.signal.aborted) this.#setStatus(row.id, 'queued');
      else if (error instanceof RouteUnavailable) this.#setStatus(row.id, 'waiting_route');
      else if (error instanceof NeedsBrowser) this.#setStatus(row.id, 'captcha');
      else if (error instanceof NeedsPassword) this.#setStatus(row.id, 'password', error.message);
      else if (error instanceof SiteWait) this.#waitForSite(row.id, error.message, error.seconds);
      else if (error instanceof SiteError) this.#setStatus(row.id, 'failed', error.message);
      else {
        console.error(`${row.name} could not start:`, error);
        if (!site) this.#setStatus(row.id, 'failed', 'Could not start this download');
        else if (await this.network.canReach(row.route_id, row.url)) this.#waitForSite(row.id, 'The site did not answer', 60);
        else this.#setStatus(row.id, 'waiting_route');
      }
    } finally {
      this.#preparing.delete(row.id);
    }
  }

  /** What's wrong when a link gives a message, an ad or another version instead of the wanted file. */
  async #problemWith(row: FileRow, link: DirectLink, signal: AbortSignal): Promise<Error | null> {
    return this.#problemIn(row, link, await peek(this.network, row.route_id, link.url, link.headers, AbortSignal.any([signal, AbortSignal.timeout(30_000)])));
  }

  #problemIn(row: FileRow, link: DirectLink, file: Peek): Error | null {
    if (file.status === 429 || file.status === 503) throw new SiteWait('The site wants a break', 120);
    if (!file.isFile) return new SiteWait(`The site gave no file (it answered ${file.status})`, 300);
    if (row.unnamed) link.file = { name: fileNameFrom(file.disposition, file.url), size: file.size };
    return !row.total || !file.size || file.size === row.total ? null : new SiteError('The file on the site has changed');
  }

  /** Opens a link that works only once, and gives the one for aria2. */
  async #openOnce(row: FileRow, real: DirectLink, signal: AbortSignal): Promise<DirectLink> {
    const { link, behind, close } = await this.relay.open(row.route_id, real, row.done ? row.total : 0, signal);
    try {
      const problem = behind && this.#problemIn(row, link, behind);
      if (problem) throw problem;
      return link;
    } catch (error) {
      close();
      throw error;
    }
  }

  async #findLink(row: FileRow, signal: AbortSignal): Promise<DirectLink> {
    const once = !!this.sites.for(row.url)?.once;
    if (row.link && once) this.#saveLink(row.id, null);
    else if (row.link) {
      const link = JSON.parse(row.link) as DirectLink;
      // Checked when it was found. Some sites don't like it when a link is opened again right away.
      if (this.#fresh.delete(row.id)) return link;
      if (await this.#stillWorks(row, link, signal)) return link;
      this.#saveLink(row.id, null);
    }
    try {
      const link = await this.sites.link(row.url, row.route_id, signal, row.link_password ?? '');
      if (link) {
        const problem = once ? null : await this.#problemWith(row, link, signal);
        if (problem) throw problem;
        return link;
      }
    } catch (error) {
      if (!(error instanceof NeedsBrowser)) throw error;
    }
    if (!this.browser.available) throw new SiteError("This site needs the captcha browser, which isn't installed");
    const options = await this.#pageOptions(row, signal, 1100, 800);
    const link = await this.browser.fetch(options, signal);
    if (!link) throw new NeedsBrowser('A person has to solve a captcha');
    return link;
  }

  /** Whether a link from before can be used again. One that took a captcha gets a few chances. */
  async #stillWorks(row: FileRow, link: DirectLink, signal: AbortSignal): Promise<boolean> {
    let problem: Error | null;
    try {
      problem = await this.#problemWith(row, link, signal);
    } catch (error) {
      if (signal.aborted || error instanceof SiteWait || error instanceof RouteUnavailable) throw error;
      problem = error as Error;
    }
    if (!problem) return true;
    console.error(`${row.name} has a link that failed its check: ${problem.message}`);
    if (!(problem instanceof SiteError) && this.#mayTryAgain(row)) throw new SiteWait('The site does not answer to the link', 20);
    console.error(`${row.name} needs a new link`);
    return false;
  }

  /** Counts the times a link failed without any progress. One from a captcha gets a few tries, and so does a site whose links work once. */
  #mayTryAgain(row: FileRow): boolean {
    const site = this.sites.for(row.url);
    const needsPerson = !site?.link;
    // The site may only be busy with another file for this address. A new captcha would not help then.
    if (needsPerson && this.#othersFrom(row)) return true;
    const doubts = (this.#doubts.get(row.id) ?? 0) + 1;
    const again = (needsPerson || !!site?.once) && doubts < MAX_DOUBTS;
    if (again) this.#doubts.set(row.id, doubts);
    else this.#doubts.delete(row.id);
    return again;
  }

  async #pageOptions(row: FileRow, signal: AbortSignal, width: number, height: number) {
    return {
      url: row.url,
      buttons: this.sites.buttons(row.url),
      password: row.link_password ?? '',
      proxy: await this.network.browserProxyFor(row.route_id),
      width,
      height,
      accept: async (link: DirectLink) => !(await this.#problemWith(row, link, signal)),
    };
  }

  #ownFile(user: User, fileId: number): FileRow {
    const row = this.db.prepare(`${FILE_ROW} WHERE f.id = ? AND p.user_id = ?`).get(fileId, user.id);
    if (!row) throw new UserError('That download is no longer in your list.', 404);
    return row as unknown as FileRow;
  }

  /** Opens the page of a file for a person, in a browser on the file's own route. */
  async openPage(user: User, fileId: number, width: number, height: number): Promise<void> {
    const row = this.#ownFile(user, fileId);
    if (row.status !== 'captcha') throw new UserError('This file no longer waits for a captcha.', 409);
    await this.#looking.get(fileId)?.page.close();
    if (this.#looking.size >= MAX_PAGES) throw new UserError('Too many captchas are open. Close one first.', 409);
    let page: BrowserPage;
    try {
      page = await this.browser.open(await this.#pageOptions(row, new AbortController().signal, width, height));
    } catch (error) {
      if (error instanceof RouteUnavailable || error instanceof SiteError) throw new UserError(error.message);
      throw error;
    }
    this.#looking.set(fileId, { page, seen: Date.now() });
    void page.found().then((link) => {
      if (this.#looking.get(fileId)?.page === page) this.#looking.delete(fileId);
      if (!link || this.#status(fileId) !== 'captcha') return;
      this.#saveLink(fileId, link);
      this.#fresh.set(fileId, Date.now());
      this.#doubts.delete(fileId);
      this.#setStatus(fileId, 'queued');
      void this.tick();
    });
  }

  #page(user: User, fileId: number): BrowserPage | null {
    this.#ownFile(user, fileId);
    const looking = this.#looking.get(fileId);
    if (looking) looking.seen = Date.now();
    return looking?.page ?? null;
  }

  /** The picture after number `count`, as soon as there is one. Null when the page has closed. */
  async picture(user: User, fileId: number, count: number): Promise<BrowserPage['frame'] | null> {
    const page = this.#page(user, fileId);
    await page?.change(count);
    return page && !page.closed ? page.frame : null;
  }

  async input(user: User, fileId: number, events: PageInput[]): Promise<void> {
    await this.#page(user, fileId)?.input(events);
  }

  async reloadPage(user: User, fileId: number): Promise<void> {
    await this.#page(user, fileId)?.reload();
  }

  async closePage(user: User, fileId: number): Promise<void> {
    await this.#page(user, fileId)?.close();
  }
}
