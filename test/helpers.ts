import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import http from 'node:http';
import net, { type AddressInfo, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { DownloadsView, FileView } from '../src/shared/types.js';
import { startServer } from '../src/server/server.js';
import type { Config, VpnConfig } from '../src/server/config.js';

export const sha = (data: Buffer) => createHash('sha256').update(data).digest('hex');
const listen = (server: net.Server) =>
  new Promise<number>((resolve) =>
    server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port)),
  );

/** A file site with range support. `rate` is bytes per second for each connection. */
export async function fileSite(size = 6 * 1024 * 1024, rate = Infinity) {
  const data = randomBytes(size);
  const sockets = new Set<Socket>();
  const requests: { path: string; range: string | undefined; agent: string | undefined }[] = [];
  /** Other files, by path. Everything else gets the random data. */
  const extra = new Map<string, Buffer>();
  /** Redirects, by path. */
  const moves = new Map([['/moved', '/real%20name.bin']]);
  const site = { data, extra, moves, requests, rate, port: 0, url: '', connections: 0, close: () => {} };
  const server = http.createServer(async (req, res) => {
    requests.push({ path: req.url!, range: req.headers.range, agent: req.headers['user-agent'] });
    if (req.url === '/ip') return void res.end(JSON.stringify({ ip: '203.0.113.7', city: 'Amsterdam', country: 'NL' }));
    if (req.url === '/page') return void res.writeHead(200, { 'content-type': 'text/html' }).end('<p>hi</p>');
    if (moves.has(req.url!)) return void res.writeHead(302, { location: moves.get(req.url!) }).end();
    if (req.url === '/gone') return void res.writeHead(404).end();
    const data = extra.get(req.url!) ?? site.data;
    const size = data.length;
    const match = /bytes=(\d+)-(\d*)/.exec(req.headers.range ?? '');
    const start = match ? Number(match[1]) : 0;
    const end = match?.[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
    res.writeHead(match ? 206 : 200, {
      'content-length': end - start + 1,
      'accept-ranges': 'bytes',
      ...(match ? { 'content-range': `bytes ${start}-${end}/${size}` } : {}),
    });
    const step = site.rate === Infinity ? 256 * 1024 : Math.ceil(site.rate / 20);
    for (let at = start; at <= end && !res.destroyed; at += step) {
      res.write(data.subarray(at, Math.min(at + step, end + 1)));
      if (site.rate !== Infinity) await new Promise((resolve) => setTimeout(resolve, 50));
    }
    res.end();
  });
  server.on('connection', (socket) => {
    site.connections++;
    sockets.add(socket);
    socket.on('error', () => {});
    socket.on('close', () => sockets.delete(socket));
  });
  site.port = await listen(server);
  site.url = `http://127.0.0.1:${site.port}`;
  site.close = () => {
    server.close();
    for (const socket of sockets) socket.destroy();
  };
  return site;
}

function relay(a: Socket, b: Socket, track: Set<Socket>) {
  for (const socket of [a, b]) {
    track.add(socket);
    socket.on('error', () => socket.destroy());
  }
  a.pipe(b).pipe(a);
  a.on('close', () => b.destroy());
  b.on('close', () => a.destroy());
}

/**
 * Stand-ins for a VPN container, an HTTP proxy and a SOCKS5 proxy. They map made-up host
 * names to local ports, so a request that skips the proxy can't reach anything.
 */
export async function httpProxy(hosts: Record<string, number>, auth?: string) {
  const sockets = new Set<Socket>();
  const seen: string[] = [];
  const replies = new Set<http.IncomingMessage>();
  const expected = auth && `Basic ${Buffer.from(auth).toString('base64')}`;
  const proxy = { port: 0, seen, blackhole: false, freeze: () => {}, down: () => {}, up: async () => {} };
  const make = () => {
    const server = http.createServer((req, res) => {
      if (expected && req.headers['proxy-authorization'] !== expected) return void res.writeHead(407).end();
      const url = new URL(req.url!);
      seen.push(url.hostname);
      if (proxy.blackhole) return;
      const upstream = http.request(
        { host: '127.0.0.1', port: hosts[url.hostname] ?? 1, path: url.pathname, method: req.method, headers: req.headers },
        (reply) => {
          replies.add(reply);
          res.writeHead(reply.statusCode!, reply.headers);
          reply.pipe(res);
          reply.on('error', () => res.destroy());
        },
      );
      upstream.on('error', () => (res.headersSent ? res.destroy() : res.writeHead(502).end()));
      res.on('close', () => upstream.destroy());
      req.pipe(upstream);
    });
    server.on('connection', (socket) => {
      sockets.add(socket);
      socket.on('error', () => {});
      socket.on('close', () => sockets.delete(socket));
    });
    server.on('connect', (req, client) => {
      if (expected && req.headers['proxy-authorization'] !== expected) return void client.end('HTTP/1.1 407 No\r\n\r\n');
      const host = req.url!.split(':')[0]!;
      seen.push(host);
      if (proxy.blackhole) return;
      const upstream = net.connect(hosts[host] ?? 1, '127.0.0.1');
      upstream.on('error', () => client.end('HTTP/1.1 502 No\r\n\r\n'));
      upstream.on('connect', () => {
        client.write('HTTP/1.1 200 OK\r\n\r\n');
        relay(client as Socket, upstream, sockets);
      });
    });
    return server;
  };
  let server = make();
  proxy.port = await listen(server);
  // Connections stay open and new ones are accepted, but nothing gets through any more.
  proxy.freeze = () => {
    proxy.blackhole = true;
    for (const socket of sockets) socket.unpipe().pause();
    for (const reply of replies) reply.unpipe().pause();
  };
  proxy.down = () => {
    server.close();
    for (const socket of sockets) socket.destroy();
  };
  proxy.up = async () => {
    server = make();
    await new Promise<void>((resolve) => server.listen(proxy.port, '127.0.0.1', resolve));
  };
  return proxy;
}

export async function socksProxy(hosts: Record<string, number>, username: string, password: string) {
  const seen: { host: string; kind: number }[] = [];
  const sockets = new Set<Socket>();
  const server = net.createServer((client) => {
    sockets.add(client);
    client.on('error', () => client.destroy());
    client.once('data', () => {
      client.write(Buffer.from([5, 2]));
      client.once('data', (login) => {
        const user = login.subarray(2, 2 + login[1]!).toString();
        const pass = login.subarray(3 + login[1]!).toString();
        if (user !== username || pass !== password) return void client.end(Buffer.from([1, 1]));
        client.write(Buffer.from([1, 0]));
        client.once('data', (req) => {
          const kind = req[3]!;
          const host = kind === 3 ? req.subarray(5, 5 + req[4]!).toString() : [...req.subarray(4, 8)].join('.');
          seen.push({ host, kind });
          const upstream = net.connect(hosts[host] ?? 1, '127.0.0.1');
          upstream.on('error', () => client.end(Buffer.from([5, 4, 0, 1, 0, 0, 0, 0, 0, 0])));
          upstream.on('connect', () => {
            client.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0]));
            relay(client, upstream, sockets);
          });
        });
      });
    });
  });
  const port = await listen(server);
  return {
    port,
    seen,
    close: () => {
      server.close();
      for (const socket of sockets) socket.destroy();
    },
  };
}

