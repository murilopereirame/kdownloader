import { type ChildProcess, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmodSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import type { Proxy } from './network.js';
import type { DirectLink } from './sites/site.js';
import { USER_AGENT } from './sites/web.js';

export interface Transfer {
  gid: string;
  status: 'active' | 'waiting' | 'paused' | 'error' | 'complete' | 'removed';
  total: number;
  done: number;
  speed: number;
  connections: number;
  errorCode: string | null;
  errorMessage: string | null;
}

const KEYS = ['gid', 'status', 'totalLength', 'completedLength', 'downloadSpeed', 'connections', 'errorCode', 'errorMessage'];

export async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as net.AddressInfo;
      server.close(() => resolve(port));
    });
  });
}

/** aria2 answers within milliseconds, unless it waits for the disk. */
const STATUS_MS = 10_000;
/** Orders wait much longer. aria2 would still carry out one that was given up on. */
const ORDER_MS = 280_000;

/** aria2 does nothing at the moment, not even answer. */
export class Aria2Stuck extends Error {}

/** Runs aria2 and talks to it. It keeps no state of its own: the database is the source of truth. */
export class Aria2 {
  #process: ChildProcess | null = null;
  #url = '';
  #secret = '';
  #stopping = false;
  #stuckSince: number | null = null;
  #stuckUntil = 0;

  constructor(
    private dataDir: string,
    /** Called after aria2 died and came back. Every transfer it had is gone. */
    private onRestart: () => void = () => {},
  ) {}

  /** Whether aria2 was stuck in the last minutes. Its connections often break because of that. */
  get wasStuck(): boolean {
    return this.#stuckSince !== null || Date.now() - this.#stuckUntil < 120_000;
  }

