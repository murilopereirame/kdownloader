import { decodeHtml, textOf } from './sites/site.js';

/** More words than this, and it's a page to read. Its scripts then may hold addresses for buttons, which nobody pressed. */
const MAX_WORDS = 1000;

const SCRIPT = /<script\b[^>]*>([\s\S]*?)<\/script>/gi;
const TEXT = String.raw`(["'\x60])((?:\\.|(?!\1)[^\\\n])+)\1`;
// The address has to be complete. One that is put together from pieces can't be read here.
const SCRIPTED = [
  new RegExp(String.raw`(?<!\b(?:var|let|const)\s+)(?<![\w$-])location(?:\.href)?\s*=\s*${TEXT}\s*(?:[;}\n]|$)`),
  new RegExp(String.raw`(?<![\w$-])location\.(?:replace|assign)\(\s*${TEXT}\s*\)`),
];

const unescapeScript = (text: string) =>
  text.replace(/\\(?:u([0-9a-f]{4})|x([0-9a-f]{2})|(.))/gi, (_, u, x, char) => (u || x ? String.fromCharCode(parseInt(u ?? x, 16)) : char));

function fromScripts(html: string): string | null {
  if (textOf(html).length > MAX_WORDS) return null;
  for (const [, script] of html.matchAll(SCRIPT)) {
    for (const pattern of SCRIPTED) {
      const found = pattern.exec(script!);
      if (found && !(found[1] === '`' && found[2]!.includes('${'))) return unescapeScript(found[2]!);
    }
  }
  return null;
}

/** Reads "5; url=https://…". Without an address the page only loads itself again. */
function fromRefresh(value: string): string | null {
  const rest = /^\s*[\d.]+\s*[;,]\s*(.*)$/s.exec(value)?.[1] ?? '';
  return rest.replace(/^url\s*=\s*/i, '').replace(/^(["'])(.*)\1\s*$/s, '$2').trim() || null;
}

function fromMeta(html: string): string | null {
  for (const [tag] of html.matchAll(/<meta\b[^>]*>/gi)) {
    if (!/\bhttp-equiv\s*=\s*["']?refresh\b/i.test(tag)) continue;
    const content = /\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(tag);
    return fromRefresh(decodeHtml(content?.[1] ?? content?.[2] ?? ''));
  }
  return null;
}

/** The full address, unless a download can't go there or it is the same page again. */
export function leadsTo(target: string | null | undefined, base: string): string | null {
  if (!target || !URL.canParse(target, base)) return null;
  const url = new URL(target, base);
  const plain = (href: string) => href.replace(/#.*/, '');
  return /^https?:$/.test(url.protocol) && plain(url.href) !== plain(base) ? url.href : null;
}

/** Where a page sends a browser by itself, without a click. */
export function pageLeadsTo(html: string, refresh: string | undefined, base: string): string | null {
  // Scripts go first, because the tag may be there only for browsers without them.
  for (const target of [refresh && fromRefresh(refresh), fromScripts(html), fromMeta(html)]) {
    const url = leadsTo(target, base);
    if (url) return url;
  }
  return null;
}
