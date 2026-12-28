import { open } from 'node:fs/promises';

/** A file that is downloading. */
export interface Growing {
  path: string;
  /** Bytes it has. */
  done: number;
  /** Changes the most bytes per second it may download. 0 is no limit. */
  limit(speed: number): Promise<void>;
}

interface Pace {
  done: number;
  at: number;
  limit: number;
  /** Rounds in a row in which the download stayed far below its limit. */
  below: number;
}

/** A disk that takes longer than this for the bytes of about a second can't keep up. */
const SLOW_MS = 2000;
const FAST_MS = 1000;
/** After this many rounds far below its limit, a download doesn't need one. */
const ENOUGH = 15;
const LEAST = 256 * 1024;

async function writeOut(path: string): Promise<void> {
  const file = await open(path, 'r');
  try {
    await file.datasync();
  } finally {
    await file.close();
  }
}

/**
 * Writes downloads to the disk in small chunks, all the time. aria2 stands still while it writes everything it
 * collected, and loses its connections when that takes long. This way there is never much left for it to write.
 * A download that is faster than the disk gets slower, because no amount of memory would be enough otherwise.
 */
export class Flusher {
  #paces = new Map<number, Pace>();
  #running = false;

  constructor(
    private growing: () => Map<number, Growing>,
    private write = writeOut,
    private now = Date.now,
  ) {}

  /** Does one round, unless the last one still waits for the disk. */
  async run(): Promise<void> {
    if (this.#running) return;
    this.#running = true;
    try {
      const files = this.growing();
      for (const id of this.#paces.keys()) if (!files.has(id)) this.#paces.delete(id);
      // One after the other, so a stuck disk holds up only one of the few threads of Node.js.
      for (const [id, file] of files) await this.#flush(id, file);
    } finally {
      this.#running = false;
    }
  }

  async #flush(id: number, file: Growing): Promise<void> {
    const pace = this.#paces.get(id);
    if (pace?.done === file.done) return;
    const start = this.now();
    try {
      await this.write(file.path);
    } catch {
      // Not there yet, or already gone. aria2 tells about real trouble with the disk.
      return;
    }
    const end = this.now();
    if (!pace) return void this.#paces.set(id, { done: file.done, at: end, limit: 0, below: 0 });
    const speed = ((file.done - pace.done) * 1000) / Math.max(1, end - pace.at);
    const took = end - start;
    // A disk that holds everything up makes a download slow too, so only quick rounds count.
    const below = took < FAST_MS && speed < pace.limit / 2 ? pace.below + 1 : 0;
    const limit = below >= ENOUGH ? 0 : this.#next(pace.limit, speed, took);
    this.#paces.set(id, { done: file.done, at: end, limit, below });
    if (limit === pace.limit) return;
    if (!pace.limit) console.error(`The disk can't keep up with ${file.path}, so it downloads slower for now`);
    await file.limit(limit).catch(() => {});
  }

  #next(limit: number, speed: number, took: number): number {
    if (took > SLOW_MS) return Math.round(Math.max(LEAST, Math.min(limit || Infinity, speed) * 0.8));
    return took > FAST_MS || speed < limit / 2 ? limit : Math.round(limit * 1.05);
  }
}
