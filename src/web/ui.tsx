import { type ButtonHTMLAttributes, type FormEvent, type ReactNode, useEffect, useRef } from 'react';

const PATHS = {
  downloads: 'M10 3v9M6 8.5l4 4 4-4M4 16.5h12',
  plus: 'M10 4v12M4 10h12',
  settings: 'M3 6h7M14 6h3M12 4v4M3 14h3M10 14h7M8 12v4',
  menu: 'M3 4h14v12H3zM8 4v12',
  pause: 'M7 4v12M13 4v12',
  play: 'M6 4l10 6-10 6z',
  trash: 'M4 6h12M8 6V4h4v2M6 6l1 10h6l1-10',
  down: 'M5 8l5 5 5-5',
  up: 'M5 12l5-5 5 5',
  search: 'M9 4a5 5 0 1 0 0 10A5 5 0 0 0 9 4zM12.7 12.7L16.5 16.5',
  refresh: 'M16 10a6 6 0 1 1-1.9-4.4M14.5 2v4h-4',
  edit: 'M4 16l.8-3.2L13 4.6l2.4 2.4-8.2 8.2z',
  check: 'M4 10.5l4 4 8-9',
  close: 'M5 5l10 10M15 5L5 15',
  unpack: 'M3 4h14v4H3zM4.5 8v8h11V8M10 10v4M8 12.5l2 2 2-2',
  captcha: 'M4 3h12v14H4zM7 10l2.2 2.4L13 8',
  key: 'M7 6a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM11 10h6v3M14 10v2',
  send: 'M3 10l14-6-5 13-2.5-5.5z',
  signout: 'M8 4H4v12h4M8 10h8M13 7l3 3-3 3',
  signin: 'M4 10h12M11 5l5 5-5 5',
} as const;
export type IconName = keyof typeof PATHS;

export const Icon = ({ name }: { name: IconName }) => (
  <svg className="icon" viewBox="0 0 20 20" aria-hidden="true">
    <path d={PATHS[name]} />
  </svg>
);

interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  icon: IconName;
  label: string;
  kind?: 'plain' | 'primary' | 'quiet' | 'danger';
}

/** Icon-only by design. The label is its tooltip and what screen readers say. */
export const IconButton = ({ icon, label, kind = 'plain', type = 'button', ...rest }: IconButtonProps) => (
  <button {...rest} type={type} className={`icon-button ${kind}`} title={label} aria-label={label}>
    <Icon name={icon} />
  </button>
);

export const Problem = ({ children }: { children: ReactNode }) =>
  children ? (
    <p className="problem" role="alert">
      {children}
    </p>
  ) : null;

/** A part of the settings page. */
export function Section({ title, about, actions, error, children }: { title: string; about: string; actions?: ReactNode; error?: string | null; children: ReactNode }) {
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

interface PasswordFieldProps {
  label: string;
  value: string;
  onChange: (value: string) => void;
  required?: boolean;
  autoFocus?: boolean;
  /** Takes the free space in a row. */
  grow?: boolean;
}

/** For passwords that come with a link or an archive. They stay readable, because they get copied and shared anyway. */
export const PasswordField = ({ label, onChange, grow, ...rest }: PasswordFieldProps) => (
  <label className={grow ? 'grow' : undefined}>
    {label}
    <input {...rest} onChange={(e) => onChange(e.target.value)} autoComplete="off" autoCapitalize="none" spellCheck={false} maxLength={500} />
  </label>
);

interface DialogProps {
  title: string;
  onClose: () => void;
  onSubmit: () => void;
  submit: { icon: IconName; label: string; kind?: 'primary' | 'danger' };
  busy: boolean;
  error: string | null;
  children: ReactNode;
  /** Goes in front of the buttons. */
  extra?: ReactNode;
  wide?: boolean;
}

export function Dialog({ title, onClose, onSubmit, submit, busy, error, children, extra, wide }: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => ref.current?.showModal(), []);
  const send = (event: FormEvent) => {
    event.preventDefault();
    onSubmit();
  };
  return (
    <dialog ref={ref} className={wide ? 'wide-dialog' : undefined} onClose={onClose} aria-labelledby="dialog-title">
      <form onSubmit={send}>
        <h2 id="dialog-title">{title}</h2>
        {children}
        <Problem>{error}</Problem>
        <div className="dialog-actions">
          {extra}
          <IconButton icon="close" label="Cancel" onClick={() => ref.current?.close()} />
          <IconButton type="submit" icon={submit.icon} label={submit.label} kind={submit.kind ?? 'primary'} disabled={busy} />
        </div>
      </form>
    </dialog>
  );
}
