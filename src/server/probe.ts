import { interceptors, request } from 'undici';
import type { CheckedLink } from '../shared/types.js';
import { groupParts } from '../shared/parts.js';
import { safeName } from './names.js';
import { type Network, RouteUnavailable } from './network.js';

/** Sites from the plan that hand out files through their own pages. */
const PAGE_SITES = [
  'rootz.so',
  'datanodes.to',
  'vikingfile.com',
  'akirabox.to',
  'akirabox.com',
  '1fichier.com',
  'mediafire.com',
  'gofile.io',
  'drive.google.com',
];

export function fileNameFrom(disposition: string | undefined, url: string): string {
  if (disposition) {
    const extended = /filename\*\s*=\s*(?:UTF-8|ISO-8859-1)?'[^']*'([^;]+)/i.exec(disposition)?.[1];
    if (extended) {
      try {
        return safeName(decodeURIComponent(extended.trim()));
      } catch {
        // Fall through to the plain name.
      }
    }
    const plain = /filename\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^;]+))/i.exec(disposition);
    const name = plain?.[1]?.replace(/\\(.)/g, '$1') ?? plain?.[2]?.trim();
    // Header bytes arrive as Latin-1, but most servers send UTF-8.
    if (name) {
      const utf8 = Buffer.from(name, 'latin1').toString('utf8');
      return safeName(utf8.includes('\ufffd') ? name : utf8);
    }
  }
  const last = new URL(url).pathname.split('/').filter(Boolean).at(-1) ?? '';
  try {
    return safeName(decodeURIComponent(last));
  } catch {
    return safeName(last);
  }
}

async function probe(network: Network, url: string, routeId: number): Promise<CheckedLink> {
  const { hostname } = new URL(url);
  const host = hostname.replace(/^www\./, '');
  const link: CheckedLink = { url, host, name: fileNameFrom(undefined, url), size: 0, package: '', routeId, error: null };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 25_000);
  try {
    const dispatcher = (await network.dispatcherFor(routeId)).compose(interceptors.redirect({ maxRedirections: 10 }));
    const response = await request(url, {
      dispatcher,
      headers: { range: 'bytes=0-0', 'user-agent': 'KDownloader', 'accept-encoding': 'identity' },
      signal: controller.signal,
    });
    response.body.on('error', () => {});
    const header = (name: string) => {
      const value = response.headers[name];
      return Array.isArray(value) ? value[0] : value;
    };
    const { statusCode } = response;
    const history = (response.context as { history?: URL[] } | undefined)?.history;
    const finalUrl = history?.at(-1)?.href ?? url;
    const disposition = header('content-disposition');
    const range = /\/(\d+)$/.exec(header('content-range') ?? '')?.[1];
    link.name = fileNameFrom(disposition, finalUrl);
    link.size = Number(range ?? (statusCode === 200 ? header('content-length') : 0) ?? 0);
    if (statusCode === 404 || statusCode === 410) link.error = 'File not found';
    // 416 is how some servers answer a range request for an empty file.
    else if (statusCode >= 400 && statusCode !== 416) link.error = `The site answered ${statusCode}`;
    else if (!disposition && /^text\/html/i.test(header('content-type') ?? '')) {
      link.error = PAGE_SITES.some((site) => host === site || host.endsWith(`.${site}`))
        ? "This site isn't supported yet"
        : 'This is a web page, not a file';
    }
  } catch (error) {
    link.error =
      error instanceof RouteUnavailable
        ? error.message
        : controller.signal.aborted
          ? 'No answer in time'
          : 'Could not connect through this route';
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
  return link;
}

/** Looks up name and size of each link. With no route given, each site uses its own. */
export async function checkLinks(network: Network, urls: string[], routeId: number | null): Promise<CheckedLink[]> {
  const results: CheckedLink[] = new Array(urls.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(6, urls.length) }, async () => {
      while (next < urls.length) {
        const i = next++;
        const url = urls[i]!;
        results[i] = await probe(network, url, routeId ?? network.routeForHost(new URL(url).hostname));
      }
    }),
  );
  return groupParts(results).flatMap((group) => group.items.map((item) => ({ ...item, package: group.name })));
}
