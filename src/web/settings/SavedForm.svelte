<script lang="ts">
  import CheckIcon from '@lucide/svelte/icons/check';
  import type { Snippet } from 'svelte';
  import IconButton from '../IconButton.svelte';

  /** A form that stays on the page and says when it was saved. */
  interface Props {
    label: string;
    disabled: boolean;
    /** Tells whether it worked. */
    save: () => Promise<boolean>;
    children: Snippet;
  }
  let { label, disabled, save, children }: Props = $props();
  let saved = $state(false);
</script>

<form
  class="flex flex-col gap-4"
  oninput={() => (saved = false)}
  onsubmit={async (event) => {
    event.preventDefault();
    saved = await save();
  }}
>
  {@render children()}
  <div class="flex items-center justify-end gap-3">
    <span class="text-muted-foreground" role="status">{saved ? 'Saved' : ''}</span>
    <IconButton type="submit" icon={CheckIcon} {label} variant="default" {disabled} />
  </div>
</form>
