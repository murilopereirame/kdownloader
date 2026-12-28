import type { RouteType } from '../shared/types.js';

export { bytes } from '../shared/format.js';

export function duration(seconds: number): string {
  if (seconds < 60) return `${Math.max(1, Math.round(seconds))} s`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours} h ${minutes % 60} min`;
  return `${Math.round(hours / 24)} days`;
}

export const clock = (time: number) => new Date(time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

export const dateTime = (time: number) => new Date(time).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });

export const KINDS: Record<RouteType, string> = { direct: 'No proxy', http: 'HTTP proxy', socks5: 'SOCKS5 proxy', vpn: 'VPN' };
