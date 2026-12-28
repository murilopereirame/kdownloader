<script lang="ts">
  import EditIcon from '@lucide/svelte/icons/pencil';
  import AddIcon from '@lucide/svelte/icons/plus';
  import TrashIcon from '@lucide/svelte/icons/trash-2';
  import { Switch } from '$lib/components/ui/switch/index.js';
  import * as Table from '$lib/components/ui/table/index.js';
  import type { WebhookView } from '../../shared/types.js';
  import { Action, api, Load } from '../api.svelte.js';
  import { dateTime } from '../format.js';
  import IconButton from '../IconButton.svelte';
  import Section from '../Section.svelte';
  import Rows from './Rows.svelte';
  import WebhookDialog from './WebhookDialog.svelte';
  import { EVENTS } from './webhooks.js';

  const hooks = new Load<WebhookView[]>('/webhooks');
  const action = new Action();
  let editing = $state.raw<WebhookView | 'new' | null>(null);
  const act = (work: () => Promise<unknown>) =>
    void action.run(async () => {
      await work();
      await hooks.reload();
    });
  const toggle = ({ id, lastAt, lastError, ...hook }: WebhookView) => act(() => api('PUT', `/webhooks/${id}`, { ...hook, enabled: !hook.enabled }));
  const stateOf = (hook: WebhookView) => {
    if (!hook.enabled) return 'Off';
    return hook.lastError ?? (hook.lastAt ? 'Working' : 'Nothing sent yet');
  };
</script>

<Section
  title="Webhooks"
  about="Get a message when one of your downloads needs you, finishes or fails. They are sent through your normal connection."
  error={hooks.error ?? action.error}
>
  {#snippet actions()}
    <IconButton icon={AddIcon} label="Add a webhook" onclick={() => (editing = 'new')} />
  {/snippet}
  <Rows columns={['Name', 'Sent when', 'State']} items={hooks.data} key={(hook) => hook.id} empty="No webhooks yet.">
    {#snippet row(hook)}
      <Table.Head scope="row">
        {hook.name}
        <small class="text-muted-foreground block font-normal">{new URL(hook.url).host}</small>
      </Table.Head>
      <Table.Cell>{hook.events.length === Object.keys(EVENTS).length ? 'Anything happens' : hook.events.map((event) => EVENTS[event]).join(', ')}</Table.Cell>
      <Table.Cell>
        <span class={[hook.enabled && hook.lastError && 'text-warning font-medium']}>{stateOf(hook)}</span>
        {#if hook.enabled && hook.lastAt}<small class="text-muted-foreground block">{dateTime(hook.lastAt)}</small>{/if}
      </Table.Cell>
    {/snippet}
    {#snippet actions(hook)}
      <Switch
        class="mr-2"
        aria-label="Send messages to {hook.name}"
        title={hook.enabled ? `Switch ${hook.name} off` : `Switch ${hook.name} on`}
        disabled={action.busy}
        bind:checked={() => hook.enabled, () => toggle(hook)}
      />
      <IconButton icon={EditIcon} label="Change {hook.name}" onclick={() => (editing = hook)} />
      <IconButton icon={TrashIcon} label="Remove {hook.name}" disabled={action.busy} onclick={() => act(() => api('DELETE', `/webhooks/${hook.id}`))} />
    {/snippet}
  </Rows>
</Section>
{#if editing}
  <WebhookDialog hook={editing === 'new' ? null : editing} onclose={() => (editing = null)} ondone={hooks.reload} />
{/if}
