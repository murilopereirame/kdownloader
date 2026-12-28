import { existsSync } from 'node:fs';
import path from 'node:path';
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

/** Waits for the file to finish, and fails if it ever has fewer bytes than before. */
const noStepBack = (least: number) =>
  until(
    () => files(call),
    (list) => {
      expect(list[0]!.done).toBeGreaterThanOrEqual(least);
      return allDone(list);
    },
  );

describe('downloads', () => {
  it('uses several connections and saves the exact file', async () => {
    site = await fileSite();
    await add(call, [`${site.url}/moved`], null, 'some/folder');
    await until(() => files(call), allDone);
    expect(sha(kd.read('sam', 'some', 'folder', 'real name.bin'))).toBe(sha(site.data));
    expect(new Set(site.requests.map((request) => request.range)).size).toBeGreaterThan(3);
  });

  it('pauses, stays paused, and goes on where it stopped', async () => {
    site = await fileSite(6 * 1024 * 1024, 150_000);
    await add(call, [`${site.url}/a.bin`]);
    await until(() => files(call), ([file]) => file!.done > 1_000_000);
    const [{ id }] = (await call('GET', '/api/downloads')).body.packages;
    await call('POST', `/api/downloads/${id}/pause`);
    const paused = (await files(call))[0]!;
    expect(paused.status).toBe('paused');
    const before = site.requests.length;
    await new Promise((resolve) => setTimeout(resolve, 2500));
    expect(site.requests.length).toBe(before);
    await call('POST', `/api/downloads/${id}/resume`);
    await noStepBack(paused.done);
    expect(sha(kd.read('sam', 'a.bin'))).toBe(sha(site.data));
  });

  it('goes on after a restart', async () => {
    site = await fileSite(6 * 1024 * 1024, 150_000);
    await add(call, [`${site.url}/a.bin`]);
    const [stopped] = await until(() => files(call), ([file]) => file!.done > 1_000_000);
    await kd.stop();
    kd = await kdownloader({ dir: kd.dir });
    call = kd.client();
    await call('POST', '/api/login', { username: 'sam', password: 'correct horse' });
    await noStepBack(stopped!.done);
    expect(sha(kd.read('sam', 'a.bin'))).toBe(sha(site.data));
  });

  it('groups parts in one folder and respects the limit', async () => {
    site = await fileSite(1024 * 1024, 200_000);
    await call('PUT', '/api/settings', { maxActive: 1, connections: 4 });
    await add(call, [1, 2, 3].map((n) => `${site.url}/set.part${n}.rar`));
    const { packages } = (await call('GET', '/api/downloads')).body;
    expect(packages).toHaveLength(1);
    expect(packages[0].name).toBe('set');
    let most = 0;
    await until(
      () => files(call),
      (list) => {
        most = Math.max(most, list.filter((file) => file.status === 'active').length);
        return allDone(list);
      },
    );
    expect(most).toBe(1);
    expect(sha(kd.read('sam', 'set', 'set.part3.rar'))).toBe(sha(site.data));
  });

  it('never touches a file that was already there', async () => {
    site = await fileSite(100_000);
    await add(call, [`${site.url}/a.bin`]);
    await until(() => files(call), allDone);
    await add(call, [`${site.url}/a.bin`]);
    await until(() => files(call), (list) => list.length === 2 && allDone(list));
    expect(sha(kd.read('sam', 'a (1).bin'))).toBe(sha(site.data));
  });

  it('removes partial files always, and finished ones only when asked', async () => {
    site = await fileSite(3 * 1024 * 1024, 100_000);
    await add(call, [`${site.url}/part.bin`]);
    await until(() => files(call), ([file]) => file!.done > 200_000);
    const at = (name: string) => path.join(kd.dir, 'downloads', 'sam', name);
    expect(existsSync(at('part.bin'))).toBe(true);
    let [{ id }] = (await call('GET', '/api/downloads')).body.packages;
    await call('DELETE', `/api/downloads/${id}`);
    expect(existsSync(at('part.bin')) || existsSync(at('part.bin.aria2'))).toBe(false);
    site.rate = Infinity;
    for (const [name, query, stays] of [['keep.bin', '', true], ['drop.bin', '?files=true', false]] as const) {
      await add(call, [`${site.url}/${name}`]);
      await until(() => files(call), allDone);
      [{ id }] = (await call('GET', '/api/downloads')).body.packages;
      await call('DELETE', `/api/downloads/${id}${query}`);
      expect(existsSync(at(name))).toBe(stays);
    }
  });

  it('says why a link does not work', async () => {
    site = await fileSite(1000);
    const { body } = await call('POST', '/api/check', { text: `${site.url}/gone ${site.url}/page ${site.url}/ok.bin`, routeId: null });
    expect(body.map((link: any) => link.error)).toEqual(['File not found', 'This is a web page, not a file', null]);
    expect(body[2]).toMatchObject({ name: 'ok.bin', size: 1000 });
    await add(call, [`${site.url}/gone`]);
    const [file] = await until(() => files(call), ([first]) => first!.status === 'failed');
    expect(file!.error).toBe('File not found');
  });
});
