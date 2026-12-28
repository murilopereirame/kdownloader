<script lang="ts">
  import UnpackIcon from '@lucide/svelte/icons/archive-restore';
  import CheckIcon from '@lucide/svelte/icons/check';
  import KeyIcon from '@lucide/svelte/icons/key-round';
  import TrashIcon from '@lucide/svelte/icons/trash-2';
  import type { PackageView } from '../shared/types.js';
  import { Action, api } from './api.svelte.js';
  import FormDialog from './FormDialog.svelte';
  import LinesField from './LinesField.svelte';
  import PasswordField from './PasswordField.svelte';
  import TickField from './TickField.svelte';

  /** Everything a download can ask before it goes on, apart from the captcha. */
  interface Props {
    what: 'remove' | 'parts' | 'unpack' | 'password';
    pack: PackageView;
    onclose: () => void;
    ondone: () => Promise<void>;
  }
  let { what, pack, onclose, ondone }: Props = $props();
  let text = $state('');
  let password = $state('');
  let deleteFiles = $state(false);
  const action = new Action();
  const send = (work: () => Promise<unknown>) =>
    void action.run(async () => {
      await work();
      await ondone();
      onclose();
    });
  const dialog = $derived({ onclose, busy: action.busy, error: action.error });
</script>

{#if what === 'remove'}
  <FormDialog
    {...dialog}
    title="Remove {pack.name}?"
    submit={{ icon: TrashIcon, label: 'Remove', danger: true }}
    onsubmit={() => send(() => api('DELETE', `/downloads/${pack.id}?files=${deleteFiles}`))}
  >
    <p>
      It disappears from your list.
      {#if pack.files.some((file) => file.status !== 'done')}Files that are not finished are deleted.{/if}
    </p>
    {#if pack.files.some((file) => file.status === 'done')}
      <TickField
        bind:checked={deleteFiles}
        label={pack.unpack.status === 'done'
          ? 'Also delete the files from disk, with everything unpacked from them'
          : 'Also delete the finished files from disk'}
      />
    {/if}
  </FormDialog>
{:else if what === 'parts'}
  <FormDialog
    {...dialog}
    title="Add parts to {pack.name}"
    submit={{ icon: CheckIcon, label: 'Add parts' }}
    onsubmit={() => send(() => api('POST', `/downloads/${pack.id}/parts`, { text, password }))}
  >
    {#if pack.missing}<p>{pack.missing}.</p>{/if}
    <LinesField
      label="Links"
      rows={4}
      bind:value={text}
      placeholder="https://"
      hint="They use the same route as the rest: {pack.route}. A part that failed gets the new link."
      required
    />
    <PasswordField label="Link password, if any" bind:value={password} />
  </FormDialog>
{:else if what === 'password'}
  <FormDialog
    {...dialog}
    title="Password for {pack.name}"
    submit={{ icon: KeyIcon, label: 'Use this password' }}
    onsubmit={() => send(() => api('POST', `/downloads/${pack.id}/link-password`, { password }))}
  >
    <p>The site asks for it before it gives out the file.</p>
    <PasswordField label="Link password" bind:value={password} required />
  </FormDialog>
{:else}
  <FormDialog
    {...dialog}
    title="Unpack {pack.name}"
    submit={{ icon: UnpackIcon, label: 'Unpack' }}
    onsubmit={() => send(() => api('POST', `/downloads/${pack.id}/unpack`, { password }))}
  >
    <PasswordField
      label={pack.unpack.status === 'password' ? 'Password' : 'Password, if any'}
      bind:value={password}
      hint="Your saved passwords are tried too."
      required={pack.unpack.status === 'password'}
    />
  </FormDialog>
{/if}
