<script lang="ts">
  import RefreshIcon from '@lucide/svelte/icons/refresh-cw';
  import CloseIcon from '@lucide/svelte/icons/x';
  import * as Dialog from '$lib/components/ui/dialog/index.js';
  import type { FileView } from '../shared/types.js';
  import CaptchaPage from './CaptchaPage.svelte';
  import IconButton from './IconButton.svelte';

  let { file, left, onclose, ondone }: { file: FileView; left: number; onclose: () => void; ondone: () => Promise<void> } = $props();
  let round = $state(0);
  let opening = $state(true);
  // The list is loaded again every second, and that must not open the page again.
  const id = $derived(file.id);
</script>

<Dialog.Root open onOpenChange={(open) => !open && onclose()}>
  <Dialog.Content
    class="flex h-dvh max-w-none flex-col gap-3 rounded-none p-3 sm:h-[min(calc(100dvh-2rem),60rem)] sm:max-w-[min(calc(100vw-2rem),74rem)] sm:rounded-xl sm:p-5"
    showCloseButton={false}
    interactOutsideBehavior="ignore"
    onEscapeKeydown={(event) => {
      // Inside the page, Escape is for the page.
      if (document.activeElement instanceof HTMLCanvasElement) event.preventDefault();
    }}
  >
    <div class="flex items-center gap-2">
      <div class="min-w-0 flex-1 wrap-anywhere">
        <Dialog.Title class="text-lg leading-snug font-semibold">Solve the captcha</Dialog.Title>
        <Dialog.Description>{file.name}{left > 1 ? `, and ${left - 1} more after it` : ''}</Dialog.Description>
      </div>
      <IconButton icon={RefreshIcon} label="Start the page again" disabled={opening} onclick={() => round++} />
      <IconButton icon={CloseIcon} label="Close" onclick={onclose} />
    </div>
    {#key `${id} ${round}`}
      <CaptchaPage {id} bind:opening {ondone} />
    {/key}
    <p class="text-muted-foreground text-sm">The download starts by itself once the site lets it. Ads that open are closed for you.</p>
  </Dialog.Content>
</Dialog.Root>
