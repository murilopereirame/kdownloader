import { type FormEvent, useCallback, useEffect, useState } from 'react';
import type { SessionView } from '../shared/types.js';
import { AddLinks } from './AddLinks.js';
import { api, session, useAction } from './api.js';
import { Downloads } from './Downloads.js';
import { SettingsPage } from './Settings.js';
import { Icon, IconButton, type IconName, Problem } from './ui.js';

const PAGES: { path: string; name: string; icon: IconName }[] = [
  { path: '#/', name: 'Downloads', icon: 'downloads' },
  { path: '#/add', name: 'Add links', icon: 'plus' },
  { path: '#/settings', name: 'Settings', icon: 'settings' },
];

function usePage(): string {
  const [hash, setHash] = useState(location.hash);
  useEffect(() => {
    const update = () => setHash(location.hash);
    addEventListener('hashchange', update);
    return () => removeEventListener('hashchange', update);
  }, []);
  return PAGES.some((page) => page.path === hash) ? hash : '#/';
}

function SignIn({ setup, onDone }: { setup: boolean; onDone: () => Promise<void> }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const { busy, error, run } = useAction();
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void run(async () => {
      await api('POST', setup ? '/setup' : '/login', { username, password });
      await onDone();
    });
  };
  return (
    <main className="sign-in">
      <form onSubmit={submit}>
        <h1>KDownloader</h1>
        <p className="muted">
          {setup ? 'Create the first account. It can add other people later.' : 'Sign in to see your downloads.'}
        </p>
        <label>
          Name
          <input value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" autoCapitalize="none" required autoFocus />
        </label>
        <label>
          Password
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete={setup ? 'new-password' : 'current-password'}
            minLength={setup ? 8 : undefined}
            required
          />
          {setup && <span className="hint">At least 8 characters</span>}
        </label>
        <Problem>{error}</Problem>
        <div className="dialog-actions">
          <IconButton type="submit" icon="signin" label={setup ? 'Create account' : 'Sign in'} kind="primary" disabled={busy} />
        </div>
      </form>
    </main>
  );
}

export function App() {
  const [view, setView] = useState<SessionView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [slim, setSlim] = useState(() => localStorage.getItem('kd-menu') === 'slim');
  const page = usePage();
  const load = useCallback(async () => {
    try {
      setView(await api<SessionView>('GET', '/session'));
      setError(null);
    } catch (cause) {
      setError((cause as Error).message);
    }
  }, []);
  useEffect(() => {
    session.onSignedOut = () => void load();
    void load();
  }, [load]);

  if (!view) return <main className="sign-in">{error && <Problem>{error}</Problem>}</main>;
  if (!view.user) return <SignIn setup={view.setup} onDone={load} />;

  const toggle = () => {
    localStorage.setItem('kd-menu', slim ? 'open' : 'slim');
    setSlim(!slim);
  };
  return (
    <div className={slim ? 'shell slim' : 'shell'}>
      <header>
        <div className="brand">
          <span className="wide">KDownloader</span>
          <IconButton icon="menu" label={slim ? 'Expand menu' : 'Collapse menu'} kind="quiet" aria-expanded={!slim} onClick={toggle} />
        </div>
        <nav aria-label="Main">
          {PAGES.map(({ path, name, icon }) => (
            <a key={path} href={path} title={name} aria-label={name} aria-current={path === page ? 'page' : undefined}>
              <Icon name={icon} />
              <span className="wide">{name}</span>
            </a>
          ))}
        </nav>
        <div className="account">
          <span className="wide">{view.user.username}</span>
          <IconButton icon="signout" label="Sign out" kind="quiet" onClick={() => void api('POST', '/logout').then(load, load)} />
        </div>
      </header>
      <main>
        {page === '#/' && <Downloads />}
        {page === '#/add' && <AddLinks user={view.user} />}
        {page === '#/settings' && <SettingsPage user={view.user} />}
      </main>
    </div>
  );
}
