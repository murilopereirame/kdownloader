import type { Web } from './web.js';

export interface FoundFile {
  /** Leads back to this one file, also when it came from a folder. */
  url: string;
  name: string;
  /** Bytes, or 0 when the site didn't say. */
  size: number;
  /** Whether the link asks for a password. */
  locked?: boolean;
  /** Set when the site only tells the name once the download starts. `name` is made up then. */
  unnamed?: boolean;
}

/** Where the file itself is. These links expire, so they are looked up again when they stop working. */
export interface DirectLink {
  url: string;
  headers: Record<string, string>;
  /** Name and size as the server gives them, for a file that had no name yet. */
  file?: { name: string; size: number };
}

/** A site that hands out files through its own pages. */
export interface Site {
  /** Whether this is a page of the site that leads to files. Subdomains and direct links often are not. */
  matches(url: URL): boolean;
  /** Names and sizes behind a link. A folder gives several files. */
  find(url: URL, web: Web): Promise<FoundFile[]>;
  /** Looks whether the file can be had before a browser opens for it. Throws when it can't, also when the password is wrong. */
  check?(url: URL, web: Web): Promise<void>;
  /** Gets the direct link without a browser. Left out when the site always asks for a captcha. */
  link?(url: URL, web: Web): Promise<DirectLink>;
  /** In the browser: the buttons that lead to the file, as CSS or as XPath that starts with //. They are pressed as they show up. */
  buttons: string[] | ((url: URL) => string[]);
  /** The most connections the site allows for one file. */
  connections?: number;
  /** Whether a direct link works only once, so it can't be checked first or used again. */
  once?: boolean;
  /** Whether the site only gives out one file at a time. */
  oneAtATime?: boolean;
}

/** The site won't give this file. The message is meant for the person. */
export class SiteError extends Error {}

/** The link has a password, and there was none or the wrong one. */
export class NeedsPassword extends Error {
  constructor(password: string) {
    super(password ? 'Wrong password' : 'Needs its password');
  }
}

/** The site wants a pause before the next try. */
export class SiteWait extends Error {
  constructor(
    message: string,
    readonly seconds: number,
  ) {
    super(message);
  }
}

/** Only a real browser gets any further, and maybe a person in front of it. */
export class NeedsBrowser extends Error {}

/** Whether the URL belongs to the domain or one of its subdomains. */
export const isOn = (url: URL, ...domains: string[]) =>
  domains.some((domain) => url.hostname === domain || url.hostname.endsWith(`.${domain}`));

export const decodeHtml = (text: string) =>
  text.replace(/&(?:#(\d+)|#x([0-9a-f]+)|(amp|lt|gt|quot|apos|nbsp));/gi, (_, dec, hex, name) => {
    if (name) return { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }[name.toLowerCase() as string]!;
    const code = dec ? Number(dec) : parseInt(hex, 16);
    return code <= 0x10ffff ? String.fromCodePoint(code) : '';
  });

export const textOf = (html: string) =>
  decodeHtml(html.replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
