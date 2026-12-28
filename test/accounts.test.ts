import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { add, type Call, fileSite, files, kdownloader, sha, until } from './helpers.js';

let kd: Awaited<ReturnType<typeof kdownloader>>;
let call: Call;
let site: Awaited<ReturnType<typeof fileSite>>;

beforeEach(async () => {
  kd = await kdownloader();
  call = kd.client();
  expect((await call('POST', '/api/setup', { username: 'Sam', password: 'correct horse' })).status).toBe(200);
});
afterEach(async () => {
  site?.close();
  await kd.stop();
  kd.clean();
});

const allDone = (list: { status: string }[]) => list.length > 0 && list.every((file) => file.status === 'done');

describe('accounts', () => {
  it('keeps lists, files and admin settings apart', async () => {
    site = await fileSite(100_000);
    await call('POST', '/api/users', { username: 'kim', password: 'battery staple', role: 'user' });
    const kim = kd.client();
    await kim('POST', '/api/login', { username: 'KIM', password: 'battery staple' });
    await add(call, [`${site.url}/a.bin`]);
    await until(() => files(call), allDone);
    expect(await files(kim)).toEqual([]);
    const [{ id }] = (await call('GET', '/api/downloads')).body.packages;
    for (const [method, url] of [
      ['POST', `/api/downloads/${id}/pause`],
      ['POST', `/api/downloads/${id}/resume`],
      ['DELETE', `/api/downloads/${id}?files=true`],
    ] as const) {
      expect((await kim(method, url)).status).toBe(404);
    }
    expect((await kim('GET', '/api/users')).status).toBe(403);
    expect((await kim('POST', '/api/routes', { name: 'x', type: 'http', host: 'x', port: 1 })).status).toBe(403);
    await add(kim, [`${site.url}/a.bin`], null, '../sam');
    await until(() => files(kim), allDone);
    expect(sha(kd.read('kim', 'sam', 'a.bin'))).toBe(sha(site.data));
    const [, { id: kimId }] = (await call('GET', '/api/users')).body;
    expect((await call('DELETE', `/api/users/${kimId}`)).status).toBe(200);
    expect((await kim('GET', '/api/downloads')).status).toBe(401);
  });

  it('turns away strangers and other websites', async () => {
    const stranger = kd.client();
    expect((await stranger('GET', '/api/downloads')).status).toBe(401);
    expect((await stranger('POST', '/api/setup', { username: 'eve', password: 'long enough' })).status).toBe(409);
    expect((await call('POST', '/api/downloads/pause', undefined, { 'x-kdownloader': '' })).status).toBe(403);
    let last = 0;
    for (let i = 0; i < 11; i++) {
      last = (await stranger('POST', '/api/login', { username: 'sam', password: 'wrong guess' })).status;
    }
    expect(last).toBe(429);
  });
});
