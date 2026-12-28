<script lang="ts">
  import type { ComponentProps } from 'svelte';
  import TextField from './TextField.svelte';

  /** For passwords that come with a link or an archive. They stay readable, because they get copied and shared anyway. */
  let { value = $bindable(''), ...rest }: Omit<ComponentProps<typeof TextField>, 'value'> & { value?: string } = $props();
</script>

<TextField bind:value autocomplete="off" autocapitalize="none" spellcheck={false} maxlength={500} {...rest} />
