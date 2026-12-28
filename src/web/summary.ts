import type { FileView, PackageView } from '../shared/types.js';
import { bytes, clock, duration } from './format.js';

export type Group = 'Active' | 'Waiting' | 'Done';
export const sum = (files: FileView[], key: 'total' | 'done' | 'speed') => files.reduce((total, file) => total + file[key], 0);

export interface Summary {
  group: Group;
  status: string;
  detail: string;
  attention: boolean;
  running: boolean;
}

/** Says in a few words how a download is doing. */
export function summarize({ files, route, folder, missing, unpack }: PackageView): Summary {
  const count = (status: FileView['status']) => files.filter((file) => file.status === status).length;
  const total = sum(files, 'total');
  const left = total - sum(files, 'done');
  const speed = sum(files, 'speed');
  const base = { attention: false, running: false };
  if (count('done') === files.length) {
    if (missing) return { ...base, attention: true, group: 'Waiting', status: missing, detail: 'Add its link to go on' };
    switch (unpack.status) {
      case 'pending':
        return { ...base, group: 'Active', status: 'Unpacking soon', detail: 'Waiting for its turn' };
      case 'running':
        return { ...base, group: 'Active', status: `Unpacking, ${unpack.progress}%`, detail: `In ${folder}` };
      case 'password':
        return { ...base, attention: true, group: 'Waiting', status: 'Needs a password', detail: 'None of your saved ones fit' };
      case 'failed':
        return { ...base, attention: true, group: 'Waiting', status: 'Not unpacked', detail: unpack.error ?? '' };
      default:
        return { ...base, group: 'Done', status: unpack.status === 'done' ? 'Done, unpacked' : 'Done', detail: `In ${folder}` };
    }
  }
  if (count('active')) {
    const known = files.every((file) => file.total > 0);
    const detail = speed && known ? `About ${duration(left / speed)} left` : `${count('active')} running`;
    return { ...base, running: true, group: 'Active', status: speed ? `${bytes(speed)}/s` : 'Connecting', detail };
  }
  if (count('preparing')) return { ...base, running: true, group: 'Active', status: 'Getting the link', detail: 'Asking the site for the file' };
  const locked = files.find((file) => file.status === 'password');
  if (locked) return { ...base, attention: true, group: 'Waiting', status: 'Link needs a password', detail: locked.error ?? '' };
  if (count('captcha')) {
    const many = count('captcha') > 1 ? `${count('captcha')} files` : 'The site';
    return { ...base, attention: true, group: 'Waiting', status: 'Solve a captcha', detail: `${many} ${count('captcha') > 1 ? 'wait' : 'waits'} for you` };
  }
  if (count('waiting_route')) {
    return { ...base, attention: true, running: true, group: 'Waiting', status: `${route} is down`, detail: 'Goes on when it is back' };
  }
  const later = files.find((file) => file.status === 'waiting_site');
  if (later) {
    return { ...base, running: true, group: 'Waiting', status: later.error ?? 'The site wants a break', detail: `Tries again at ${clock(later.retryAt!)}` };
  }
  if (count('queued')) return { ...base, running: true, group: 'Waiting', status: 'Queued', detail: 'Waiting for a free place' };
  if (count('failed')) {
    const error = files.find((file) => file.status === 'failed')?.error ?? '';
    return { ...base, attention: true, group: 'Waiting', status: count('failed') > 1 ? `${count('failed')} files failed` : 'Failed', detail: error };
  }
  return { ...base, group: 'Waiting', status: 'Paused', detail: 'Resumes where it stopped' };
}

export function fileStatus(file: FileView): string {
  const percent = file.total ? `${Math.floor((file.done / file.total) * 100)}%` : '';
  switch (file.status) {
    case 'done':
      return 'Done';
    case 'active':
      return [percent, file.connections === 1 ? '1 connection' : `${file.connections} connections`].filter(Boolean).join(', ');
    case 'paused':
      return percent ? `Paused at ${percent}` : 'Paused';
    case 'waiting_route':
      return 'Waiting for the route';
    case 'preparing':
      return 'Getting the link';
    case 'password':
      return file.error ?? 'Needs its password';
    case 'captcha':
      return 'Needs a captcha';
    case 'waiting_site':
      return `${file.error}. Tries again at ${clock(file.retryAt!)}`;
    case 'failed':
      return file.error ?? 'Failed';
    default:
      return 'Queued';
  }
}

export const hostOf = (url: string) => new URL(url).hostname.replace(/^www\./, '');
