<script lang="ts">
  import DownloadsIcon from '@lucide/svelte/icons/download';
  import SignOutIcon from '@lucide/svelte/icons/log-out';
  import AddIcon from '@lucide/svelte/icons/plus';
  import SettingsIcon from '@lucide/svelte/icons/settings';
  import { onMount } from 'svelte';
  import * as Sidebar from '$lib/components/ui/sidebar/index.js';
  import * as Tooltip from '$lib/components/ui/tooltip/index.js';
  import type { SessionView } from '../shared/types.js';
  import AddLinks from './AddLinks.svelte';
  import { api, session } from './api.svelte.js';
  import Downloads from './Downloads.svelte';
  import Problem from './Problem.svelte';
  import SettingsPage from './Settings.svelte';
  import SignIn from './SignIn.svelte';
  import { theme } from './theme.svelte.js';
  import ThemeMenu from './ThemeMenu.svelte';

  const PAGES = [
    { path: '#/', name: 'Downloads', icon: DownloadsIcon },
    { path: '#/add', name: 'Add links', icon: AddIcon },
    { path: '#/settings', name: 'Settings', icon: SettingsIcon },
  ];

  let view = $state.raw<SessionView | null>(null);
  let error = $state<string | null>(null);
  let open = $state(localStorage.getItem('kd-menu') !== 'slim');
  let hash = $state(location.hash);
  const page = $derived(PAGES.findLast(({ path }) => hash === path || hash.startsWith(`${path}/`))?.path ?? '#/');

  const load = async () => {
    try {
      view = await api<SessionView>('GET', '/session');
      error = null;
    } catch (cause) {
      error = (cause as Error).message;
    }
  };
  onMount(() => {
    session.onSignedOut = () => void load();
    void load();
  });
  $effect(() => {
    document.documentElement.classList.toggle('dark', theme.dark);
  });
  const signOut = () => void api('POST', '/logout').then(load, load);
  const barItem =
    'text-muted-foreground aria-[current]:text-primary aria-[current]:font-semibold dark:aria-[current]:text-foreground focus-visible:ring-ring flex h-14 min-w-0 flex-1 flex-col items-center justify-center gap-1 rounded-md text-xs outline-none focus-visible:ring-2 [&_svg]:size-5';
</script>

<svelte:window onhashchange={() => (hash = location.hash)} />

{#if !view}
  <main class="mx-auto grid min-h-svh max-w-md place-items-center p-4"><Problem text={error} /></main>
{:else if !view.user}
  <Tooltip.Provider delayDuration={200}><SignIn setup={view.setup} ondone={load} /></Tooltip.Provider>
{:else}
  <Sidebar.Provider bind:open onOpenChange={(open) => localStorage.setItem('kd-menu', open ? 'open' : 'slim')} style="--sidebar-width: 14rem">
    <Sidebar.Root variant="inset" collapsible="icon">
      <Sidebar.Header class="flex-row items-center group-data-[collapsible=icon]:flex-col">
        <img src="/icon.svg" alt="" class="size-8 shrink-0" />
        <div class="grid min-w-0 flex-1 leading-tight group-data-[collapsible=icon]:hidden">
          <span class="font-semibold">KDownloader</span>
          <span class="text-muted-foreground truncate text-xs">{view.user.username}</span>
        </div>
        <Sidebar.Trigger class="size-8" title={open ? 'Collapse menu' : 'Expand menu'} aria-label={open ? 'Collapse menu' : 'Expand menu'} aria-expanded={open} />
      </Sidebar.Header>
      <Sidebar.Content>
        <Sidebar.Group>
          <nav aria-label="Main">
            <Sidebar.Menu>
              {#each PAGES as { path, name, icon: Icon } (path)}
                <Sidebar.MenuItem>
                  <Sidebar.MenuButton isActive={path === page} tooltipContent={name}>
                    {#snippet child({ props })}
                      <a {...props} href={path} aria-label={name} aria-current={path === page ? 'page' : undefined}><Icon /><span>{name}</span></a>
                    {/snippet}
                  </Sidebar.MenuButton>
                </Sidebar.MenuItem>
              {/each}
            </Sidebar.Menu>
          </nav>
        </Sidebar.Group>
      </Sidebar.Content>
      <Sidebar.Footer>
        <Sidebar.Menu>
          <Sidebar.MenuItem>
            <ThemeMenu>
              {#snippet trigger({ props, icon: Icon })}
                <Sidebar.MenuButton {...props} title={open ? undefined : 'Theme'} aria-label="Theme"><Icon /><span>Theme</span></Sidebar.MenuButton>
              {/snippet}
            </ThemeMenu>
          </Sidebar.MenuItem>
          <Sidebar.MenuItem>
            <Sidebar.MenuButton tooltipContent="Sign out" aria-label="Sign out" onclick={signOut}><SignOutIcon /><span>Sign out</span></Sidebar.MenuButton>
          </Sidebar.MenuItem>
        </Sidebar.Menu>
      </Sidebar.Footer>
    </Sidebar.Root>

    <Sidebar.Inset class="min-w-0 md:border">
      <div class="mx-auto flex w-full max-w-6xl flex-col gap-5 p-4 pb-24 md:p-8">
        {#if page === '#/'}<Downloads />{/if}
        {#if page === '#/add'}<AddLinks user={view.user} />{/if}
        {#if page === '#/settings'}<SettingsPage user={view.user} tab={hash.split('/')[2]} />{/if}
      </div>
    </Sidebar.Inset>

    <!-- On a phone the menu is a bar at the bottom. -->
    <nav aria-label="Main" class="bg-sidebar fixed inset-x-0 bottom-0 z-10 flex border-t px-1 pb-[env(safe-area-inset-bottom)] md:hidden">
      {#each PAGES as { path, name, icon: Icon } (path)}
        <a class={barItem} href={path} aria-current={path === page ? 'page' : undefined}><Icon />{name}</a>
      {/each}
      <ThemeMenu>
        {#snippet trigger({ props, icon: Icon })}
          <button {...props} type="button" class={barItem}><Icon />Theme</button>
        {/snippet}
      </ThemeMenu>
      <button type="button" class={barItem} onclick={signOut}><SignOutIcon />Sign out</button>
    </nav>
  </Sidebar.Provider>
{/if}
