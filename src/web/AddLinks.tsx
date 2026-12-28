import { type FormEvent, useState } from 'react';
import { archiveOf, groupParts, mayMissLast, missingParts } from '../shared/parts.js';
import type { CheckedLink, RouteView, SessionView } from '../shared/types.js';
import { api, useAction, useLoad } from './api.js';
import { bytes } from './format.js';
import { IconButton, PasswordField, Problem } from './ui.js';

const KINDS = { direct: 'No proxy', http: 'HTTP proxy', socks5: 'SOCKS5 proxy', vpn: 'VPN' };

/** A link with the password that was used to check it. */
type Checked = CheckedLink & { linkPassword?: string };

export function AddLinks({ user }: { user: NonNullable<SessionView['user']> }) {
  const { data: routes, error: routesError } = useLoad<RouteView[]>('/routes');
  const [text, setText] = useState('');
  const [folder, setFolder] = useState('');
  const [unpack, setUnpack] = useState(true);
  const [deleteArchives, setDeleteArchives] = useState(false);
  const [password, setPassword] = useState('');
  const [routeId, setRouteId] = useState<number | null>(null);
  const [links, setLinks] = useState<Checked[] | null>(null);
  const [linkPassword, setLinkPassword] = useState('');
  const check = useAction();
  const add = useAction();

  // The check already went through a route, so its answers only count for that one.
  const pickRoute = (id: number | null) => {
    setRouteId(id);
    setLinks(null);
  };
  const runCheck = (event: FormEvent) => {
    event.preventDefault();
    setLinks(null);
    void check.run(async () => setLinks(await api<CheckedLink[]>('POST', '/check', { text, routeId })));
  };
  const locked = links?.filter((link) => link.locked && (link.error || !link.linkPassword)) ?? [];
  /** Checks what is still locked again. A folder turns into its files, so the new answers can be more. */
  const unlock = (event: FormEvent) => {
    event.preventDefault();
    void check.run(async () => {
      const answers: Checked[] = [];
      for (const routeId of new Set(locked.map((link) => link.routeId))) {
        const urls = locked.filter((link) => link.routeId === routeId).map((link) => link.url);
        const checked = await api<CheckedLink[]>('POST', '/check', { text: urls.join('\n'), routeId, password: linkPassword });
        answers.push(...checked.map((link) => ({ ...link, linkPassword })));
      }
      setLinks([...links!.filter((link) => !locked.includes(link)), ...answers]);
      setLinkPassword('');
    });
  };
  const good = links?.filter((link) => !link.error) ?? [];
  const start = () =>
    void add.run(async () => {
      const items = good.map(({ url, name, size, routeId, unnamed, locked, linkPassword: used }) => {
        return { url, name, size, routeId, unnamed, linkPassword: locked ? used || linkPassword : '' };
      });
      await api('POST', '/downloads', { folder, items, unpack, password, deleteArchives: unpack && deleteArchives });
      location.hash = '#/';
    });
  const routeName = (id: number) => routes?.find((route) => route.id === id)?.name ?? '';
  const chosen = routes?.find((route) => route.id === routeId);
  const groups = [...new Set(good.map((link) => link.routeId))].flatMap((id) =>
    groupParts(good.filter((link) => link.routeId === id)),
  );
  const warnings = groups.flatMap(({ name, items }) => {
    if (items.some((item) => item.unnamed)) return [];
    const missing = missingParts(items.map((item) => item.name));
    if (missing) return [`${name}: ${missing}. You can start now and add it later.`];
    return mayMissLast(items) ? [`${name}: the last part may be missing, because the last one here is as big as the others.`] : [];
  });
  const archives = groups.some(({ items }) => {
    if (items.some((item) => item.unnamed)) return true;
    const names = items.map((item) => item.name);
    return archiveOf(names) ?? missingParts(names);
  });

  return (
    <>
      <div>
        <h1>Add links</h1>
        <p className="muted">Paste links to files. Parts of the same archive are grouped for you.</p>
      </div>
      <form className="stack" onSubmit={runCheck}>
        <label>
          Links
          <textarea
            rows={5}
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              setLinks(null);
            }}
            placeholder="https://"
            required
          />
        </label>
        <fieldset>
          <legend>Download through</legend>
          <Problem>{routesError}</Problem>
          <div className="choices">
            <button type="button" aria-pressed={routeId === null} onClick={() => pickRoute(null)}>
              <strong>Set for each site</strong>
              <span>Direct when a site has none</span>
            </button>
            {routes?.map((route) => (
              <button
                key={route.id}
                type="button"
                aria-pressed={routeId === route.id}
                disabled={!route.available}
                onClick={() => pickRoute(route.id)}
              >
                <strong>{route.name}</strong>
                <span>{route.checkError ? 'Not working right now' : (route.location ?? KINDS[route.type])}</span>
              </button>
            ))}
          </div>
        </fieldset>
        {chosen && chosen.type !== 'direct' && (
          <p className="note">These downloads go through {chosen.name}. If it drops, they pause.</p>
        )}
        <div className="end">
          <Problem>{check.error}</Problem>
          <span className="muted" role="status">{check.busy && 'Checking the links'}</span>
          <IconButton type="submit" icon="search" label="Check links" kind={links ? 'plain' : 'primary'} disabled={check.busy || !text.trim()} />
        </div>
      </form>
      {links && (
        <section className="stack">
          <h2>{good.length === 1 ? '1 file ready' : `${good.length} files ready`}</h2>
          <div className="panel scroll">
            <table>
              <thead>
                <tr>
                  <th scope="col">Name</th>
                  <th scope="col">Site</th>
                  <th scope="col">Size</th>
                  <th scope="col">Through</th>
                  <th scope="col">Check</th>
                </tr>
              </thead>
              <tbody>
                {links.map((link) => (
                  <tr key={link.url}>
                    <th scope="row">{link.name}</th>
                    <td>{link.host}</td>
                    <td>{link.size ? bytes(link.size) : 'Unknown'}</td>
                    <td>{routeName(link.routeId)}</td>
                    <td className={link.error ? 'attention' : ''}>{link.error ?? (link.unnamed ? 'Ready, name follows' : 'Ready')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {locked.length > 0 && (
            <form className="panel padded pair" onSubmit={unlock}>
              <PasswordField
                label={locked.length === 1 ? 'Password for the locked link' : `Password for the ${locked.length} locked links`}
                value={linkPassword}
                onChange={setLinkPassword}
                required
                grow
              />
              <IconButton type="submit" icon="key" label="Use this password" disabled={check.busy || !linkPassword} />
            </form>
          )}
          {warnings.length > 0 && (
            <div className="problem">
              {warnings.map((warning) => (
                <p key={warning}>{warning}</p>
              ))}
            </div>
          )}
          {archives && (
            <div className="panel padded pair">
              <label className="tick">
                <input type="checkbox" checked={unpack} onChange={(e) => setUnpack(e.target.checked)} />
                Unpack when all parts are there
              </label>
              {unpack && (
                <>
                  <label className="tick">
                    <input type="checkbox" checked={deleteArchives} onChange={(e) => setDeleteArchives(e.target.checked)} />
                    Delete the archives afterwards
                  </label>
                  <label className="grow">
                    Archive password, if any
                    <input
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="Your saved ones are tried too"
                      autoComplete="off"
                      autoCapitalize="none"
                      spellCheck={false}
                      maxLength={500}
                    />
                  </label>
                </>
              )}
            </div>
          )}
          {good.length > 0 && (
            <div className="end">
              <label className="grow">
                Save in
                <span className="prefix">
                  <span>/downloads/{user.username.toLowerCase()}/</span>
                  <input value={folder} onChange={(e) => setFolder(e.target.value)} placeholder="folder, if you want one" maxLength={500} />
                </span>
              </label>
              <Problem>{add.error}</Problem>
              <IconButton
                icon="downloads"
                label={groups.length === 1 ? 'Start 1 download' : `Start ${groups.length} downloads`}
                kind="primary"
                disabled={add.busy}
                onClick={start}
              />
            </div>
          )}
        </section>
      )}
    </>
  );
}
