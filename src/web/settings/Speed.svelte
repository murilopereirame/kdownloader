<script lang="ts">
  import type { Settings } from '../../shared/types.js';
  import { Action, api, Load } from '../api.svelte.js';
  import Section from '../Section.svelte';
  import TextField from '../TextField.svelte';
  import SavedForm from './SavedForm.svelte';

  const settings = new Load<Settings>('/settings');
  const action = new Action();
  // Starts with the saved values, and keeps what is typed until they are loaded again.
  let maxActive = $derived(settings.data?.maxActive);
  let connections = $derived(settings.data?.connections);
</script>

<Section title="Speed" about="More connections can be faster, but some sites block people who open too many." error={settings.error ?? action.error}>
  <SavedForm label="Save speed settings" disabled={action.busy || !settings.data} save={() => action.run(() => api('PUT', '/settings', { maxActive, connections }))}>
    <div class="grid gap-4 sm:grid-cols-2">
      <TextField label="Files at once" type="number" min={1} max={20} bind:value={maxActive} required />
      <TextField label="Connections per file" type="number" min={1} max={16} bind:value={connections} required />
    </div>
  </SavedForm>
</Section>
