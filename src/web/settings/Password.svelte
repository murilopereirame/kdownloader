<script lang="ts">
  import { Action, api } from '../api.svelte.js';
  import Section from '../Section.svelte';
  import TextField from '../TextField.svelte';
  import SavedForm from './SavedForm.svelte';

  const action = new Action();
  let password = $state('');
  const save = async () => {
    const ok = await action.run(() => api('PUT', '/password', { password }));
    if (ok) password = '';
    return ok;
  };
</script>

<Section title="Your password" about="Changing it signs you out everywhere else." error={action.error}>
  <SavedForm label="Save password" disabled={action.busy} {save}>
    <TextField label="New password" type="password" bind:value={password} autocomplete="new-password" minlength={8} hint="At least 8 characters" required />
  </SavedForm>
</Section>
