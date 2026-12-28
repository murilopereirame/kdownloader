import { describe, expect, it } from 'vitest';
import { extractLinks, groupParts, safeFolder, safeName } from '../src/server/names.js';
import { fileNameFrom } from '../src/server/probe.js';

const groups = (...names: string[]) =>
  groupParts(names.map((name) => ({ name }))).map((group) => [group.name, ...group.items.map((item) => item.name)]);

describe('grouping', () => {
  it('puts the parts of an archive together, in order', () => {
    expect(groups('a.part10.rar', 'photo.jpg', 'a.part2.rar', 'A.part1.rar')).toEqual([
      ['a', 'A.part1.rar', 'a.part2.rar', 'a.part10.rar'],
      ['photo.jpg', 'photo.jpg'],
    ]);
    expect(groups('b.7z.001', 'b.7z.002')).toEqual([['b', 'b.7z.001', 'b.7z.002']]);
    expect(groups('c.rar', 'c.r00', 'c.r01')).toEqual([['c', 'c.r00', 'c.r01', 'c.rar']]);
  });
  it('leaves single archives alone', () => {
    expect(groups('a.zip', 'b.rar')).toEqual([['a.zip', 'a.zip'], ['b.rar', 'b.rar']]);
  });
});

describe('names', () => {
  it('never leaves the folder', () => {
    expect(safeName('../../etc/passwd')).toBe('_.._etc_passwd');
    expect(safeName('..')).toBe('download');
    expect(safeName('a\u0000b\\c')).toBe('a_b_c');
    expect(safeFolder('../x/./..//y\\..\\z')).toEqual(['x', 'y', 'z']);
    expect(safeFolder('/etc')).toEqual(['etc']);
  });
  it('shortens long names and keeps the ending', () => {
    const name = safeName(`${'é'.repeat(300)}.part1.rar`);
    expect(Buffer.byteLength(name)).toBeLessThanOrEqual(200);
    expect(name.endsWith('.part1.rar')).toBe(true);
  });
  it('reads names from headers and addresses', () => {
    expect(fileNameFrom(`attachment; filename="x.bin"; filename*=UTF-8''na%C3%AFve.bin`, 'http://a/b')).toBe('naïve.bin');
    expect(fileNameFrom('attachment; filename="a \\"b\\".zip"', 'http://a/b')).toBe('a _b_.zip');
    expect(fileNameFrom(undefined, 'http://a/some%20file.zip?x=1')).toBe('some file.zip');
    expect(fileNameFrom(undefined, 'http://a/%zz')).toBe('%zz');
  });
  it('finds links in any text', () => {
    expect(extractLinks('see http://a.b/c, <https://d.e/f> and ftp://no "http://a.b/c,"')).toEqual([
      'http://a.b/c,',
      'https://d.e/f',
    ]);
  });
});
