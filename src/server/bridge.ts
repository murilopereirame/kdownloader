import http from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import { SocksClient } from 'socks';

export interface SocksTarget {
  host: string;
  port: number;
  username: string | null;
  password: string | null;
}

/**
 * A small HTTP proxy on localhost that sends everything on to a SOCKS5 proxy.
 * aria2 only speaks HTTP to proxies. Host names are passed on unresolved, so the
 * SOCKS5 proxy looks them up and the normal connection never sees them.
 */
export class SocksBridge {
  #server: http.Server;
  #sockets = new Set<Socket>();

  constructor(private target: SocksTarget) {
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
    const { socket } = await SocksClient.createConnection({
      command: 'connect',
      timeout: 15_000,
      destination: { host, port },
      proxy: {
        host: this.target.host,
        port: this.target.port,
        type: 5,
        ...(this.target.username ? { userId: this.target.username, password: this.target.password ?? '' } : {}),
      },
    });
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
