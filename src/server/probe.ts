import { type Dispatcher, interceptors, request } from 'undici';
import type { CheckedLink } from '../shared/types.js';
import { groupParts } from '../shared/parts.js';
import { fileNameFrom } from './names.js';
import { type Network, RouteUnavailable } from './network.js';
import { USER_AGENT } from './sites/web.js';
import { NeedsPassword, SiteError, SiteWait } from './sites/site.js';
import type { Sites } from './sites/index.js';

export interface Peek {
  status: number;
  /** After all redirects. */
  url: string;
  disposition: string | undefined;
  /** Bytes, or 0 when the server didn't say. */
  size: number;
  /** False for an error or a web page. */
  isFile: boolean;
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
  return {
    status,
    url: (response.context as { history?: URL[] } | undefined)?.history?.at(-1)?.href ?? url,
    disposition,
    size: failed ? 0 : Number(range ?? (status === 200 ? header('content-length') : 0) ?? 0),
    isFile: !failed && !isPage,
    text,
  };
}

/** Asks for the first byte of a link, to learn what is behind it. */
export async function peek(
  network: Network,
  routeId: number,
  url: string,
  headers: Record<string, string>,
  signal: AbortSignal,
): Promise<Peek> {
  const controller = new AbortController();
  try {
    const dispatcher = (await network.dispatcherFor(routeId)).compose(interceptors.redirect({ maxRedirections: 10 }));
    const response = await request(url, {
      dispatcher,
      headers: { 'user-agent': USER_AGENT, 'accept-encoding': 'identity', ...headers, range: 'bytes=0-0' },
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

async function probe(network: Network, sites: Sites, url: string, routeId: number, password: string): Promise<CheckedLink[]> {
  const { hostname } = new URL(url);
  const host = hostname.replace(/^www\./, '');
  const link: CheckedLink = { url, host, name: fileNameFrom(undefined, url), size: 0, package: '', routeId, error: null, locked: false, unnamed: false };
  const page = sites.isPage(url);
  // Folders and FlareSolverr take longer than a plain file.
  const signal = AbortSignal.timeout(page ? 100_000 : 25_000);
  try {
    if (page) return (await sites.find(url, routeId, signal, password)).map((file) => ({ ...link, ...file }));
    const file = await peek(network, routeId, url, {}, signal);
    link.name = fileNameFrom(file.disposition, file.url);
    link.size = file.size;
    if (file.status === 404 || file.status === 410) link.error = 'File not found';
    else if (file.status >= 400 && file.status !== 416) link.error = `The site answered ${file.status}`;
    else if (!file.isFile) link.error = 'This is a web page, not a file';
  } catch (error) {
    link.locked = error instanceof NeedsPassword;
    link.error = explain(error, signal);
  }
  return [link];
}

/** Looks up name and size of each link. With no route given, each site uses its own. The password is for links that ask for one. */
export async function checkLinks(network: Network, sites: Sites, urls: string[], routeId: number | null, password = ''): Promise<CheckedLink[]> {
  const results: CheckedLink[][] = new Array(urls.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(6, urls.length) }, async () => {
      while (next < urls.length) {
        const i = next++;
        const url = urls[i]!;
        results[i] = await probe(network, sites, url, routeId ?? network.routeForHost(new URL(url).hostname), password);
      }
    }),
  );
  // A file can be in the list twice, on its own and as part of a folder.
  const links = [...new Map(results.flat().map((link) => [`${link.routeId} ${link.url}`, link])).values()];
  return groupParts(links).flatMap((group) => group.items.map((item) => ({ ...item, package: group.name })));
}
