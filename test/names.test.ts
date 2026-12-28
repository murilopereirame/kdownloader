import { describe, expect, it } from 'vitest';
import { extractLinks, safeFolder, safeName } from '../src/server/names.js';
import { fileNameFrom } from '../src/server/probe.js';
import { archiveOf, belongsTo, groupParts, mayMissLast, missingParts } from '../src/shared/parts.js';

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

describe('missing parts', () => {
  it('finds gaps in every kind of set', () => {
    expect(missingParts(['a.part1.rar', 'a.part2.rar'])).toBeNull();
    expect(missingParts(['a.part01.rar', 'a.part03.rar'])).toBe('Part 2 is missing');
    expect(missingParts(['a.part1.rar'])).toBe('Part 2 is missing');
    expect(missingParts(['a.part4.rar', 'a.part2.rar'])).toBe('Parts 1 and 3 are missing');
    expect(missingParts(['a.part9.rar'])).toBe('8 parts are missing');
    expect(missingParts(['a.7z.001', 'a.7z.003'])).toBe('Part 2 is missing');
    expect(missingParts(['a.r00', 'a.r02'])).toBe('Parts .rar and .r01 are missing');
    expect(missingParts(['a.rar', 'a.r00', 'a.r01'])).toBeNull();
    expect(missingParts(['a.z01', 'a.z02'])).toBe('Part .zip is missing');
    expect(missingParts(['a.zip'])).toBeNull();
    expect(missingParts(['photo.jpg'])).toBeNull();
  });
  it('suspects a missing last part when the last one is full', () => {
    const set = (...sizes: number[]) => sizes.map((size, i) => ({ name: `a.part${i + 1}.rar`, size }));
    expect(mayMissLast(set(100, 100))).toBe(true);
    expect(mayMissLast(set(100, 40))).toBe(false);
    expect(mayMissLast(set(0, 0))).toBe(false);
  });
  it('knows which file to open', () => {
    expect(archiveOf(['a.part02.rar', 'a.part01.rar'])).toBe('a.part01.rar');
    expect(archiveOf(['a.r00', 'a.rar'])).toBe('a.rar');
    expect(archiveOf(['a.z01', 'a.zip'])).toBe('a.zip');
    expect(archiveOf(['a.zip.002', 'a.zip.001'])).toBe('a.zip.001');
    expect(archiveOf(['a.7z'])).toBe('a.7z');
    expect(archiveOf(['a.r00', 'a.r01'])).toBeNull();
    expect(archiveOf(['a.iso'])).toBeNull();
    expect(belongsTo('A.rar', ['a.r00'])).toBe(true);
    expect(belongsTo('a.part1.rar', ['a.7z.002'])).toBe(false);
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
