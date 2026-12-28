<script lang="ts" generics="T">
  import type { Snippet } from 'svelte';
  import * as Table from '$lib/components/ui/table/index.js';

  /** A table of the settings page. The last column has the buttons. */
  interface Props {
    columns: string[];
    /** Null while they are loading. */
    items: T[] | null;
    key: (item: T) => string | number;
    empty: string;
    row: Snippet<[T]>;
    actions: Snippet<[T]>;
  }
  let { columns, items, key, empty, row, actions }: Props = $props();
</script>

{#if items?.length}
  <div class="rounded-md border">
    <Table.Root class="[&_td]:px-3 [&_td]:whitespace-normal [&_th]:px-3 [&_tbody_th]:h-14">
      <Table.Header>
        <Table.Row>
          {#each columns as column (column)}<Table.Head scope="col">{column}</Table.Head>{/each}
          <Table.Head scope="col"><span class="sr-only">Actions</span></Table.Head>
        </Table.Row>
      </Table.Header>
      <Table.Body>
        {#each items as item (key(item))}
          <Table.Row>
            {@render row(item)}
            <Table.Cell><div class="flex items-center justify-end gap-1.5">{@render actions(item)}</div></Table.Cell>
          </Table.Row>
        {/each}
      </Table.Body>
    </Table.Root>
  </div>
{:else if items}
  <p class="text-muted-foreground rounded-md border border-dashed p-6 text-center">{empty}</p>
{/if}
