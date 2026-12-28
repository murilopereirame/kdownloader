import { decodeHtml, type Site, SiteError, SiteWait, textOf } from './site.js';

const DOMAINS = [
  '1fichier.com', 'alterupload.com', 'cjoint.net', 'desfichiers.com', 'dfichiers.com', 'megadl.fr',
  'mesfichiers.org', 'piecejointe.net', 'pjointe.com', 'tenvoi.com', 'dl4free.com',
];

/** Links look like https://1fichier.com/?abc123, sometimes with &af=123 behind it. */
function codeOf(url: URL): string | undefined {
  if (!DOMAINS.some((domain) => url.hostname === domain || url.hostname === `www.${domain}`) || url.pathname !== '/') return undefined;
  return /^\?([a-z0-9]{5,20})(?:&|$)/.exec(url.search)?.[1];
}

const pageUrl = (url: URL) => `https://1fichier.com/?${codeOf(url)}`;

/** Turns the messages on a page without a file into an error. */
function refuse(html: string): never {
  const text = textOf(html);
  if (/professional infrastructure|server, proxy, VPN/i.test(text)) {
    throw new SiteError('1fichier refuses servers, proxies and VPNs. Pick another route');
  }
  if (/password/i.test(text) && /type="password"/i.test(html)) throw new SiteError('This file has a password, which does not work here yet');
  const minutes = /(?:wait|attendre)\D{0,60}?(\d+)\s*minutes?/i.exec(text)?.[1];
  if (minutes) throw new SiteWait('1fichier wants a break between files', Number(minutes) * 60 + 10);
  if (/one file at a time|already downloading|only download one/i.test(text)) throw new SiteWait('1fichier gives one file at a time', 300);
  if (/not found|has been deleted|does not exist|could not be found/i.test(text)) throw new SiteError('File not found');
  throw new SiteWait('1fichier shows no download button', 900);
}

export const onefichier: Site = {
  matches: (url) => !!codeOf(url),
  async find(url, web) {
    const { text } = await web.page('https://1fichier.com/check_links.pl', { form: { 'links[]': pageUrl(url) } });
    // One line for each link: address;name;size
    const [, name, size] = /^[^;]*;(.*);([^;]*)$/m.exec(text.trim()) ?? [];
    if (size === 'PRIVATE') throw new SiteError('This file is not open to everyone');
    if (!name || !/^\d+$/.test(size ?? '')) throw new SiteError('File not found');
    return [{ url: pageUrl(url), name, size: Number(size) }];
  },
  async link(url, web) {
    const page = await web.page(pageUrl(url), { headers: { cookie: 'LG=en' } });
    const form = [...page.text.matchAll(/<form\b[^>]*method="post"[^>]*>[\s\S]*?<\/form>/gi)].map(([html]) => html).find((html) => /name="adz"/.test(html));
    if (!form) refuse(page.text);
    const fields: Record<string, string> = {};
    for (const [input] of form.matchAll(/<input\b[^>]*>/gi)) {
      const name = /\bname="([^"]*)"/.exec(input)?.[1];
      if (name && !/type="(checkbox|submit)"/i.test(input)) fields[name] = decodeHtml(/\bvalue="([^"]*)"/.exec(input)?.[1] ?? '');
    }
    await web.pause(Math.min(120, Number(/\bvar\s+ct\s*=\s*(\d+)/.exec(page.text)?.[1] ?? 0)));
    const next = await web.page(pageUrl(url), { form: fields, headers: { cookie: 'LG=en', referer: pageUrl(url) } });
    for (const [, href] of next.text.matchAll(/<a\b[^>]*\bhref="(https?:\/\/[^"]+)"/gi)) {
      const link = new URL(decodeHtml(href!));
      if (/^[\w-]+\.1fichier\.com$/.test(link.hostname) && !/^(www|img)\./.test(link.hostname) && link.pathname.length > 8) {
        return { url: link.href, headers: { referer: pageUrl(url) } };
      }
    }
    return refuse(next.text);
  },
  buttons: [],
  connections: 1,
  oneAtATime: true,
};
