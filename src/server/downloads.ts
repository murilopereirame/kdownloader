import { mkdirSync } from 'node:fs';
import { rm, rmdir, statfs } from 'node:fs/promises';
import path from 'node:path';
import type { DownloadsView, FileStatus, FileView, PackageView, Settings, UnpackStatus } from '../shared/types.js';
import type { Aria2, Transfer } from './aria2.js';
import type { User } from './auth.js';
import { type Db, transaction } from './db.js';
import { UserError } from './errors.js';
import { archiveOf, belongsTo, groupParts, missingParts, partOf } from '../shared/parts.js';
import { safeFolder, safeName } from './names.js';
import { type Network, RouteUnavailable } from './network.js';
import { freeName, type Unpacker } from './unpack.js';

const DEFAULTS: Settings = { maxActive: 3, connections: 8 };
/** aria2 codes for answers from the site itself. Another try or route won't change them soon. */
const SITE_ERRORS: Record<string, string> = {
  '3': 'File not found',
  '4': 'File not found',
  '8': "The site can't resume this file",
  '9': 'The disk is full',
  '13': 'A file with this name already exists',
  '16': 'Could not write to the folder',
  '17': 'Could not write to the folder',
  '18': 'Could not create the folder',
  '24': 'The site wants a login',
};
const STALL_TICKS = 10;
const ROUTE_RETRY_MS = 10_000;

interface FileRow {
  id: number;
  package_id: number;
  url: string;
  name: string;
  status: FileStatus;
  dir: string;
  route_id: number;
}

interface Live {
  gid: string;
  speed: number;
  connections: number;
  stalled: number;
}

export interface NewFile {
  url: string;
  name: string;
  /** Bytes, or 0 when the site didn't say. */
  size: number;
}

export interface UnpackChoice {
  unpack: boolean;
  password: string;
  deleteArchives: boolean;
}

const FILE_ROW = `SELECT f.id, f.package_id, f.url, f.name, f.status, p.dir, p.route_id
  FROM files f JOIN packages p ON p.id = f.package_id`;

export class Downloads {
  #live = new Map<number, Live>();
  /** Files being started or stopped right now. The scheduler leaves them alone. */
  #busy = new Map<number, Promise<void>>();
  #timer: NodeJS.Timeout | null = null;
  #ticking: Promise<void> | null = null;
  #lastRouteRetry = 0;

  constructor(
    private db: Db,
    private aria2: Aria2,
    private network: Network,
    private unpacker: Unpacker,
    private root: string,
  ) {}

  start(): void {
    this.requeueActive();
    this.#timer = setInterval(() => void this.tick(), 1000);
  }

  async stop(): Promise<void> {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = null;
    await this.#ticking;
    await Promise.all(this.#busy.values());
  }

  /** After a restart no transfer is running, whatever the database says. */
  requeueActive(): void {
    this.#live.clear();
    this.db.exec(`UPDATE files SET status = 'queued' WHERE status = 'active'`);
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
    const clean = items.map(({ file, routeId }) => ({ url: file.url, name: safeName(file.name), size: file.size, routeId }));
    transaction(this.db, () => {
      const addPackage = this.db.prepare(
        `INSERT INTO packages (user_id, name, dir, own_dir, route_id, unpack, password, delete_archives)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      const addFile = this.db.prepare(`INSERT INTO files (package_id, url, name, total, status) VALUES (?, ?, ?, ?, 'queued')`);
      for (const routeId of new Set(clean.map((item) => item.routeId))) {
        for (const group of groupParts(clean.filter((item) => item.routeId === routeId))) {
          // The parts of an archive have to keep their names, so each set gets its own folder.
          const ownDir = group.items.length > 1 || !!partOf(group.items[0]!.name);
          const names = group.items.map((item) => item.name);
          // The file to open may be the one that's still missing.
          const unpack = choice.unpack && (archiveOf(names) ?? missingParts(names)) ? 'pending' : 'none';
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
          for (const item of group.items) addFile.run(lastInsertRowid, item.url, this.#freeName(dir, item.name), item.size);
        }
      }
    });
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
        `SELECT f.id, f.package_id, f.name, f.url, f.status, f.error, f.total, f.done
         FROM files f JOIN packages p ON p.id = f.package_id WHERE p.user_id = ? ORDER BY f.id`,
      )
      .all(user.id) as unknown as (Omit<FileView, 'speed' | 'connections'> & { package_id: number })[];
    const byPackage = new Map<number, FileView[]>();
    for (const { package_id, ...file } of files) {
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
          missing: missingParts(names),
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
    const rows = this.#rows(user, packageId, `f.status IN ('queued', 'active', 'waiting_route')`);
    for (const row of rows) this.#setStatus(row.id, 'paused');
    await Promise.all(rows.map((row) => this.#stopTransfer(row.id)));
  }

  resume(user: User, packageId?: number): void {
    if (packageId !== undefined) this.#ownPackage(user, packageId);
    // "Resume all" leaves failed files alone. Resuming one download tries them again.
    const statuses = packageId === undefined ? `f.status = 'paused'` : `f.status IN ('paused', 'failed', 'waiting_route')`;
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
        if (same) this.db.prepare(`UPDATE files SET url = ?, status = 'queued', error = NULL WHERE id = ?`).run(file.url, same.id);
        else {
          this.db
            .prepare(`INSERT INTO files (package_id, url, name, total, status) VALUES (?, ?, ?, ?, 'queued')`)
            .run(packageId, file.url, file.name, file.size);
        }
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
    this.db.prepare('UPDATE files SET status = ?, error = ? WHERE id = ?').run(status, error, id);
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

  #stopTransfer(id: number): Promise<void> {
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
      .catch((error) => console.error(error))
      .finally(() => (this.#ticking = null));
    return this.#ticking;
  }

  async #tick(): Promise<void> {
    await this.#update();
    await this.#retryRoutes();
    await this.#schedule();
  }

  async #update(): Promise<void> {
    const watched = [...this.#live.entries()];
    const transfers = await this.aria2.status(watched.map(([, live]) => live.gid));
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
    if (routeDown) this.#setStatus(id, 'waiting_route');
    else this.#setStatus(id, 'failed', known ?? (transfer.errorMessage?.slice(0, 200) || 'The connection was lost'));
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
    const free = maxActive - this.#live.size - this.#busy.size;
    if (free <= 0) return;
    const rows = (this.db.prepare(`${FILE_ROW} WHERE f.status = 'queued' ORDER BY f.id`).all() as unknown as FileRow[])
      .filter((row) => !this.#busy.has(row.id))
      .slice(0, free);
    await Promise.all(rows.map((row) => this.#exclusive(row.id, () => this.#begin(row, connections))));
  }

  async #begin(row: FileRow, connections: number): Promise<void> {
    if (this.#status(row.id) !== 'queued') return;
    try {
      const proxy = await this.network.proxyFor(row.route_id);
      mkdirSync(row.dir, { recursive: true });
      const gid = await this.aria2.add(row.url, row.dir, row.name, connections, proxy);
      if (this.#status(row.id) !== 'queued') return void (await this.aria2.remove(gid));
      this.#live.set(row.id, { gid, speed: 0, connections: 0, stalled: 0 });
      this.#setStatus(row.id, 'active');
    } catch (error) {
      if (error instanceof RouteUnavailable) this.#setStatus(row.id, 'waiting_route');
      else this.#setStatus(row.id, 'failed', 'Could not start this download');
      if (!(error instanceof RouteUnavailable)) console.error(error);
    }
  }
}
