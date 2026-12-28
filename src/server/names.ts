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
