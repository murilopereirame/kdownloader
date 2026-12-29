import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Site } from '../src/server/sites/site.js';
import { add, type Call, fileSite, files, httpProxy, kdownloader, sha, until } from './helpers.js';

// Set BROWSER_PATH to a Chrome or Chromium to run these. They also need Xvfb and xdotool. CI always runs them.
const browserPath = process.env.BROWSER_PATH;
const HOST = 'captcha.example.invalid';
const AD = 'ads.example.invalid';

/** The box counts as solved only after a click from a real pointer. */
const PAGE = `<!doctype html><title>File</title><body style="margin:0">
<input type="hidden" name="cf-turnstile-response">
<div id="box" style="position:absolute;left:100px;top:150px;width:60px;height:60px;background:#080"></div>
<button id="get" style="position:absolute;left:300px;top:150px">Get</button>
<script>
document.cookie = 'visitor=yes; path=/';
box.onclick = (event) => { if (event.isTrusted) document.querySelector('input').value = 'solved'; };
get.onclick = () => { open('http://${AD}/ad'); location.href = 'http://${AD}/setup.exe'; setTimeout(() => (location.href = '/real'), 300); };
</script>`;

let kd: Awaited<ReturnType<typeof kdownloader>>;
let call: Call;
let file: Awaited<ReturnType<typeof fileSite>>;
let server: http.Server;
let proxy: Awaited<ReturnType<typeof httpProxy>>;
let easy = false;
/** Whether the page wants a password before it shows its button. */
let locked = false;
/** How often the real link was only looked at. */
let checks = 0;

const FORM = `<form onsubmit="event.preventDefault(); if (typed === 'sesame') { this.remove(); get.hidden = false; }">
<input type="password" oninput="typed = this.value"><button>Unlock</button></form><script>get.hidden = true;</script>`;

const site: Site = {
  matches: (url) => url.pathname.startsWith('/page/'),
  find: async (url) => [{ url: url.href, name: url.pathname.split('/').at(-1)!, size: file.data.length }],
  buttons: () => ['form button', '//button[text()="Get"]'],
};

beforeEach(async () => {
  file = await fileSite(2 * 1024 * 1024);
  checks = 0;
  locked = false;
  server = http.createServer((req, res) => {
    if (req.url!.startsWith('/page/')) {
      const page = locked ? PAGE + FORM : PAGE;
      return void res.writeHead(200, { 'content-type': 'text/html' }).end(easy ? page.replace('response"', 'response" value="x"') : page);
    }
    if (req.url === '/setup.exe') return void res.writeHead(200, { 'content-disposition': 'attachment', 'content-length': 9 }).end('unwanted!');
    if (req.url !== '/real' || !req.headers.cookie?.includes('visitor=yes')) return void res.writeHead(404, { 'content-type': 'text/html' }).end();
    if (req.headers.range === 'bytes=0-0') checks++;
    const range = /bytes=(\d+)-(\d*)/.exec(req.headers.range ?? '');
    const from = Number(range?.[1] ?? 0);
    const to = Math.min(Number(range?.[2] || Infinity), file.data.length - 1);
    res.writeHead(range ? 206 : 200, {
      'content-disposition': 'attachment; filename="x.bin"',
      'content-length': to - from + 1,
      ...(range ? { 'content-range': `bytes ${from}-${to}/${file.data.length}` } : {}),
    });
    res.end(file.data.subarray(from, to + 1));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  // Only this proxy knows the names, and it wants a login, which Chromium can't give.
  proxy = await httpProxy({ [HOST]: port, [AD]: port }, 'me:s3cret');
  kd = await kdownloader({ sites: [site], browserPath });
  call = kd.client();
  await call('POST', '/api/setup', { username: 'sam', password: 'correct horse' });
  const { body } = await call('POST', '/api/routes', { name: 'Rented', type: 'http', host: '127.0.0.1', port: proxy.port, username: 'me', password: 's3cret' });
  await call('PUT', '/api/sites', { host: 'example.invalid', routeId: body.id });
});
afterEach(async () => {
  await kd.stop();
  kd.clean();
  file.close();
  server.close();
  proxy.down();
});

const status = (wanted: string) => until(() => files(call), ([first]) => first!.status === wanted, 45);

describe.skipIf(!browserPath && !process.env.CI)('captcha browser', () => {
  it('gets the file by itself when nothing is in the way', async () => {
    easy = true;
    await add(call, [`http://${HOST}/page/a.bin`]);
    await status('done');
    expect(sha(kd.read('sam', 'a.bin'))).toBe(sha(file.data));
  });

  it('fills in the password of the link', async () => {
    easy = locked = true;
    const { body } = await call('POST', '/api/check', { text: `http://${HOST}/page/a.bin`, routeId: null });
    const [{ url, name, size, routeId }] = body;
    await add(call, [url], null, '', { items: [{ url, name, size, routeId, linkPassword: 'sesame' }] });
    await status('done');
    expect(sha(kd.read('sam', 'a.bin'))).toBe(sha(file.data));
  });

  it('lets a person solve the captcha, then downloads right away through the same route', async () => {
    easy = false;
    await add(call, [`http://${HOST}/page/a.bin`]);
    const [{ id }] = (await status('captcha')) as [{ id: number }];
    const page = `/api/files/${id}/page`;
    expect((await call('POST', page, { width: 800, height: 600 })).status).toBe(200);

    await call('POST', '/api/users', { username: 'eve', password: 'correct horse', role: 'user' });
    const eve = kd.client();
    await eve('POST', '/api/login', { username: 'eve', password: 'correct horse' });
    expect((await eve('GET', `${page}?after=0`)).status).toBe(404);

    // The only place is taken, but the link would run out while it waits.
    await call('PUT', '/api/settings', { maxActive: 1, connections: 4 });
    file.rate = 20_000;
    await add(call, [`${file.url}/slow.bin`], 1);
    const named = async (name: string) => (await files(call)).filter((one) => one.name === name);
    await until(() => named('slow.bin'), ([slow]) => slow!.status === 'active');

    // The click has to land on the box however much of the screen Chromium takes for itself.
    await until(
      async () => {
        await call('POST', `${page}/input`, { events: [{ type: 'move', x: 130, y: 180 }, { type: 'down', x: 130, y: 180 }, { type: 'up', x: 130, y: 180 }] });
        await new Promise((resolve) => setTimeout(resolve, 500));
        return named('a.bin');
      },
      ([first]) => first!.status !== 'captcha',
    );
    await until(() => named('a.bin'), ([first]) => first!.status === 'done');
    expect((await named('slow.bin'))[0]!.status).toBe('active');
    // Once while it was found, and not again.
    expect(checks).toBe(1);
    expect(sha(kd.read('sam', 'a.bin'))).toBe(sha(file.data));
    expect((await call('POST', page, { width: 800, height: 600 })).status).toBe(409);
  });

  it('closes the page when the download is removed', async () => {
    easy = false;
    await add(call, [`http://${HOST}/page/a.bin`]);
    const [{ id }] = (await status('captcha')) as [{ id: number }];
    await call('POST', `/api/files/${id}/page`, { width: 800, height: 600 });
    const [pack] = (await call('GET', '/api/downloads')).body.packages;
    expect((await call('DELETE', `/api/downloads/${pack.id}`)).status).toBe(200);
    expect((await files(call)).length).toBe(0);
  });
});
