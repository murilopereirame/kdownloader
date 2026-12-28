<script lang="ts">
  import CheckIcon from '@lucide/svelte/icons/check';
  import SendIcon from '@lucide/svelte/icons/send';
  import * as Field from '$lib/components/ui/field/index.js';
  import { WEBHOOK_VALUES, type WebhookEvent, type WebhookInput, type WebhookView } from '../../shared/types.js';
  import { Action, api } from '../api.svelte.js';
  import FormDialog from '../FormDialog.svelte';
  import IconButton from '../IconButton.svelte';
  import LinesField from '../LinesField.svelte';
  import SelectField from '../SelectField.svelte';
  import TextField from '../TextField.svelte';
  import TickField from '../TickField.svelte';
  import { EVENTS, EXAMPLES, headersFrom, linesOf } from './webhooks.js';

  let { hook, onclose, ondone }: { hook: WebhookView | null; onclose: () => void; ondone: () => Promise<void> } = $props();
  const ALL = Object.keys(EVENTS) as WebhookEvent[];
  // The dialog is made anew for each webhook, so it only needs the values from the start.
  // svelte-ignore state_referenced_locally
  let form = $state({
    ...(hook ? { name: hook.name, url: hook.url, body: hook.body, headers: linesOf(hook.headers) } : { name: '', ...EXAMPLES.Plain! }),
    events: hook?.events ?? ALL,
  });
  let example = $state('Plain');
  let sent = $state(false);
  const save = new Action();
  const test = new Action();
  $effect(() => {
    JSON.stringify(form);
    sent = false;
  });

  const input = (): WebhookInput => {
    if (!form.events.length) throw new Error('Pick at least one event.');
    const name = form.name.trim() || new URL(form.url).hostname;
    return { ...form, name, url: form.url.trim(), headers: headersFrom(form.headers), enabled: hook?.enabled ?? true };
  };
</script>

<FormDialog
  title={hook ? `Change ${hook.name}` : 'Add a webhook'}
  submit={{ icon: CheckIcon, label: 'Save webhook' }}
  busy={save.busy || test.busy}
  error={save.error ?? test.error}
  {onclose}
  onsubmit={() =>
    void save.run(async () => {
      await api(hook ? 'PUT' : 'POST', hook ? `/webhooks/${hook.id}` : '/webhooks', input());
      await ondone();
      onclose();
    })}
  wide
>
  {#if !hook}
    <SelectField
      label="Start with an example for"
      bind:value={example}
      onchange={(name) => Object.assign(form, EXAMPLES[name], { name: name === 'Plain' ? '' : name })}
      options={Object.keys(EXAMPLES).map((name) => ({ value: name, label: name === 'Plain' ? 'Anything else' : name }))}
    />
  {/if}
  <TextField label="Name" bind:value={form.name} maxlength={60} placeholder="The site's address, if left empty" />
  <TextField label="Address" type="url" bind:value={form.url} maxlength={2000} autocapitalize="none" spellcheck={false} required />
  <Field.Set class="gap-3">
    <Field.Legend variant="label" class="mb-2">Send when a download</Field.Legend>
    <div class="flex flex-wrap gap-x-6 gap-y-3">
      {#each ALL as event (event)}
        <TickField
          label={EVENTS[event]}
          checked={form.events.includes(event)}
          onchange={(checked) => (form.events = checked ? [...form.events, event] : form.events.filter((other) => other !== event))}
        />
      {/each}
    </div>
  </Field.Set>
  <LinesField
    label="Headers, one on each line"
    code
    rows={2}
    bind:value={form.headers}
    placeholder="Authorization: Bearer your-token"
    autocapitalize="none"
    spellcheck={false}
  />
  <LinesField
    label="Body"
    code
    rows={7}
    bind:value={form.body}
    maxlength={20_000}
    autocapitalize="none"
    spellcheck={false}
    hint="These are filled in, in the body and the headers: {WEBHOOK_VALUES.map((name) => `{{${name}}}`).join(' ')}"
  />
  {#snippet extra()}
    <span class="text-muted-foreground" role="status">{test.busy ? 'Sending' : sent ? 'Test sent' : ''}</span>
    <IconButton
      icon={SendIcon}
      label="Send a test"
      disabled={save.busy || test.busy}
      onclick={async () => (sent = await test.run(async () => api('POST', '/webhooks/test', input())))}
    />
  {/snippet}
</FormDialog>
