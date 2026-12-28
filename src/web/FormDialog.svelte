<script lang="ts">
  import CloseIcon from '@lucide/svelte/icons/x';
  import type { Component, Snippet } from 'svelte';
  import * as Dialog from '$lib/components/ui/dialog/index.js';
  import IconButton from './IconButton.svelte';
  import Problem from './Problem.svelte';

  interface Props {
    title: string;
    onclose: () => void;
    onsubmit: () => void;
    submit: { icon: Component; label: string; danger?: boolean };
    busy: boolean;
    error: string | null;
    children: Snippet;
    /** Goes in front of the buttons. */
    extra?: Snippet;
    wide?: boolean;
  }
  let { title, onclose, onsubmit, submit, busy, error, children, extra, wide = false }: Props = $props();
</script>

<Dialog.Root open onOpenChange={(open) => !open && onclose()}>
  <!-- A click next to the dialog must not throw away what was typed. -->
  <Dialog.Content
    class={['max-h-[calc(100dvh-2rem)] overflow-y-auto', wide && 'sm:max-w-2xl']}
    showCloseButton={false}
    interactOutsideBehavior="ignore"
  >
    <form
      class="flex min-w-0 flex-col gap-5"
      onsubmit={(event) => {
        event.preventDefault();
        onsubmit();
      }}
    >
      <Dialog.Title class="text-lg leading-snug font-semibold wrap-anywhere">{title}</Dialog.Title>
      {@render children()}
      <Problem text={error} />
      <div class="flex items-center justify-end gap-2">
        {@render extra?.()}
        <IconButton icon={CloseIcon} label="Cancel" onclick={onclose} />
        <IconButton
          type="submit"
          icon={submit.icon}
          label={submit.label}
          variant={submit.danger ? 'destructive' : 'default'}
          disabled={busy}
        />
      </div>
    </form>
  </Dialog.Content>
</Dialog.Root>
