<script lang="ts">
  import AlertIcon from '@lucide/svelte/icons/triangle-alert';
  import * as Alert from '$lib/components/ui/alert/index.js';

  /** Shows what went wrong. A "warning" is something to look at that doesn't stop anything. */
  let { text, warning = false }: { text: string | string[] | null | undefined; warning?: boolean } = $props();
  const lines = $derived([text ?? []].flat());
</script>

{#if lines.length}
  <Alert.Root variant={warning ? 'default' : 'destructive'} class={warning ? 'border-warning/40 bg-warning-fill/10 text-warning' : 'border-destructive/40 bg-destructive/5'}>
    <AlertIcon />
    <Alert.Description class={['wrap-anywhere', warning && 'text-foreground']}>
      {#each lines as line (line)}<p>{line}</p>{/each}
    </Alert.Description>
  </Alert.Root>
{/if}
