import { decodeHtml, type FoundFile, isOn, NeedsBrowser, NeedsPassword, type Site, SiteError, SiteWait, textOf } from './site.js';
import type { Web } from './web.js';

const API = 'https://www.mediafire.com/api/1.5';
const MAX_FOLDERS = 200;

interface ApiFile {
  quickkey: string;
  filename: string;
  size: string;
  password_protected?: string;
}

interface Answer {
  response: {
    result: string;
    message?: string;
    error?: number;
    file_info?: ApiFile;
    folder_content?: { files?: ApiFile[]; folders?: { folderkey: string }[]; more_chunks?: string };
  };
}

function parse(url: URL): { key: string; folder: boolean } | null {
  // Direct links are on download1234.mediafire.com.
  if (!/^(www\.|app\.)?mediafire\.com$/.test(url.hostname)) return null;
  const path = /^\/(folder|file(?:_premium)?|download|view|listen|watch)\/([a-z0-9]+)/i.exec(url.pathname);
  if (path) return { key: path[2]!, folder: path[1] === 'folder' };
  // Old links look like mediafire.com/?abc123 and mediafire.com/download.php?abc123.
  const old = /^\?([a-z0-9]{11,})$/i.exec(url.search)?.[1];
  return old ? { key: old, folder: false } : null;
}

const pageUrl = (key: string) => `https://www.mediafire.com/file/${key}/file`;
const found = (file: ApiFile): FoundFile => ({ url: pageUrl(file.quickkey), name: file.filename, size: Number(file.size) || 0, locked: file.password_protected === 'yes' });

async function call(web: Web, path: string, query: Record<string, string>): Promise<Answer['response']> {
  const { response } = await web.json<Answer>(`${API}/${path}?${new URLSearchParams({ ...query, response_format: 'json' })}`);
  if (response.result === 'Success') return response;
  if (response.error === 110 || response.error === 112) throw new SiteError(response.error === 112 ? 'Folder not found' : 'File not found');
  throw new SiteError(`MediaFire says: ${response.message ?? 'unknown error'}`);
}

async function folder(key: string, web: Web): Promise<FoundFile[]> {
  const files: FoundFile[] = [];
  const seen = new Set([key]);
  for (const folder_key of seen) {
    for (const content_type of ['files', 'folders']) {
      for (let chunk = 1; ; chunk++) {
        const { folder_content: content } = await call(web, 'folder/get_content.php', { folder_key, content_type, chunk: String(chunk) });
        files.push(...(content?.files ?? []).map(found));
        for (const { folderkey } of content?.folders ?? []) if (seen.size < MAX_FOLDERS) seen.add(folderkey);
        if (content?.more_chunks !== 'yes' || chunk >= 100) break;
      }
    }
  }
  if (!files.length) throw new SiteError('This folder has no files');
  return files;
}

export const mediafire: Site = {
  matches: (url) => !!parse(url),
  async find(url, web) {
    const { key, folder: isFolder } = parse(url)!;
    if (isFolder) return folder(key, web);
    const { file_info: file } = await call(web, 'file/get_info.php', { quick_key: key });
    return [found(file!)];
  },
  async link(url, web) {
    const address = pageUrl(parse(url)!.key);
    const asks = (html: string) => /\bname="downloadp"/.test(html);
    let page = await web.page(address);
    if (asks(page.text)) {
      if (!web.password) throw new NeedsPassword('');
      page = await web.page(page.url, { form: { downloadp: web.password }, headers: { referer: page.url } });
      if (asks(page.text)) throw new NeedsPassword(web.password);
    }
    const { status, text, url: at } = page;
    const scrambled = /data-scrambled-url="([^"]+)"/.exec(text)?.[1];
    const button = /<a\b[^>]*\bid="downloadButton"[^>]*>/.exec(text)?.[0];
    const href = scrambled ? Buffer.from(scrambled, 'base64').toString() : decodeHtml(/\bhref="([^"]+)"/.exec(button ?? '')?.[1] ?? '');
    if (URL.canParse(href) && isOn(new URL(href), 'mediafire.com')) return { url: href, headers: { referer: 'https://www.mediafire.com/' } };
    if (status === 404 || /error\.php/.test(at)) throw new SiteError('File not found');
    if (/dangerous file blocked/i.test(textOf(text))) throw new SiteError('MediaFire blocked this file as dangerous');
    if (/captcha/i.test(text) || button) throw new NeedsBrowser('MediaFire wants to see a browser');
    throw new SiteWait('MediaFire shows no download button', 600);
  },
  buttons: ['#downloadButton'],
};

