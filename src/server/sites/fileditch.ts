import { isOn, type Site, SiteError, SiteWait } from './site.js';

const DOMAINS = ['itsfileditchfiles.st', 'fileditchfiles.st', 'fileditchfiles.me', 'fileditchvids.st', 'fileditchvids.me'];

interface Status {
  /** "unknown" when the server that holds the file doesn't answer. */
  status?: boolean | 'unknown';
  size?: number | null;
  error?: string;
}

/** The server, the folder and the name of a file. Old links have no folder. */
function partsOf(url: URL): string[] | null {
  if (!isOn(url, ...DOMAINS)) return null;
  let path = url.searchParams.get('f') ?? '';
  if (url.pathname !== '/file.php') {
    try {
      path = decodeURIComponent(url.pathname);
    } catch {
      return null;
    }
  }
  const parts = path.replace(/^\//, '').split('/');
  const isFile = (parts.length === 2 || parts.length === 3) && parts.every((part) => part && !/^\.+$/.test(part));
  return isFile && !['api', 'pow', 'cdn-cgi'].includes(parts[0]!) ? parts : null;
}

/** The page checks the browser by itself and then shows its button, so a person is rarely needed. */
export const fileditch: Site = {
  matches: (url) => !!partsOf(url),
  async find(url, web) {
    const parts = partsOf(url)!;
    const path = parts.map(encodeURIComponent).join('/');
    // The answer is open to programs, unlike the page: https://new.fileditch.com/api.html
    const { status, size, error } = await web.json<Status>(`https://${url.hostname}/api/${path}`);
    if (status === false) throw new SiteError('File not found');
    if (status === 'unknown') throw new SiteWait('FileDitch cannot reach this file right now', 120);
    if (status !== true) throw new SiteError(`FileDitch says: ${error?.slice(0, 200) ?? 'unknown error'}`);
    return [{ url: `https://${url.hostname}/${path}`, name: parts.at(-1)!, size: size ?? 0 }];
  },
  async check(url, web) {
    await this.find(url, web);
  },
  buttons: ['a.btn-main[download]'],
};
