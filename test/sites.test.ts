import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { sign } from '../src/server/sites/gofile.js';
import { Sites } from '../src/server/sites/index.js';
import { type Site, SiteWait } from '../src/server/sites/site.js';
import { add, type Call, fileSite, files, httpProxy, kdownloader, sha, until } from './helpers.js';

const HOST = 'files.example.invalid';
let kd: Awaited<ReturnType<typeof kdownloader>> | undefined;
let call: Call;
let site: Awaited<ReturnType<typeof fileSite>>;

const start = async (options: Parameters<typeof kdownloader>[0] = {}) => {
  kd = await kdownloader(options);
  call = kd.client();
  await call('POST', '/api/setup', { username: 'sam', password: 'correct horse' });
};
/** A site whose links look like /page/name, and lead to /files/name. */
const pages = (link: NonNullable<Site['link']>): Site => ({
  matches: (url) => url.pathname.startsWith('/page/'),
  find: async (url) => [{ url: url.href, name: url.pathname.split('/').at(-1)!, size: site.data.length }],
  link,
  buttons: [],
});
const status = (wanted: string) => until(() => files(call), ([file]) => file!.status === wanted);

beforeEach(async () => {
  site = await fileSite();
});
afterEach(async () => {
  site.close();
  await kd?.stop();
  kd?.clean();
  kd = undefined;
});

