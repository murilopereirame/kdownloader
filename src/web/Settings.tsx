import { type ReactNode, useEffect, useState } from 'react';
import type { Role, RouteView, SessionView, Settings, SiteRule, UserView } from '../shared/types.js';
import { api, useAction, useLoad } from './api.js';
import { Dialog, IconButton, Problem } from './ui.js';

const KINDS = { direct: 'No proxy', http: 'HTTP proxy', socks5: 'SOCKS5 proxy', vpn: 'VPN' };

function Section({ title, about, actions, error, children }: { title: string; about: string; actions?: ReactNode; error?: string | null; children: ReactNode }) {
  return (
    <section className="stack">
      <div className="section-title">
        <div className="grow">
          <h2>{title}</h2>
          <p className="muted">{about}</p>
        </div>
        {actions}
      </div>
      <Problem>{error}</Problem>
      {children}
    </section>
  );
}

function RouteDialog({ onClose, onDone }: { onClose: () => void; onDone: () => Promise<void> }) {
  const [form, setForm] = useState({ name: '', type: 'http', host: '', port: '', username: '', password: '' });
  const { busy, error, run } = useAction();
  const set = (key: keyof typeof form) => (event: { target: { value: string } }) => setForm({ ...form, [key]: event.target.value });
  const save = () =>
    void run(async () => {
      await api('POST', '/routes', { ...form, host: form.host.trim(), port: Number(form.port) });
      await onDone();
      onClose();
    });
  return (
    <Dialog title="Add a proxy" onClose={onClose} onSubmit={save} submit={{ icon: 'check', label: 'Save proxy' }} busy={busy} error={error}>
      <label>
        Name
        <input value={form.name} onChange={set('name')} maxLength={60} required autoFocus />
      </label>
      <label>
        Type
        <select value={form.type} onChange={set('type')}>
          <option value="http">HTTP</option>
          <option value="socks5">SOCKS5</option>
        </select>
      </label>
      <div className="pair">
        <label className="grow">
          Address
          <input value={form.host} onChange={set('host')} placeholder="proxy.example.com" autoCapitalize="none" required />
        </label>
        <label>
          Port
          <input value={form.port} onChange={set('port')} inputMode="numeric" pattern="[0-9]+" size={6} required />
        </label>
      </div>
      <div className="pair">
        <label className="grow">
          User, if any
          <input value={form.username} onChange={set('username')} autoComplete="off" autoCapitalize="none" />
        </label>
        <label className="grow">
          Password, if any
          <input type="password" value={form.password} onChange={set('password')} autoComplete="new-password" />
        </label>
      </div>
      <p className="hint">A VPN is set up in docker-compose. The README shows how.</p>
    </Dialog>
  );
}

function RenameDialog({ route, onClose, onDone }: { route: RouteView; onClose: () => void; onDone: () => Promise<void> }) {
  const [name, setName] = useState(route.name);
  const { busy, error, run } = useAction();
  const save = () =>
    void run(async () => {
      await api('PATCH', `/routes/${route.id}`, { name });
      await onDone();
      onClose();
    });
  return (
    <Dialog title={`Rename ${route.name}`} onClose={onClose} onSubmit={save} submit={{ icon: 'check', label: 'Save name' }} busy={busy} error={error}>
      <label>
        Name
        <input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} required autoFocus />
      </label>
    </Dialog>
  );
}

function RouteState({ route }: { route: RouteView }) {
  if (!route.available) return <span className="attention">Not set in docker-compose any more</span>;
  if (route.checkError) return <span className="attention">{route.checkError}</span>;
  if (route.sameAsDirect) return <span className="attention">Works, but sites still see your normal address</span>;
  return <>{route.checkedAt ? 'Working' : 'Not checked yet'}</>;
}

