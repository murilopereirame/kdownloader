export type FileStatus =
  | 'queued'
  /** Getting the direct link from the site's page. */
  | 'preparing'
  | 'active'
  | 'paused'
  | 'waiting_route'
  /** The site wants a break. `retryAt` says when it goes on. */
  | 'waiting_site'
  /** Somebody has to solve a captcha. */
  | 'captcha'
  /** The link has a password that nobody gave, or that was wrong. */
  | 'password'
  | 'failed'
  | 'done';
export type RouteType = 'direct' | 'http' | 'socks5' | 'vpn';
export type Role = 'admin' | 'user';

export type UnpackStatus =
  /** Not asked for, or not an archive. */
  | 'none'
  /** Starts when every file is there. */
  | 'pending'
  | 'running'
  | 'done'
  | 'failed'
  /** Every known password was wrong. */
  | 'password';

export interface FileView {
  id: number;
  name: string;
  url: string;
  status: FileStatus;
  error: string | null;
  /** When a file that waits for its site goes on, in ms. */
  retryAt: number | null;
  total: number;
  done: number;
  speed: number;
  connections: number;
}

export interface PackageView {
  id: number;
  name: string;
  folder: string;
  route: string;
  /** Whether there is an archive that can be unpacked. */
  archive: boolean;
  /** Says which parts are missing, or null. */
  missing: string | null;
  unpack: { status: UnpackStatus; progress: number; error: string | null };
  files: FileView[];
}

export interface DownloadsView {
  packages: PackageView[];
  freeBytes: number;
}

export interface RouteView {
  id: number;
  name: string;
  type: RouteType;
  host: string | null;
  port: number | null;
  username: string | null;
  hasPassword: boolean;
  /** Set in docker-compose, so its address can't be edited or deleted in the app. */
  managed: boolean;
  /** False when a route from docker-compose is no longer configured. */
  available: boolean;
  exitIp: string | null;
  location: string | null;
  checkedAt: number | null;
  checkError: string | null;
  /** The route is up, but websites see the same address as without it. */
  sameAsDirect: boolean;
}

export interface CheckedLink {
  url: string;
  host: string;
  name: string;
  size: number;
  package: string;
  routeId: number;
  error: string | null;
  /** Whether the link asks for a password. */
  locked: boolean;
  /** Whether the name is made up, because the site only tells it when the download starts. */
  unnamed: boolean;
}

export interface UserView {
  id: number;
  username: string;
  role: Role;
  downloads: number;
}

export interface SiteRule {
  host: string;
  routeId: number;
}

export interface Settings {
  maxActive: number;
  connections: number;
}

export interface SessionView {
  setup: boolean;
  user: { id: number; username: string; role: Role } | null;
}

/** What a person does on a page in the captcha browser. Positions are in pixels of the picture. */
export type PageInput =
  | { type: 'move' | 'down' | 'up' | 'wheelUp' | 'wheelDown'; x: number; y: number }
  | { type: 'text'; text: string }
  | { type: 'key'; key: string };

export const WEBHOOK_EVENTS = ['captcha', 'password', 'finished', 'failed'] as const;
export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];

/** What can stand between {{ and }} in the headers and the body of a webhook. */
export const WEBHOOK_VALUES = ['event', 'title', 'message', 'name', 'file', 'site', 'error', 'folder', 'size', 'bytes', 'time'] as const;

export interface WebhookInput {
  name: string;
  url: string;
  headers: { name: string; value: string }[];
  body: string;
  events: WebhookEvent[];
  enabled: boolean;
}

export interface WebhookView extends WebhookInput {
  id: number;
  /** When it was last sent, in ms. */
  lastAt: number | null;
  /** What went wrong then, or null. */
  lastError: string | null;
}
