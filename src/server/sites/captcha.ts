import { decodeHtml, isOn, type Site, SiteError } from './site.js';

// These three always ask for a captcha, so their files only come out of the browser.

const vikingCode = (url: URL) => (isOn(url, 'vikingfile.com', 'vik1ngf1le.online') ? /^\/f\/(\w+)/.exec(url.pathname)?.[1] : undefined);

export const vikingfile: Site = {
  matches: (url) => !!vikingCode(url),
  async find(url, web) {
    const hash = vikingCode(url)!;
    const answer = await web.json<Info | Info[]>('https://vikingfile.com/api/check-file', { form: { hash } });
    const file = Array.isArray(answer) ? answer[0] : answer;
    if (!file?.exist) throw new SiteError('File not found');
    return [{ url: `https://vikingfile.com/f/${hash}`, name: file.name, size: Number(file.size) || 0 }];
  },
  buttons: ['#download-link'],
};
interface Info {
  exist: boolean;
  name: string;
  size: number;
}

const akiraCode = (url: URL) => (isOn(url, 'akirabox.to', 'akirabox.com') ? /^\/(\w+)\/file\b/.exec(url.pathname)?.[1] : undefined);

export const akirabox: Site = {
  matches: (url) => !!akiraCode(url),
  async find(url, web) {
    const page = `https://akirabox.to/${akiraCode(url)}/file`;
    const info = await web.json<{ status: number; name?: string }>(`https://akirabox.to/api/files?url=${page}`);
    if (info.status !== 200 || !info.name) throw new SiteError('File not found');
    // The API only gives a rounded size. The exact one is in the data of the page.
    const { text } = await web.page(page);
    return [{ url: page, name: info.name, size: Number(/\\"file\\":\{[^{}]*?\\"size\\":(\d+)/.exec(text)?.[1] ?? 0) }];
  },
  buttons: ['a#download:not([aria-disabled="true"])'],
};

const dataCode = (url: URL) => (isOn(url, 'datanodes.to') ? /^\/([a-z0-9]{12})(?:\/|$)/.exec(url.pathname)?.[1] : undefined);

export const datanodes: Site = {
  matches: (url) => !!dataCode(url),
  async find(url, web) {
    const id = dataCode(url)!;
    const form = { op: 'download1', usr_login: '', id, fname: '', referer: '', method_free: 'Continue' };
    const { status, text } = await web.page('https://datanodes.to/download', { form });
    if (status === 404) throw new SiteError('File not found');
    const box = /<download-countdown\b[\s\S]*?>\s*<\/download-countdown>/.exec(text)?.[0] ?? '';
    const name = /\sname="([^"]+)"/.exec(box)?.[1];
    if (!name) throw new SiteError('DataNodes did not give this file');
    return [{ url: `https://datanodes.to/${id}`, name: decodeHtml(name), size: Number(/\sfile-size="(\d+)"/.exec(box)?.[1] ?? 0) }];
  },
  // The next page starts the file by itself, after its countdown and the captcha.
  buttons: ['#method_free'],
  // Several are for Premium. More of them make a free download break off.
  connections: 1,
};
