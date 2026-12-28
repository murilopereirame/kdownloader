<script lang="ts">
  import * as Tabs from '$lib/components/ui/tabs/index.js';
  import type { SessionView } from '../shared/types.js';
  import ArchivePasswords from './settings/ArchivePasswords.svelte';
  import Password from './settings/Password.svelte';
  import People from './settings/People.svelte';
  import Routes from './settings/Routes.svelte';
  import Speed from './settings/Speed.svelte';
  import Webhooks from './settings/Webhooks.svelte';

  let { user, tab }: { user: NonNullable<SessionView['user']>; tab: string | undefined } = $props();
  const admin = $derived(user.role === 'admin');
  const tabs = $derived([
    ...(admin ? [{ value: 'routes', name: 'Routes' }] : []),
    { value: 'downloads', name: 'Downloads' },
    { value: 'webhooks', name: 'Webhooks' },
    { value: 'accounts', name: admin ? 'Accounts' : 'Account' },
  ]);
  const current = $derived(tabs.find(({ value }) => value === tab)?.value ?? tabs[0]!.value);
</script>

<h1 class="text-2xl font-bold tracking-tight">Settings</h1>
<!-- The tab is in the address, so that a reload stays there. -->
<Tabs.Root bind:value={() => current, (value) => (location.hash = `#/settings/${value}`)} class="gap-4">
  <Tabs.List class="max-sm:w-full pointer-coarse:h-11!" aria-label="Settings">
    {#each tabs as { value, name } (value)}<Tabs.Trigger {value} class="sm:px-3">{name}</Tabs.Trigger>{/each}
  </Tabs.List>
  <Tabs.Content value={current} class="flex flex-col gap-5">
    {#if current === 'routes'}
      <Routes />
    {:else if current === 'downloads'}
      {#if admin}<Speed />{/if}
      <ArchivePasswords />
    {:else if current === 'webhooks'}
      <Webhooks />
    {:else}
      {#if admin}<People me={user.id} />{/if}
      <Password />
    {/if}
  </Tabs.Content>
</Tabs.Root>
