<script lang="ts">
  import SignInIcon from '@lucide/svelte/icons/log-in';
  import { Button } from '$lib/components/ui/button/index.js';
  import * as Card from '$lib/components/ui/card/index.js';
  import { Action, api } from './api.svelte.js';
  import IconButton from './IconButton.svelte';
  import Problem from './Problem.svelte';
  import TextField from './TextField.svelte';
  import ThemeMenu from './ThemeMenu.svelte';

  let { setup, ondone }: { setup: boolean; ondone: () => Promise<void> } = $props();
  let username = $state('');
  let password = $state('');
  const action = new Action();
  const submit = (event: SubmitEvent) => {
    event.preventDefault();
    void action.run(async () => {
      await api('POST', setup ? '/setup' : '/login', { username, password });
      await ondone();
    });
  };
</script>

<main class="relative grid min-h-svh place-items-center p-4">
  <div class="absolute top-4 right-4">
    <ThemeMenu side="bottom">
      {#snippet trigger({ props, icon: Icon })}
        <Button {...props} variant="ghost" size="icon" class="pointer-coarse:size-11" title="Theme" aria-label="Theme"><Icon /></Button>
      {/snippet}
    </ThemeMenu>
  </div>
  <Card.Root class="w-full max-w-sm">
    <Card.Header class="justify-items-center text-center">
      <img src="/icon.svg" alt="" class="mb-3 size-16" />
      <Card.Title><h1 class="text-2xl font-bold tracking-tight">KDownloader</h1></Card.Title>
      <Card.Description>
        {setup ? 'Create the first account. It can add other people later.' : 'Sign in to see your downloads.'}
      </Card.Description>
    </Card.Header>
    <Card.Content>
      <form class="flex flex-col gap-5" onsubmit={submit}>
        <!-- svelte-ignore a11y_autofocus -->
        <TextField label="Name" bind:value={username} autocomplete="username" autocapitalize="none" required autofocus />
        <TextField
          label="Password"
          type="password"
          bind:value={password}
          autocomplete={setup ? 'new-password' : 'current-password'}
          minlength={setup ? 8 : undefined}
          hint={setup ? 'At least 8 characters' : undefined}
          required
        />
        <Problem text={action.error} />
        <div class="flex justify-end">
          <IconButton type="submit" icon={SignInIcon} label={setup ? 'Create account' : 'Sign in'} variant="default" disabled={action.busy} />
        </div>
      </form>
    </Card.Content>
  </Card.Root>
</main>
