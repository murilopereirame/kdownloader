import { isOn, NeedsPassword, type Site, SiteError, SiteWait } from './site.js';
import type { Web } from './web.js';

const ORIGIN = 'https://www.rootz.so';

interface Info {
  fileId: string;
  fileName: string;
  size: number;
  status: string;
  downloadAllowed: boolean;
  passwordProtected: boolean;
  /** Seconds until this address may download again. */
  cooldownRemaining?: number;
}

const codeOf = (url: URL) => (isOn(url, 'rootz.so') ? /^\/d\/([\w-]+)/.exec(url.pathname)?.[1] : undefined);

async function load(url: URL, web: Web): Promise<Info> {
  const code = codeOf(url)!;
  const page = await web.page(`${ORIGIN}/d/${code}`);
  if (page.status === 404) throw new SiteError('File not found');
  const token = /pageToken[\\":]+([\w.-]+)/.exec(page.text)?.[1];
  const answer = await web.json<{ success: boolean; error?: string; data?: Info }>(
    `${ORIGIN}/api/files/download-by-short?shortId=${code}`,
    { headers: { referer: page.url, ...(token ? { 'x-page-token': token } : {}) } },
  );
  if (!answer.success || !answer.data) throw new SiteError(`Rootz says: ${answer.error ?? 'unknown error'}`);
  if (answer.data.status !== 'active') throw new SiteError('File not found');
  return answer.data;
}

export const rootz: Site = {
  matches: (url) => !!codeOf(url),
  async find(url, web) {
    const { fileName, size, passwordProtected } = await load(url, web);
    return [{ url: `${ORIGIN}/d/${codeOf(url)}`, name: fileName, size, locked: passwordProtected }];
  },
  async link(url, web) {
    const info = await load(url, web);
    if (info.cooldownRemaining) throw new SiteWait('Rootz wants a break between files', info.cooldownRemaining + 5);
    if (!info.downloadAllowed) throw new SiteWait('Rootz allows no more downloads right now', 1800);
    let query = '';
    if (info.passwordProtected) {
      if (!web.password) throw new NeedsPassword('');
      const answer = await web.json<{ success: boolean; token?: string }>(`${ORIGIN}/api/files/verify-download`, {
        json: { shortId: codeOf(url), password: web.password },
        headers: { referer: url.href },
      });
      if (!answer.success || !answer.token) throw new NeedsPassword(web.password);
      query = `?${new URLSearchParams({ download_token: answer.token })}`;
    }
    // Each visit counts as a download, so aria2 gets the signed link behind it.
    const file = await web.peek(`${ORIGIN}/api/files/proxy-download/${info.fileId}${query}`, { referer: url.href });
    if (!file.isFile) throw new SiteWait(`Rootz gave no file (it answered ${file.status})`, 300);
    return { url: file.url, headers: {} };
  },
  buttons: [],
};