describe('sites', () => {
  it('knows which links are pages', () => {
    const sites = new Sites(null as never, null);
    for (const url of [
      'https://drive.google.com/file/d/0B9P1L--7Wd2vU3VUVlFnbTgtS2c/view?usp=sharing',
      'https://drive.google.com/file/u/1/d/0B9P1L--7Wd2vU3VUVlFnbTgtS2c/edit',
      'https://drive.google.com/open?id=0B9P1L--7Wd2vU3VUVlFnbTgtS2c',
      'https://drive.google.com/drive/u/0/folders/15uNXeRBIhVvZJIhL4yTw4IsStMhUaaxl',
      'https://www.mediafire.com/file/allrnsejnuwi1lu/name.zip/file',
      'https://www.mediafire.com/folder/abc123def4567/Name',
      'http://www.mediafire.com/?allrnsejnuwi1lu',
      'https://gofile.io/d/sBZy27yV',
      'https://www.rootz.so/d/xHsjQ',
      'https://1fichier.com/?vpnbij7f29w9vjxb75in&af=62851',
      'https://vikingfile.com/f/EE89CWsW47#name.bin',
      'https://datanodes.to/ir2jcdoeq1ml/name.bin',
      'https://akirabox.to/k0embkoMW3Vb/file',
      'https://akirabox.com/k0embkoMW3Vb/file',
    ]) {
      expect(sites.isPage(url), url).toBe(true);
    }
    for (const url of [
      'https://download2389.mediafire.com/68u17vfdxw3g/allrnsejnuwi1lu/name.zip',
      'https://a-6.1fichier.com/p1234567890',
      'https://store1.gofile.io/download/web/361cfd6b/name.bin',
      'https://notgofile.io/d/sBZy27yV',
      'https://example.com/?id=0B9P1L--7Wd2vU3VUVlFnbTgtS2c',
    ]) {
      expect(sites.isPage(url), url).toBe(false);
    }
  });

  it("runs Gofile's script without giving it anything", async () => {
    const script = (body: string) => `window.generateWT = async (token) => { ${body} };`;
    expect(await sign(script('return token + navigator.language + typeof process + typeof require + typeof fetch'), 'T')).toBe(
      'Ten-USundefinedundefinedundefined',
    );
    await expect(sign(script('for (;;);'), 'T')).rejects.toThrow('needs an update');
  });

  it('uses the same link again after a pause, and a new one when it ran out', async () => {
    let links = 0;
    const seen: (string | undefined)[] = [];
    const server = http.createServer((req, res) => {
      seen.push(req.headers.cookie);
      if (req.url !== `/real/${links}` || req.headers.cookie !== 'pass=1') return void res.writeHead(403, { 'content-type': 'text/html' }).end('no');
      res.writeHead(307, { location: `${site.url}/files/a.bin` }).end();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    site.rate = 150_000;
    await start({ sites: [pages(async () => ({ url: `${origin}/real/${++links}`, headers: { cookie: 'pass=1' } }))] });
    await add(call, [`${site.url}/page/a.bin`]);
    await until(() => files(call), ([file]) => file!.done > 500_000);
    const [{ id }] = (await call('GET', '/api/downloads')).body.packages;
    await call('POST', `/api/downloads/${id}/pause`);
    await call('POST', `/api/downloads/${id}/resume`);
    const [again] = await until(() => files(call), ([file]) => file!.status === 'active' && file!.done > 1_000_000);
    expect(links).toBe(1);

    await call('POST', `/api/downloads/${id}/pause`);
    links++;
    await call('POST', `/api/downloads/${id}/resume`);
    await until(
      () => files(call),
      ([file]) => {
        expect(file!.done).toBeGreaterThanOrEqual(again!.done);
        return file!.status === 'done';
      },
    );
    expect(links).toBe(3);
    expect(sha(kd!.read('sam', 'a.bin'))).toBe(sha(site.data));
    server.close();
  });

  it('never saves a web page as the file', async () => {
    await start({ sites: [pages(async () => ({ url: `${site.url}/page`, headers: {} }))] });
    await add(call, [`${site.url}/page/a.bin`]);
    const [file] = await status('waiting_site');
    expect(file!.error).toContain('gave no file');
    expect(file!.retryAt).toBeGreaterThan(Date.now());
  });

  it('waits when a site wants a break, while other downloads go on', async () => {
    let tries = 0;
    await start({
      sites: [
        pages(async (url) => {
          if (url.pathname.endsWith('b.bin') && ++tries === 1) throw new SiteWait('Slow down', 3);
          return { url: `${site.url}/files/x`, headers: {} };
        }),
      ],
    });
    await call('PUT', '/api/settings', { maxActive: 1, connections: 4 });
    await add(call, [`${site.url}/page/b.bin`, `${site.url}/page/c.bin`]);
    const list = await until(() => files(call), (all) => all.some((file) => file.status === 'done'));
    expect(list.map(({ name, status, error }) => [name, status, error]).sort()).toEqual([
      ['b.bin', 'waiting_site', 'Slow down'],
      ['c.bin', 'done', null],
    ]);
    await until(() => files(call), (all) => all.every((file) => file.status === 'done'));
    expect(tries).toBe(2);
  });

  it('stops looking for a link when paused', async () => {
    let stopped = false;
    await start({
      sites: [
        pages(async (_, web) => {
          await web.pause(60).catch((error) => {
            stopped = true;
            throw error;
          });
          throw new Error('not reached');
        }),
      ],
    });
    await add(call, [`${site.url}/page/a.bin`]);
    await status('preparing');
    await call('POST', '/api/downloads/pause');
    expect(stopped).toBe(true);
    expect((await files(call))[0]!.status).toBe('paused');
  });

  it('gets past Cloudflare with FlareSolverr, through the same route', async () => {
    const guarded = http.createServer((_, res) => {
      res.writeHead(403, { 'content-type': 'text/html', 'cf-mitigated': 'challenge' }).end('<title>Just a moment...</title>');
    });
    const asked: any[] = [];
    let works = true;
    const solver = http.createServer(async (req, res) => {
      let body = '';
      for await (const chunk of req) body += chunk;
      asked.push(JSON.parse(body));
      const solution = { url: 'x', status: 200, response: `<html><body><pre>{"link":"http://${HOST}/files/a.bin?a=1&amp;b=2"}</pre></body></html>` };
      res.end(JSON.stringify(asked.at(-1).cmd !== 'request.get' ? { status: 'ok' } : works ? { status: 'ok', solution } : { status: 'error' }));
    });
    const port = (server: http.Server) =>
      new Promise<number>((resolve) => server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port)));
    const proxy = await httpProxy({ [HOST]: site.port, 'guarded.invalid': await port(guarded) }, 'me:s3cret');
    await start({
      flaresolverrUrl: `http://127.0.0.1:${await port(solver)}`,
      sites: [
        pages(async (url, web) => {
          const { text } = await web.page(url.href);
          return { url: JSON.parse(text).link, headers: {} };
        }),
      ],
    });
    const { body } = await call('POST', '/api/routes', { name: 'Rented', type: 'http', host: '127.0.0.1', port: proxy.port, username: 'me', password: 's3cret' });
    await add(call, ['http://guarded.invalid/page/a.bin'], body.id);
    await status('done');
    expect(sha(kd!.read('sam', 'a.bin'))).toBe(sha(site.data));
    expect(asked[0]).toMatchObject({ cmd: 'sessions.create', proxy: { url: `http://127.0.0.1:${proxy.port}`, username: 'me', password: 's3cret' } });
    expect(asked[1]).toMatchObject({ cmd: 'request.get', url: 'http://guarded.invalid/page/a.bin', session: asked[0].session });

    works = false;
    await add(call, ['http://guarded.invalid/page/b.bin'], body.id);
    const list = await until(() => files(call), (all) => all.some((file) => file.status === 'failed'));
    expect(list.find((file) => file.name === 'b.bin')!.error).toContain('needs the captcha browser');
    guarded.close();
    solver.close();
    proxy.down();
  });
});
