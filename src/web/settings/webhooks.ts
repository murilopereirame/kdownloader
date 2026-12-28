import type { WebhookEvent, WebhookInput } from '../../shared/types.js';

export const EVENTS: Record<WebhookEvent, string> = {
  captcha: 'Needs a captcha',
  password: 'Needs a password',
  finished: 'Finished',
  failed: 'Failed',
};

const json = (value: unknown) => JSON.stringify(value, null, 2);
/** Something to start from. Everything can be changed afterwards. */
export const EXAMPLES: Record<string, { url: string; headers: string; body: string }> = {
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

export const linesOf = (headers: WebhookInput['headers']) => headers.map(({ name, value }) => `${name}: ${value}`).join('\n');
export function headersFrom(text: string): WebhookInput['headers'] {
  const lines = text.split('\n').filter((line) => line.trim());
  return lines.map((line) => {
    const colon = line.indexOf(':');
    if (colon < 1) throw new Error(`"${line.trim()}" is not a header. Write it as Name: value.`);
    return { name: line.slice(0, colon).trim(), value: line.slice(colon + 1).trim() };
  });
}
