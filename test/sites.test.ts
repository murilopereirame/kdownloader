import { execFileSync } from 'node:child_process';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fileditch } from '../src/server/sites/fileditch.js';
import { sign } from '../src/server/sites/gofile.js';
import { Sites } from '../src/server/sites/index.js';
import { mocha } from '../src/server/sites/mocha.js';
import { onefichier } from '../src/server/sites/onefichier.js';
import { NeedsPassword, type Site, SiteWait } from '../src/server/sites/site.js';
import type { Web } from '../src/server/sites/web.js';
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
      'https://mocha.my/share/mwS7B5R06BNodNCqArBhv6uI8_3_kjwn',
      'https://itsfileditchfiles.st/balpha0/b7e2d1c0a9f8e7d6c5b4/notes.txt',
      'https://itsfileditchfiles.st/b80/DNcMqxkrbvBjAUeOHPM.zip',
      'https://fileditchfiles.me/file.php?f=%2Fb80%2FDNcMqxkrbvBjAUeOHPM.zip',
      'https://fileditchvids.st/charlie21/aa59bb5b707fb30f002e/cat.mp4',
    ]) {
      expect(sites.isPage(url), url).toBe(true);
    }
    for (const url of [
      'https://download2389.mediafire.com/68u17vfdxw3g/allrnsejnuwi1lu/name.zip',
      'https://a-6.1fichier.com/p1234567890',
      'https://store1.gofile.io/download/web/361cfd6b/name.bin',
      'https://mocha.my/dl/mwS7B5R06BNodNCq',
      'https://itsfileditchfiles.st/',
      'https://itsfileditchfiles.st/api/b80/DNcMqxkrbvBjAUeOHPM.zip',
      'https://fileditchhot.st/charlie21/aa59bb5b707fb30f002e/cat.mp4',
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

  it('keeps the link when several connections make a download break off, and goes on with fewer', async () => {
    let links = 0;
    let angry = false;
    const open = new Set<http.ServerResponse>();
    const server = http.createServer(async (req, res) => {
      const [, from, to] = /bytes=(\d+)-(\d*)/.exec(req.headers.range ?? 'bytes=0-')!;
      const check = req.headers.range === 'bytes=0-0';
      // aria2 closes its first request and asks again when it goes on. A site may see that close a bit late.
      if (!check && open.size) await new Promise((resolve) => setTimeout(resolve, 100));
      if (check) angry = false;
      else if (open.size) {
        angry = true;
        for (const other of open) other.destroy();
      }
      if (angry) return void res.writeHead(403).end();
      const data = site.data.subarray(Number(from), to ? Number(to) + 1 : undefined);
      res.writeHead(req.headers.range ? 206 : 200, {
        'content-length': data.length,
        'accept-ranges': 'bytes',
        ...(req.headers.range ? { 'content-range': `bytes ${from}-${Number(from) + data.length - 1}/${site.data.length}` } : {}),
      });
      if (check) return void res.end(data);
      open.add(res);
      res.on('close', () => open.delete(res));
      res.write(data.subarray(0, 100_000));
      setTimeout(() => res.end(data.subarray(100_000)), 500);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await start({ sites: [pages(async () => ({ url: `${origin}/${++links}`, headers: {} }))] });
    await add(call, [`${site.url}/page/a.bin`]);
    await status('done');
    expect(links).toBe(1);
    expect(sha(kd!.read('sam', 'a.bin'))).toBe(sha(site.data));
    server.close();
  });

  it('does not blame the site when aria2 was stuck', async () => {
    let links = 0;
    let refuse = false;
    let most = 0;
    const open = new Set<http.ServerResponse>();
    const server = http.createServer((req, res) => {
      const [, from, to] = /bytes=(\d+)-(\d*)/.exec(req.headers.range ?? 'bytes=0-')!;
      if (req.headers.range === 'bytes=0-0') refuse = false;
      if (refuse) return void res.writeHead(403).end();
      const data = site.data.subarray(Number(from), to ? Number(to) + 1 : undefined);
      res.writeHead(req.headers.range ? 206 : 200, {
        'content-length': data.length,
        'accept-ranges': 'bytes',
        ...(req.headers.range ? { 'content-range': `bytes ${from}-${Number(from) + data.length - 1}/${site.data.length}` } : {}),
      });
      open.add(res);
      most = Math.max(most, open.size);
      res.on('close', () => open.delete(res));
      res.write(data.subarray(0, 100_000));
      setTimeout(() => res.end(data.subarray(100_000)), 3000);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    await start({ sites: [pages(async () => ({ url: `${origin}/${++links}`, headers: {} }))] });
    const aria2 = Number(execFileSync('pgrep', ['-P', String(process.pid), 'aria2c']));
    await add(call, [`${site.url}/page/a.bin`]);
    await until(() => files(call), ([file]) => file!.done > 0);

    process.kill(aria2, 'SIGSTOP');
    refuse = true;
    for (const res of open) res.destroy();
    // Longer than two questions without an answer, which are one line in the log.
    await new Promise((resolve) => setTimeout(resolve, 22_000));
    most = 0;
    process.kill(aria2, 'SIGCONT');

    await status('done');
    const lines = log.mock.calls.map(([line]) => String(line));
    log.mockRestore();
    expect(lines.map((line) => /^aria2 (does not answer|answers again)|broke off/.exec(line)?.[0])).toEqual([
      'aria2 does not answer',
      'aria2 answers again',
      'broke off',
    ]);
    expect(most).toBeGreaterThan(1);
    expect(links).toBe(1);
    expect(sha(kd!.read('sam', 'a.bin'))).toBe(sha(site.data));
    server.close();
  });

  it('opens a link that works only once exactly once, also when it goes on', async () => {
    let links = 0;
    let breakAt = Infinity;
    const opened: string[] = [];
    const server = http.createServer(async (req, res) => {
      const again = opened.includes(req.url!);
      opened.push(req.url!);
      if (again) return void res.writeHead(410).end();
      const from = Number(/bytes=(\d+)-/.exec(req.headers.range ?? '')?.[1] ?? 0);
      res.writeHead(from ? 206 : 200, {
        'content-length': site.data.length - from,
        'content-disposition': 'attachment; filename="Real name.bin"',
        'accept-ranges': 'bytes',
        ...(from ? { 'content-range': `bytes ${from}-${site.data.length - 1}/${site.data.length}` } : {}),
      });
      for (let at = from; at < site.data.length && !res.destroyed; at += 100_000) {
        if (at - from > breakAt) return void res.destroy();
        res.write(site.data.subarray(at, at + 100_000));
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      res.end();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await start({
      sites: [
        {
          ...pages(async () => ({ url: `${origin}/${++links}`, headers: {} })),
          find: async (url) => [{ url: url.href, name: 'unknown', size: 0, unnamed: true }],
          once: true,
          connections: 1,
        },
      ],
    });
    const url = `${site.url}/page/a.bin`;
    await add(call, [url], null, '', { items: [{ url, name: 'unknown', size: 0, routeId: 1, unnamed: true }] });
    const [first] = await until(() => files(call), ([file]) => file!.done > 1_000_000);
    expect(first!.name).toBe('Real name.bin');
    const [{ id }] = (await call('GET', '/api/downloads')).body.packages;
    await call('POST', `/api/downloads/${id}/pause`);
    const least = (await files(call))[0]!.done;
    // The next link breaks off, and a third one brings the rest.
    breakAt = 1_500_000;
    await call('POST', `/api/downloads/${id}/resume`);
    await until(() => files(call), () => links === 3);
    breakAt = Infinity;
    await until(
      () => files(call),
      ([file]) => {
        expect(file!.done).toBeGreaterThanOrEqual(least);
        return file!.status === 'done';
      },
    );
    expect(opened).toEqual(['/1', '/2', '/3']);
    expect(sha(kd!.read('sam', 'Real name.bin'))).toBe(sha(site.data));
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

  it('asks for the password of a link, and names the files once the site does', async () => {
    const names: Record<string, string> = { '/page/1': 'trip.part1.rar', '/page/2': 'trip.part2.rar', '/page/3': 'notes.txt' };
    const server = http.createServer((req, res) => {
      const body = Buffer.from(names[req.url!]!);
      res.writeHead(200, { 'content-disposition': `attachment; filename="${names[req.url!]}"`, 'content-length': body.length }).end(body);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await start({
      sites: [
        {
          matches: (url) => url.pathname.startsWith('/page/'),
          find: async (url) => [{ url: url.href, name: `locked ${url.pathname.at(-1)}`, size: 0, locked: true, unnamed: true }],
          link: async (url, web) => {
            if (web.password !== 'sesame') throw new NeedsPassword(web.password);
            return { url: url.href, headers: {} };
          },
          buttons: [],
          oneAtATime: true,
        },
      ],
    });
    const text = Object.keys(names).map((path) => origin + path).join('\n');
    const { body: checked } = await call('POST', '/api/check', { text, routeId: null });
    expect(checked[0]).toMatchObject({ locked: true, unnamed: true, error: null, package: '3 locked files' });
    const items = checked.map(({ url, name, size, routeId, unnamed }: any) => ({ url, name, size, routeId, unnamed, linkPassword: 'nope' }));
    await call('POST', '/api/downloads', { folder: 'x', items, unpack: true, password: '', deleteArchives: false });

    await until(() => files(call), (all) => all.every((file) => file.status === 'password' && file.error === 'Wrong password'));
    const [{ id }] = (await call('GET', '/api/downloads')).body.packages;
    expect((await call('POST', `/api/downloads/${id}/link-password`, { password: 'sesame' })).status).toBe(200);
    await until(() => files(call), (all) => all.every((file) => file.status === 'done'));

    const { packages } = (await call('GET', '/api/downloads')).body;
    expect(packages.map((pack: any) => [pack.name, pack.files.map((file: any) => file.name)]).sort()).toEqual([
      ['notes.txt', ['notes.txt']],
      ['trip', ['trip.part1.rar', 'trip.part2.rar']],
    ]);
    expect(packages.find((pack: any) => pack.name === 'notes.txt').unpack.status).toBe('none');
    expect(kd!.read('sam', 'x', 'trip', 'trip.part2.rar').toString()).toBe('trip.part2.rar');
    server.close();
  });

  it("goes through 1fichier's form, with a password when it asks for one", async () => {
    const form = (inputs: string) => `<script>var ct = 60;</script><form id="f1" method="post" action="https://1fichier.com/?abc123">${inputs}
      <input type="checkbox" name="dl_no_ssl" /><button id="dlw" disabled="disabled">Free download</button></form>`;
    const asks = form('<input type="password" name="pass" value="" />');
    const link = '<a href="https://a-6.1fichier.com/p1234567890" class="ok">Click here to download the file</a>';
    const visit = async (password: string, pages: string[]) => {
      const sent: unknown[] = [];
      const paused: number[] = [];
      const web = {
        password,
        page: async (url: string, { form }: { form?: unknown }) => (sent.push(form), { status: 200, url, text: pages.shift()! }),
        pause: async (seconds: number) => void paused.push(seconds),
      };
      const result = await onefichier.link!(new URL('https://1fichier.com/?abc123'), web as unknown as Web).catch((error: Error) => error);
      return { result, sent, paused };
    };
    const direct = expect.objectContaining({ url: 'https://a-6.1fichier.com/p1234567890' });
    expect(await visit('', [form(''), link])).toEqual({ result: direct, sent: [undefined, {}], paused: [60] });
    expect(await visit('sesame', [asks, link])).toEqual({ result: direct, sent: [undefined, { pass: 'sesame' }], paused: [] });
    expect((await visit('sesame', [asks, asks, link])).paused).toEqual([60]);
    expect((await visit('', [asks])).result).toMatchObject({ message: 'Needs its password' });
    expect((await visit('nope', [asks, `Incorrect password.${asks}`])).result).toMatchObject({ message: 'Wrong password' });
  });

  it('lists what Mocha shares, and checks it before a browser opens', async () => {
    const share = { originalName: 'a.rar', fileSize: 5, status: 'ready', passwordProtected: false };
    const entries = [
      { path: 'a.rar', fileName: 'a.rar', fileSize: 1 },
      { path: 'more/b "2".rar', fileName: 'b "2".rar', fileSize: 2 },
    ];
    const web = (answer: { error?: string; passwordProtected?: boolean; [key: string]: unknown }, password = '') =>
      ({
        password,
        json: async (url: string, { json }: { json?: { password: string } } = {}) => {
          if (url.endsWith('/verify-password')) return json!.password === 'sesame' ? { ok: true, accessToken: 'T' } : { error: 'Incorrect password' };
          if (url.includes('/folder')) return answer.passwordProtected && !url.endsWith('?accessToken=T') ? { error: 'Password required' } : { entries };
          return answer.error ? answer : { share: answer };
        },
      }) as unknown as Web;
    const url = new URL('https://www.mocha.my/share/Ab_-1');
    expect(await mocha.find(url, web(share))).toEqual([{ url: 'https://mocha.my/share/Ab_-1', name: 'a.rar', size: 5, locked: false }]);
    const found = await mocha.find(url, web({ isFolder: true }));
    expect(found.map(({ name, size }) => [name, size])).toEqual([['a.rar', 1], ['b "2".rar', 2]]);
    const second = new URL(found[1]!.url);
    expect(await mocha.find(second, web({ isFolder: true }))).toEqual([found[1]]);

    const locked = { isFolder: true, passwordProtected: true };
    await expect(mocha.find(url, web(locked))).rejects.toThrow('Needs its password');
    await expect(mocha.find(url, web(locked, 'nope'))).rejects.toThrow('Wrong password');
    expect(await mocha.find(url, web(locked, 'sesame'))).toHaveLength(2);

    await mocha.check!(second, web(locked, 'sesame'));
    await expect(mocha.check!(new URL('#gone.rar', url), web({ isFolder: true }))).rejects.toThrow('File not found');
    await expect(mocha.check!(url, web({ ...share, passwordProtected: true }, 'nope'))).rejects.toThrow('Wrong password');
    await expect(mocha.check!(url, web({ ...share, status: 'finalizing' }))).rejects.toThrow(SiteWait);
    await expect(mocha.check!(url, web({ ...share, dmcaLocked: true }))).rejects.toThrow('blocked');
    await expect(mocha.check!(url, web({ error: 'Share link has expired' }))).rejects.toThrow('Mocha says: Share link has expired');
  });

  it('asks FileDitch whether a file is there before a browser opens', async () => {
    const asked: string[] = [];
    const web = (answer: object) => ({ json: async (url: string) => (asked.push(url), answer) }) as unknown as Web;
    const there = web({ status: true, size: 5 });
    const file = { url: 'https://itsfileditchfiles.st/b80/ab12/100%25%20%2B%20more.zip', name: '100% + more.zip', size: 5 };
    expect(await fileditch.find(new URL('https://itsfileditchfiles.st/b80/ab12/100%25%20+%20more.zip'), there)).toEqual([file]);
    expect(await fileditch.find(new URL('https://itsfileditchfiles.st/file.php?f=/b80/ab12/100%25%20%2B%20more.zip'), there)).toEqual([file]);
    expect(await fileditch.find(new URL(file.url), there)).toEqual([file]);
    expect(new Set(asked)).toEqual(new Set(['https://itsfileditchfiles.st/api/b80/ab12/100%25%20%2B%20more.zip']));

    const url = new URL(file.url);
    await fileditch.check!(url, there);
    await expect(fileditch.check!(url, web({ status: false, size: null }))).rejects.toThrow('File not found');
    await expect(fileditch.check!(url, web({ status: 'unknown', size: null }))).rejects.toThrow(SiteWait);
    await expect(fileditch.check!(url, web({ error: 'bad-path' }))).rejects.toThrow('FileDitch says: bad-path');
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
