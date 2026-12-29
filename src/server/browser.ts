import { type ChildProcess, spawn } from 'node:child_process';
import { accessSync, constants } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { setTimeout as sleep } from 'node:timers/promises';
import type { PageInput } from '../shared/types.js';
import { freePort } from './aria2.js';
import { Cdp } from './cdp.js';
import { type DirectLink, SiteError } from './sites/site.js';

export interface PageOptions {
  url: string;
  /** Pressed as they show up, once any captcha on the page is solved. */
  buttons: string[];
  /** Filled in where the page asks for one. */
  password: string;
  /** The route's proxy, or null for the normal connection. */
  proxy: string | null;
  width: number;
  height: number;
  /** Ads can start downloads too. This says whether a link leads to the wanted file. */
  accept: (link: DirectLink) => Promise<boolean>;
}

const KEYS: Record<string, number> = {
  Backspace: 8, Tab: 9, Enter: 13, Escape: 27, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Delete: 46,
};

export const PAGE_KEYS = Object.keys(KEYS);

/** Runs inside the page. Says whether a captcha is in the way, and presses the next button when none is. */
function step(buttons: string[], password: string): boolean {
  const answers = [...document.querySelectorAll<HTMLInputElement>('[name="cf-turnstile-response"], [name="h-captcha-response"], [name="g-recaptcha-response"]')];
  if (answers.length ? !answers.some(({ value }) => value) : document.querySelector('.cf-turnstile, .h-captcha, .g-recaptcha')) return true;
  const field = document.querySelector<HTMLInputElement>('input[type="password"]');
  if (password && field && !field.value && field.getClientRects().length) {
    // Set the way the browser does it, so that the scripts of the page notice.
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, password);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  }
  const pressed = ((window as any).kdPressed ??= new Map()) as Map<string, number>;
  for (const selector of buttons) {
    const list: HTMLButtonElement[] = [];
    if (selector.startsWith('//')) {
      const found = document.evaluate(selector, document, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE);
      for (let i = 0; i < found.snapshotLength; i++) list.push(found.snapshotItem(i) as HTMLButtonElement);
    } else list.push(...document.querySelectorAll<HTMLButtonElement>(selector));
    const button = list.find((element) => !element.disabled && element.getClientRects().length);
    if (!button || Date.now() - (pressed.get(selector) ?? 0) < 8000) continue;
    pressed.set(selector, Date.now());
    button.click();
    break;
  }
  return /<title>Just a moment/i.test(document.head?.innerHTML ?? '');
}

const running = (child: ChildProcess) => child.exitCode === null && child.signalCode === null;

/** One page in a Chromium of its own, on a screen of its own, that runs until it's closed. */
export class BrowserPage {
  /** The newest picture of the page, and how many there have been. */
  frame: { count: number; image: Buffer | null } = { count: 0, image: null };
  /** Whether a captcha is waiting for a person. */
  captcha = false;
  closed = false;
  link: DirectLink | null = null;
  #changed: (() => void)[] = [];
  #resolve: (link: DirectLink | null) => void = () => {};
  #found = new Promise<DirectLink | null>((resolve) => (this.#resolve = resolve));
  #tried = new Set<string>();
  #url = '';
  #cdp: Cdp | null = null;
  #session = '';
  #target = '';
  #children: ChildProcess[] = [];
  #mouse: Writable | null = null;
  #profile = '';
  #timer: NodeJS.Timeout | null = null;
  #closing: Promise<void> | null = null;

  constructor(private options: PageOptions) {}

