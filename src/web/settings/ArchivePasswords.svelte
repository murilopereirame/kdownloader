<script lang="ts">
  import { Action, api, Load } from '../api.svelte.js';
  import LinesField from '../LinesField.svelte';
  import Section from '../Section.svelte';
  import SavedForm from './SavedForm.svelte';

  const passwords = new Load<string[]>('/passwords');
  const action = new Action();
  let text = $derived(passwords.data?.join('\n') ?? '');
  const save = () => action.run(() => api('PUT', '/passwords', { passwords: text.split(/\r?\n/).filter(Boolean) }));
</script>

<Section
  title="Archive passwords"
  about="Tried one after the other when an archive is locked. A password that worked is added by itself."
  error={passwords.error ?? action.error}
>
  <SavedForm label="Save archive passwords" disabled={action.busy || !passwords.data} {save}>
    <LinesField label="One on each line" rows={4} code bind:value={text} autocapitalize="none" spellcheck={false} />
  </SavedForm>
</Section>
