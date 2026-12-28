import { afterEach, beforeEach, describe, expect, it } from 'vitest';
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
