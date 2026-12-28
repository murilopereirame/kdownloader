/** Understands the names of split archives. Used by the server and the web page. */

export interface Part {
  /** Name shared by every part. */
  stem: string;
  /** Parts of the same archive share this, so "a.part1.rar" and "a.7z.001" don't mix. */
  kind: string;
  /** Position in the set. 0 is the file that comes on top of the numbered ones, like "a.rar" next to "a.r00". */
  number: number;
}

export function partOf(name: string): Part | null {
  let match = /^(.+)\.part(\d+)\.rar$/i.exec(name);
  if (match) return { stem: match[1]!, kind: 'part', number: Number(match[2]) };
  match = /^(.+)\.(7z|zip|rar|tar|tar\.gz|tgz)\.(\d{2,})$/i.exec(name);
  if (match) return { stem: match[1]!, kind: match[2]!.toLowerCase(), number: Number(match[3]) };
  match = /^(.+)\.([rs])(\d{2})$/i.exec(name);
  if (match) return { stem: match[1]!, kind: 'r', number: Number(match[3]) + (match[2]!.toLowerCase() === 's' ? 101 : 1) };
  match = /^(.+)\.z(\d{2,})$/i.exec(name);
  if (match) return { stem: match[1]!, kind: 'z', number: Number(match[2]) };
  return null;
}

/** The first or last file of an old-style set looks like a normal archive. */
function headOf(name: string): Part | null {
  const match = /^(.+)\.(rar|zip)$/i.exec(name);
  return match && { stem: match[1]!, kind: match[2]!.toLowerCase() === 'rar' ? 'r' : 'z', number: 0 };
}

const keyOf = (part: Part) => `${part.kind}\n${part.stem.toLowerCase()}`;

export interface Group<T> {
  name: string;
  items: T[];
}

/**
 * Groups the parts of each split archive. Every other file stays on its own.
 * Files without a real name yet stay together, because they may well be parts of one archive.
 */
export function groupParts<T extends { name: string; unnamed?: boolean }>(items: T[]): Group<T>[] {
  const sets = new Map<string, Group<T>>();
  for (const { name } of items) {
    const part = partOf(name);
    if (part && !sets.has(keyOf(part))) sets.set(keyOf(part), { name: part.stem, items: [] });
  }
  const groups: Group<T>[] = [];
  const unnamed = items.filter((item) => item.unnamed);
  if (unnamed.length > 1) groups.push({ name: `${unnamed.length} locked files`, items: unnamed });
  for (const item of items) {
    if (item.unnamed && unnamed.length > 1) continue;
    const part = partOf(item.name) ?? headOf(item.name);
    const set = part ? sets.get(keyOf(part)) : undefined;
    if (!set) {
      groups.push({ name: item.name, items: [item] });
      continue;
    }
    if (!set.items.length) groups.push(set);
    set.items.push(item);
  }
  for (const group of groups) {
    group.items.sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }));
  }
  return groups;
}

/** Whether a file belongs to the same split archive as the others. */
export function belongsTo(name: string, others: string[]): boolean {
  const set = others.map(partOf).find((part) => part);
  const part = partOf(name) ?? headOf(name);
  return !!set && !!part && keyOf(part) === keyOf(set);
}

/** Says which parts can't be there yet, going by the numbers. Null when there is no gap. */
export function missingParts(names: string[]): string | null {
  const parts = names.map((name) => partOf(name) ?? headOf(name)).filter((part) => part !== null);
  const kind = names.map(partOf).find((part) => part)?.kind;
  if (!kind) return null;
  const have = new Set(parts.filter((part) => part.kind === kind).map((part) => part.number));
  // A set named "part1" always has a second part, or its name would not have a number.
  const last = Math.max(...have, kind === 'part' ? 2 : 1);
  const old = kind === 'r' || kind === 'z';
  const missing: string[] = [];
  if (old && !have.has(0)) missing.push(kind === 'r' ? '.rar' : '.zip');
  for (let n = 1; n <= last; n++) {
    if (have.has(n)) continue;
    if (kind === 'z') missing.push(`.z${String(n).padStart(2, '0')}`);
    else if (kind === 'r') missing.push(n > 100 ? `.s${String(n - 101).padStart(2, '0')}` : `.r${String(n - 1).padStart(2, '0')}`);
    else missing.push(String(n));
  }
  if (!missing.length) return null;
  if (missing.length > 3) return `${missing.length} parts are missing`;
  const list = missing.length > 1 ? `${missing.slice(0, -1).join(', ')} and ${missing.at(-1)}` : missing[0];
  return `${missing.length > 1 ? 'Parts' : 'Part'} ${list} ${missing.length > 1 ? 'are' : 'is'} missing`;
}

/** All parts but the last are the same size, so a full-size last part suggests that more should follow. */
export function mayMissLast(files: { name: string; size: number }[]): boolean {
  if (files.length < 2 || missingParts(files.map((file) => file.name))) return false;
  const numbered = files.filter((file) => (partOf(file.name)?.number ?? 0) > 0);
  // The ".zip" of an old-style set is its last part, so nothing can follow it.
  if (numbered.length < 2 || numbered.some((file) => partOf(file.name)!.kind === 'z')) return false;
  return numbered[0]!.size > 0 && files.every((file) => file.size === numbered[0]!.size);
}

/** The file to open to unpack everything, or null when the files are not an archive. */
export function archiveOf(names: string[]): string | null {
  const parts = names.flatMap((name) => {
    const part = partOf(name) ?? headOf(name);
    return part ? [{ ...part, name }] : [];
  });
  const head = parts.find((part) => part.number === 0);
  if (head) return head.name;
  const first = parts.find((part) => part.number === 1 && !part.kind.startsWith('t') && part.kind !== 'r' && part.kind !== 'z');
  return first?.name ?? names.find((name) => /\.(?:7z)$/i.test(name)) ?? null;
}
