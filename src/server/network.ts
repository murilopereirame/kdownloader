import { Agent, type Dispatcher, ProxyAgent, request } from 'undici';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import type { RouteType, RouteView, SiteRule } from '../shared/types.js';
import { DIRECTLY, ProxyBridge, viaHttp, viaNothing, viaSocks } from './bridge.js';
import type { VpnConfig } from './config.js';
import { DIRECT, type Db } from './db.js';
import { UserError } from './errors.js';

interface RouteRow {
  id: number;
  name: string;
  type: RouteType;
  host: string | null;
  port: number | null;
  username: string | null;
  password: string | null;
  env_key: string | null;
  exit_ip: string | null;
  location: string | null;
  checked_at: number | null;
  check_error: string | null;
}

/** How to reach the internet on a route. `null` means the normal connection. */
export type Proxy = { url: string; username: string | null; password: string | null } | null;

export interface NewRoute {
  name: string;
  type: 'http' | 'socks5';
  host: string;
  port: number;
  username?: string | null;
  password?: string | null;
}

export class RouteUnavailable extends Error {}

const authHeader = (proxy: NonNullable<Proxy>) =>
  proxy.username
    ? `Basic ${Buffer.from(`${proxy.username}:${proxy.password ?? ''}`).toString('base64')}`
    : undefined;

const hasIpv6 = () =>
  Object.values(os.networkInterfaces()).some((list) => list?.some(({ family, internal, address }) => family === 'IPv6' && !internal && !/^fe80:/i.test(address)));

/**
 * Knows every route and hands out the proxy for it. A route that can't be used always
 * raises RouteUnavailable. Nothing here ever falls back to the normal connection.
 */
export class Network {
  #bridges = new Map<number, { bridge: ProxyBridge; url: Promise<string> }>();
  #dispatchers = new Map<number, Promise<Dispatcher>>();
  #configured: Set<string>;

  constructor(
    private db: Db,
    vpns: VpnConfig[],
    private ipCheckUrl: string,
  ) {
    this.#configured = new Set(vpns.map((vpn) => vpn.key));
    for (const vpn of vpns) this.#syncVpn(vpn);
  }

