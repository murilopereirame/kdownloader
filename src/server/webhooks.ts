import { request } from 'undici';
import { bytes } from '../shared/format.js';
import { WEBHOOK_EVENTS, WEBHOOK_VALUES, type WebhookEvent, type WebhookInput, type WebhookView } from '../shared/types.js';
import type { Db } from './db.js';
import { UserError } from './errors.js';

type Values = Record<(typeof WEBHOOK_VALUES)[number], string>;

const TITLES: Record<WebhookEvent, string> = {
  captcha: 'Captcha needed',
  password: 'Password needed',
  finished: 'Download finished',
  failed: 'Download failed',
};
/** Seconds before each try. */
const TRIES = [0, 5, 30, 120];
const MAX_WAITING = 100;
const MAX_WEBHOOKS = 20;
/** These describe the connection, and a wrong one breaks the request. */
const NOT_ALLOWED = new Set(['host', 'content-length', 'transfer-encoding', 'connection', 'keep-alive', 'upgrade', 'expect', 'te', 'trailer']);

interface WebhookRow {
  id: number;
  user_id: number;
  name: string;
  url: string;
  headers: string;
  body: string;
  events: string;
  enabled: number;
  last_at: number | null;
  last_error: string | null;
}

interface PackageRow {
  id: number;
  user_id: number;
  name: string;
  dir: string;
  unpack: string;
  unpack_error: string | null;
  notified: string;
  files: number;
  done: number;
  captcha: number;
  password: number;
  failed: number;
}

/** Another try won't help. */
class Refused extends Error {}

const PLACEHOLDER = /\{\{\s*(\w+)\s*\}\}/g;
const fill = (template: string, values: Values, escape: (value: string) => string) =>
  template.replace(PLACEHOLDER, (_, key: keyof Values) => escape(values[key] ?? ''));

