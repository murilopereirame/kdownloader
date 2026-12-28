import { type FormEvent, useState } from 'react';
import type { CheckedLink, RouteView, SessionView } from '../shared/types.js';
import { api, useAction, useLoad } from './api.js';
import { bytes } from './format.js';
import { IconButton, Problem } from './ui.js';

const KINDS = { direct: 'No proxy', http: 'HTTP proxy', socks5: 'SOCKS5 proxy', vpn: 'VPN' };

export function AddLinks({ user }: { user: NonNullable<SessionView['user']> }) {
  const { data: routes, error: routesError } = useLoad<RouteView[]>('/routes');
  const [text, setText] = useState('');
  const [folder, setFolder] = useState('');
  const [routeId, setRouteId] = useState<number | null>(null);
  const [links, setLinks] = useState<CheckedLink[] | null>(null);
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
  const good = links?.filter((link) => !link.error) ?? [];
  const start = () =>
    void add.run(async () => {
      const items = good.map(({ url, name, size, routeId }) => ({ url, name, size, routeId }));
      await api('POST', '/downloads', { folder, items });
      location.hash = '#/';
    });
  const routeName = (id: number) => routes?.find((route) => route.id === id)?.name ?? '';
  const chosen = routes?.find((route) => route.id === routeId);
  const packages = new Set(good.map((link) => `${link.package}\n${link.routeId}`)).size;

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
                    <td className={link.error ? 'attention' : ''}>{link.error ?? 'Ready'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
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
                label={packages === 1 ? 'Start 1 download' : `Start ${packages} downloads`}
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