  #syncVpn(vpn: VpnConfig): void {
    const url = new URL(vpn.url);
    if (url.protocol !== 'http:') throw new Error(`${vpn.key} must be an http:// proxy address`);
    this.db
      .prepare(
        `INSERT INTO routes (name, type, host, port, username, password, env_key)
         VALUES (?, 'vpn', ?, ?, ?, ?, ?)
         ON CONFLICT (env_key) DO UPDATE SET host = excluded.host, port = excluded.port,
           username = excluded.username, password = excluded.password,
           name = CASE WHEN routes.renamed OR ? THEN routes.name ELSE excluded.name END`,
      )
      .run(
        vpn.name ?? `VPN ${vpn.key.slice(4)}`,
        url.hostname,
        Number(url.port || 80),
        decodeURIComponent(url.username) || null,
        decodeURIComponent(url.password) || null,
        vpn.key,
        vpn.name ? 0 : 1,
      );
  }

  #row(id: number): RouteRow {
    const row = this.db.prepare('SELECT * FROM routes WHERE id = ?').get(id);
    if (!row) throw new UserError('That route no longer exists.', 404);
    return row as unknown as RouteRow;
  }

  #available(row: RouteRow): boolean {
    return !row.env_key || this.#configured.has(row.env_key);
  }

  exists(id: number): boolean {
    return !!this.db.prepare('SELECT 1 FROM routes WHERE id = ?').get(id);
  }

  list(): RouteView[] {
    const rows = this.db.prepare('SELECT * FROM routes ORDER BY id').all() as unknown as RouteRow[];
    const directIp = rows.find((row) => row.id === DIRECT)?.exit_ip;
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      type: row.type,
      host: row.host,
      port: row.port,
      username: row.username,
      hasPassword: !!row.password,
      managed: !!row.env_key,
      available: this.#available(row),
      exitIp: row.exit_ip,
      location: row.location,
      checkedAt: row.checked_at,
      checkError: row.check_error,
      sameAsDirect: row.id !== DIRECT && !!row.exit_ip && row.exit_ip === directIp,
    }));
  }

  add(route: NewRoute): number {
    const { lastInsertRowid } = this.db
      .prepare('INSERT INTO routes (name, type, host, port, username, password) VALUES (?, ?, ?, ?, ?, ?)')
      .run(route.name, route.type, route.host, route.port, route.username || null, route.password || null);
    return Number(lastInsertRowid);
  }

  rename(id: number, name: string): void {
    this.#row(id);
    this.db.prepare('UPDATE routes SET name = ?, renamed = 1 WHERE id = ?').run(name, id);
  }

  remove(id: number): void {
    const row = this.#row(id);
    if (id === DIRECT) throw new UserError("The direct route can't be removed.");
    if (row.env_key && this.#available(row)) {
      throw new UserError(`This route comes from ${row.env_key} in docker-compose. Remove it there.`);
    }
    if (this.db.prepare('SELECT 1 FROM sites WHERE route_id = ?').get(id)) {
      throw new UserError('A site still uses this route. Give the site another route first.', 409);
    }
    // Moving a download to another route by itself could expose the normal connection.
    if (this.db.prepare('SELECT 1 FROM packages WHERE route_id = ?').get(id)) {
      throw new UserError('Downloads in a list still use this route. Remove them first.', 409);
    }
    this.db.prepare('DELETE FROM routes WHERE id = ?').run(id);
    this.#bridges.get(id)?.bridge.stop();
    this.#bridges.delete(id);
    this.#dispatchers.delete(id);
  }

  sites(): SiteRule[] {
    return this.db.prepare('SELECT host, route_id AS routeId FROM sites ORDER BY host').all() as unknown as SiteRule[];
  }

  setSite(host: string, routeId: number): void {
    this.#row(routeId);
    this.db
      .prepare('INSERT INTO sites (host, route_id) VALUES (?, ?) ON CONFLICT (host) DO UPDATE SET route_id = excluded.route_id')
      .run(host.toLowerCase(), routeId);
  }

  removeSite(host: string): void {
    this.db.prepare('DELETE FROM sites WHERE host = ?').run(host.toLowerCase());
  }

  /** The route set for a site or its parent domain, else the direct one. */
  routeForHost(host: string): number {
    return this.ruleFor(host) ?? DIRECT;
  }

  /** The route set for this site, or null when there is none. */
  ruleFor(host: string): number | null {
    const labels = host.toLowerCase().split('.');
    for (let i = 0; i < labels.length; i++) {
      const row = this.db.prepare('SELECT route_id FROM sites WHERE host = ?').get(labels.slice(i).join('.'));
      if (row) return row.route_id as number;
    }
    return null;
  }

  /** The proxy of a route as other containers have to be told about it. `null` means the normal connection. */
  addressOf(id: number): { url: string; username?: string; password?: string } | null {
    const row = this.#row(id);
    if (row.type === 'direct') return null;
    if (!this.#available(row)) throw new RouteUnavailable(`${row.name} is no longer set in docker-compose`);
    const host = net.isIPv6(row.host!) ? `[${row.host}]` : row.host;
    return {
      url: `${row.type === 'socks5' ? 'socks5' : 'http'}://${host}:${row.port}`,
      ...(row.username ? { username: row.username, password: row.password ?? '' } : {}),
    };
  }

  async proxyFor(id: number): Promise<Proxy> {
    const row = this.#row(id);
    if (row.type === 'direct') return null;
    if (!this.#available(row)) throw new RouteUnavailable(`${row.name} is no longer set in docker-compose`);
    const host = net.isIPv6(row.host!) ? `[${row.host}]` : row.host;
    if (row.type !== 'socks5') {
      return { url: `http://${host}:${row.port}`, username: row.username, password: row.password };
    }
    return { url: await this.#bridge(row), username: null, password: null };
  }

  /**
   * For a file of a site. Sites may give it only to the address that asked for it. With IPv6 there are two of them,
   * and aria2 and the browser would choose for themselves, so they are sent through this program.
   */
  async siteProxyFor(id: number): Promise<Proxy> {
    const proxy = await this.proxyFor(id);
    return proxy ?? (hasIpv6() ? { url: await this.#bridge(this.#row(id)), username: null, password: null } : null);
  }

  /** The same for the browser, which can't log in to a proxy by itself. */
  async browserProxyFor(id: number): Promise<string | null> {
    const proxy = await this.siteProxyFor(id);
    return proxy?.username ? this.#bridge(this.#row(id)) : (proxy?.url ?? null);
  }

  #bridge(row: RouteRow): Promise<string> {
    let entry = this.#bridges.get(row.id);
    if (!entry) {
      const target = { host: row.host ?? '', port: row.port ?? 0, username: row.username, password: row.password };
      const bridge = new ProxyBridge(target, { direct: viaNothing, socks5: viaSocks, http: viaHttp, vpn: viaHttp }[row.type]);
      entry = { bridge, url: bridge.start() };
      this.#bridges.set(row.id, entry);
    }
    return entry.url;
  }

  dispatcherFor(id: number): Promise<Dispatcher> {
    let dispatcher = this.#dispatchers.get(id);
    if (!dispatcher) {
      dispatcher = this.proxyFor(id).then((proxy) =>
        proxy
          ? new ProxyAgent({ uri: proxy.url, token: authHeader(proxy), proxyTunnel: false, connectTimeout: 15_000 })
          : new Agent({ connectTimeout: 15_000, connect: DIRECTLY }),
      );
      dispatcher.catch(() => this.#dispatchers.delete(id));
      this.#dispatchers.set(id, dispatcher);
    }
    return dispatcher;
  }

  /** Whether the route itself can open a connection to the address. */
  async canReach(id: number, target: string): Promise<boolean> {
    let proxy: Proxy;
    try {
      proxy = await this.proxyFor(id);
    } catch {
      return false;
    }
    const url = new URL(target);
    const port = Number(url.port || (url.protocol === 'https:' ? 443 : 80));
    if (!proxy) return true;
    const { hostname, port: proxyPort } = new URL(proxy.url);
    const authorization = authHeader(proxy);
    // Some proxies refuse this kind of request for plain http sites, yet work fine for them.
    const answers = (status = 502) => ![407, 500, 502, 503, 504].includes(status);
    return new Promise((resolve) => {
      const req = http.request({
        host: hostname.replace(/^\[|\]$/g, ''),
        port: proxyPort || 80,
        method: 'CONNECT',
        path: `${url.hostname}:${port}`,
        headers: { host: `${url.hostname}:${port}`, ...(authorization ? { 'proxy-authorization': authorization } : {}) },
        agent: false,
        signal: AbortSignal.timeout(10_000),
      });
      req.on('connect', (res, socket) => {
        socket.destroy();
        resolve(answers(res.statusCode));
      });
      req.on('response', (res) => {
        res.destroy();
        resolve(answers(res.statusCode));
      });
      req.on('error', () => resolve(false));
      req.end();
    });
  }

  /** Asks a public service, through the route, which address and place websites see. */
  async check(id: number): Promise<void> {
    const row = this.#row(id);
    let ip: string | null = null;
    let location: string | null = null;
    let error: string | null = null;
    try {
      const { body, statusCode } = await request(this.ipCheckUrl, {
        dispatcher: await this.dispatcherFor(id),
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(15_000),
      });
      const text = (await body.text()).slice(0, 10_000);
      if (statusCode !== 200) throw new Error(`The address check answered ${statusCode}`);
      const data = JSON.parse(text) as Record<string, unknown>;
      if (typeof data.ip !== 'string' || !net.isIP(data.ip)) throw new Error('The address check gave no address');
      ip = data.ip;
      const country = typeof data.country === 'string' ? data.country : null;
      const place = country && /^[A-Z]{2}$/.test(country)
        ? new Intl.DisplayNames(['en'], { type: 'region' }).of(country) ?? country
        : country;
      location = [data.city, place].filter((part) => typeof part === 'string' && part).join(', ').slice(0, 100) || null;
    } catch (cause) {
      error = cause instanceof RouteUnavailable ? cause.message : 'No connection through this route';
      if (cause instanceof Error && cause.message.startsWith('The address check')) error = cause.message;
    }
    this.db
      .prepare('UPDATE routes SET exit_ip = ?, location = ?, checked_at = ?, check_error = ? WHERE id = ?')
      .run(ip, location, Date.now(), error, id);
    const country = location?.split(', ').at(-1);
    if (row.type === 'vpn' && country && /^VPN \d+$/.test(row.name)) {
      this.db.prepare('UPDATE routes SET name = ? WHERE id = ? AND renamed = 0').run(`VPN ${country}`, id);
    }
  }

  async checkAll(): Promise<void> {
    await Promise.all(this.list().map((route) => this.check(route.id)));
  }

  async stop(): Promise<void> {
    for (const { bridge } of this.#bridges.values()) bridge.stop();
    for (const dispatcher of this.#dispatchers.values()) await (await dispatcher.catch(() => null))?.destroy();
  }
}
