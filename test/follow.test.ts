import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { pageLeadsTo } from '../src/server/follow.js';
import { NeedsPassword, type Site } from '../src/server/sites/site.js';
import { add, type Call, fileSite, files, httpProxy, kdownloader, sha, until } from './helpers.js';

const BASE = 'https://short.example/a/b';
const at = (html: string, refresh?: string) => pageLeadsTo(html, refresh, BASE);
const script = (code: string) => at(`<p>One moment</p><script>${code}</script>`);

describe('where a page leads', () => {
  it('reads the refresh tag and header', () => {
    expect(at('<META content="0; URL=\'https://x.example/f?a=1&amp;b=2\'" http-equiv=Refresh>')).toBe('https://x.example/f?a=1&b=2');
    expect(at('<meta http-equiv="refresh" content="5;../file.zip">')).toBe('https://short.example/file.zip');
    expect(at('', '3; url=/file.zip')).toBe('https://short.example/file.zip');
  });
  it('ignores pages that only load themselves again, and other apps', () => {
    for (const content of ['30', '30; url=', '0; url=#top', `0; url=${BASE}`, '0; url=magnet:?xt=1', '0; url=javascript:alert(1)']) {
      expect(at(`<meta http-equiv="refresh" content="${content}">`), content).toBeNull();
    }
  });
  it('reads simple scripts, before the tag for browsers without them', () => {
    for (const code of [
      'window.location.href = "https://x.example/f";',
      "setTimeout(function(){location='https:\\/\\/x.example\\/f'}, 3000)",
      'top.location.replace("https://x.example/\\u0066")',
      'document.location.assign(`https://x.example/f`)',
    ]) {
      expect(script(code), code).toBe('https://x.example/f');
    }
    expect(at('<noscript><meta http-equiv="refresh" content="0;url=/nojs"></noscript><script>location.replace("/yes")</script>')).toBe(
      'https://short.example/yes',
    );
  });
  it('does not guess', () => {
    for (const code of [
      'location.href = "https://x.example/" + id;',
      'location.href = `https://x.example/${id}`;',
      'if (location.href == "https://x.example/f") go();',
      'const location = "London";',
      'const my_location = "London";',
    ]) {
      expect(script(code), code).toBeNull();
    }
    expect(at('<a onclick="location.href=\'/app.exe\'">Get it</a>')).toBeNull();
    // A page to read, with a script for one of its buttons.
    expect(at(`<p>${'word '.repeat(500)}</p><script>function get() { location.href = "/app.exe"; }</script>`)).toBeNull();
  });
});

describe('links that lead somewhere else', () => {
  let kd: Awaited<ReturnType<typeof kdownloader>>;
  let call: Call;
  let site: Awaited<ReturnType<typeof fileSite>>;
  let server: http.Server;
  let short: string;
  let asked: string[];
  /** Pages by path. A string that starts with > is a redirect. */
  let paths: Record<string, string>;
  const known: Site = {
    matches: (url) => url.pathname.startsWith('/share/'),
    find: async (url, web) => {
      if (url.pathname.endsWith('locked') && web.password !== 'pw') throw new NeedsPassword(web.password);
      return [1, 2].map((n) => ({ url: `${url.href}/${n}`, name: `${n}.bin`, size: n }));
    },
    buttons: [],
  };
  const check = async (text: string, more = {}) => (await call('POST', '/api/check', { text, routeId: null, ...more })).body as any[];

  beforeEach(async () => {
    site = await fileSite(500_000);
    asked = [];
    server = http.createServer((req, res) => {
      asked.push(req.url!);
      const page = paths[req.url!];
      if (page === undefined) return void res.writeHead(404).end();
      if (page.startsWith('>')) return void res.writeHead(302, { location: page.slice(1) }).end();
      // Like a server with plain files, which gives a part of a page too.
      const part = req.headers.range ? page.slice(0, 1) : page;
      res.writeHead(req.headers.range ? 206 : 200, { 'content-type': 'text/html' }).end(part);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    short = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    kd = await kdownloader({ sites: [known] });
    call = kd.client();
    await call('POST', '/api/setup', { username: 'sam', password: 'correct horse' });
  });
  afterEach(async () => {
    site.close();
    server.close();
    await kd.stop();
    kd.clean();
  });

  it('downloads the file behind redirects and pages', async () => {
    paths = { '/x': '>/wait', '/wait': `<meta http-equiv="refresh" content="3; url=${site.url}/moved">` };
    const [link] = await add(call, [`${short}/x`]);
    // The address before the last redirect, because a redirect can be asked again when its target ran out.
    expect(link).toMatchObject({ url: `${site.url}/moved`, name: 'real name.bin', size: 500_000, error: null });
    await until(() => files(call), ([file]) => file!.status === 'done');
    expect(sha(kd.read('sam', 'real name.bin'))).toBe(sha(site.data));
  });

  it('stops at a site it knows, without opening its page itself', async () => {
    paths = { '/x': '>/share/abc', '/y': '<script>location.href = "/share/locked"</script>' };
    expect(await check(`${short}/x`)).toMatchObject([
      { url: `${short}/share/abc/1`, name: '1.bin', error: null },
      { url: `${short}/share/abc/2`, name: '2.bin', error: null },
    ]);
    expect(asked).toEqual(['/x']);
    const [locked] = await check(`${short}/y`);
    expect(locked).toMatchObject({ url: `${short}/share/locked`, name: 'locked', locked: true, error: 'Needs its password' });
    expect(await check(locked.url, { password: 'pw' })).toHaveLength(2);
  });

  it('gives up on circles and on pages that lead nowhere', async () => {
    paths = {
      '/a': '>/b',
      '/b': '<meta http-equiv="refresh" content="0; url=/a">',
      '/c': '>/page',
      '/page': 'hi',
      '/d': '>/gone',
      ...Object.fromEntries(Array.from({ length: 12 }, (_, n) => [`/n${n}`, `>/n${n + 1}`])),
    };
    const links = await check(['/a', '/c', '/page', '/d', '/n0'].map((path) => short + path).join(' '));
    const errors = Object.fromEntries(links.map((link) => [link.url.slice(short.length), link.error]));
    expect(errors).toEqual({
      '/a': 'This leads to a web page, not a file',
      '/c': 'This leads to a web page, not a file',
      '/page': 'This is a web page, not a file',
      '/d': 'File not found',
      '/n0': 'This link redirects too many times',
    });
  });

  it('changes to the route of the site it leads to', async () => {
    // Only the proxy knows these names.
    const proxy = await httpProxy({ 'files.example.invalid': site.port, 'cdn.other.invalid': site.port });
    const { body: route } = await call('POST', '/api/routes', { name: 'Rented', type: 'http', host: '127.0.0.1', port: proxy.port });
    await call('PUT', '/api/sites', { host: 'example.invalid', routeId: route.id });
    paths = { '/x': '>http://files.example.invalid/a.bin', '/y': '>http://files.example.invalid/away' };
    expect(await check(`${short}/x`)).toMatchObject([{ url: 'http://files.example.invalid/a.bin', routeId: route.id, error: null }]);
    // A site without a route of its own keeps the one that led there.
    site.moves.set('/away', 'http://cdn.other.invalid/b.bin');
    expect(await check(`${short}/y`)).toMatchObject([{ url: 'http://files.example.invalid/away', name: 'b.bin', routeId: route.id, error: null }]);
    // A route picked by hand counts for everything.
    const [direct] = await check(`${short}/x`, { routeId: 1 });
    expect(direct).toMatchObject({ routeId: 1, error: 'Could not connect through this route' });
    proxy.down();
  });
});
