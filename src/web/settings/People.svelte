<script lang="ts">
  import CheckIcon from '@lucide/svelte/icons/check';
  import AddIcon from '@lucide/svelte/icons/plus';
  import TrashIcon from '@lucide/svelte/icons/trash-2';
  import * as Table from '$lib/components/ui/table/index.js';
  import type { UserView } from '../../shared/types.js';
  import { Action, api, Load } from '../api.svelte.js';
  import FormDialog from '../FormDialog.svelte';
  import IconButton from '../IconButton.svelte';
  import Section from '../Section.svelte';
  import TextField from '../TextField.svelte';
  import TickField from '../TickField.svelte';
  import Rows from './Rows.svelte';

  let { me }: { me: number } = $props();
  const people = new Load<UserView[]>('/users');
  const action = new Action();
  let form = $state<{ username: string; password: string; admin: boolean } | null>(null);
  let removing = $state.raw<UserView | null>(null);
  const close = () => {
    form = null;
    removing = null;
    action.error = null;
  };
  const send = (work: () => Promise<unknown>) =>
    void action.run(async () => {
      await work();
      await people.reload();
      close();
    });
  const add = ({ username, password, admin }: NonNullable<typeof form>) => api('POST', '/users', { username, password, role: admin ? 'admin' : 'user' });
  const dialog = $derived({ onclose: close, busy: action.busy, error: action.error });
</script>

<Section title="People" about="Each person has their own list, folder and password." error={people.error}>
  {#snippet actions()}
    <IconButton icon={AddIcon} label="Add a person" onclick={() => (form = { username: '', password: '', admin: false })} />
  {/snippet}
  <Rows columns={['Name', 'Role', 'Folder', 'Downloads']} items={people.data} key={(person) => person.id} empty="Nobody yet.">
    {#snippet row(person)}
      <Table.Head scope="row">{person.username}</Table.Head>
      <Table.Cell>{person.role === 'admin' ? 'Admin' : 'Own list only'}</Table.Cell>
      <Table.Cell>/downloads/{person.username.toLowerCase()}</Table.Cell>
      <Table.Cell>{person.downloads}</Table.Cell>
    {/snippet}
    {#snippet actions(person)}
      {#if person.id !== me}<IconButton icon={TrashIcon} label="Remove {person.username}" onclick={() => (removing = person)} />{/if}
    {/snippet}
  </Rows>
</Section>

{#if form}
  <FormDialog {...dialog} title="Add a person" submit={{ icon: CheckIcon, label: 'Save person' }} onsubmit={() => send(() => add(form!))}>
    <TextField label="Name" bind:value={form.username} autocomplete="off" autocapitalize="none" required />
    <TextField label="Password" type="password" bind:value={form.password} autocomplete="new-password" minlength={8} hint="At least 8 characters" required />
    <TickField label="Can change settings and add people" bind:checked={form.admin} />
  </FormDialog>
{/if}
{#if removing}
  <FormDialog
    {...dialog}
    title="Remove {removing.username}?"
    submit={{ icon: TrashIcon, label: 'Remove', danger: true }}
    onsubmit={() => send(() => api('DELETE', `/users/${removing!.id}`))}
  >
    <p>Their downloads stop and their list is deleted. Their files stay on disk.</p>
  </FormDialog>
{/if}
