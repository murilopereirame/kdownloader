<script lang="ts">
  import type { Snippet } from 'svelte';
  import * as Card from '$lib/components/ui/card/index.js';
  import Problem from './Problem.svelte';

  /** A part of the settings page. */
  let { title, about, actions, error, children }: { title: string; about: string; actions?: Snippet; error?: string | null; children: Snippet } = $props();
</script>

<Card.Root>
  <Card.Header>
    <Card.Title><h2 class="text-base font-semibold">{title}</h2></Card.Title>
    <Card.Description class="max-w-prose">{about}</Card.Description>
    {#if actions}<Card.Action class="flex gap-2">{@render actions()}</Card.Action>{/if}
  </Card.Header>
  <Card.Content class="flex flex-col gap-4">
    <Problem text={error} />
    {@render children()}
  </Card.Content>
</Card.Root>
