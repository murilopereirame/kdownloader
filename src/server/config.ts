import path from 'node:path';

export interface VpnConfig {
  key: string;
  url: string;
  name: string | null;
}

export interface Config {
  dataDir: string;
  downloadsDir: string;
  webDir: string | null;
  port: number;
  host: string;
  /** Returns JSON with "ip", and optionally "city" and "country". Called through each route. */
  ipCheckUrl: string;
  vpns: VpnConfig[];
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const vpns = Object.keys(env)
    .filter((key) => /^VPN_\d+$/.test(key) && env[key])
    .sort((a, b) => Number(a.slice(4)) - Number(b.slice(4)))
    .map((key) => ({ key, url: env[key]!, name: env[`${key}_NAME`] || null }));
  return {
    dataDir: path.resolve(env.KD_DATA ?? '/data'),
    downloadsDir: path.resolve(env.KD_DOWNLOADS ?? '/downloads'),
    webDir: path.resolve(import.meta.dirname, '../web'),
    port: Number(env.PORT ?? 8080),
    host: env.HOST ?? '0.0.0.0',
    ipCheckUrl: env.IP_CHECK_URL ?? 'https://ipinfo.io/json',
    vpns,
  };
}
