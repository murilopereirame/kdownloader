import type { Network } from '../network.js';
import { akirabox, datanodes, vikingfile } from './captcha.js';
import { drive } from './drive.js';
import type { FlareSolverr } from './flaresolverr.js';
import { gofile } from './gofile.js';
import { mediafire } from './mediafire.js';
import { onefichier } from './onefichier.js';
import { rootz } from './rootz.js';
import type { DirectLink, FoundFile, Site } from './site.js';
import { Web } from './web.js';

const SITES: Site[] = [drive, mediafire, gofile, rootz, onefichier, vikingfile, datanodes, akirabox];

export class Sites {
  #kept = new Map<number, Map<string, { value: Promise<unknown>; until: number }>>();

  constructor(
    private network: Network,
    private flaresolverr: FlareSolverr | null,
    private sites = SITES,
  ) {}

  /** The site that knows this link, or undefined for a link that leads straight to a file. */
  for(url: string): Site | undefined {
    const parsed = new URL(url);
    return this.sites.find((site) => site.matches(parsed));
  }

  isPage(url: string): boolean {
    return !!this.for(url);
  }

  find(url: string, routeId: number, signal: AbortSignal, password = ''): Promise<FoundFile[]> {
    return this.for(url)!.find(new URL(url), this.#web(routeId, signal, password));
  }

  /** Null when the site has no way around the browser. */
  async link(url: string, routeId: number, signal: AbortSignal, password = ''): Promise<DirectLink | null> {
    return (await this.for(url)!.link?.(new URL(url), this.#web(routeId, signal, password))) ?? null;
  }

  #web(routeId: number, signal: AbortSignal, password: string): Web {
    let kept = this.#kept.get(routeId);
    if (!kept) this.#kept.set(routeId, (kept = new Map()));
    return new Web(this.network, routeId, this.flaresolverr, signal, kept, password);
  }
}
