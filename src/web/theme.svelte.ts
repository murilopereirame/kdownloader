import { MediaQuery } from 'svelte/reactivity';

export type Theme = 'light' | 'dark' | 'system';

const KEY = 'kd-theme';
const system = new MediaQuery('(prefers-color-scheme: dark)');
const saved = localStorage.getItem(KEY);
let chosen = $state<Theme>(saved === 'light' || saved === 'dark' ? saved : 'system');

/** The look of the page. Kept in this browser, because one person can want it different on each device. */
export const theme = {
  get chosen() {
    return chosen;
  },
  set chosen(value: Theme) {
    chosen = value;
    if (value === 'system') localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, value);
  },
  get dark() {
    return chosen === 'system' ? system.current : chosen === 'dark';
  },
};