  async start(): Promise<void> {
    const port = await freePort();
    this.#secret = randomBytes(24).toString('hex');
    this.#url = `http://127.0.0.1:${port}/jsonrpc`;
    // The secret goes in a file, since command lines are visible to other processes.
    const conf = path.join(this.dataDir, 'aria2.conf');
    writeFileSync(
      conf,
      [
        'enable-rpc=true',
        'rpc-listen-all=false',
        `rpc-listen-port=${port}`,
        `rpc-secret=${this.#secret}`,
        `stop-with-process=${process.pid}`,
        'max-concurrent-downloads=1000',
        'file-allocation=none',
        // aria2 stands still while it writes the file to the disk each time, so not more often than needed. The Flusher
        // keeps that short. After a crash, at most this much is downloaded again.
        'auto-save-interval=60',
        'max-download-result=1000',
        'no-netrc=true',
        'quiet=true',
      ].join('\n'),
      { mode: 0o600 },
    );
    chmodSync(conf, 0o600);
    // aria2 would pick up a proxy from these, which must only come from the chosen route.
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/_proxy$/i.test(key)));
    const child = spawn('aria2c', [`--conf-path=${conf}`], { env, stdio: 'ignore' });
    this.#process = child;
    let failure: Error | null = null;
    child.once('error', (error) => (failure = error));
    child.once('exit', (code) => {
      if (this.#process !== child) return;
      this.#process = null;
      failure ??= new Error(`aria2 exited with code ${code}`);
    });
    for (let i = 0; i < 100; i++) {
      if (failure) throw new Error(`aria2 didn't start: ${(failure as Error).message}`);
      try {
        await this.#call('aria2.getVersion', [], STATUS_MS);
        child.once('exit', () => void this.#restart());
        return;
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    }
    child.kill();
    throw new Error("aria2 didn't answer");
  }

  async #restart(): Promise<void> {
    while (!this.#stopping) {
      console.error('aria2 stopped unexpectedly, starting it again');
      await new Promise((resolve) => setTimeout(resolve, 1000));
      if (this.#stopping) return;
      try {
        await this.start();
        this.onRestart();
        return;
      } catch (error) {
        console.error(error);
      }
    }
  }

  async stop(): Promise<void> {
    this.#stopping = true;
    const child = this.#process;
    if (!child || child.exitCode !== null) return;
    const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
    const timer = setTimeout(() => child.kill('SIGKILL'), 8000);
    // Lets aria2 write down which pieces it has, so downloads can go on later.
    await this.#call('aria2.shutdown', [], STATUS_MS).catch(() => child.kill());
    await exited;
    clearTimeout(timer);
  }

  async add(link: DirectLink, dir: string, name: string, connections: number, proxy: Proxy): Promise<string> {
    const n = String(Math.min(16, Math.max(1, connections)));
    return (await this.#call('aria2.addUri', [
      [link.url],
      {
        dir,
        out: name,
        continue: 'true',
        'auto-file-renaming': 'false',
        'allow-overwrite': 'false',
        split: n,
        'max-connection-per-server': n,
        'min-split-size': '1M',
        'max-tries': '4',
        'retry-wait': '2',
        'connect-timeout': '15',
        timeout: '30',
        'user-agent': USER_AGENT,
        // One of these can be another user-agent, which then wins.
        header: Object.entries(link.headers).map(([name, value]) => `${name}: ${value}`),
        'follow-torrent': 'false',
        'follow-metalink': 'false',
        'all-proxy': proxy?.url ?? '',
        'all-proxy-user': proxy?.username ?? '',
        'all-proxy-passwd': proxy?.password ?? '',
        'no-proxy': '',
      },
    ])) as string;
  }

  /** Asks for the state of transfers. Throws Aria2Stuck when there is no answer. */
  async status(gids: string[]): Promise<Map<string, Transfer | null>> {
    const asked = Date.now();
    try {
      const result = await this.#status(gids);
      if (gids.length && this.#stuckSince !== null) {
        console.error(`aria2 answers again after ${Math.round((Date.now() - this.#stuckSince) / 1000)} seconds`);
        this.#stuckSince = null;
        this.#stuckUntil = Date.now();
      }
      if (Date.now() - asked > 3000) this.#stuckUntil = Date.now();
      return result;
    } catch (error) {
      if ((error as Error).name !== 'TimeoutError') throw error;
      if (this.#stuckSince === null) {
        this.#stuckSince = asked;
        console.error('aria2 does not answer. Most often it waits for the disk with the downloads, which is too slow or has a problem.');
      }
      throw new Aria2Stuck('aria2 does not answer');
    }
  }

  async #status(gids: string[]): Promise<Map<string, Transfer | null>> {
    const result = new Map<string, Transfer | null>();
    if (!gids.length) return result;
    const calls = gids.map((gid) => ({
      methodName: 'aria2.tellStatus',
      params: [`token:${this.#secret}`, gid, KEYS],
    }));
    const replies = (await this.#rpc('system.multicall', [calls], STATUS_MS)) as ([Record<string, string>] | { code: number })[];
    replies.forEach((reply, i) => {
      if (!Array.isArray(reply)) return void result.set(gids[i]!, null);
      const raw = reply[0];
      result.set(gids[i]!, {
        gid: raw.gid!,
        status: raw.status as Transfer['status'],
        total: Number(raw.totalLength),
        done: Number(raw.completedLength),
        speed: Number(raw.downloadSpeed),
        connections: Number(raw.connections),
        errorCode: raw.errorCode ?? null,
        errorMessage: raw.errorMessage ?? null,
      });
    });
    return result;
  }

  /** Stops a transfer and waits until aria2 has closed its files. Returns the bytes it had. */
  async remove(gid: string): Promise<number | null> {
    await this.#call('aria2.forceRemove', [gid]).catch(() => {});
    let done: number | null = null;
    for (let i = 0; i < 100; i++) {
      const transfer = (await this.status([gid])).get(gid);
      if (!transfer) break;
      done = transfer.done;
      if (['removed', 'error', 'complete'].includes(transfer.status)) break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    await this.forget(gid);
    return done;
  }

  /** The most bytes per second for a transfer. 0 is no limit. */
  async limit(gid: string, speed: number): Promise<void> {
    await this.#call('aria2.changeOption', [gid, { 'max-download-limit': String(speed) }]);
  }

  async forget(gid: string): Promise<void> {
    await this.#call('aria2.removeDownloadResult', [gid]).catch(() => {});
  }

  #call(method: string, params: unknown[], timeout = ORDER_MS): Promise<unknown> {
    return this.#rpc(method, [`token:${this.#secret}`, ...params], timeout);
  }

  async #rpc(method: string, params: unknown[], timeout: number): Promise<unknown> {
    const response = await fetch(this.#url, {
      method: 'POST',
      body: JSON.stringify({ jsonrpc: '2.0', id: '1', method, params }),
      signal: AbortSignal.timeout(timeout),
    });
    const reply = (await response.json()) as { result?: unknown; error?: { message: string } };
    if (reply.error) throw new Error(reply.error.message);
    return reply.result;
  }
}
