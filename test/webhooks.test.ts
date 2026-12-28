import { mkdtempSync, rmSync } from 'node:fs';
import http, { type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type Db, openDb } from '../src/server/db.js';
import { Webhooks } from '../src/server/webhooks.js';
import type { WebhookInput } from '../src/shared/types.js';
import { add, fileSite, kdownloader, until } from './helpers.js';

let received: { headers: IncomingHttpHeaders; body: string }[];
let answers: number[];
let server: http.Server;
let url: string;

beforeEach(async () => {
  received = [];
  answers = [];
  server = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    received.push({ headers: req.headers, body });
    res.writeHead(answers.shift() ?? 204, { location: '/elsewhere' }).end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/hook`;
});
afterEach(() => void server.close());

const hook = (changes: Partial<WebhookInput> = {}): WebhookInput => ({
  name: 'Mine',
  url,
  headers: [],
  body: '{"event": "{{event}}", "text": "{{ message }}", "bytes": {{bytes}}}',
  events: ['captcha', 'password', 'finished', 'failed'],
  enabled: true,
  ...changes,
});
const got = (count: number) => until(async () => received, (list) => list.length >= count, 10);

describe('webhooks', () => {
  let dir: string;
  let db: Db;
  let hooks: Webhooks;
  const file = (id: number, status: string, error: string | null = null) =>
    db.prepare('UPDATE files SET status = ?, error = ? WHERE id = ?').run(status, error, id);

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'kd-'));
    db = openDb(dir);
    hooks = new Webhooks(db, [0, 0.05, 0.05]);
    db.exec(`INSERT INTO users (id, username, password_hash, role) VALUES (1, 'sam', '', 'admin'), (2, 'kim', '', 'user');
      INSERT INTO packages (id, user_id, name, dir, own_dir, route_id, unpack) VALUES (1, 1, 'My "trip"', '/downloads/sam/trip', 1, 1, 'pending');
      INSERT INTO files (id, package_id, url, name, status, total) VALUES
        (1, 1, 'https://www.example.com/1', 'trip.part1.rar', 'queued', 1000), (2, 1, 'https://www.example.com/2', 'trip.part2.rar', 'queued', 500);`);
  });
  afterEach(async () => {
    await hooks.stop();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('tells about each event once, and again when it comes back', async () => {
    hooks.save(1, hook());
    hooks.save(2, hook({ name: "Somebody else's" }));
    hooks.look();
    file(1, 'captcha');
    hooks.look();
    file(2, 'captcha');
    hooks.look();
    await got(1);
    file(1, 'done');
    file(2, 'password', 'Wrong password');
    hooks.look();
    await got(2);
    file(2, 'failed', 'File not found');
    hooks.look();
    await got(3);
    file(2, 'queued');
    hooks.look();
    file(2, 'done');
    // Still to be unpacked.
    hooks.look();
    db.exec(`UPDATE packages SET unpack = 'password'`);
    hooks.look();
    await got(4);
    db.exec(`UPDATE packages SET unpack = 'done'`);
    hooks.look();
    hooks.look();
    await got(5);
    expect(received.map(({ body }) => JSON.parse(body))).toEqual([
      { event: 'captcha', text: 'My "trip" waits for a captcha from example.com.', bytes: 1500 },
      { event: 'password', text: 'My "trip" needs the password of its link on example.com.', bytes: 1500 },
      { event: 'failed', text: 'My "trip", trip.part2.rar: File not found', bytes: 1500 },
      { event: 'password', text: 'My "trip" needs a password to be unpacked.', bytes: 1500 },
      { event: 'finished', text: 'My "trip" is downloaded and unpacked. It is in /downloads/sam/trip.', bytes: 1500 },
    ]);
    expect(received[0]!.headers['content-type']).toBe('application/json');
    expect(hooks.list(2)[0]!.lastAt).toBeNull();
  });

  it('only sends the chosen events, and nothing while switched off', async () => {
    hooks.save(1, hook({ events: ['failed'] }));
    hooks.save(1, hook({ enabled: false }));
    file(1, 'captcha');
    hooks.look();
    file(1, 'failed', 'x');
    hooks.look();
    await got(1);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(received.map(({ body }) => JSON.parse(body).event)).toEqual(['failed']);
  });

  it('tries again when the address has trouble, but not when it refuses', async () => {
    hooks.save(1, hook());
    answers = [500, 429, 200];
    file(1, 'captcha');
    hooks.look();
    await until(async () => hooks.list(1)[0]!, ({ lastAt, lastError }) => !!lastAt && !lastError, 10);
    expect(received).toHaveLength(3);
    answers = [404];
    file(1, 'failed');
    hooks.look();
    await until(async () => hooks.list(1)[0]!, ({ lastError }) => lastError === 'The address answered 404', 10);
    expect(received).toHaveLength(4);
  });

  it('fills in headers and other kinds of bodies', async () => {
    db.exec(`UPDATE packages SET name = 'Größe & "mehr"'`);
    const { headers } = hook({ headers: [{ name: 'Title', value: '{{name}}' }, { name: 'Authorization', value: 'Bearer abc' }] });
    hooks.save(1, hook({ headers, body: '{{name}}' }));
    hooks.save(1, hook({ headers: [{ name: 'Content-Type', value: 'application/x-www-form-urlencoded' }], body: 'text={{name}}&x=1' }));
    file(1, 'captcha');
    hooks.look();
    await got(2);
    const plain = received.find((one) => one.headers.title)!;
    expect(Buffer.from(plain.headers.title as string, 'latin1').toString()).toBe('Größe & "mehr"');
    expect(plain.headers.authorization).toBe('Bearer abc');
    expect(plain.body).toBe('Größe & "mehr"');
    const form = received.find((one) => !one.headers.title)!;
    expect(new URLSearchParams(form.body).get('text')).toBe('Größe & "mehr"');
  });

  it('explains what is wrong with a webhook', async () => {
    const bad = (changes: Partial<WebhookInput>) => () => hooks.save(1, hook(changes));
    expect(bad({ url: 'ftp://example.com' })).toThrow('http://');
    expect(bad({ body: '{"text": {{message}}}' })).toThrow('not valid JSON');
    expect(bad({ body: '{{massage}}' })).toThrow('no value called {{massage}}');
    expect(bad({ headers: [{ name: 'a b', value: '' }] })).toThrow('not a valid header name');
    expect(bad({ headers: [{ name: 'Host', value: 'x' }] })).toThrow('set by itself');
    answers = [302];
    await expect(hooks.test(hook())).rejects.toThrow('somewhere else');
    await hooks.test(hook());
    expect(received).toHaveLength(2);
  });
});

it('sends a webhook when a real download finishes', async () => {
  const site = await fileSite();
  const kd = await kdownloader();
  const call = kd.client();
  await call('POST', '/api/setup', { username: 'sam', password: 'correct horse' });
  expect((await call('POST', '/api/webhooks', hook({ body: '{"broken": ' }))).body.error).toContain('not valid JSON');
  expect((await call('POST', '/api/webhooks', hook())).status).toBe(200);
  await add(call, [`${site.url}/a.bin`]);
  await got(1);
  expect(JSON.parse(received[0]!.body)).toMatchObject({ event: 'finished', bytes: site.data.length });

  await call('POST', '/api/users', { username: 'kim', password: 'correct horse', role: 'user' });
  const other = kd.client();
  await other('POST', '/api/login', { username: 'kim', password: 'correct horse' });
  const [{ id }] = (await call('GET', '/api/webhooks')).body;
  expect((await other('GET', '/api/webhooks')).body).toEqual([]);
  expect((await other('PUT', `/api/webhooks/${id}`, hook())).status).toBe(404);
  await other('DELETE', `/api/webhooks/${id}`);
  expect((await call('GET', '/api/webhooks')).body).toHaveLength(1);
  site.close();
  await kd.stop();
  kd.clean();
});
