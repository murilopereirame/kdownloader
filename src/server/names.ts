const PART_PATTERNS = [
  /^(.+)\.part\d+\.rar$/i,
  /^(.+)\.(?:7z|zip|rar|tar|tar\.gz|tgz)\.\d{2,}$/i,
  /^(.+)\.[rz]\d{2,}$/i,
];

/** Name shared by all parts of a split archive, or null when the file isn't a part. */
export function partStem(name: string): string | null {
  for (const pattern of PART_PATTERNS) {
    const match = pattern.exec(name);
    if (match) return match[1]!;
  }
  return null;
}

export interface Group<T> {
  name: string;
  items: T[];
}

/** Groups the parts of each split archive. Every other file stays on its own. */
export function groupParts<T extends { name: string }>(items: T[]): Group<T>[] {
  const sets = new Map<string, Group<T>>();
  for (const item of items) {
    const stem = partStem(item.name);
    if (stem && !sets.has(stem.toLowerCase())) sets.set(stem.toLowerCase(), { name: stem, items: [] });
  }
  const groups: Group<T>[] = [];
  for (const item of items) {
    // Old-style sets start with "name.rar" or "name.zip" and go on with ".r00" or ".z01".
    const stem = partStem(item.name) ?? /^(.+)\.(?:rar|zip)$/i.exec(item.name)?.[1];
    const set = stem ? sets.get(stem.toLowerCase()) : undefined;
    if (!set) {
      groups.push({ name: item.name, items: [item] });
      continue;
    }
    if (set.items.length === 0) groups.push(set);
    set.items.push(item);
  }
  for (const group of groups) {
    group.items.sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }));
  }
  return groups;
}

/** Makes one safe path segment out of a name that came from a website or a person. */
export function safeName(name: string, fallback = 'download'): string {
  const cleaned = name
    .normalize('NFC')
    .replace(/[\u0000-\u001f\u007f<>:"/\\|?*]/g, '_')
    .replace(/^[.\s]+|[.\s]+$/g, '');
  if (!cleaned) return fallback;
  if (Buffer.byteLength(cleaned) <= 200) return cleaned;
  const ext = /\.[A-Za-z0-9.]{1,16}$/.exec(cleaned)?.[0] ?? '';
  let base = cleaned.slice(0, cleaned.length - ext.length);
  while (Buffer.byteLength(base + ext) > 200) base = Array.from(base).slice(0, -1).join('');
  return base + ext;
}

/** Turns "movies/2026" into safe segments, so a folder can never leave its root. */
export function safeFolder(folder: string): string[] {
  return folder
    .split(/[/\\]+/)
    .filter((part) => part && !/^\.+$/.test(part.trim()))
    .map((part) => safeName(part, 'folder'));
}

export function extractLinks(text: string): string[] {
  const links = new Set<string>();
  for (const match of text.matchAll(/https?:\/\/[^\s<>"']+/gi)) {
    try {
      links.add(new URL(match[0]).href);
    } catch {
      // Not a valid address after all.
    }
  }
  return [...links];
}
