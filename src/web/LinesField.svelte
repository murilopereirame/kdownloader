<script lang="ts">
  import type { HTMLTextareaAttributes } from 'svelte/elements';
  import * as Field from '$lib/components/ui/field/index.js';
  import { Textarea } from '$lib/components/ui/textarea/index.js';
  import { cn } from '$lib/utils.js';

  let {
    label,
    hint,
    code = false,
    value = $bindable(),
    ...rest
  }: Omit<HTMLTextareaAttributes, 'class'> & { label: string; hint?: string; code?: boolean } = $props();
  const id = $props.id();
</script>

<Field.Field>
  <Field.Label for={id}>{label}</Field.Label>
  <Textarea {id} bind:value class={cn('field-sizing-fixed max-h-96 min-h-0', code && 'font-mono')} aria-describedby={hint && `${id}-hint`} {...rest} />
  {#if hint}<Field.Description id="{id}-hint">{hint}</Field.Description>{/if}
</Field.Field>
