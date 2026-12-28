<script lang="ts" module>
  import type { FileStatus } from '../shared/types.js';

  /** The empty and the filled color of a block. */
  export const LOOK: Record<'done' | 'active' | 'attention' | 'queued', [string, string]> = {
    done: ['bg-foreground/80', ''],
    active: ['bg-track', 'bg-primary'],
    attention: ['bg-warning-fill', 'bg-warning'],
    queued: ['bg-track', 'bg-muted-foreground/60'],
  };
  const lookOf = (status: FileStatus) => {
    if (status === 'done' || status === 'active') return LOOK[status];
    return ['failed', 'waiting_route', 'captcha', 'password'].includes(status) ? LOOK.attention : LOOK.queued;
  };
</script>

<script lang="ts">
  import type { FileView } from '../shared/types.js';

  /** One block for each part of the package. */
  let { files }: { files: FileView[] } = $props();
  const done = $derived(files.filter((file) => file.status === 'done').length);
  const dense = $derived(files.length > 40);
</script>

<div class={['flex h-3', dense ? 'gap-px' : 'gap-0.5']} role="img" aria-label="{done} of {files.length} files finished">
  {#each files as file (file.id)}
    {const [empty, filled] = $derived(lookOf(file.status))}
    <span class={['flex-1 overflow-hidden', !dense && 'rounded-[3px]', empty]}>
      <span
        class={['block h-full transition-[width] duration-500', filled]}
        style:width="{file.status === 'done' ? 100 : file.total ? (file.done / file.total) * 100 : 0}%"
      ></span>
    </span>
  {/each}
</div>