export async function kdownloader(options: Partial<Pick<Config, 'sites' | 'flaresolverrUrl' | 'browserPath'>> & { vpns?: VpnConfig[]; ipCheckUrl?: string; dir?: string } = {}) {
  const dir = options.dir ?? mkdtempSync(path.join(tmpdir(), 'kd-'));
  const server = await startServer({
    dataDir: path.join(dir, 'data'),
    downloadsDir: path.join(dir, 'downloads'),
    webDir: null,
    port: 0,
    host: '127.0.0.1',
    ipCheckUrl: options.ipCheckUrl ?? 'http://127.0.0.1:1/',
    vpns: options.vpns ?? [],
    flaresolverrUrl: options.flaresolverrUrl ?? null,
    browserPath: options.browserPath ?? '/nowhere/chromium',
    sites: options.sites,
  });
  const base = `http://127.0.0.1:${(server.app.server.address() as AddressInfo).port}`;
  const client = () => {
    let cookie = '';
    const call = async (method: string, url: string, body?: unknown, headers: Record<string, string> = {}) => {
      const response = await fetch(base + url, {
        method,
        headers: { cookie, 'x-kdownloader': '1', ...(body ? { 'content-type': 'application/json' } : {}), ...headers },
        body: body ? JSON.stringify(body) : undefined,
      });
      const set = response.headers.get('set-cookie');
      if (set) cookie = set.split(';')[0]!;
      return { status: response.status, body: (await response.json()) as any };
    };
    return call;
  };
  return {
    dir,
    client,
    stop: server.stop,
    clean: () => rmSync(dir, { recursive: true, force: true }),
    read: (...parts: string[]) => readFileSync(path.join(dir, 'downloads', ...parts)),
  };
}

export type Call = ReturnType<Awaited<ReturnType<typeof kdownloader>>['client']>;

export async function add(call: Call, urls: string[], routeId: number | null = null, folder = '', choice = {}) {
  const checked = await call('POST', '/api/check', { text: urls.join('\n'), routeId });
  if (checked.status !== 200) throw new Error(JSON.stringify(checked.body));
  const items = checked.body.map(({ url, name, size, routeId }: any) => ({ url, name, size, routeId }));
  const added = await call('POST', '/api/downloads', {
    folder,
    items,
    unpack: false,
    password: '',
    deleteArchives: false,
    ...choice,
  });
  if (added.status !== 200) throw new Error(JSON.stringify(added.body));
  return checked.body;
}

export async function files(call: Call): Promise<FileView[]> {
  return ((await call('GET', '/api/downloads')).body as DownloadsView).packages.flatMap((pack) => pack.files);
}

export async function until<T>(get: () => Promise<T>, ok: (value: T) => boolean, seconds = 30): Promise<T> {
  let value = await get();
  for (const end = Date.now() + seconds * 1000; !ok(value); value = await get()) {
    if (Date.now() > end) throw new Error(`Timed out at ${JSON.stringify(value)}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return value;
}
