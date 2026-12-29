import { decodeHtml, type DirectLink, NeedsPassword, type Site, SiteError, SiteWait, textOf } from './site.js';

const DOMAINS = [
  '1fichier.com', 'alterupload.com', 'cjoint.net', 'desfichiers.com', 'dfichiers.com', 'megadl.fr',
  'mesfichiers.org', 'piecejointe.net', 'pjointe.com', 'tenvoi.com', 'dl4free.com',
];

/** Links look like https://1fichier.com/?abc123, sometimes with &af=123 behind it. */
function codeOf(url: URL): string | undefined {
  if (!DOMAINS.some((domain) => url.hostname === domain || url.hostname === `www.${domain}`) || url.pathname !== '/') return undefined;
  return /^\?([a-z0-9]{5,20})(?:&|$)/.exec(url.search)?.[1];
}

const isLocked = (html: string) => /<input\b[^>]*\btype="password"/i.test(html);
const pageUrl = (url: URL) => `https://1fichier.com/?${codeOf(url)}`;

/** Turns the messages on a page without a file into an error. */
function refuse(html: string): never {
  const text = textOf(html);
  if (/professional infrastructure|server, proxy, VPN/i.test(text)) {
    throw new SiteError('1fichier refuses servers, proxies and VPNs. Pick another route');
  }
  const minutes = /(?:wait|attendre)\D{0,60}?(\d+)\s*minutes?/i.exec(text)?.[1];
  if (minutes) throw new SiteWait('1fichier wants a break between files', Number(minutes) * 60 + 10);
  if (/one file at a time|already downloading|only download one/i.test(text)) throw new SiteWait('1fichier gives one file at a time', 300);
  if (/not found|has been deleted|does not exist|could not be found/i.test(text)) throw new SiteError('File not found');
  throw new SiteWait('1fichier shows no download button', 900);
}

/** The direct link on the page that comes after the form. */
function linkIn(html: string, url: URL): DirectLink | null {
  for (const [, href] of html.matchAll(/<a\b[^>]*\bhref="(https?:\/\/[^"]+)"/gi)) {
    if (!URL.canParse(decodeHtml(href!))) continue;
    const link = new URL(decodeHtml(href!));
    if (/^[\w-]+\.1fichier\.com$/.test(link.hostname) && !/^(www|img)\./.test(link.hostname) && link.pathname.length > 8) {
      return { url: link.href, headers: { referer: pageUrl(url) } };
    }
  }
  return null;
}

export const onefichier: Site = {
  matches: (url) => !!codeOf(url),
  async find(url, web) {
    const { text } = await web.page('https://1fichier.com/check_links.pl', { form: { 'links[]': pageUrl(url) } });
    // One line for each link: address;name;size
    const [, name, size] = /^[^;]*;(.*);([^;]*)$/m.exec(text.trim()) ?? [];
    if (size === 'PRIVATE') {
      // The site keeps the name of a file with a password to itself until the download starts.
      const { text: page } = await web.page(pageUrl(url), { headers: { cookie: 'LG=en' } });
      if (isLocked(page)) return [{ url: pageUrl(url), name: `1fichier ${codeOf(url)}`, size: 0, locked: true, unnamed: true }];
      throw new SiteError('This file is not open to everyone');
    }
    if (!name || !/^\d+$/.test(size ?? '')) throw new SiteError('File not found');
    return [{ url: pageUrl(url), name, size: Number(size) }];
  },
  async link(url, web) {
    const page = await web.page(pageUrl(url), { headers: { cookie: 'LG=en' } });
    const form = [...page.text.matchAll(/<form\b[^>]*method="post"[^>]*>[\s\S]*?<\/form>/gi)].map(([html]) => html).find((html) => /\bid="f1"|\bname="adz"/.test(html));
    if (!form) refuse(page.text);
    const fields: Record<string, string> = {};
    for (const [input] of form.matchAll(/<input\b[^>]*>/gi)) {
      const name = /\bname="([^"]*)"/.exec(input)?.[1];
      if (name && !/type="(checkbox|submit)"/i.test(input)) fields[name] = decodeHtml(/\bvalue="([^"]*)"/.exec(input)?.[1] ?? '');
    }
    const send = async () => (await web.page(pageUrl(url), { form: fields, headers: { cookie: 'LG=en', referer: pageUrl(url) } })).text;
    if (isLocked(form)) {
      if (!web.password) throw new NeedsPassword('');
      fields.pass = web.password;
      // A wrong password is refused right away, so there is no need to sit through the countdown first.
      const answer = await send();
      const link = linkIn(answer, url);
      if (link) return link;
      if (/incorrect password/i.test(textOf(answer))) throw new NeedsPassword(web.password);
      if (!isLocked(answer)) refuse(answer);
    }
    await web.pause(Math.min(120, Number(/\bvar\s+ct\s*=\s*(\d+)/.exec(page.text)?.[1] ?? 0)));
    const answer = await send();
    return linkIn(answer, url) ?? refuse(answer);
  },
  buttons: [],
  connections: 1,
  // The second time it answers 410.
  once: true,
  oneAtATime: true,
};
