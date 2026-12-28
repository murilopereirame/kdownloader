import { useState } from 'react';
import { WEBHOOK_VALUES, type WebhookEvent, type WebhookInput, type WebhookView } from '../shared/types.js';
import { api, useAction, useLoad } from './api.js';
import { dateTime } from './format.js';
import { Dialog, IconButton, Section } from './ui.js';

const EVENTS: Record<WebhookEvent, string> = {
  captcha: 'Needs a captcha',
  password: 'Needs a password',
  finished: 'Finished',
  failed: 'Failed',
};

const json = (value: unknown) => JSON.stringify(value, null, 2);
/** Something to start from. Everything can be changed afterwards. */
const EXAMPLES: Record<string, { url: string; headers: string; body: string }> = {
  Plain: { url: 'https://', headers: '', body: json({ event: '{{event}}', title: '{{title}}', message: '{{message}}' }) },
  Discord: {
    url: 'https://discord.com/api/webhooks/',
    headers: '',
    // Without the last field, a file called "@everyone" would call everyone.
    body: json({ content: '**{{title}}**\n{{message}}', allowed_mentions: { parse: [] } }),
  },
  Gotify: {
    url: 'https://gotify.example.com/message',
    headers: 'X-Gotify-Key: your-app-token',
    body: json({ title: '{{title}}', message: '{{message}}', priority: 5 }),
  },
  ntfy: { url: 'https://ntfy.sh/your-topic', headers: 'Title: {{title}}', body: '{{message}}' },
  Slack: { url: 'https://hooks.slack.com/services/', headers: '', body: json({ text: '{{title}}: {{message}}' }) },
  Telegram: {
    url: 'https://api.telegram.org/bot<token>/sendMessage',
    headers: '',
    body: json({ chat_id: 'your-chat-id', text: '{{title}}\n{{message}}' }),
  },
};

const linesOf = (headers: WebhookInput['headers']) => headers.map(({ name, value }) => `${name}: ${value}`).join('\n');
function headersFrom(text: string): WebhookInput['headers'] {
  const lines = text.split('\n').filter((line) => line.trim());
  return lines.map((line) => {
    const colon = line.indexOf(':');
    if (colon < 1) throw new Error(`"${line.trim()}" is not a header. Write it as Name: value.`);
    return { name: line.slice(0, colon).trim(), value: line.slice(colon + 1).trim() };
  });
}

function WebhookDialog({ hook, onClose, onDone }: { hook: WebhookView | null; onClose: () => void; onDone: () => Promise<void> }) {
  const [form, setForm] = useState({
    ...(hook
      ? { name: hook.name, url: hook.url, body: hook.body, headers: linesOf(hook.headers) }
      : { name: '', ...EXAMPLES.Plain! }),
    events: hook?.events ?? (Object.keys(EVENTS) as WebhookEvent[]),
  });
  const [example, setExample] = useState('Plain');
  const [sent, setSent] = useState(false);
  const save = useAction();
  const test = useAction();
  const change = (values: Partial<typeof form>) => {
    setForm({ ...form, ...values });
    setSent(false);
  };
  const input = (): WebhookInput => {
    if (!form.events.length) throw new Error('Pick at least one event.');
    const name = form.name.trim() || new URL(form.url).hostname;
    return { ...form, name, url: form.url.trim(), headers: headersFrom(form.headers), enabled: hook?.enabled ?? true };
  };
  return (
    <Dialog
      title={hook ? `Change ${hook.name}` : 'Add a webhook'}
      onClose={onClose}
      onSubmit={() =>
        void save.run(async () => {
          await api(hook ? 'PUT' : 'POST', hook ? `/webhooks/${hook.id}` : '/webhooks', input());
          await onDone();
          onClose();
        })
      }
      submit={{ icon: 'check', label: 'Save webhook' }}
      busy={save.busy || test.busy}
      error={save.error ?? test.error}
      wide
      extra={
        <>
          <span className="muted" role="status">{test.busy ? 'Sending' : sent && 'Test sent'}</span>
          <IconButton
            icon="send"
            label="Send a test"
            disabled={save.busy || test.busy}
            onClick={() => void test.run(() => api('POST', '/webhooks/test', input())).then(setSent)}
          />
        </>
      }
    >
      {!hook && (
        <label>
          Start with an example for
          <select
            value={example}
            onChange={(e) => {
              setExample(e.target.value);
              change({ ...EXAMPLES[e.target.value]!, name: e.target.value === 'Plain' ? '' : e.target.value });
            }}
          >
            {Object.keys(EXAMPLES).map((name) => <option key={name} value={name}>{name === 'Plain' ? 'Anything else' : name}</option>)}
          </select>
        </label>
      )}
      <label>
        Name
        <input value={form.name} onChange={(e) => change({ name: e.target.value })} maxLength={60} placeholder="The site's address, if left empty" />
      </label>
      <label>
        Address
        <input type="url" value={form.url} onChange={(e) => change({ url: e.target.value })} maxLength={2000} autoCapitalize="none" spellCheck={false} required />
      </label>
      <fieldset>
        <legend>Send when a download</legend>
        <div className="ticks">
          {(Object.keys(EVENTS) as WebhookEvent[]).map((event) => (
            <label key={event} className="tick">
              <input
                type="checkbox"
                checked={form.events.includes(event)}
                onChange={(e) => change({ events: e.target.checked ? [...form.events, event] : form.events.filter((other) => other !== event) })}
              />
              {EVENTS[event]}
            </label>
          ))}
        </div>
      </fieldset>
      <label>
        Headers, one on each line
        <textarea
          className="code"
          rows={2}
          value={form.headers}
          onChange={(e) => change({ headers: e.target.value })}
          placeholder="Authorization: Bearer your-token"
          autoCapitalize="none"
          spellCheck={false}
        />
      </label>
      <label>
        Body
        <textarea className="code" rows={7} value={form.body} onChange={(e) => change({ body: e.target.value })} maxLength={20_000} autoCapitalize="none" spellCheck={false} />
      </label>
      <p className="hint">
        These are filled in, in the body and the headers: {WEBHOOK_VALUES.map((name) => `{{${name}}}`).join(' ')}
      </p>
    </Dialog>
  );
}

