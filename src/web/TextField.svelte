<script lang="ts">
  import type { HTMLInputAttributes } from 'svelte/elements';
  import * as Field from '$lib/components/ui/field/index.js';
  import { Input } from '$lib/components/ui/input/index.js';

  let {
    label,
    hint,
    value = $bindable(),
    class: className,
    ...rest
  }: Omit<HTMLInputAttributes, 'type' | 'files'> & { type?: 'text' | 'password' | 'url' | 'number'; label: string; hint?: string } = $props();
  const id = $props.id();
</script>

<Field.Field class={className}>
  <Field.Label for={id}>{label}</Field.Label>
  <Input {id} bind:value aria-describedby={hint && `${id}-hint`} {...rest} />
  {#if hint}<Field.Description id="{id}-hint">{hint}</Field.Description>{/if}
</Field.Field>
