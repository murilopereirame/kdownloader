<script lang="ts" module>
  export type Ask = 'remove' | 'parts' | 'unpack' | 'captcha' | 'password';
</script>

<script lang="ts">
  import UnpackIcon from '@lucide/svelte/icons/archive-restore';
  import DownIcon from '@lucide/svelte/icons/chevron-down';
  import UpIcon from '@lucide/svelte/icons/chevron-up';
  import KeyIcon from '@lucide/svelte/icons/key-round';
  import PauseIcon from '@lucide/svelte/icons/pause';
  import PlayIcon from '@lucide/svelte/icons/play';
  import AddIcon from '@lucide/svelte/icons/plus';
  import CaptchaIcon from '@lucide/svelte/icons/square-check-big';
  import TrashIcon from '@lucide/svelte/icons/trash-2';
  import type { PackageView } from '../shared/types.js';
  import { Action, api } from './api.svelte.js';
  import { bytes } from './format.js';
  import IconButton from './IconButton.svelte';
  import Parts from './Parts.svelte';
  import Problem from './Problem.svelte';
  import { fileStatus, hostOf, sum, summarize } from './summary.js';

  let { pack, onchange, onask }: { pack: PackageView; onchange: () => Promise<void>; onask: (what: Ask) => void } = $props();
  let open = $state(false);
  const action = new Action();
  const files = $derived(pack.files);
  const { status, detail, attention, running, group } = $derived(summarize(pack));
  const total = $derived(sum(files, 'total'));
  const finished = $derived(files.filter((file) => file.status === 'done').length);
  const hosts = $derived([...new Set(files.map((file) => hostOf(file.url)))].join(', '));
  const downloaded = $derived(finished === files.length);
  const split = $derived(files.length > 1 || !!pack.missing);
  const canAdd = $derived(split && (!!pack.missing || files.some((file) => file.status === 'failed') || pack.unpack.status === 'failed'));
  const canUnpack = $derived(downloaded && pack.archive && !pack.missing && ['none', 'failed', 'password'].includes(pack.unpack.status));
  const verb = $derived(running ? 'Pause' : 'Resume');
  const act = () =>
    void action.run(async () => {
      await api('POST', `/downloads/${pack.id}/${verb.toLowerCase()}`);
      await onchange();
    });
</script>

<article class="flex flex-col gap-3 px-4 py-4 md:px-5">
  <div class="flex flex-wrap items-center gap-x-6 gap-y-3">
    <div class="min-w-0 flex-[3_1_100%] wrap-anywhere md:flex-[3_1_12rem]">
      <h2 class="text-base font-semibold">{pack.name}</h2>
      <p class="text-muted-foreground text-sm">{pack.route === 'Direct' ? hosts : `${hosts} · via ${pack.route}`}</p>
    </div>
    <div class="flex min-w-0 flex-[4_1_100%] flex-col gap-1.5 md:flex-[4_1_13rem]">
      <Parts {files} />
      <p class="text-muted-foreground flex justify-between gap-3 text-sm">
        <span>{files.length > 1 ? `${finished} of ${files.length} files` : 'Single file'}</span>
        <span>{group === 'Done' ? bytes(total) : total ? `${bytes(sum(files, 'done'))} of ${bytes(total)}` : ''}</span>
      </p>
    </div>
    <div class="min-w-0 flex-[2_1_9rem] text-sm wrap-anywhere">
      <strong class={['font-semibold', attention && 'text-warning']}>{status}</strong>
      <p class="text-muted-foreground">{detail}</p>
    </div>
    <div class="ml-auto flex flex-none justify-end gap-1.5 xl:w-46">
      {#if files.some((file) => file.status === 'captcha')}
        <IconButton icon={CaptchaIcon} label="Solve the captcha for {pack.name}" variant="default" onclick={() => onask('captcha')} />
      {/if}
      {#if files.some((file) => file.status === 'password')}
        <IconButton icon={KeyIcon} label="Enter the link password for {pack.name}" variant="default" onclick={() => onask('password')} />
      {/if}
      {#if canAdd}<IconButton icon={AddIcon} label="Add parts to {pack.name}" onclick={() => onask('parts')} />{/if}
      {#if canUnpack}<IconButton icon={UnpackIcon} label="Unpack {pack.name}" onclick={() => onask('unpack')} />{/if}
      {#if !downloaded}
        <IconButton icon={running ? PauseIcon : PlayIcon} label="{verb} {pack.name}" disabled={action.busy} onclick={act} />
      {/if}
      <IconButton icon={TrashIcon} label="Remove {pack.name}" onclick={() => onask('remove')} />
      <IconButton
        icon={open ? UpIcon : DownIcon}
        label="{open ? 'Hide' : 'Show'} files in {pack.name}"
        variant="ghost"
        aria-expanded={open}
        onclick={() => (open = !open)}
      />
    </div>
  </div>
  <Problem text={action.error} />
  {#if open}
    <ul class="divide-y border-t text-sm">
      {#each files as file (file.id)}
        <li class="flex flex-wrap gap-x-6 gap-y-1 py-2">
          <span class="min-w-0 flex-[3_1_14rem] wrap-anywhere">{file.name}</span>
          <span class="text-muted-foreground flex-[2_1_10rem]">{fileStatus(file)}</span>
          <span class="text-muted-foreground flex-[0_0_5rem] md:text-right">{file.total ? bytes(file.total) : ''}</span>
        </li>
      {/each}
    </ul>
  {/if}
</article>
