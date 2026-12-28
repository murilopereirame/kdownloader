import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { PackageView } from '../src/shared/types.js';
import { add, type Call, fileSite, kdownloader, sha, until } from './helpers.js';

let kd: Awaited<ReturnType<typeof kdownloader>>;
let call: Call;
let site: Awaited<ReturnType<typeof fileSite>>;
let work: string;

beforeEach(async () => {
  work = mkdtempSync(path.join(tmpdir(), 'kd-pack-'));
  site = await fileSite(300_000);
  kd = await kdownloader();
  call = kd.client();
  await call('POST', '/api/setup', { username: 'sam', password: 'correct horse' });
});
afterEach(async () => {
  site.close();
  await kd.stop();
  kd.clean();
  rmSync(work, { recursive: true, force: true });
});

/** Packs `site.data` as "big.bin" and a small file, and offers the parts for download. */
function pack(name: string, ...options: string[]): string[] {
  const from = path.join(work, 'from');
  mkdirSync(path.join(from, 'sub'), { recursive: true });
  writeFileSync(path.join(from, 'big.bin'), site.data);
  writeFileSync(path.join(from, 'sub', 'ünï.txt'), 'hello');
  execFileSync('7z', ['a', '-mx=0', ...options, path.join(work, name), '.'], { cwd: from, stdio: 'ignore' });
  return offer(work, readdirSync(work).filter((file) => file.startsWith(name)));
}
function offer(dir: string, names: string[]): string[] {
  return names.sort().map((name) => {
    site.extra.set(`/${name}`, readFileSync(path.join(dir, name)));
    return `${site.url}/${name}`;
  });
}
const packages = async () => (await call('GET', '/api/downloads')).body.packages as PackageView[];
const unpacked = (status: string) => until(packages, (list) => list[0]!.unpack.status === status);
const folder = (...parts: string[]) => path.join(kd.dir, 'downloads', 'sam', ...parts);

describe('unpacking', () => {
  it('waits for a missing part, takes it later, then unpacks', async () => {
    const urls = pack('set.7z', '-v100k');
    expect(urls.length).toBeGreaterThan(2);
    await add(call, urls.filter((url) => !url.endsWith('.002')), null, '', { unpack: true });
    const [waiting] = await until(packages, ([first]) => first!.files.every((file) => file.status === 'done'));
    expect(waiting!.missing).toBe('Part 2 is missing');
    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect((await packages())[0]!.unpack.status).toBe('pending');
    const at = `/api/downloads/${waiting!.id}/parts`;
    expect((await call('POST', at, { text: `${site.url}/other.7z.002` })).body.error).toMatch('not a part of this archive');
    expect((await call('POST', at, { text: urls[0] })).body.error).toMatch('already in the list');
    expect((await call('POST', at, { text: urls[1] })).status).toBe(200);
    const [done] = await unpacked('done');
    expect(done!.missing).toBeNull();
    expect(sha(kd.read('sam', 'set', 'big.bin'))).toBe(sha(site.data));
    expect(kd.read('sam', 'set', 'sub', 'ünï.txt').toString()).toBe('hello');
    expect(readdirSync(folder('set')).sort()).toEqual(['big.bin', ...urls.map((url) => path.basename(url)), 'sub']);
    await call('DELETE', `/api/downloads/${done!.id}?files=true`);
    expect(existsSync(folder('set'))).toBe(false);
  });

  it('unpacks RAR with a saved password that also hides the names', async () => {
    await call('PUT', '/api/passwords', { passwords: ['nope', 'sesame'] });
    const fixtures = path.join(import.meta.dirname, 'fixtures');
    await add(call, offer(fixtures, readdirSync(fixtures)), null, '', { unpack: true, deleteArchives: true });
    await unpacked('done');
    expect(kd.read('sam', 'trip', 'notes [1].txt').toString()).toBe('unpacked fine\n');
    expect(readdirSync(folder('trip')).sort()).toEqual(['notes [1].txt', 'photo.jpg']);
  });

  it('asks for the password, and remembers the one that works', async () => {
    const [url] = pack('one.7z', '-pgeheim ß');
    await add(call, [url!], null, '', { unpack: true, password: 'wrong' });
    const [asked] = await unpacked('password');
    expect(existsSync(folder('one'))).toBe(false);
    await call('POST', `/api/downloads/${asked!.id}/unpack`, { password: 'geheim ß' });
    await unpacked('done');
    expect(sha(kd.read('sam', 'one', 'big.bin'))).toBe(sha(site.data));
    expect((await call('GET', '/api/passwords')).body).toEqual(['geheim ß']);
    expect(readdirSync(folder())).toEqual(['one', 'one.7z']);
  });

  it('says when an archive is damaged, and leaves nothing behind', async () => {
    const [url] = pack('bad.7z');
    site.extra.get('/bad.7z')!.fill(0, 1000, 2000);
    await add(call, [url!], null, '', { unpack: true });
    const [failed] = await unpacked('failed');
    expect(failed!.unpack.error).toBe('A part is damaged or missing');
    expect(readdirSync(folder())).toEqual(['bad.7z']);
  });

  it('unpacks only when asked, and never keeps links that lead outside', async () => {
    const from = path.join(work, 'links');
    mkdirSync(from);
    writeFileSync(path.join(from, 'real.txt'), 'real');
    symlinkSync('/etc/hostname', path.join(from, 'outside'));
    symlinkSync('real.txt', path.join(from, 'inside'));
    execFileSync('7z', ['a', '-snl', path.join(work, 'links.7z'), '.'], { cwd: from, stdio: 'ignore' });
    await add(call, offer(work, ['links.7z']));
    const [pack] = await until(packages, ([first]) => first!.files[0]!.status === 'done');
    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect(pack).toMatchObject({ archive: true, unpack: { status: 'none' } });
    await call('POST', `/api/downloads/${pack!.id}/unpack`, { password: '' });
    const [ended] = await until(packages, ([first]) => ['done', 'failed'].includes(first!.unpack.status));
    if (ended!.unpack.status === 'done') {
      expect(readdirSync(folder('links')).includes('outside')).toBe(false);
      expect(kd.read('sam', 'links', 'inside').toString()).toBe('real');
    } else expect(existsSync(folder('links'))).toBe(false);
  });
});
