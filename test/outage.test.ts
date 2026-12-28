import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { add, type Call, fileSite, files, httpProxy, kdownloader, sha, until } from './helpers.js';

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

describe('a VPN that drops', () => {
  for (const way of ['refuses connections', 'goes silent'] as const) {
    it(`waits when the VPN ${way}, never goes around it, then goes on`, async () => {
      site.rate = 100_000;
      // Reachable directly as well, so a leak would work and be noticed here.
      const proxy = await httpProxy({ '127.0.0.1': site.port });
      await start({ vpns: [{ key: 'VPN_1', url: `http://127.0.0.1:${proxy.port}`, name: null }] });
      const vpn = (await call('GET', '/api/routes')).body.find((route: any) => route.type === 'vpn');
      await add(call, [`${site.url}/a.bin`], vpn.id);
      await until(() => files(call), ([file]) => file!.done > 500_000);
      if (way === 'goes silent') proxy.freeze();
      else proxy.down();
      const connections = site.connections;
      await status('waiting_route');
      await new Promise((resolve) => setTimeout(resolve, 3000));
      expect(site.connections).toBe(connections);
      site.rate = Infinity;
      if (way === 'goes silent') proxy.blackhole = false;
      else await proxy.up();
      await status('done');
      expect(sha(kd.read('sam', 'a.bin'))).toBe(sha(site.data));
      proxy.down();
    });
  }
});
