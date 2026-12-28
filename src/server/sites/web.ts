import { setTimeout as sleep } from 'node:timers/promises';
import { interceptors, request } from 'undici';
import type { Network } from '../network.js';
import { type Peek, peek } from '../probe.js';
import type { FlareSolverr } from './flaresolverr.js';
import { NeedsBrowser, SiteError, SiteWait } from './site.js';

export const USER_AGENT = 'KDownloader';
const MAX_PAGE = 8 * 1024 * 1024;

export interface Page {
  status: number;
  url: string;
  text: string;
}

interface Options {
  headers?: Record<string, string>;
  form?: Record<string, string>;
  json?: unknown;
  method?: 'GET' | 'POST';
}

const isChallenge = (status: number, headers: Record<string, unknown>, text: string) =>
  headers['cf-mitigated'] === 'challenge' || ([403, 503].includes(status) && /<title>Just a moment/i.test(text));

/** Reads a site's pages through one route. Everything a site plugin does goes through here. */
export class Web {
  constructor(
    private network: Network,
    readonly routeId: number,
    private flaresolverr: FlareSolverr | null,
    private signal: AbortSignal,
    /** Shared by all requests on this route, for things like guest accounts. */
    private kept: Map<string, { value: Promise<unknown>; until: number }>,
    /** The password of the link, or nothing. */
    readonly password = '',
  ) {}

  async page(url: string, options: Options = {}): Promise<Page> {
    const page = await this.#request(url, options);
    if (page.status === 429) throw new SiteWait('The site wants a break', 120);
    if (page.status >= 500) throw new SiteWait(`The site has a problem (it answered ${page.status})`, 120);
    return page;
  }

  async json<T>(url: string, options: Options = {}): Promise<T> {
    const { text, status } = await this.page(url, options);
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new SiteError(`The site gave an answer that makes no sense (${status})`);
    }
  }

  /** What is behind a link, without downloading it. */
  peek(url: string, headers: Record<string, string> = {}): Promise<Peek> {
    return peek(this.network, this.routeId, url, headers, this.signal);
  }

  /** For sites that count down before they give a link. */
  async pause(seconds: number): Promise<void> {
    await sleep(seconds * 1000, undefined, { signal: this.signal });
  }

  /** Looks a value up once and uses it again until it's too old. */
  async keep<T>(key: string, minutes: number, get: () => Promise<T>): Promise<T> {
    const known = this.kept.get(key);
    if (known && known.until > Date.now()) return known.value as Promise<T>;
    const entry = { value: get(), until: Date.now() + minutes * 60_000 };
    this.kept.set(key, entry);
    entry.value.catch(() => this.kept.get(key) === entry && this.kept.delete(key));
    return entry.value;
  }

  forget(key: string): void {
    this.kept.delete(key);
  }

  async #request(url: string, { headers, form, json, method }: Options): Promise<Page> {
    const dispatcher = (await this.network.dispatcherFor(this.routeId)).compose(interceptors.redirect({ maxRedirections: 10 }));
    const body = form ? new URLSearchParams(form).toString() : json === undefined ? null : JSON.stringify(json);
    const response = await request(url, {
      dispatcher,
      method: method ?? (body === null ? 'GET' : 'POST'),
      headers: {
        'user-agent': USER_AGENT,
        'accept-language': 'en',
        'accept-encoding': 'identity',
        ...(body === null ? {} : { 'content-type': form ? 'application/x-www-form-urlencoded' : 'application/json' }),
        ...headers,
      },
      body,
      signal: AbortSignal.any([this.signal, AbortSignal.timeout(30_000)]),
    });
    const history = (response.context as { history?: URL[] } | undefined)?.history;
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > MAX_PAGE) throw new SiteError('The site sent far more than a page');
      chunks.push(chunk);
    }
    const text = Buffer.concat(chunks).toString('utf8');
    const page = { status: response.statusCode, url: history?.at(-1)?.href ?? url, text };
    if (!isChallenge(response.statusCode, response.headers, text)) return page;
    // It can only open pages. Its answer to anything else would be for another request.
    const solved = body !== null || headers || method === 'POST' ? null : await this.flaresolverr?.get(url, this.routeId, this.signal);
    if (!solved) throw new NeedsBrowser('Cloudflare wants to see a browser');
    return solved;
  }
}
