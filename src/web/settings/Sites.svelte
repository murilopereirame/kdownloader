<script lang="ts">
  import CheckIcon from '@lucide/svelte/icons/check';
  import AddIcon from '@lucide/svelte/icons/plus';
  import TrashIcon from '@lucide/svelte/icons/trash-2';
  import * as Table from '$lib/components/ui/table/index.js';
  import type { RouteView, SiteRule } from '../../shared/types.js';
  import { Action, api, Load } from '../api.svelte.js';
  import FormDialog from '../FormDialog.svelte';
  import IconButton from '../IconButton.svelte';
  import Section from '../Section.svelte';
  import SelectField from '../SelectField.svelte';
  import TextField from '../TextField.svelte';
  import Rows from './Rows.svelte';

  let { routes }: { routes: RouteView[] } = $props();
  const sites = new Load<SiteRule[]>('/sites');
  const action = new Action();
  const editing = new Action();
  const usable = $derived(routes.filter((route) => route.available));
  let form = $state<{ host: string; routeId: string } | null>(null);
  const close = () => {
    form = null;
    editing.error = null;
  };
  const save = () =>
    void editing.run(async () => {
      const typed = form!.host.trim();
      const host = URL.canParse(typed) ? new URL(typed).hostname : typed;
      await api('PUT', '/sites', { host, routeId: Number(form!.routeId) });
      await sites.reload();
      close();
    });
  const remove = (host: string) =>
    void action.run(async () => {
      await api('DELETE', `/sites/${host}`);
      await sites.reload();
    });
</script>

<Section
  title="Sites"
  about="Give a site its own route. Every other site uses your normal connection unless you pick a route for the download."
  error={sites.error ?? action.error}
>
  {#snippet actions()}
    <IconButton icon={AddIcon} label="Set a route for a site" disabled={!usable.length} onclick={() => (form = { host: '', routeId: String(usable[0]!.id) })} />
  {/snippet}
  <Rows columns={['Site', 'Route']} items={sites.data} key={(site) => site.host} empty="No site has its own route.">
    {#snippet row(site)}
      <Table.Head scope="row">{site.host}</Table.Head>
      <Table.Cell>{routes.find((route) => route.id === site.routeId)?.name}</Table.Cell>
    {/snippet}
    {#snippet actions(site)}
      <IconButton icon={TrashIcon} label="Remove {site.host}" disabled={action.busy} onclick={() => remove(site.host)} />
    {/snippet}
  </Rows>
</Section>

{#if form}
  <FormDialog
    title="Set a route for a site"
    submit={{ icon: CheckIcon, label: 'Save site' }}
    busy={editing.busy}
    error={editing.error}
    onclose={close}
    onsubmit={save}
  >
    <TextField label="Site" bind:value={form.host} placeholder="example.com" autocapitalize="none" required />
    <SelectField label="Route" bind:value={form.routeId} options={usable.map((route) => ({ value: String(route.id), label: route.name }))} />
  </FormDialog>
{/if}
