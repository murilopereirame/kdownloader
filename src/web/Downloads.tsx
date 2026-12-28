import { useEffect, useState } from 'react';
import type { DownloadsView, FileView, PackageView } from '../shared/types.js';
import { api, useAction, useLoad } from './api.js';
import { Captcha } from './Captcha.js';
import { bytes, clock, duration } from './format.js';
import { Dialog, Icon, IconButton, PasswordField, Problem } from './ui.js';

type Group = 'Active' | 'Waiting' | 'Done';
const TABS = ['All', 'Active', 'Waiting', 'Done'] as const;
const sum = (files: FileView[], key: 'total' | 'done' | 'speed') => files.reduce((total, file) => total + file[key], 0);

interface Summary {
  group: Group;
  status: string;
  detail: string;
  attention: boolean;
  running: boolean;
}

function summarize({ files, route, folder, missing, unpack }: PackageView): Summary {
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

function fileStatus(file: FileView): string {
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

const hostOf = (url: string) => new URL(url).hostname.replace(/^www\./, '');

/** One block for each part of the package. */
function Parts({ files }: { files: FileView[] }) {
  const done = files.filter((file) => file.status === 'done').length;
  return (
    <div className={files.length > 40 ? 'parts dense' : 'parts'} role="img" aria-label={`${done} of ${files.length} files finished`}>
      {files.map((file) => (
        <span key={file.id} className={file.status}>
          <span style={{ width: file.status === 'done' ? '100%' : `${file.total ? (file.done / file.total) * 100 : 0}%` }} />
        </span>
      ))}
    </div>
  );
}

type Ask = 'remove' | 'parts' | 'unpack' | 'captcha' | 'password';

function Row({ pack, onChange, onAsk }: { pack: PackageView; onChange: () => Promise<void>; onAsk: (what: Ask) => void }) {
  const [open, setOpen] = useState(false);
  const { busy, error, run } = useAction();
  const { files } = pack;
  const { status, detail, attention, running, group } = summarize(pack);
  const total = sum(files, 'total');
  const finished = files.filter((file) => file.status === 'done').length;
  const hosts = [...new Set(files.map((file) => hostOf(file.url)))].join(', ');
  const downloaded = finished === files.length;
  const split = files.length > 1 || !!pack.missing;
  const canAdd = split && (!!pack.missing || files.some((file) => file.status === 'failed') || pack.unpack.status === 'failed');
  const canUnpack = downloaded && pack.archive && !pack.missing && ['none', 'failed', 'password'].includes(pack.unpack.status);
  const verb = running ? 'Pause' : 'Resume';
  const act = () =>
    void run(async () => {
      await api('POST', `/downloads/${pack.id}/${verb.toLowerCase()}`);
      await onChange();
    });
  return (
    <article>
      <div className="row">
        <div className="what">
          <h2>{pack.name}</h2>
          <p>{pack.route === 'Direct' ? hosts : `${hosts} · via ${pack.route}`}</p>
        </div>
        <div className="progress">
          <Parts files={files} />
          <p>
            <span>{files.length > 1 ? `${finished} of ${files.length} files` : 'Single file'}</span>
            <span>{group === 'Done' ? bytes(total) : total ? `${bytes(sum(files, 'done'))} of ${bytes(total)}` : ''}</span>
          </p>
        </div>
        <div className={attention ? 'state attention' : 'state'}>
          <strong>{status}</strong>
          <p>{detail}</p>
        </div>
        <div className="actions">
          {files.some((file) => file.status === 'captcha') && (
            <IconButton icon="captcha" label={`Solve the captcha for ${pack.name}`} kind="primary" onClick={() => onAsk('captcha')} />
          )}
          {files.some((file) => file.status === 'password') && (
            <IconButton icon="key" label={`Enter the link password for ${pack.name}`} kind="primary" onClick={() => onAsk('password')} />
          )}
          {canAdd && <IconButton icon="plus" label={`Add parts to ${pack.name}`} onClick={() => onAsk('parts')} />}
          {canUnpack && <IconButton icon="unpack" label={`Unpack ${pack.name}`} onClick={() => onAsk('unpack')} />}
          {!downloaded && (
            <IconButton icon={running ? 'pause' : 'play'} label={`${verb} ${pack.name}`} disabled={busy} onClick={act} />
          )}
          <IconButton icon="trash" label={`Remove ${pack.name}`} onClick={() => onAsk('remove')} />
          <IconButton
            icon={open ? 'up' : 'down'}
            label={`${open ? 'Hide' : 'Show'} files in ${pack.name}`}
            kind="quiet"
            aria-expanded={open}
            onClick={() => setOpen(!open)}
          />
        </div>
      </div>
      <Problem>{error}</Problem>
      {open && (
        <ul>
          {files.map((file) => (
            <li key={file.id}>
              <span className="name">{file.name}</span>
              <span className="how">{fileStatus(file)}</span>
              <span className="size">{file.total ? bytes(file.total) : ''}</span>
            </li>
          ))}
        </ul>
      )}
    </article>
  );
}

function RemoveDialog({ pack, onClose, onDone }: { pack: PackageView; onClose: () => void; onDone: () => Promise<void> }) {
  const [files, setFiles] = useState(false);
  const { busy, error, run } = useAction();
  const unpacked = pack.unpack.status === 'done';
  const hasFinished = pack.files.some((file) => file.status === 'done');
  const unfinished = pack.files.some((file) => file.status !== 'done');
  const remove = () =>
    void run(async () => {
      await api('DELETE', `/downloads/${pack.id}?files=${files}`);
      await onDone();
      onClose();
    });
  return (
    <Dialog
      title={`Remove ${pack.name}?`}
      onClose={onClose}
      onSubmit={remove}
      submit={{ icon: 'trash', label: 'Remove', kind: 'danger' }}
      busy={busy}
      error={error}
    >
      <p>It disappears from your list.{unfinished && ' Files that are not finished are deleted.'}</p>
      {hasFinished && (
        <label className="tick">
          <input type="checkbox" checked={files} onChange={(e) => setFiles(e.target.checked)} />
          {unpacked ? 'Also delete the files from disk, with everything unpacked from them' : 'Also delete the finished files from disk'}
        </label>
      )}
    </Dialog>
  );
}

function PartsDialog({ pack, onClose, onDone }: { pack: PackageView; onClose: () => void; onDone: () => Promise<void> }) {
  const [text, setText] = useState('');
  const [password, setPassword] = useState('');
  const { busy, error, run } = useAction();
  const save = () =>
    void run(async () => {
      await api('POST', `/downloads/${pack.id}/parts`, { text, password });
      await onDone();
      onClose();
    });
  return (
    <Dialog
      title={`Add parts to ${pack.name}`}
      onClose={onClose}
      onSubmit={save}
      submit={{ icon: 'check', label: 'Add parts' }}
      busy={busy}
      error={error}
    >
      {pack.missing && <p>{pack.missing}.</p>}
      <label>
        Links
        <textarea rows={4} value={text} onChange={(e) => setText(e.target.value)} placeholder="https://" required autoFocus />
        <span className="hint">They use the same route as the rest: {pack.route}. A part that failed gets the new link.</span>
      </label>
      <PasswordField label="Link password, if any" value={password} onChange={setPassword} />
    </Dialog>
  );
}

function LinkPasswordDialog({ pack, onClose, onDone }: { pack: PackageView; onClose: () => void; onDone: () => Promise<void> }) {
  const [password, setPassword] = useState('');
  const { busy, error, run } = useAction();
  const save = () =>
    void run(async () => {
      await api('POST', `/downloads/${pack.id}/link-password`, { password });
      await onDone();
      onClose();
    });
  return (
    <Dialog
      title={`Password for ${pack.name}`}
      onClose={onClose}
      onSubmit={save}
      submit={{ icon: 'key', label: 'Use this password' }}
      busy={busy}
      error={error}
    >
      <p>The site asks for it before it gives out the file.</p>
      <PasswordField label="Link password" value={password} onChange={setPassword} required autoFocus />
    </Dialog>
  );
}

function UnpackDialog({ pack, onClose, onDone }: { pack: PackageView; onClose: () => void; onDone: () => Promise<void> }) {
  const [password, setPassword] = useState('');
  const { busy, error, run } = useAction();
  const save = () =>
    void run(async () => {
      await api('POST', `/downloads/${pack.id}/unpack`, { password });
      await onDone();
      onClose();
    });
  return (
    <Dialog
      title={`Unpack ${pack.name}`}
      onClose={onClose}
      onSubmit={save}
      submit={{ icon: 'unpack', label: 'Unpack' }}
      busy={busy}
      error={error}
    >
      <label>
        {pack.unpack.status === 'password' ? 'Password' : 'Password, if any'}
        <input
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          required={pack.unpack.status === 'password'}
          autoFocus
        />
        <span className="hint">Your saved passwords are tried too.</span>
      </label>
    </Dialog>
  );
}

export function Downloads() {
  const { data, error, reload } = useLoad<DownloadsView>('/downloads', 1000);
  const [tab, setTab] = useState<(typeof TABS)[number]>('All');
  const [asking, setAsking] = useState<{ what: Ask; pack: PackageView } | null>(null);
  const action = useAction();
  const packages = data?.packages ?? [];
  const groups = packages.map((pack) => summarize(pack));
  const running = groups.some((group) => group.running);
  const paused = packages.some((pack) => pack.files.some((file) => file.status === 'paused'));
  const speed = packages.reduce((total, pack) => total + sum(pack.files, 'speed'), 0);
  const shown = packages.filter((_, i) => tab === 'All' || groups[i]!.group === tab);
  const captchas = (packages.find((pack) => pack.id === asking?.pack.id)?.files ?? []).filter((file) => file.status === 'captcha');
  const solved = asking?.what === 'captcha' && !captchas.length;
  useEffect(() => {
    if (solved) setAsking(null);
  }, [solved]);
  const all = (verb: 'pause' | 'resume') =>
    void action.run(async () => {
      await api('POST', `/downloads/${verb}`);
      await reload();
    });
  return (
    <>
      <div className="title">
        <h1>Downloads</h1>
        <span className="speed">{bytes(speed)}/s</span>
        {running ? (
          <IconButton icon="pause" label="Pause all" disabled={action.busy} onClick={() => all('pause')} />
        ) : (
          <IconButton icon="play" label="Resume all" disabled={action.busy || !paused} onClick={() => all('resume')} />
        )}
        <a className="icon-button primary" href="#/add" title="Add links" aria-label="Add links">
          <Icon name="plus" />
        </a>
      </div>
      <Problem>{error ?? action.error}</Problem>
      <div className="tabs" role="group" aria-label="Filter">
        {TABS.map((name) => (
          <button key={name} type="button" aria-pressed={tab === name} onClick={() => setTab(name)}>
            {name} {name === 'All' ? packages.length : groups.filter((group) => group.group === name).length}
          </button>
        ))}
      </div>
      {data && (
        <>
          <div className="panel list">
            {shown.map((pack) => (
              <Row key={pack.id} pack={pack} onChange={reload} onAsk={(what) => setAsking({ what, pack })} />
            ))}
            {!shown.length && (
              <p className="empty">
                {packages.length ? 'Nothing here right now.' : <>Your list is empty. <a href="#/add">Add your first links</a></>}
              </p>
            )}
          </div>
          <p className="legend">
            <span>One block is one file:</span>
            <span><i className="done" />done</span>
            <span><i className="active" />downloading</span>
            <span><i className="attention" />needs a look</span>
            <span><i />queued</span>
            <span className="free">{bytes(data.freeBytes)} free</span>
          </p>
        </>
      )}
      {asking?.what === 'captcha' && captchas[0] && (
        <Captcha key={captchas[0].id} file={captchas[0]} left={captchas.length} onClose={() => setAsking(null)} onDone={reload} />
      )}
      {asking?.what === 'remove' && <RemoveDialog pack={asking.pack} onClose={() => setAsking(null)} onDone={reload} />}
      {asking?.what === 'parts' && <PartsDialog pack={asking.pack} onClose={() => setAsking(null)} onDone={reload} />}
      {asking?.what === 'password' && <LinkPasswordDialog pack={asking.pack} onClose={() => setAsking(null)} onDone={reload} />}
      {asking?.what === 'unpack' && <UnpackDialog pack={asking.pack} onClose={() => setAsking(null)} onDone={reload} />}
    </>
  );
}