/** Fills in the values, escaped for the kind of body, so a quote in a file name can't break it. */
export function render(hook: WebhookInput, values: Values): { headers: Record<string, string>; body: string } {
  const headers: Record<string, string> = {};
  for (const { name, value } of hook.headers) {
    const line = fill(value, values, (text) => text).replace(/[\u0000-\u0008\u000a-\u001f\u007f]+/g, ' ');
    // Header bytes count as Latin-1, but what reads them mostly expects UTF-8.
    headers[name.toLowerCase()] = Buffer.from(line.trim(), 'utf8').toString('latin1');
  }
  headers['content-type'] ??= /^\s*(\{(?!\{)|\[)/.test(hook.body) ? 'application/json' : 'text/plain; charset=utf-8';
  const type = headers['content-type'];
  const escape = /json/i.test(type)
    ? (text: string) => JSON.stringify(text).slice(1, -1)
    : /x-www-form-urlencoded/i.test(type)
      ? encodeURIComponent
      : (text: string) => text;
  return { headers, body: fill(hook.body, values, escape) };
}

const example = (): Values => ({
  event: 'finished',
  title: 'Test from KDownloader',
  message: 'If you can read this, the webhook works.',
  name: 'example.zip',
  file: 'example.zip',
  site: 'example.com',
  error: '',
  folder: '/downloads/example',
  size: bytes(1_500_000),
  bytes: '1500000',
  time: new Date().toISOString(),
});

function check(hook: WebhookInput): void {
  const url = URL.canParse(hook.url) ? new URL(hook.url) : null;
  if (!url || !/^https?:$/.test(url.protocol)) throw new UserError('The address has to start with http:// or https://.');
  if (url.username || url.password) throw new UserError('Put a login into the Authorization header instead of the address.');
  const seen = new Set<string>();
  for (const { name } of hook.headers) {
    if (!/^[\w!#$%&'*+.^`|~-]+$/.test(name)) throw new UserError(`"${name}" is not a valid header name.`);
    if (NOT_ALLOWED.has(name.toLowerCase())) throw new UserError(`The ${name} header is set by itself.`);
    if (seen.has(name.toLowerCase())) throw new UserError(`The ${name} header is there twice.`);
    seen.add(name.toLowerCase());
  }
  for (const text of [hook.body, ...hook.headers.map(({ value }) => value)]) {
    for (const [, key] of text.matchAll(PLACEHOLDER)) {
      if (!WEBHOOK_VALUES.includes(key as never)) throw new UserError(`There is no value called {{${key}}}.`);
    }
  }
  const { headers, body } = render(hook, example());
  if (!/json/i.test(headers['content-type']!) || !body) return;
  try {
    JSON.parse(body);
  } catch (error) {
    throw new UserError(`The body is not valid JSON: ${(error as Error).message}`);
  }
}

/** Sends a request to addresses the person picked, when a download needs them, finishes or fails. */
export class Webhooks {
  #timer: NodeJS.Timeout | null = null;
  #stopping = new AbortController();
  /** The last request in line for each webhook, so that messages arrive in order. */
  #lines = new Map<number, { last: Promise<void>; waiting: number }>();

  constructor(
    private db: Db,
    private tries = TRIES,
  ) {}

  start(): void {
    this.#timer = setInterval(() => {
      try {
        this.look();
      } catch (error) {
        console.error(error);
      }
    }, 1000);
  }

  async stop(): Promise<void> {
    if (this.#timer) clearInterval(this.#timer);
    this.#stopping.abort();
    await Promise.all([...this.#lines.values()].map(({ last }) => last));
  }

  list(userId: number): WebhookView[] {
    const rows = this.db.prepare('SELECT * FROM webhooks WHERE user_id = ? ORDER BY id').all(userId) as unknown as WebhookRow[];
    return rows.map((row) => ({ ...this.#input(row), id: row.id, lastAt: row.last_at, lastError: row.last_error }));
  }

  /** Adds a webhook, or changes the one with this id. */
  save(userId: number, hook: WebhookInput, id?: number): void {
    check(hook);
    const values = [hook.name, hook.url, JSON.stringify(hook.headers), hook.body, JSON.stringify(hook.events), hook.enabled ? 1 : 0];
    if (id === undefined) {
      const { count } = this.db.prepare('SELECT COUNT(*) AS count FROM webhooks WHERE user_id = ?').get(userId) as { count: number };
      if (count >= MAX_WEBHOOKS) throw new UserError(`You can have at most ${MAX_WEBHOOKS} webhooks.`);
      this.db.prepare('INSERT INTO webhooks (name, url, headers, body, events, enabled, user_id) VALUES (?, ?, ?, ?, ?, ?, ?)').run(...values, userId);
      return;
    }
    const { changes } = this.db
      .prepare(
        `UPDATE webhooks SET name = ?, url = ?, headers = ?, body = ?, events = ?, enabled = ?, last_at = NULL, last_error = NULL
         WHERE id = ? AND user_id = ?`,
      )
      .run(...values, id, userId);
    if (!changes) throw new UserError('That webhook no longer exists.', 404);
  }

  remove(userId: number, id: number): void {
    this.db.prepare('DELETE FROM webhooks WHERE id = ? AND user_id = ?').run(id, userId);
  }

  /** Sends an example right away. Throws with what went wrong. */
  async test(hook: WebhookInput): Promise<void> {
    check(hook);
    try {
      await this.#send(hook, example());
    } catch (error) {
      throw new UserError((error as Error).message);
    }
  }

  /** Compares each download with what was already told about it. */
  look(): void {
    const rows = this.db
      .prepare(
        `SELECT p.id, p.user_id, p.name, p.dir, p.unpack, p.unpack_error, p.notified, COUNT(f.id) AS files,
           SUM(f.status = 'done') AS done, SUM(f.status = 'captcha') AS captcha,
           SUM(f.status = 'password') AS password, SUM(f.status = 'failed') AS failed
         FROM packages p JOIN files f ON f.package_id = p.id GROUP BY p.id`,
      )
      .all() as unknown as PackageRow[];
    for (const row of rows) {
      const now = WEBHOOK_EVENTS.filter((event) => this.#applies(row, event));
      const told = row.notified.split(' ');
      if (now.join(' ') === row.notified) continue;
      this.db.prepare('UPDATE packages SET notified = ? WHERE id = ?').run(now.join(' '), row.id);
      for (const event of now) if (!told.includes(event)) this.#tell(row, event);
    }
  }

  #applies(row: PackageRow, event: WebhookEvent): boolean {
    switch (event) {
      case 'captcha':
        return row.captcha > 0;
      case 'password':
        return row.password > 0 || row.unpack === 'password';
      case 'failed':
        return row.failed > 0 || row.unpack === 'failed';
      case 'finished':
        return row.done === row.files && (row.unpack === 'none' || row.unpack === 'done');
    }
  }

  #tell(row: PackageRow, event: WebhookEvent): void {
    const hooks = this.db.prepare('SELECT * FROM webhooks WHERE user_id = ? AND enabled = 1').all(row.user_id) as unknown as WebhookRow[];
    const wanted = hooks.filter((hook) => (JSON.parse(hook.events) as string[]).includes(event));
    if (!wanted.length) return;
    const values = this.#values(row, event);
    for (const hook of wanted) this.#queue(hook.id, values);
  }

  #values(row: PackageRow, event: WebhookEvent): Values {
    const files = this.db.prepare('SELECT name, url, status, error, total FROM files WHERE package_id = ? ORDER BY id').all(row.id) as {
      name: string;
      url: string;
      status: string;
      error: string | null;
      total: number;
    }[];
    const file = files.find(({ status }) => status === event) ?? files[0]!;
    const site = new URL(file.url).hostname.replace(/^www\./, '');
    const ofFile = file.status === event;
    const error = event === 'failed' ? ((ofFile ? file.error : row.unpack_error) ?? 'Unknown error') : '';
    const size = files.reduce((sum, { total }) => sum + total, 0);
    const message = {
      captcha: `${row.name} waits for a captcha from ${site}.`,
      password: ofFile ? `${row.name} needs the password of its link on ${site}.` : `${row.name} needs a password to be unpacked.`,
      finished: `${row.name} is ${row.unpack === 'done' ? 'downloaded and unpacked' : 'downloaded'}. It is in ${row.dir}.`,
      failed: `${row.name}${ofFile && file.name !== row.name ? `, ${file.name}` : ''}: ${error}`,
    }[event];
    return {
      event,
      title: TITLES[event],
      message,
      name: row.name,
      file: file.name,
      site,
      error,
      folder: row.dir,
      size: size ? bytes(size) : '',
      bytes: String(size),
      time: new Date().toISOString(),
    };
  }

  #queue(id: number, values: Values): void {
    const line = this.#lines.get(id) ?? { last: Promise.resolve(), waiting: 0 };
    if (line.waiting >= MAX_WAITING) return;
    this.#lines.set(id, line);
    line.waiting++;
    line.last = line.last
      .then(() => this.#deliver(id, values))
      .catch((error) => console.error(error))
      .finally(() => {
        if (!--line.waiting) this.#lines.delete(id);
      });
  }

  async #deliver(id: number, values: Values): Promise<void> {
    for (const [i, seconds] of this.tries.entries()) {
      if (seconds) await this.#pause(seconds);
      if (this.#stopping.signal.aborted) return;
      // It may have been changed, switched off or removed since the last try.
      const row = this.db.prepare('SELECT * FROM webhooks WHERE id = ? AND enabled = 1').get(id) as unknown as WebhookRow | undefined;
      if (!row) return;
      const error = await this.#send(this.#input(row), values).then(
        () => null,
        (error: Error) => error,
      );
      if (this.#stopping.signal.aborted) return;
      this.db.prepare('UPDATE webhooks SET last_at = ?, last_error = ? WHERE id = ?').run(Date.now(), error?.message ?? null, id);
      if (!error || error instanceof Refused || i === this.tries.length - 1) return;
    }
  }

  #pause(seconds: number): Promise<void> {
    return new Promise((resolve) => {
      const { signal } = this.#stopping;
      const timer = setTimeout(done, seconds * 1000);
      function done() {
        clearTimeout(timer);
        signal.removeEventListener('abort', done);
        resolve();
      }
      signal.addEventListener('abort', done);
      if (signal.aborted) done();
    });
  }

  async #send(hook: WebhookInput, values: Values): Promise<void> {
    const { headers, body } = render(hook, values);
    let status: number;
    try {
      const response = await request(hook.url, {
        method: 'POST',
        headers: { 'user-agent': 'KDownloader', ...headers },
        body,
        signal: AbortSignal.any([this.#stopping.signal, AbortSignal.timeout(15_000)]),
      });
      status = response.statusCode;
      response.body.on('error', () => {}).destroy();
    } catch (error) {
      throw new Error((error as Error).name === 'TimeoutError' ? 'No answer in time' : 'Could not connect to the address');
    }
    if (status < 300) return;
    // Not followed, because the headers can hold a password that is only meant for this address.
    if (status < 400) throw new Refused(`The address sends the request somewhere else (it answered ${status})`);
    const message = `The address answered ${status}`;
    throw status < 500 && status !== 429 && status !== 408 ? new Refused(message) : new Error(message);
  }

  #input(row: WebhookRow): WebhookInput {
    return {
      name: row.name,
      url: row.url,
      headers: JSON.parse(row.headers),
      body: row.body,
      events: JSON.parse(row.events),
      enabled: !!row.enabled,
    };
  }
}
