import dns from 'node:dns';
import http from 'node:http';
import net, { type AddressInfo, type LookupFunction, type Socket } from 'node:net';
import { SocksClient } from 'socks';

export interface ProxyTarget {
  host: string;
  port: number;
  username: string | null;
  password: string | null;
}

type Connect = (target: ProxyTarget, host: string, port: number) => Promise<Socket>;

/** Gives the IPv4 addresses of a name first. */
const lookup: LookupFunction = (host, options, done) =>
  dns.lookup(host, { ...options, all: true }, (error, found) => {
    if (error) return done(error, '', 0);
    const sorted = found.toSorted((a, b) => a.family - b.family);
    if (options.all) done(null, sorted);
    else done(null, sorted[0]!.address, sorted[0]!.family);
  });

/**
 * How to connect without a proxy. Some links only work for the address that opened them first, so everything has to
 * choose the same way between IPv4 and IPv6. IPv6 is for when there's no IPv4, and not for when that is a bit slow.
 */
export const DIRECTLY = { lookup, autoSelectFamily: true, autoSelectFamilyAttemptTimeout: 5000 };

export const viaNothing: Connect = (_, host, port) =>
  new Promise((resolve, reject) => {
    const socket = net.connect({ ...DIRECTLY, host, port });
    const timer = setTimeout(() => socket.destroy(new Error('No answer in time')), 15_000);
    socket.once('error', reject);
    socket.once('close', () => clearTimeout(timer));
    socket.once('connect', () => {
      clearTimeout(timer);
      socket.off('error', reject);
      resolve(socket);
    });
  });

/** Host names are passed on unresolved, so the proxy looks them up and the normal connection never sees them. */
export const viaSocks: Connect = async (target, host, port) => {
  const { socket } = await SocksClient.createConnection({
    command: 'connect',
    timeout: 15_000,
    destination: { host, port },
    proxy: {
      host: target.host,
      port: target.port,
      type: 5,
      ...(target.username ? { userId: target.username, password: target.password ?? '' } : {}),
    },
  });
  return socket;
};

export const viaHttp: Connect = (target, host, port) =>
  new Promise((resolve, reject) => {
    const address = `${host.includes(':') ? `[${host}]` : host}:${port}`;
    const login = Buffer.from(`${target.username ?? ''}:${target.password ?? ''}`).toString('base64');
    const request = http.request({
      host: target.host,
      port: target.port,
      method: 'CONNECT',
      path: address,
      headers: { host: address, ...(target.username ? { 'proxy-authorization': `Basic ${login}` } : {}) },
      agent: false,
      timeout: 15_000,
    });
    const refuse = (status?: number) => reject(new Error(`The proxy answered ${status}`));
    request.on('connect', (reply, socket, head) => {
      if (reply.statusCode !== 200) {
        socket.destroy();
        return refuse(reply.statusCode);
      }
      if (head.length) socket.unshift(head);
      socket.setTimeout(0);
      resolve(socket as Socket);
    });
    request.on('response', (reply) => {
      reply.destroy();
      refuse(reply.statusCode);
    });
    request.on('timeout', () => request.destroy(new Error('The proxy gave no answer in time')));
    request.on('error', reject);
    request.end();
  });

/**
 * A small HTTP proxy on localhost, without a login, that sends everything on to another proxy.
 * aria2 only speaks HTTP to proxies, and the browser can't log in to one by itself. With `viaNothing` it leads to the
 * normal connection.
 */
export class ProxyBridge {
  #server: http.Server;
  #sockets = new Set<Socket>();

  constructor(
    private target: ProxyTarget,
    private via: Connect,
  ) {
    this.#server = http.createServer((req, res) => void this.#forward(req, res));
    this.#server.on('connect', (req, socket, head) => void this.#tunnel(req, socket as Socket, head));
    this.#server.on('connection', (socket) => this.#track(socket));
  }

  async start(): Promise<string> {
    await new Promise<void>((resolve, reject) => {
      this.#server.once('error', reject);
      this.#server.listen(0, '127.0.0.1', resolve);
    });
    return `http://127.0.0.1:${(this.#server.address() as AddressInfo).port}`;
  }

  stop(): void {
    this.#server.close();
    for (const socket of this.#sockets) socket.destroy();
  }

  #track(socket: Socket): void {
    this.#sockets.add(socket);
    socket.on('error', () => socket.destroy());
    socket.on('close', () => this.#sockets.delete(socket));
  }

  async #connect(host: string, port: number): Promise<Socket> {
    const socket = await this.via(this.target, host, port);
    this.#track(socket);
    return socket;
  }

  async #tunnel(req: http.IncomingMessage, client: Socket, head: Buffer): Promise<void> {
    try {
      const { hostname, port } = new URL(`http://${req.url}`);
      const upstream = await this.#connect(hostname.replace(/^\[|\]$/g, ''), Number(port || 80));
      if (client.destroyed) return void upstream.destroy();
      client.write('HTTP/1.1 200 Connection established\r\n\r\n');
      if (head.length) upstream.write(head);
      upstream.pipe(client);
      client.pipe(upstream);
      upstream.on('close', () => client.destroy());
      client.on('close', () => upstream.destroy());
    } catch {
      client.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n');
    }
  }

  async #forward(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    try {
      const url = new URL(req.url ?? '');
      const socket = await this.#connect(url.hostname.replace(/^\[|\]$/g, ''), Number(url.port || 80));
      const headers = { ...req.headers, connection: 'close' } as http.OutgoingHttpHeaders;
      delete headers['proxy-connection'];
      delete headers['proxy-authorization'];
      const upstream = http.request(
        { createConnection: () => socket, method: req.method, path: url.pathname + url.search, headers },
        (reply) => {
          res.writeHead(reply.statusCode ?? 502, reply.headers);
          reply.pipe(res);
          reply.on('error', () => res.destroy());
        },
      );
      upstream.on('error', () => (res.headersSent ? res.destroy() : res.writeHead(502).end()));
      res.on('close', () => upstream.destroy());
      req.pipe(upstream);
    } catch {
      res.writeHead(502).end();
    }
  }
}
