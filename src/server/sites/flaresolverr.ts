import type { Network } from '../network.js';
import { decodeHtml } from './site.js';
import type { Page } from './web.js';

interface Answer {
  status: string;
  message?: string;
  solution?: { url: string; status: number; response: string };
}

const TIMEOUT = 60_000;

/** Lets FlareSolverr open pages that Cloudflare guards, through the same route as the download. */
export class FlareSolverr {
  constructor(
    private address: string,
    private network: Network,
  ) {}

  /** Gives null when it can't be reached or doesn't get past the check. */
  async get(url: string, routeId: number, signal: AbortSignal): Promise<Page | null> {
    const session = `kd-${crypto.randomUUID()}`;
    // Throws when the route can't be used. Without its proxy the page would see the normal connection.
    const proxy = this.network.addressOf(routeId);
    try {
      // Only a session takes a proxy with a login.
      const created = await this.#call({ cmd: 'sessions.create', session, ...(proxy ? { proxy } : {}) }, signal);
      if (created.status !== 'ok') return null;
      try {
        const { status, solution } = await this.#call({ cmd: 'request.get', session, url, maxTimeout: TIMEOUT }, signal);
        if (status !== 'ok' || !solution || /<title>Just a moment/i.test(solution.response)) return null;
        // The browser shows JSON inside a page of its own.
        const json = /<pre[^>]*>([\s\S]*)<\/pre>/.exec(solution.response)?.[1];
        return { status: solution.status, url: solution.url, text: json && /^\s*[{[]/.test(json) ? decodeHtml(json) : solution.response };
      } finally {
        void this.#call({ cmd: 'sessions.destroy', session }, AbortSignal.timeout(10_000)).catch(() => {});
      }
    } catch (error) {
      signal.throwIfAborted();
      console.error(`FlareSolverr could not open ${new URL(url).host}: ${(error as Error).message}`);
      return null;
    }
  }

  async #call(body: Record<string, unknown>, signal: AbortSignal): Promise<Answer> {
    const response = await fetch(new URL('/v1', this.address), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT + 15_000)]),
    });
    return (await response.json()) as Answer;
  }
}
