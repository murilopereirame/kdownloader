import { fileNameFrom } from '../names.js';
import { decodeHtml, type FoundFile, isOn, type Site, SiteError, SiteWait, textOf } from './site.js';
import type { Web } from './web.js';

const MAX_FOLDERS = 200;

function parse(url: URL): { id: string; folder: boolean } | null {
  if (!isOn(url, 'drive.google.com', 'drive.usercontent.google.com')) return null;
  const folder = /\/folders\/([\w-]{10,})/.exec(url.pathname)?.[1];
  if (folder) return { id: folder, folder: true };
  const id = /\/file\/(?:u\/\d+\/)?d\/([\w-]{10,})/.exec(url.pathname)?.[1] ?? url.searchParams.get('id');
  return id && /^[\w-]{10,}$/.test(id) ? { id, folder: false } : null;
}

const fileUrl = (id: string, key?: string | null) =>
  `https://drive.google.com/file/d/${id}/view${key ? `?resourcekey=${encodeURIComponent(key)}` : ''}`;

function direct(url: URL): string {
  const { id } = parse(url)!;
  const link = new URL('https://drive.usercontent.google.com/download');
  link.search = new URLSearchParams({ id, export: 'download', confirm: 't' }).toString();
  const key = url.searchParams.get('resourcekey');
  if (key) link.searchParams.set('resourcekey', key);
  return link.href;
}

async function look(url: URL, web: Web): Promise<{ name: string; size: number }> {
  const file = await web.peek(direct(url));
  if (file.isFile) return { name: fileNameFrom(file.disposition, direct(url)), size: file.size };
  if (file.status === 404) throw new SiteError('File not found');
  const text = textOf(file.text);
  if (/quota|too many users/i.test(text)) throw new SiteWait('Too many people downloaded this file. Google opens it again within a day', 3600);
  if (file.status === 401 || file.status === 403 || /sign in|need access/i.test(text)) throw new SiteError('This file is not shared with everyone');
  throw new SiteError('Google Drive did not give this file');
}

async function folder(id: string, web: Web): Promise<FoundFile[]> {
  const files: FoundFile[] = [];
  const seen = new Set([id]);
  for (const next of seen) {
    const page = await web.page(`https://drive.google.com/embeddedfolderview?id=${next}`);
    if (page.status === 404) throw new SiteError('Folder not found');
    if (!/class="flip-/.test(page.text)) {
      if (next === id) throw new SiteError('This folder is not shared with everyone');
      continue;
    }
    for (const [, href, name] of page.text.matchAll(/<a href="([^"]+)"[\s\S]*?class="flip-entry-title">([^<]*)</g)) {
      const link = decodeHtml(href!);
      const entry = URL.canParse(link) ? parse(new URL(link)) : null;
      if (!entry) continue;
      if (!entry.folder) files.push({ url: fileUrl(entry.id, new URL(link).searchParams.get('resourcekey')), name: decodeHtml(name!), size: 0 });
      else if (seen.size < MAX_FOLDERS) seen.add(entry.id);
    }
  }
  if (!files.length) throw new SiteError('This folder has no files');
  return files;
}

export const drive: Site = {
  matches: (url) => !!parse(url),
  async find(url, web) {
    const { id, folder: isFolder } = parse(url)!;
    if (isFolder) return folder(id, web);
    return [{ url: fileUrl(id, url.searchParams.get('resourcekey')), ...(await look(url, web)) }];
  },
  async link(url, web) {
    await look(url, web);
    return { url: direct(url), headers: {} };
  },
  buttons: ['#uc-download-link'],
};
