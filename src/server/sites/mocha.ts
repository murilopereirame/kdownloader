import { isOn, NeedsPassword, type Site, SiteError, SiteWait } from './site.js';
import type { Web } from './web.js';

const ORIGIN = 'https://mocha.my';

interface Share {
  isFolder?: boolean;
  originalName: string;
  fileSize: number;
  status?: string;
  passwordProtected?: boolean;
  dmcaLocked?: boolean;
}

interface Entry {
  /** From the shared folder down, with the name at the end. */
  path: string;
  fileName: string;
  fileSize: number;
}

const codeOf = (url: URL) => (isOn(url, 'mocha.my') ? /^\/share\/([\w-]+)\/?$/.exec(url.pathname)?.[1] : undefined);

/** The file of a folder that a link from `find` leads to. */
const pathOf = (url: URL) => {
  try {
    return decodeURIComponent(url.hash.slice(1));
  } catch {
    return '';
  }
};

const failed = (error?: string) =>
  new SiteError(!error || error === 'Share not found' ? 'File not found' : `Mocha says: ${error.slice(0, 200)}`);

async function load(url: URL, web: Web): Promise<Share> {
  const answer = await web.json<{ error?: string; share?: Share; publicShare?: Share }>(`${ORIGIN}/api/shares/${codeOf(url)}`);
  const share = answer.publicShare ?? answer.share;
  if (!share) throw failed(answer.error);
  if (share.dmcaLocked) throw new SiteError('Mocha blocked this file after a complaint');
  if (share.status === 'failed') throw new SiteError('The upload of this file went wrong');
  return share;
}

/** Trades the password for a token that opens the share. */
async function unlock(url: URL, web: Web): Promise<string> {
  if (!web.password) throw new NeedsPassword('');
  const answer = await web.json<{ accessToken?: string }>(`${ORIGIN}/api/shares/${codeOf(url)}/verify-password`, {
    json: { password: web.password },
  });
  if (!answer.accessToken) throw new NeedsPassword(web.password);
  return answer.accessToken;
}

async function list(url: URL, web: Web, token: string): Promise<Entry[]> {
  const query = token && `?${new URLSearchParams({ accessToken: token })}`;
  const answer = await web.json<{ error?: string; entries?: Entry[] }>(`${ORIGIN}/api/shares/${codeOf(url)}/folder${query}`);
  if (!answer.entries) throw failed(answer.error);
  const wanted = pathOf(url);
  const files = answer.entries.filter(({ path }) => !wanted || path === wanted);
  if (!files.length) throw new SiteError(wanted ? 'File not found' : 'This folder has no files');
  return files;
}

/** Text in XPath can't escape quotes. */
const quoted = (text: string) => (text.includes('"') ? `concat(${text.split('"').map((part) => `"${part}"`).join(`,'"',`)})` : `"${text}"`);

/** The buttons in the tree of a folder that open the folders above a file, and then the one that downloads it. */
function treeButtons(path: string): string[] {
  const parts = path.split('/').filter(Boolean);
  const row = (name: string) => `div[contains(@class,"group")][div/span[normalize-space(.)=normalize-space(${quoted(name)})]]`;
  // An open folder is followed by a box with what is in it, a closed one by the next row or nothing.
  const box = 'following-sibling::*[1][self::div][not(contains(@class,"group"))]';
  const folder = 'button[not(@title)]';
  const buttons: string[] = [];
  let place = '//div[contains(@class,"overflow-y-auto")]';
  for (const [i, name] of parts.entries()) {
    // A file and a folder can have the same name.
    if (i === parts.length - 1) buttons.push(`${place}/${row(name)}[not(div/${folder})]//button[@title="Download"]`);
    else {
      const here = `${place}/${row(name)}[div/${folder}]`;
      buttons.push(`${here}[not(${box})]/div/${folder}`);
      place = `${here}/${box}`;
    }
  }
  return buttons;
}

/** Asks for a captcha for every file. Its first two clicks open ads instead, so the button takes three. */
export const mocha: Site = {
  matches: (url) => !!codeOf(url),
  async find(url, web) {
    const share = await load(url, web);
    const page = `${ORIGIN}/share/${codeOf(url)}`;
    const locked = !!share.passwordProtected;
    if (!share.isFolder) return [{ url: page, name: share.originalName, size: share.fileSize, locked }];
    const files = await list(url, web, locked ? await unlock(url, web) : '');
    return files.map(({ path, fileName, fileSize }) => ({ url: `${page}#${encodeURIComponent(path)}`, name: fileName, size: fileSize, locked }));
  },
  async check(url, web) {
    const share = await load(url, web);
    if (share.status === 'finalizing') throw new SiteWait('Mocha is still storing this file', 60);
    const token = share.passwordProtected ? await unlock(url, web) : '';
    if (share.isFolder) await list(url, web, token);
  },
  buttons: (url) => [
    'form:has(input[type="password"]) button[type="submit"]',
    ...(pathOf(url) ? treeButtons(pathOf(url)) : ['div:has(> button[aria-label="Get direct link for download managers"]) > button:first-child']),
  ],
};
