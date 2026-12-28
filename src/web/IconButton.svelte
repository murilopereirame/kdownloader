<script lang="ts">
  import type { Component } from 'svelte';
  import { Button, type ButtonProps } from '$lib/components/ui/button/index.js';
  import * as Tooltip from '$lib/components/ui/tooltip/index.js';
  import { cn } from '$lib/utils.js';

  /** Icon-only by design. The label is its tooltip and what screen readers say. */
  let {
    icon: Icon,
    label,
    variant = 'outline',
    class: className,
    ...rest
  }: Omit<ButtonProps, 'size' | 'children' | 'ref'> & { icon: Component; label: string } = $props();
</script>

<Tooltip.Root>
  <Tooltip.Trigger>
    {#snippet child({ props })}
      <!-- Bigger on touch screens. -->
      <Button {...props} {...rest} {variant} size="icon" aria-label={label} class={cn('pointer-coarse:size-11', className)}>
        <Icon />
      </Button>
    {/snippet}
  </Tooltip.Trigger>
  <Tooltip.Content class="wrap-anywhere">{label}</Tooltip.Content>
</Tooltip.Root>