  async start(program: string, sandbox: boolean): Promise<void> {
    const { width, height, proxy, url } = this.options;
    try {
      this.#profile = await mkdtemp(path.join(tmpdir(), 'kd-browser-'));
      // Without this a page could learn the normal address through WebRTC.
      await mkdir(path.join(this.#profile, 'Default'));
      const preferences = { webrtc: { ip_handling_policy: 'disable_non_proxied_udp' } };
      await writeFile(path.join(this.#profile, 'Default', 'Preferences'), JSON.stringify(preferences));
      const env = { PATH: process.env.PATH, HOME: this.#profile, LANG: 'C.UTF-8', DISPLAY: await this.#screen(width, height) };
      const port = await freePort();
      const child = this.#run(
        program,
        [
          '--kiosk',
          '--window-position=0,0',
          `--window-size=${width},${height}`,
          `--user-data-dir=${this.#profile}`,
          `--remote-debugging-port=${port}`,
          '--no-first-run',
          '--no-default-browser-check',
          '--disable-background-networking',
          '--disable-component-update',
          '--disable-sync',
          '--disable-dev-shm-usage',
          '--password-store=basic',
          '--mute-audio',
          '--lang=en-US',
          '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
          ...(proxy ? [`--proxy-server=${proxy}`, '--proxy-bypass-list=<-loopback>'] : []),
          ...(sandbox ? [] : ['--no-sandbox']),
          'about:blank',
        ],
        { env, stdio: ['ignore', 'ignore', 'pipe'] },
      );
      let output = '';
      child.stderr!.on('data', (chunk) => (output = (output + chunk).slice(0, 4000)));
      const cdp = (this.#cdp = await Cdp.connect(await this.#address(child, port, () => output)));
      await this.#open(cdp);
      this.#mouse = this.#run('xdotool', ['-'], { env, stdio: ['pipe', 'ignore', 'ignore'] }).stdin;
      this.#mouse!.on('error', () => {});
      await this.reload(url);
      this.#timer = setInterval(() => void this.#step(), 1000);
    } catch (error) {
      await this.close();
      throw error;
    }
  }

  #run(program: string, args: string[], options: Parameters<typeof spawn>[2]): ChildProcess {
    // In a group of its own, so that closing it takes Chromium's helpers along.
    const child = spawn(program, args, { ...options, detached: true });
    child.on('error', (error) => console.error(`${program} didn't start: ${error.message}`));
    child.on('exit', () => void this.close());
    this.#children.push(child);
    return child;
  }

  async #screen(width: number, height: number): Promise<string> {
    const args = ['-displayfd', '3', '-screen', '0', `${width}x${height}x24`, '-nolisten', 'tcp'];
    const child = this.#run('Xvfb', args, { stdio: ['ignore', 'ignore', 'ignore', 'pipe'] });
    return new Promise((resolve, reject) => {
      (child.stdio[3] as Readable).once('data', (number) => resolve(`:${String(number).trim()}`));
      child.once('error', reject);
      child.once('exit', () => reject(new Error('Xvfb stopped')));
    });
  }

  async #address(child: ChildProcess, port: number, output: () => string): Promise<string> {
    for (let i = 0; i < 200; i++) {
      if (!running(child)) throw new Error(`Chromium stopped: ${output()}`);
      const answer = await fetch(`http://127.0.0.1:${port}/json/version`).then((reply) => reply.json(), () => null);
      if (answer) return (answer as { webSocketDebuggerUrl: string }).webSocketDebuggerUrl;
      await sleep(100);
    }
    throw new Error('Chromium gave no answer');
  }

  async #open(cdp: Cdp): Promise<void> {
    cdp.on('Browser.downloadWillBegin', ({ url }) => void this.#candidate(url));
    cdp.on('Page.frameNavigated', ({ frame }, session) => {
      if (session !== this.#session || frame.parentId) return;
      // Pictures, videos and PDFs open as a page instead of being saved.
      if (!/^(text\/html|application\/xhtml)/.test(frame.mimeType) && /^https?:/.test(frame.url)) void this.#candidate(frame.url);
      else this.#url = frame.url;
    });
    cdp.on('Page.screencastFrame', ({ data, sessionId }, session) => {
      void cdp.send('Page.screencastFrameAck', { sessionId }, session).catch(() => {});
      this.frame = { count: this.frame.count + 1, image: Buffer.from(data, 'base64') };
      this.#notify();
    });
    cdp.on('Page.javascriptDialogOpening', (_, session) => void cdp.send('Page.handleJavaScriptDialog', { accept: true }, session).catch(() => {}));
    const targets = await cdp.send('Target.getTargets');
    this.#target = targets.targetInfos.find(({ type }: { type: string }) => type === 'page').targetId;
    // Ads open in new windows, on top of the page. A download can start in one too, so an empty one gets a moment.
    const shut = (targetId: string) => void cdp.send('Target.closeTarget', { targetId }).catch(() => {});
    const seen = ({ targetInfo: { type, targetId, url } }: any) => {
      if (type !== 'page' || targetId === this.#target) return;
      if (/^https?:/.test(url)) shut(targetId);
      else setTimeout(() => shut(targetId), 3000).unref();
    };
    cdp.on('Target.targetCreated', seen);
    cdp.on('Target.targetInfoChanged', seen);
    await cdp.send('Target.setDiscoverTargets', { discover: true });
    await cdp.send('Browser.setDownloadBehavior', { behavior: 'deny', eventsEnabled: true });
    this.#session = (await cdp.send('Target.attachToTarget', { targetId: this.#target, flatten: true })).sessionId;
    await this.#send('Page.enable');
    await this.#send('Page.startScreencast', { format: 'jpeg', quality: 70, everyNthFrame: 3 });
  }

  #send<T = any>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    return this.#cdp!.send<T>(method, params, this.#session);
  }

  async #evaluate<T>(expression: string): Promise<T | undefined> {
    return (await this.#send('Runtime.evaluate', { expression, returnByValue: true })).result?.value;
  }

  async #step(): Promise<void> {
    const expression = `(${step.toString()})(${JSON.stringify(this.options.buttons)}, ${JSON.stringify(this.options.password)})`;
    // Counts as a press by the person, so a button that opens a new window works too.
    const answer = await this.#send('Runtime.evaluate', { expression, returnByValue: true, userGesture: true }).catch(() => null);
    if (typeof answer?.result?.value === 'boolean') this.captcha = answer.result.value;
  }

  async #candidate(url: string): Promise<void> {
    if (!/^https?:/.test(url) || this.#tried.has(url) || this.link) return;
    this.#tried.add(url);
    try {
      const { cookies } = await this.#send('Network.getCookies', { urls: [url] });
      const cookie = cookies.map(({ name, value }: { name: string; value: string }) => `${name}=${value}`).join('; ');
      const agent = await this.#evaluate<string>('navigator.userAgent');
      const link: DirectLink = {
        url,
        headers: { 'user-agent': agent!, ...(this.#url ? { referer: this.#url } : {}), ...(cookie ? { cookie } : {}) },
      };
      if (this.link || !(await this.options.accept(link)) || this.link) return;
      this.link = link;
      await this.close();
    } catch (error) {
      if (!this.closed) console.error('Could not look at a download from the browser:', (error as Error).message);
    }
  }

  /** Waits for the file. Gives null when the page is closed, or when `patience` seconds with a captcha on it pass. */
  async found(patience = Infinity, total = Infinity): Promise<DirectLink | null> {
    if (total === Infinity) return this.#found;
    let stuck = 0;
    for (let second = 0; second < total && stuck < patience && !this.closed; second++) {
      await Promise.race([this.#found, sleep(1000)]);
      stuck = this.captcha ? stuck + 1 : 0;
    }
    return this.link;
  }

  #notify(): void {
    for (const wake of this.#changed.splice(0)) wake();
  }

  /** Resolves at the next picture, when the page closes, or after some time. */
  async change(count: number): Promise<void> {
    if (this.closed || this.frame.count > count) return;
    const next = new Promise<void>((resolve) => this.#changed.push(resolve));
    await Promise.race([next, sleep(15_000)]);
  }

  async reload(url = this.options.url): Promise<void> {
    this.#tried.clear();
    // Fails when the page turns into a download right away, which is fine.
    await this.#send('Page.navigate', { url }).catch(() => {});
  }

  async input(events: PageInput[]): Promise<void> {
    if (this.closed || !this.#mouse) return;
    // Bars that Chromium shows at the top push the page down.
    const top = (await this.#evaluate<number>('screenY + outerHeight - innerHeight').catch(() => 0)) ?? 0;
    for (const event of events) {
      if (event.type === 'text') await this.#send('Input.insertText', { text: event.text });
      else if (event.type === 'key') {
        const key = { key: event.key, code: event.key, windowsVirtualKeyCode: KEYS[event.key] };
        await this.#send('Input.dispatchKeyEvent', { type: 'keyDown', ...key, ...(event.key === 'Enter' ? { text: '\r' } : {}) });
        await this.#send('Input.dispatchKeyEvent', { type: 'keyUp', ...key });
      } else {
        // The pointer moves on the screen itself, so the page gets the same events as from any mouse.
        const does = { move: '', down: ' mousedown 1', up: ' mouseup 1', wheelUp: ' click 4', wheelDown: ' click 5' }[event.type];
        this.#mouse.write(`mousemove ${Math.round(event.x)} ${Math.round(event.y + top)}${does}\n`);
      }
    }
  }

  close(): Promise<void> {
    return (this.#closing ??= this.#close());
  }

  async #close(): Promise<void> {
    this.closed = true;
    if (this.#timer) clearInterval(this.#timer);
    this.#resolve(this.link);
    this.#notify();
    await Promise.race([this.#cdp?.send('Browser.close').catch(() => {}), sleep(2000)]);
    this.#cdp?.close();
    for (const child of this.#children) {
      try {
        if (child.pid) process.kill(-child.pid, 'SIGKILL');
      } catch {
        // Already gone.
      }
    }
    if (this.#profile) await rm(this.#profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
  }
}

/** Starts Chromium for pages that need it. */
export class Browser {
  #sandbox = true;
  #pages = new Set<BrowserPage>();
  #running = 0;
  #queue: (() => void)[] = [];

  constructor(private program: string) {}

  get available(): boolean {
    try {
      accessSync(this.program, constants.X_OK);
      return true;
    } catch {
      return false;
    }
  }

  async open(options: PageOptions): Promise<BrowserPage> {
    const start = async (): Promise<BrowserPage> => {
      const page = new BrowserPage(options);
      this.#pages.add(page);
      void page.found().then(() => page.close()).then(() => this.#pages.delete(page));
      await page.start(this.program, this.#sandbox);
      return page;
    };
    try {
      return await start();
    } catch (error) {
      if (!this.#sandbox || !/sandbox/i.test((error as Error).message)) return this.#failed(error);
      // Docker doesn't let Chromium build its own sandbox. The container is what keeps it in then.
      console.warn("Chromium can't use its own sandbox here, so it runs without one");
      this.#sandbox = false;
      return start().catch((again) => this.#failed(again));
    }
  }

  #failed(error: unknown): never {
    console.error(error);
    throw new SiteError("The captcha browser didn't start. The server log has the details");
  }

  /** Tries to get a file without a person. Two at a time, because each one is a whole browser. */
  async fetch(options: PageOptions, signal: AbortSignal): Promise<DirectLink | null> {
    while (this.#running >= 2) {
      await new Promise<void>((resolve) => {
        this.#queue.push(resolve);
        signal.addEventListener('abort', () => resolve(), { once: true });
      });
      signal.throwIfAborted();
    }
    this.#running++;
    try {
      const page = await this.open(options);
      const stop = () => void page.close();
      signal.addEventListener('abort', stop, { once: true });
      if (signal.aborted) stop();
      try {
        return await page.found(12, 60);
      } finally {
        signal.removeEventListener('abort', stop);
        await page.close();
      }
    } finally {
      this.#running--;
      for (const wake of this.#queue.splice(0)) wake();
    }
  }

  async stop(): Promise<void> {
    await Promise.all([...this.#pages].map((page) => page.close()));
  }
}
