import dns from 'node:dns';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DIRECTLY } from '../src/server/bridge.js';
import { DIRECT } from '../src/server/db.js';
import { add, type Call, fileSite, files, httpProxy, kdownloader, sha, socksProxy, until } from './helpers.js';

// Only the proxies know this name. If anything went around them, it would fail to resolve.
const HOST = 'files.example.invalid';
let kd: Awaited<ReturnType<typeof kdownloader>>;
let call: Call;
let site: Awaited<ReturnType<typeof fileSite>>;

const start = async (options: Parameters<typeof kdownloader>[0] = {}) => {
  kd = await kdownloader(options);
  call = kd.client();
  await call('POST', '/api/setup', { username: 'sam', password: 'correct horse' });
};
const status = (wanted: string) => until(() => files(call), ([file]) => file!.status === wanted, 45);

beforeEach(async () => {
  site = await fileSite(6 * 1024 * 1024);
});
afterEach(async () => {
  site.close();
  await kd.stop();
  kd.clean();
});

describe('routes', () => {
  it('takes IPv4 first, also where the system prefers IPv6', async () => {
    const [six, four] = [{ address: '2001:db8::1', family: 6 }, { address: '192.0.2.1', family: 4 }];
    const spy = vi.spyOn(dns, 'lookup').mockImplementation(((_: string, __: object, done: any) => done(null, [six, four])) as never);
    const look = (all: boolean) => new Promise((resolve) => DIRECTLY.lookup(HOST, { all }, (_, ...found) => resolve(found)));
    expect(await look(true)).toEqual([[four, six]]);
    expect(await look(false)).toEqual(['192.0.2.1', 4]);
    spy.mockRestore();
    await start();
  });

  it('gets files of a site through the app when there is IPv6, so that all of it comes from one address', async () => {
    const lo = os.networkInterfaces();
    const six = { address: '2001:db8::2', family: 'IPv6', internal: false } as os.NetworkInterfaceInfo;
    const spy = vi.spyOn(os, 'networkInterfaces').mockReturnValue({ ...lo, eth9: [six] });
    // The one thing the app can't change on its way: a proxied request asks to close the connection.
    const seen = new Set<string | undefined>();
    const server = http.createServer((req, res) => {
      if (/aria2/i.test(req.headers['user-agent'] ?? '')) seen.add(req.headers.connection);
      const from = Number(/bytes=(\d+)-/.exec(req.headers.range ?? '')?.[1] ?? 0);
      const data = site.data.subarray(from);
      res.writeHead(req.headers.range ? 206 : 200, {
        'content-length': data.length,
        'content-disposition': 'attachment',
        ...(req.headers.range ? { 'content-range': `bytes ${from}-${site.data.length - 1}/${site.data.length}` } : {}),
      });
      res.end(data);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/page/a.bin`;
    await start({
      sites: [
        {
          matches: ({ pathname }) => pathname.startsWith('/page/'),
          find: async ({ href }) => [{ url: href, name: 'a.bin', size: site.data.length }],
          link: async ({ href }) => ({ url: href, headers: { 'user-agent': 'aria2' } }),
          buttons: [],
        },
      ],
    });
    await add(call, [url]);
    await status('done');
    expect(sha(kd.read('sam', 'a.bin'))).toBe(sha(site.data));
    expect(seen).toContain('close');
    spy.mockRestore();
    server.close();
  });

  it('downloads through an HTTP proxy with a login', async () => {
    const proxy = await httpProxy({ [HOST]: site.port }, 'me:s3cret:x');
    await start();
    const { body } = await call('POST', '/api/routes', {
      name: 'Rented', type: 'http', host: '127.0.0.1', port: proxy.port, username: 'me', password: 's3cret:x',
    });
    await add(call, [`http://${HOST}/a.bin`], body.id);
    await status('done');
    expect(sha(kd.read('sam', 'a.bin'))).toBe(sha(site.data));
    expect(JSON.stringify((await call('GET', '/api/routes')).body)).not.toContain('s3cret');
    proxy.down();
  });

  it('downloads through a SOCKS5 proxy, which also looks up the name', async () => {
    const proxy = await socksProxy({ [HOST]: site.port }, 'me', 's3cret');
    await start();
    const { body } = await call('POST', '/api/routes', {
      name: 'Home', type: 'socks5', host: '127.0.0.1', port: proxy.port, username: 'me', password: 's3cret',
    });
    await call('PUT', '/api/sites', { host: 'example.invalid', routeId: body.id });
    const [link] = await add(call, [`http://${HOST}/a.bin`]);
    expect(link.routeId).toBe(body.id);
    await status('done');
    expect(sha(kd.read('sam', 'a.bin'))).toBe(sha(site.data));
    expect(proxy.seen.filter(({ host }) => host === HOST).every(({ kind }) => kind === 3)).toBe(true);
    proxy.close();
  });

  it('waits when a VPN is taken out of docker-compose', async () => {
    site.rate = 100_000;
    const proxy = await httpProxy({ '127.0.0.1': site.port });
    await start({ vpns: [{ key: 'VPN_1', url: `http://127.0.0.1:${proxy.port}`, name: 'Work' }] });
    const vpn = (await call('GET', '/api/routes')).body.find((route: any) => route.type === 'vpn');
    await add(call, [`${site.url}/a.bin`], vpn.id);
    await until(() => files(call), ([file]) => file!.done > 200_000);
    expect((await call('DELETE', `/api/routes/${vpn.id}`)).status).toBe(400);
    await kd.stop();
    const connections = site.connections;
    kd = await kdownloader({ dir: kd.dir });
    call = kd.client();
    await call('POST', '/api/login', { username: 'sam', password: 'correct horse' });
    await status('waiting_route');
    expect((await call('DELETE', `/api/routes/${vpn.id}`)).status).toBe(409);
    expect(site.connections).toBe(connections);
    proxy.down();
  });

  it('names a VPN after its location and spots one that does nothing', async () => {
    const proxy = await httpProxy({ '127.0.0.1': site.port });
    await start({
      ipCheckUrl: `${site.url}/ip`,
      vpns: [{ key: 'VPN_1', url: `http://127.0.0.1:${proxy.port}`, name: null }],
    });
    const routes = await until(
      async () => (await call('GET', '/api/routes')).body as any[],
      (list) => list.every((route) => route.checkedAt),
    );
    expect(routes[1]).toMatchObject({ name: 'VPN Netherlands', location: 'Amsterdam, Netherlands', sameAsDirect: true });
    expect(routes[0]).toMatchObject({ id: DIRECT, sameAsDirect: false });
    proxy.down();
  });
});
