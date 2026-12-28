import { createHash } from 'node:crypto';
import { getQuickJS } from 'quickjs-emscripten';
import { type DirectLink, type FoundFile, isOn, NeedsPassword, type Site, SiteError, SiteWait } from './site.js';
import { USER_AGENT, type Web } from './web.js';

const API = 'https://api.gofile.io';
const LANGUAGE = 'en-US';
const MAX_FOLDERS = 200;
const SIGNER = 'gofile signer';
const TOKEN = 'gofile token';

interface Content {
  id: string;
  type: 'file' | 'folder';
  name: string;
  code?: string;
  size?: number;
  link?: string;
  canAccess?: boolean;
  password?: boolean;
  passwordStatus?: string;
  children?: Record<string, Content>;
}

interface Answer<T> {
  status: string;
  data: T;
  metadata?: { hasNextPage?: boolean };
}

const codeOf = (url: URL) => (isOn(url, 'gofile.io') ? /^\/d\/([\w-]+)/.exec(url.pathname)?.[1] : undefined);

/**
 * Gofile signs each request with a script that it changes every now and then. The script runs in
 * a sandbox of its own, with a little memory, a few seconds, and nothing else from this program.
 */
export async function sign(script: string, token: string): Promise<string> {
  const runtime = (await getQuickJS()).newRuntime();
  runtime.setMemoryLimit(64 * 1024 * 1024);
  const end = Date.now() + 5000;
  runtime.setInterruptHandler(() => Date.now() > end);
  const context = runtime.newContext();
  const run = (code: string): unknown => {
    const result = context.evalCode(code);
    if (result.error) {
      const error = context.dump(result.error);
      result.error.dispose();
      throw new Error(JSON.stringify(error));
    }
    const value = context.dump(result.value);
    result.value.dispose();
    return value;
  };
  try {
    run(`globalThis.window = globalThis; globalThis.navigator = ${JSON.stringify({ userAgent: USER_AGENT, language: LANGUAGE })}; 0`);
    run(`${script}\n;0`);
    run(`Promise.resolve(generateWT(${JSON.stringify(token)})).then((value) => { globalThis.signature = value; }); 0`);
    runtime.executePendingJobs();
    const signature = run('globalThis.signature');
    if (typeof signature !== 'string') throw new Error('no signature');
    return signature;
  } catch (error) {
    console.error('The Gofile script did not run:', error);
    throw new SiteError('Gofile changed how it works. KDownloader needs an update');
  } finally {
    context.dispose();
    runtime.dispose();
  }
}

const guestToken = (web: Web) =>
  web.keep(TOKEN, 24 * 60, async () => {
    const guest = await web.json<Answer<{ token: string }>>(`${API}/accounts`, { method: 'POST' });
    if (guest.status !== 'ok') throw new SiteWait('Gofile gave no guest account', 300);
    return guest.data.token;
  });

/** One folder, with everything in it. */
async function load(web: Web, id: string, again = true): Promise<Content> {
  // An old script gets the address blocked, so this has to stay well under the six hours Gofile allows.
  const script = await web.keep(SIGNER, 60, async () => {
    const page = await web.page('https://gofile.io/js/wt.obf.js');
    if (page.status !== 200) throw new SiteWait('Gofile is not answering properly', 300);
    return page.text;
  });
  const token = await guestToken(web);
  const password = web.password && createHash('sha256').update(web.password).digest('hex');
  let folder: Content | null = null;
  for (let page = 1; page <= 50; page++) {
    const query = new URLSearchParams({ page: String(page), pageSize: '1000', sortField: 'name', sortDirection: '1', ...(password ? { password } : {}) });
    const answer = await web.json<Answer<Content>>(`${API}/contents/${encodeURIComponent(id)}?${query}`, {
      headers: { authorization: `Bearer ${token}`, 'x-website-token': await sign(script, token), 'x-bl': LANGUAGE },
    });
    if (answer.status === 'error-notFound') throw new SiteError('File not found');
    if (answer.status === 'error-rateLimit') throw new SiteWait('Gofile wants a break', 300);
    if (answer.status !== 'ok') {
      web.forget(TOKEN);
      web.forget(SIGNER);
      if (/token|auth/i.test(answer.status) && again) return load(web, id, false);
      throw new SiteWait(`Gofile says: ${answer.status.slice(0, 100)}`, 600);
    }
    const { data } = answer;
    if (data.canAccess === false) {
      if (data.password) throw new NeedsPassword(web.password);
      throw new SiteError('This link is not open to everyone');
    }
    if (folder) Object.assign(folder.children!, data.children);
    else folder = { ...data, children: { ...data.children } };
    if (!answer.metadata?.hasNextPage) break;
  }
  return folder!;
}

const filesIn = (folder: Content): Content[] =>
  folder.type === 'file' ? [folder] : Object.values(folder.children ?? {}).filter((item) => item.type === 'file');

export const gofile: Site = {
  matches: (url) => !!codeOf(url),
  async find(url, web) {
    const wanted = url.hash.slice(1);
    const files: FoundFile[] = [];
    const seen = new Set([codeOf(url)!]);
    for (const id of seen) {
      const folder = await load(web, id);
      for (const file of filesIn(folder)) {
        if (wanted && file.id !== wanted) continue;
        files.push({ url: `https://gofile.io/d/${encodeURIComponent(id)}#${file.id}`, name: file.name, size: file.size ?? 0, locked: !!folder.password });
      }
      for (const item of Object.values(folder.children ?? {})) {
        if (item.type === 'folder' && !wanted && seen.size < MAX_FOLDERS) seen.add(item.id);
      }
    }
    if (!files.length) throw new SiteError(wanted ? 'File not found' : 'This folder has no files');
    return files;
  },
  async link(url, web): Promise<DirectLink> {
    const files = filesIn(await load(web, codeOf(url)!));
    const file = url.hash ? files.find(({ id }) => id === url.hash.slice(1)) : files[0];
    if (!file?.link) throw new SiteError('File not found');
    return { url: file.link, headers: { cookie: `accountToken=${await guestToken(web)}` } };
  },
  buttons: [],
};