export function WebhookSettings() {
  const { data, error: loadError, reload } = useLoad<WebhookView[]>('/webhooks');
  const [editing, setEditing] = useState<WebhookView | 'new' | null>(null);
  const { busy, error, run } = useAction();
  const toggle = ({ id, lastAt, lastError, ...hook }: WebhookView) =>
    void run(async () => {
      await api('PUT', `/webhooks/${id}`, { ...hook, enabled: !hook.enabled });
      await reload();
    });
  return (
    <Section
      title="Webhooks"
      about="Get a message when one of your downloads needs you, finishes or fails. They are sent through your normal connection."
      error={loadError ?? error}
      actions={<IconButton icon="plus" label="Add a webhook" onClick={() => setEditing('new')} />}
    >
      <div className="panel scroll">
        {data?.length ? (
          <table>
            <thead>
              <tr>
                <th scope="col">Name</th>
                <th scope="col">Sent when</th>
                <th scope="col">State</th>
                <th scope="col"><span className="hidden">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              {data.map((hook) => (
                <tr key={hook.id}>
                  <th scope="row">
                    {hook.name}
                    <small>{new URL(hook.url).host}</small>
                  </th>
                  <td>{hook.events.length === Object.keys(EVENTS).length ? 'Anything happens' : hook.events.map((event) => EVENTS[event]).join(', ')}</td>
                  <td>
                    {!hook.enabled ? 'Off' : hook.lastError ? <span className="attention">{hook.lastError}</span> : hook.lastAt ? 'Working' : 'Nothing sent yet'}
                    {hook.enabled && hook.lastAt && <small>{dateTime(hook.lastAt)}</small>}
                  </td>
                  <td>
                    <div className="cell-actions">
                      <IconButton
                        icon={hook.enabled ? 'pause' : 'play'}
                        label={`Switch ${hook.name} ${hook.enabled ? 'off' : 'on'}`}
                        disabled={busy}
                        onClick={() => toggle(hook)}
                      />
                      <IconButton icon="edit" label={`Change ${hook.name}`} onClick={() => setEditing(hook)} />
                      <IconButton
                        icon="trash"
                        label={`Remove ${hook.name}`}
                        disabled={busy}
                        onClick={() => void run(async () => { await api('DELETE', `/webhooks/${hook.id}`); await reload(); })}
                      />
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="empty">No webhooks yet.</p>
        )}
      </div>
      {editing && <WebhookDialog hook={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onDone={reload} />}
    </Section>
  );
}
