<script lang="ts">
  import DownloadsIcon from '@lucide/svelte/icons/download';
  import PauseIcon from '@lucide/svelte/icons/pause';
  import PlayIcon from '@lucide/svelte/icons/play';
  import AddIcon from '@lucide/svelte/icons/plus';
  import * as Card from '$lib/components/ui/card/index.js';
  import * as Empty from '$lib/components/ui/empty/index.js';
  import * as Tabs from '$lib/components/ui/tabs/index.js';
  import type { DownloadsView, PackageView } from '../shared/types.js';
  import { Action, api, Load } from './api.svelte.js';
  import Captcha from './Captcha.svelte';
  import DownloadDialog from './DownloadDialog.svelte';
  import DownloadRow, { type Ask } from './DownloadRow.svelte';
  import { bytes } from './format.js';
  import IconButton from './IconButton.svelte';
  import { LOOK } from './Parts.svelte';
  import Problem from './Problem.svelte';
  import { sum, summarize } from './summary.js';

  const TABS = ['All', 'Active', 'Waiting', 'Done'] as const;
  const LEGEND = [
    ['done', 'done'],
    ['active', 'downloading'],
    ['attention', 'needs a look'],
    ['queued', 'queued'],
  ] as const;

  const list = new Load<DownloadsView>('/downloads', 1000);
  const action = new Action();
  let tab = $state<string>('All');
  let asking = $state.raw<{ what: Ask; pack: PackageView } | null>(null);
  const packages = $derived(list.data?.packages ?? []);
  const groups = $derived(packages.map((pack) => summarize(pack)));
  const running = $derived(groups.some((group) => group.running));
  const paused = $derived(packages.some((pack) => pack.files.some((file) => file.status === 'paused')));
  const speed = $derived(packages.reduce((total, pack) => total + sum(pack.files, 'speed'), 0));
  const shown = $derived(packages.filter((_, i) => tab === 'All' || groups[i]!.group === tab));
  const captchas = $derived((packages.find((pack) => pack.id === asking?.pack.id)?.files ?? []).filter((file) => file.status === 'captcha'));
  $effect(() => {
    if (asking?.what === 'captcha' && !captchas.length) asking = null;
  });
  const close = () => (asking = null);
  const all = (verb: 'pause' | 'resume') =>
    void action.run(async () => {
      await api('POST', `/downloads/${verb}`);
      await list.reload();
    });
</script>

<div class="flex items-center gap-2">
  <h1 class="mr-auto text-2xl font-bold tracking-tight">Downloads</h1>
  <span class="mr-2 text-lg font-semibold">{bytes(speed)}/s</span>
  {#if running}
    <IconButton icon={PauseIcon} label="Pause all" disabled={action.busy} onclick={() => all('pause')} />
  {:else}
    <IconButton icon={PlayIcon} label="Resume all" disabled={action.busy || !paused} onclick={() => all('resume')} />
  {/if}
  <IconButton icon={AddIcon} label="Add links" variant="default" href="#/add" />
</div>
<Problem text={list.error ?? action.error} />
<Tabs.Root bind:value={tab} class="gap-4">
  <Tabs.List class="pointer-coarse:h-11!" aria-label="Filter">
    {#each TABS as name (name)}
      <Tabs.Trigger value={name} class="px-3">
        {name}
        <span class="text-muted-foreground text-xs">{name === 'All' ? packages.length : groups.filter((group) => group.group === name).length}</span>
      </Tabs.Trigger>
    {/each}
  </Tabs.List>
  {#if list.data}
    <Tabs.Content value={tab} class="flex flex-col gap-4">
      <Card.Root class="gap-0 divide-y py-0">
        {#each shown as pack (pack.id)}
          <DownloadRow {pack} onchange={list.reload} onask={(what) => (asking = { what, pack })} />
        {:else}
          <Empty.Root>
            <Empty.Header>
              <Empty.Media variant="icon"><DownloadsIcon /></Empty.Media>
              <Empty.Title>{packages.length ? 'Nothing here right now' : 'Your list is empty'}</Empty.Title>
              {#if !packages.length}<Empty.Description><a href="#/add">Add your first links</a></Empty.Description>{/if}
            </Empty.Header>
          </Empty.Root>
        {/each}
      </Card.Root>
      <p class="text-muted-foreground flex flex-wrap gap-x-5 gap-y-2 text-sm">
        <span>One block is one file:</span>
        {#each LEGEND as [look, name] (look)}
          <span class="inline-flex items-center gap-1.5"><i class={['h-3 w-4 rounded-[3px]', LOOK[look][look === 'active' ? 1 : 0]]}></i>{name}</span>
        {/each}
        <span class="md:ml-auto">{bytes(list.data.freeBytes)} free</span>
      </p>
    </Tabs.Content>
  {/if}
</Tabs.Root>

{#if asking?.what === 'captcha'}
  {#if captchas[0]}
    <Captcha file={captchas[0]} left={captchas.length} onclose={close} ondone={list.reload} />
  {/if}
{:else if asking}
  <DownloadDialog what={asking.what} pack={asking.pack} onclose={close} ondone={list.reload} />
{/if}
