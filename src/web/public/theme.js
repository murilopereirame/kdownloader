// Runs before the page is drawn, so a dark page doesn't flash white. theme.svelte.ts takes over from here.
const saved = localStorage.getItem('kd-theme');
const dark = saved ? saved === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
document.documentElement.classList.toggle('dark', dark);
