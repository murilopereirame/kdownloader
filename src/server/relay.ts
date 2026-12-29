import { randomUUID } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { pipeline } from 'node:stream/promises';
import { type Dispatcher, interceptors, request } from 'undici';
import type { Network } from './network.js';
import { describe, type Peek } from './probe.js';
import { USER_AGENT } from './sites/web.js';
import type { DirectLink } from './sites/site.js';

/** aria2 closes its first request within milliseconds when it only wanted to know the size. */
const SETTLE_MS = 3000;
/** How long an opened link waits for aria2. */
const UNCLAIMED_MS = 60_000;

/** A link that is opened only once. */
interface Ticket {
  routeId: number;
  link: DirectLink;
  /** Set when aria2 already has a part of the file. The link isn't open yet then. */
  total: number;
  first: Dispatcher.ResponseData | null;
  used: boolean;
  controller: AbortController;
}

const startOf = (req: http.IncomingMessage) => Number(/^bytes=(\d+)-/.exec(req.headers.range ?? '')?.[1] ?? 0);

/** Leaves out the first bytes, for a server that always starts at the beginning. */
async function* without(count: number, body: AsyncIterable<Buffer>) {
  for await (const chunk of body) {
    if (count >= chunk.length) count -= chunk.length;
    else {
      yield count ? chunk.subarray(count) : chunk;
      count = 0;
    }
  }
}

/**
 * Hands links that work only once to aria2. aria2 opens a link twice when it goes on with a file, and the check before
 * a download would be one more time. So the link is opened here, and aria2 gets the file from this computer.
 */
export class Relay {
  #tickets = new Map<string, Ticket>();
  #server: Promise<http.Server> | null = null;

  constructor(private network: Network) {}

  /**
   * Gives a link for aria2, and what is behind the real one. With `total`, the size of a file that aria2 has a part
   * of, the real link stays closed until aria2 says where to go on, so there is nothing to tell about it yet.
   */
  async open(routeId: number, link: DirectLink, total: number, signal: AbortSignal): Promise<{ link: DirectLink; behind: Peek | null; close: () => void }> {
    const controller = new AbortController();
    const ticket: Ticket = { routeId, link, total, first: null, used: false, controller };
    const id = randomUUID();
    const close = () => {
      controller.abort();
      this.#tickets.delete(id);
    };
    try {
      let behind: Peek | null = null;
      if (!total) {
        signal.addEventListener('abort', close, { once: true });
        ticket.first = await this.#request(ticket, 0);
        behind = await describe(ticket.first, link.url);
        signal.throwIfAborted();
      }
      const { port } = (await this.#listen()).address() as AddressInfo;
      this.#tickets.set(id, ticket);
      setTimeout(() => ticket.used || close(), UNCLAIMED_MS).unref();
      return { link: { url: `http://127.0.0.1:${port}/${id}`, headers: {} }, behind, close };
    } catch (error) {
      close();
      throw error;
    } finally {
      signal.removeEventListener('abort', close);
    }
  }

  async stop(): Promise<void> {
    for (const { controller } of this.#tickets.values()) controller.abort();
    this.#tickets.clear();
    const server = await this.#server;
    server?.closeAllConnections();
    server?.close();
  }

  #listen(): Promise<http.Server> {
    this.#server ??= new Promise((resolve, reject) => {
      const server = http.createServer((req, res) => {
        // aria2 tells when a download breaks off.
        this.#serve(req, res).catch(() => res.destroy());
      });
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => resolve(server));
    });
    return this.#server;
  }

  async #request({ routeId, link, controller }: Ticket, start: number): Promise<Dispatcher.ResponseData> {
    const dispatcher = (await this.network.dispatcherFor(routeId)).compose(interceptors.redirect({ maxRedirections: 10 }));
    const response = await request(link.url, {
      dispatcher,
      headers: {
        'user-agent': USER_AGENT,
        'accept-encoding': 'identity',
        ...link.headers,
        ...(start ? { range: `bytes=${start}-` } : {}),
      },
      headersTimeout: 25_000,
      // aria2 decides how long a silence may last.
      bodyTimeout: 0,
      signal: controller.signal,
    });
    response.body.on('error', () => {});
    return response;
  }

  async #serve(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const id = req.url!.slice(1);
    const ticket = this.#tickets.get(id);
    const start = startOf(req);
    if (!ticket || ticket.used) return void res.writeHead(410, { connection: 'close' }).end();
    if (ticket.total && !start) {
      res.writeHead(200, { connection: 'close', 'content-length': ticket.total, 'accept-ranges': 'bytes' }).flushHeaders();
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, SETTLE_MS);
        res.once('close', () => (clearTimeout(timer), resolve()));
      });
      // It comes back with the place to go on from. If not, it has nothing of the file and wants all of it.
      if (res.destroyed || ticket.used) return;
    }
    ticket.used = true;
    this.#tickets.delete(id);
    res.once('close', () => ticket.controller.abort());

    const response = ticket.first ?? (await this.#request(ticket, start));
    const { statusCode: status, headers, body } = response;
    if (status !== 200 && status !== 206) {
      if (res.headersSent) return void res.destroy();
      return void res.writeHead(status >= 400 ? status : 502, { connection: 'close' }).end();
    }
    const skip = status === 200 ? start : 0;
    if (!res.headersSent) {
      const length = headers['content-length'] === undefined ? null : Number(headers['content-length']) - skip;
      const total = ticket.total || (length === null ? 0 : start + length);
      res.setHeader('connection', 'close');
      res.setHeader('accept-ranges', 'bytes');
      if (length !== null) res.setHeader('content-length', length);
      if (start) res.setHeader('content-range', headers['content-range'] ?? `bytes ${start}-${total - 1}/${total}`);
      res.writeHead(start ? 206 : 200);
    }
    await pipeline(skip ? without(skip, body) : body, res);
  }
}
