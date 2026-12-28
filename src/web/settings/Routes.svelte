<script lang="ts">
  import CheckIcon from '@lucide/svelte/icons/check';
  import EditIcon from '@lucide/svelte/icons/pencil';
  import AddIcon from '@lucide/svelte/icons/plus';
  import RefreshIcon from '@lucide/svelte/icons/refresh-cw';
  import TrashIcon from '@lucide/svelte/icons/trash-2';
  import * as Table from '$lib/components/ui/table/index.js';
  import type { RouteView } from '../../shared/types.js';
  import { Action, api, Load } from '../api.svelte.js';
  import { KINDS } from '../format.js';
  import FormDialog from '../FormDialog.svelte';
  import IconButton from '../IconButton.svelte';
  import Section from '../Section.svelte';
  import SelectField from '../SelectField.svelte';
  import TextField from '../TextField.svelte';
  import Rows from './Rows.svelte';
  import Sites from './Sites.svelte';

  const routes = new Load<RouteView[]>('/routes');
  const action = new Action();
  const editing = new Action();
  let form = $state<{ name: string; type: string; host: string; port: string; username: string; password: string } | null>(null);
  let renaming = $state<{ id: number; before: string; name: string } | null>(null);
  const close = () => {
    form = null;
    renaming = null;
    editing.error = null;
  };
  const send = (work: () => Promise<unknown>) =>
    void editing.run(async () => {
      await work();
      await routes.reload();
      close();
    });
  const act = (method: 'POST' | 'DELETE', path: string) =>
    void action.run(async () => {
      await api(method, path);
      await routes.reload();
    });
  const problemOf = (route: RouteView) => {
    if (!route.available) return 'Not set in docker-compose any more';
    return route.checkError ?? (route.sameAsDirect ? 'Works, but sites still see your normal address' : null);
  };
  const dialog = $derived({ onclose: close, busy: editing.busy, error: editing.error });
</script>

<Section
  title="Routes"
  about="How downloads reach the internet. If a proxy or VPN drops, its downloads pause instead of switching to your normal connection."
  error={routes.error ?? action.error}
>
  {#snippet actions()}
    <IconButton icon={RefreshIcon} label="Check all routes" disabled={action.busy} onclick={() => act('POST', '/routes/check')} />
    <IconButton
      icon={AddIcon}
      label="Add a proxy"
      onclick={() => (form = { name: '', type: 'http', host: '', port: '', username: '', password: '' })}
    />
  {/snippet}
  <Rows columns={['Name', 'Type', 'Sites see', 'State']} items={routes.data} key={(route) => route.id} empty="No routes.">
    {#snippet row(route)}
      <Table.Head scope="row">{route.name}</Table.Head>
      <Table.Cell>
        {KINDS[route.type]}
        {#if route.host}<small class="text-muted-foreground block">{route.host}:{route.port}</small>{/if}
      </Table.Cell>
      <Table.Cell>
        {route.location ?? route.exitIp ?? 'Unknown'}
        {#if route.location}<small class="text-muted-foreground block">{route.exitIp}</small>{/if}
      </Table.Cell>
      <Table.Cell class={problemOf(route) && 'text-warning font-medium'}>
        {problemOf(route) ?? (route.checkedAt ? 'Working' : 'Not checked yet')}
      </Table.Cell>
    {/snippet}
    {#snippet actions(route)}
      <IconButton icon={EditIcon} label="Rename {route.name}" onclick={() => (renaming = { id: route.id, before: route.name, name: route.name })} />
      {#if route.type !== 'direct' && !(route.managed && route.available)}
        <IconButton icon={TrashIcon} label="Remove {route.name}" disabled={action.busy} onclick={() => act('DELETE', `/routes/${route.id}`)} />
      {/if}
    {/snippet}
  </Rows>
</Section>
<Sites routes={routes.data ?? []} />

{#if form}
  <FormDialog
    {...dialog}
    title="Add a proxy"
    submit={{ icon: CheckIcon, label: 'Save proxy' }}
    onsubmit={() => send(() => api('POST', '/routes', { ...form!, host: form!.host.trim(), port: Number(form!.port) }))}
  >
    <TextField label="Name" bind:value={form.name} maxlength={60} required />
    <SelectField label="Type" bind:value={form.type} options={[{ value: 'http', label: 'HTTP' }, { value: 'socks5', label: 'SOCKS5' }]} />
    <div class="grid grid-cols-[1fr_6rem] gap-4">
      <TextField label="Address" bind:value={form.host} placeholder="proxy.example.com" autocapitalize="none" required />
      <TextField label="Port" bind:value={form.port} inputmode="numeric" pattern="[0-9]+" required />
    </div>
    <div class="grid gap-4 sm:grid-cols-2">
      <TextField label="User, if any" bind:value={form.username} autocomplete="off" autocapitalize="none" />
      <TextField label="Password, if any" type="password" bind:value={form.password} autocomplete="new-password" />
    </div>
    <p class="text-muted-foreground">A VPN is set up in docker-compose. The README shows how.</p>
  </FormDialog>
{/if}
{#if renaming}
  <FormDialog
    {...dialog}
    title="Rename {renaming.before}"
    submit={{ icon: CheckIcon, label: 'Save name' }}
    onsubmit={() => send(() => api('PATCH', `/routes/${renaming!.id}`, { name: renaming!.name }))}
  >
    <TextField label="Name" bind:value={renaming.name} maxlength={60} required />
  </FormDialog>
{/if}
