<script lang="ts">
  import SystemIcon from '@lucide/svelte/icons/monitor';
  import MoonIcon from '@lucide/svelte/icons/moon';
  import SunIcon from '@lucide/svelte/icons/sun';
  import type { Component, Snippet } from 'svelte';
  import * as Menu from '$lib/components/ui/dropdown-menu/index.js';
  import { type Theme, theme } from './theme.svelte.js';

  /** The button is up to the page, because it looks different in each place. */
  let { trigger, side = 'top' }: { trigger: Snippet<[{ props: Record<string, unknown>; icon: Component }]>; side?: 'top' | 'bottom' } = $props();
  const icon = $derived(theme.dark ? MoonIcon : SunIcon);
  const CHOICES: { value: Theme; name: string; icon: Component }[] = [
    { value: 'light', name: 'Light', icon: SunIcon },
    { value: 'dark', name: 'Dark', icon: MoonIcon },
    { value: 'system', name: 'Same as this device', icon: SystemIcon },
  ];
</script>

<Menu.Root>
  <Menu.Trigger>
    {#snippet child({ props })}{@render trigger({ props, icon })}{/snippet}
  </Menu.Trigger>
  <Menu.Content {side} align="start" class="w-auto min-w-48">
    <Menu.RadioGroup bind:value={() => theme.chosen, (value) => (theme.chosen = value as Theme)}>
      {#each CHOICES as { value, name, icon: Icon } (value)}
        <Menu.RadioItem {value} closeOnSelect class="pointer-coarse:min-h-10"><Icon />{name}</Menu.RadioItem>
      {/each}
    </Menu.RadioGroup>
  </Menu.Content>
</Menu.Root>