function Routes({ routes, reload, loadError }: { routes: RouteView[]; reload: () => Promise<void>; loadError: string | null }) {
  const [adding, setAdding] = useState(false);
  const [renaming, setRenaming] = useState<RouteView | null>(null);
  const { busy, error, run } = useAction();
  return (
    <Section
      title="Routes"
      about="How downloads reach the internet. If a proxy or VPN drops, its downloads pause instead of switching to your normal connection."
      error={loadError ?? error}
      actions={
        <>
          <IconButton icon="refresh" label="Check all routes" disabled={busy} onClick={() => void run(async () => { await api('POST', '/routes/check'); await reload(); })} />
          <IconButton icon="plus" label="Add a proxy" onClick={() => setAdding(true)} />
        </>
      }
    >
      <div className="panel scroll">
        <table>
          <thead>
            <tr>
              <th scope="col">Name</th>
              <th scope="col">Type</th>
              <th scope="col">Sites see</th>
              <th scope="col">State</th>
              <th scope="col"><span className="hidden">Actions</span></th>
            </tr>
          </thead>
          <tbody>
            {routes.map((route) => (
              <tr key={route.id}>
                <th scope="row">{route.name}</th>
                <td>
                  {KINDS[route.type]}
                  {route.host && <small>{route.host}:{route.port}</small>}
                </td>
                <td>
                  {route.location ?? route.exitIp ?? 'Unknown'}
                  {route.location && <small>{route.exitIp}</small>}
                </td>
                <td><RouteState route={route} /></td>
                <td>
                  <div className="cell-actions">
                    <IconButton icon="edit" label={`Rename ${route.name}`} onClick={() => setRenaming(route)} />
                    {route.type !== 'direct' && !(route.managed && route.available) && (
                      <IconButton
                        icon="trash"
                        label={`Remove ${route.name}`}
                        disabled={busy}
                        onClick={() => void run(async () => { await api('DELETE', `/routes/${route.id}`); await reload(); })}
                      />
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {adding && <RouteDialog onClose={() => setAdding(false)} onDone={reload} />}
      {renaming && <RenameDialog route={renaming} onClose={() => setRenaming(null)} onDone={reload} />}
    </Section>
  );
}

function SiteDialog({ routes, onClose, onDone }: { routes: RouteView[]; onClose: () => void; onDone: () => Promise<void> }) {
  const [host, setHost] = useState('');
  const [routeId, setRouteId] = useState(routes[0]?.id ?? 1);
  const { busy, error, run } = useAction();
  const save = () =>
    void run(async () => {
      const typed = host.trim();
      const name = URL.canParse(typed) ? new URL(typed).hostname : typed;
      await api('PUT', '/sites', { host: name, routeId });
      await onDone();
      onClose();
    });
  return (
    <Dialog title="Set a route for a site" onClose={onClose} onSubmit={save} submit={{ icon: 'check', label: 'Save site' }} busy={busy} error={error}>
      <label>
        Site
        <input value={host} onChange={(e) => setHost(e.target.value)} placeholder="example.com" autoCapitalize="none" required autoFocus />
      </label>
      <label>
        Route
        <select value={routeId} onChange={(e) => setRouteId(Number(e.target.value))}>
          {routes.map((route) => <option key={route.id} value={route.id}>{route.name}</option>)}
        </select>
      </label>
    </Dialog>
  );
}

function Sites({ routes }: { routes: RouteView[] }) {
  const { data, error: loadError, reload } = useLoad<SiteRule[]>('/sites');
  const [adding, setAdding] = useState(false);
  const { busy, error, run } = useAction();
  return (
    <Section
      title="Sites"
      about="Give a site its own route. Every other site uses your normal connection unless you pick a route for the download."
      error={loadError ?? error}
      actions={<IconButton icon="plus" label="Set a route for a site" onClick={() => setAdding(true)} />}
    >
      <div className="panel scroll">
        {data?.length ? (
          <table>
            <thead>
              <tr>
                <th scope="col">Site</th>
                <th scope="col">Route</th>
                <th scope="col"><span className="hidden">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              {data.map((site) => (
                <tr key={site.host}>
                  <th scope="row">{site.host}</th>
                  <td>{routes.find((route) => route.id === site.routeId)?.name}</td>
                  <td>
                    <div className="cell-actions">
                      <IconButton
                        icon="trash"
                        label={`Remove ${site.host}`}
                        disabled={busy}
                        onClick={() => void run(async () => { await api('DELETE', `/sites/${site.host}`); await reload(); })}
                      />
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="empty">No site has its own route.</p>
        )}
      </div>
      {adding && <SiteDialog routes={routes.filter((route) => route.available)} onClose={() => setAdding(false)} onDone={reload} />}
    </Section>
  );
}

function PersonDialog({ onClose, onDone }: { onClose: () => void; onDone: () => Promise<void> }) {
  const [form, setForm] = useState<{ username: string; password: string; role: Role }>({ username: '', password: '', role: 'user' });
  const { busy, error, run } = useAction();
  const save = () =>
    void run(async () => {
      await api('POST', '/users', form);
      await onDone();
      onClose();
    });
  return (
    <Dialog title="Add a person" onClose={onClose} onSubmit={save} submit={{ icon: 'check', label: 'Save person' }} busy={busy} error={error}>
      <label>
        Name
        <input value={form.username} onChange={(e) => setForm({ ...form, username: e.target.value })} autoComplete="off" autoCapitalize="none" required autoFocus />
      </label>
      <label>
        Password
        <input type="password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} autoComplete="new-password" minLength={8} required />
        <span className="hint">At least 8 characters</span>
      </label>
      <label className="tick">
        <input type="checkbox" checked={form.role === 'admin'} onChange={(e) => setForm({ ...form, role: e.target.checked ? 'admin' : 'user' })} />
        Can change settings and add people
      </label>
    </Dialog>
  );
}

function RemovePersonDialog({ person, onClose, onDone }: { person: UserView; onClose: () => void; onDone: () => Promise<void> }) {
  const { busy, error, run } = useAction();
  const remove = () =>
    void run(async () => {
      await api('DELETE', `/users/${person.id}`);
      await onDone();
      onClose();
    });
  return (
    <Dialog title={`Remove ${person.username}?`} onClose={onClose} onSubmit={remove} submit={{ icon: 'trash', label: 'Remove', kind: 'danger' }} busy={busy} error={error}>
      <p>Their downloads stop and their list is deleted. Their files stay on disk.</p>
    </Dialog>
  );
}

function People({ me }: { me: number }) {
  const { data, error, reload } = useLoad<UserView[]>('/users');
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<UserView | null>(null);
  return (
    <Section
      title="People"
      about="Each person has their own list, folder and password."
      error={error}
      actions={<IconButton icon="plus" label="Add a person" onClick={() => setAdding(true)} />}
    >
      <div className="panel scroll">
        <table>
          <thead>
            <tr>
              <th scope="col">Name</th>
              <th scope="col">Role</th>
              <th scope="col">Folder</th>
              <th scope="col">Downloads</th>
              <th scope="col"><span className="hidden">Actions</span></th>
            </tr>
          </thead>
          <tbody>
            {data?.map((person) => (
              <tr key={person.id}>
                <th scope="row">{person.username}</th>
                <td>{person.role === 'admin' ? 'Admin' : 'Own list only'}</td>
                <td>/downloads/{person.username.toLowerCase()}</td>
                <td>{person.downloads}</td>
                <td>
                  <div className="cell-actions">
                    {person.id !== me && <IconButton icon="trash" label={`Remove ${person.username}`} onClick={() => setRemoving(person)} />}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {adding && <PersonDialog onClose={() => setAdding(false)} onDone={reload} />}
      {removing && <RemovePersonDialog person={removing} onClose={() => setRemoving(null)} onDone={reload} />}
    </Section>
  );
}

function Speed() {
  const { data, error: loadError } = useLoad<Settings>('/settings');
  const [form, setForm] = useState({ maxActive: '', connections: '' });
  const [saved, setSaved] = useState(false);
  const { busy, error, run } = useAction();
  useEffect(() => {
    if (data) setForm({ maxActive: String(data.maxActive), connections: String(data.connections) });
  }, [data]);
  const change = (key: keyof typeof form) => (event: { target: { value: string } }) => {
    setForm({ ...form, [key]: event.target.value });
    setSaved(false);
  };
  return (
    <Section title="Speed" about="More connections can be faster, but some sites block people who open too many." error={loadError ?? error}>
      <form
        className="panel pair padded"
        onSubmit={(event) => {
          event.preventDefault();
          void run(() => api('PUT', '/settings', { maxActive: Number(form.maxActive), connections: Number(form.connections) })).then(setSaved);
        }}
      >
        <label>
          Files at once
          <input type="number" min={1} max={20} value={form.maxActive} onChange={change('maxActive')} required />
        </label>
        <label>
          Connections per file
          <input type="number" min={1} max={16} value={form.connections} onChange={change('connections')} required />
        </label>
        <IconButton type="submit" icon="check" label="Save speed settings" kind="primary" disabled={busy || !data} />
        <span className="muted" role="status">{saved && 'Saved'}</span>
      </form>
    </Section>
  );
}

function Password() {
  const [password, setPassword] = useState('');
  const [saved, setSaved] = useState(false);
  const { busy, error, run } = useAction();
  return (
    <Section title="Your password" about="Changing it signs you out everywhere else." error={error}>
      <form
        className="panel pair padded"
        onSubmit={(event) => {
          event.preventDefault();
          void run(() => api('PUT', '/password', { password })).then((ok) => {
            setSaved(ok);
            if (ok) setPassword('');
          });
        }}
      >
        <label>
          New password
          <input
            type="password"
            value={password}
            onChange={(e) => {
              setPassword(e.target.value);
              setSaved(false);
            }}
            autoComplete="new-password"
            minLength={8}
            required
          />
        </label>
        <IconButton type="submit" icon="check" label="Save password" kind="primary" disabled={busy} />
        <span className="muted" role="status">{saved && 'Saved'}</span>
      </form>
    </Section>
  );
}

function ArchivePasswords() {
  const { data, error: loadError } = useLoad<string[]>('/passwords');
  const [text, setText] = useState('');
  const [saved, setSaved] = useState(false);
  const { busy, error, run } = useAction();
  useEffect(() => {
    if (data) setText(data.join('\n'));
  }, [data]);
  return (
    <Section
      title="Archive passwords"
      about="Tried one after the other when an archive is locked. A password that worked is added by itself."
      error={loadError ?? error}
    >
      <form
        className="panel pair padded"
        onSubmit={(event) => {
          event.preventDefault();
          const passwords = text.split('\n').map((line) => line.replace(/\r$/, '')).filter(Boolean);
          void run(() => api('PUT', '/passwords', { passwords })).then(setSaved);
        }}
      >
        <label className="grow">
          One on each line
          <textarea
            rows={4}
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              setSaved(false);
            }}
            autoCapitalize="none"
            spellCheck={false}
          />
        </label>
        <IconButton type="submit" icon="check" label="Save archive passwords" kind="primary" disabled={busy || !data} />
        <span className="muted" role="status">{saved && 'Saved'}</span>
      </form>
    </Section>
  );
}

function AdminSettings({ me }: { me: number }) {
  const { data: routes, error, reload } = useLoad<RouteView[]>('/routes');
  return (
    <>
      <Routes routes={routes ?? []} reload={reload} loadError={error} />
      <Sites routes={routes ?? []} />
      <People me={me} />
      <Speed />
    </>
  );
}

export function SettingsPage({ user }: { user: NonNullable<SessionView['user']> }) {
  return (
    <>
      <h1>Settings</h1>
      {user.role === 'admin' && <AdminSettings me={user.id} />}
      <ArchivePasswords />
      <Password />
    </>
  );
}
