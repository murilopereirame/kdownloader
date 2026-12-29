import { type Dispatcher, interceptors, request } from 'undici';
import type { CheckedLink } from '../shared/types.js';
import { groupParts } from '../shared/parts.js';
import { leadsTo, pageLeadsTo } from './follow.js';
import { fileNameFrom } from './names.js';
import { type Network, RouteUnavailable } from './network.js';
import { USER_AGENT } from './sites/web.js';
import { NeedsPassword, SiteError, SiteWait } from './sites/site.js';
import type { Sites } from './sites/index.js';

/** How many redirects to follow, from servers and from pages. */
const MAX_HOPS = 10;

export interface Peek {
  status: number;
  /** After all redirects. */
  url: string;
  disposition: string | undefined;
  /** Bytes, or 0 when the server didn't say. */
  size: number;
  /** False for an error, a redirect or a web page. */
  isFile: boolean;
  isPage: boolean;
  /** Where a redirect or a page sends a browser next, by itself. */
  leadsTo: string | null;
  /** The start of the page, when it's a web page. */
  text: string;
}

/** Tells what a response holds. Reads it only when it's a web page. */
export async function describe(response: Dispatcher.ResponseData, url: string): Promise<Peek> {
  response.body.on('error', () => {});
  const header = (name: string) => {
    const value = response.headers[name];
    return Array.isArray(value) ? value[0] : value;
  };
  const { statusCode: status } = response;
  const disposition = header('content-disposition');
  const range = /\/(\d+)$/.exec(header('content-range') ?? '')?.[1];
  // 416 is how some servers answer a range request for an empty file.
  const failed = status >= 400 && status !== 416;
  const isPage = !disposition && /^text\/html/i.test(header('content-type') ?? '');
  let text = '';
  if (isPage) {
    for await (const chunk of response.body) {
      text += (chunk as Buffer).toString('utf8');
      if (text.length > 100_000) break;
    }
  }
  const at = (response.context as { history?: URL[] } | undefined)?.history?.at(-1)?.href ?? url;
  const moved = status >= 300 && status < 400;
  return {
    status,
    url: at,
    disposition,
    size: failed ? 0 : Number(range ?? (status === 200 ? header('content-length') : 0) ?? 0),
    isFile: !failed && !moved && !isPage,
    isPage: isPage && !moved,
    leadsTo: moved ? leadsTo(header('location'), at) : isPage && !failed ? pageLeadsTo(text, header('refresh'), at) : null,
    text,
  };
}

/** Asks for the first byte of a link, or for the whole of it, to learn what is behind it. */
export async function peek(
  network: Network,
  routeId: number,
  url: string,
  headers: Record<string, string>,
  signal: AbortSignal,
  { redirects = MAX_HOPS, whole = false } = {},
): Promise<Peek> {
  const controller = new AbortController();
  try {
    const dispatcher = (await network.dispatcherFor(routeId)).compose(interceptors.redirect({ maxRedirections: redirects }));
    const response = await request(url, {
      dispatcher,
      headers: { 'user-agent': USER_AGENT, 'accept-encoding': 'identity', ...headers, ...(whole ? {} : { range: 'bytes=0-0' }) },
      signal: AbortSignal.any([signal, controller.signal]),
    });
    return await describe(response, url);
  } finally {
    controller.abort();
  }
}

/** What to tell the person when a link could not be looked up. */
export function explain(error: unknown, signal: AbortSignal): string {
  if (error instanceof SiteError || error instanceof NeedsPassword || error instanceof SiteWait || error instanceof RouteUnavailable) return error.message;
  return signal.aborted ? 'No answer in time' : 'Could not connect through this route';
}

/** Looks up one link. Follows it until it gets to a site we know or to a file. */
async function probe(network: Network, sites: Sites, url: string, chosenRoute: number | null, password: string): Promise<CheckedLink[]> {
  const hostOf = (address: string) => new URL(address).hostname.replace(/^www\./, '');
  const link: CheckedLink = {
    url,
    host: hostOf(url),
    name: fileNameFrom(undefined, url),
    size: 0,
    package: '',
    routeId: chosenRoute ?? network.routeForHost(new URL(url).hostname),
    error: null,
    locked: false,
    unnamed: false,
  };
  const fail = (error: string) => [{ ...link, error }];
  const deadline = AbortSignal.timeout(60_000);
  let signal = deadline;
  let at = url;
  /** What to download. Stays before plain redirects, because their targets often expire. */
  let from = url;
  const seen = new Set<string>();
  try {
    while (!sites.isPage(at)) {
      seen.add(at);
      if (seen.size > MAX_HOPS) return fail('This link redirects too many times');
      signal = AbortSignal.any([deadline, AbortSignal.timeout(25_000)]);
      let file = await peek(network, link.routeId, at, {}, signal, { redirects: 0 });
      // Some servers take the first byte of a page literally.
      if (file.isPage && file.status === 206) file = await peek(network, link.routeId, at, {}, signal, { redirects: 0, whole: true });
      if (file.status === 404 || file.status === 410) return fail('File not found');
      if (file.status >= 400 && file.status !== 416) return fail(`The site answered ${file.status}`);
      if (file.isFile) return [{ ...link, url: from, host: hostOf(from), name: fileNameFrom(file.disposition, at), size: file.size }];
      const next = file.leadsTo;
      if (!next || seen.has(next)) return fail(seen.size > 1 ? 'This leads to a web page, not a file' : 'This is a web page, not a file');
      const routeId = chosenRoute ?? network.ruleFor(new URL(next).hostname) ?? link.routeId;
      if (file.isPage || routeId !== link.routeId) from = next;
      link.routeId = routeId;
      at = next;
    }
    Object.assign(link, { url: at, host: hostOf(at), name: fileNameFrom(undefined, at) });
    // Folders and FlareSolverr take longer than a plain file.
    signal = AbortSignal.timeout(100_000);
    return (await sites.find(at, link.routeId, signal, password)).map((file) => ({ ...link, ...file }));
  } catch (error) {
    return [{ ...link, locked: error instanceof NeedsPassword, error: explain(error, signal) }];
  }
}

/** Looks up name and size of each link. With no route given, each site uses its own, also when a link redirects to it. The password is for links that ask for one. */
export async function checkLinks(network: Network, sites: Sites, urls: string[], routeId: number | null, password = ''): Promise<CheckedLink[]> {
  const results: CheckedLink[][] = new Array(urls.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(6, urls.length) }, async () => {
      while (next < urls.length) {
        const i = next++;
        const url = urls[i]!;
        results[i] = await probe(network, sites, url, routeId, password);
      }
    }),
  );
  // A file can be in the list twice, on its own and as part of a folder.
  const links = [...new Map(results.flat().map((link) => [`${link.routeId} ${link.url}`, link])).values()];
  return groupParts(links).flatMap((group) => group.items.map((item) => ({ ...item, package: group.name })));
}
