<script lang="ts">
  import DownloadsIcon from '@lucide/svelte/icons/download';
  import KeyIcon from '@lucide/svelte/icons/key-round';
  import SearchIcon from '@lucide/svelte/icons/search';
  import * as Card from '$lib/components/ui/card/index.js';
  import * as Field from '$lib/components/ui/field/index.js';
  import * as InputGroup from '$lib/components/ui/input-group/index.js';
  import * as RadioGroup from '$lib/components/ui/radio-group/index.js';
  import * as Table from '$lib/components/ui/table/index.js';
  import { archiveOf, groupParts, mayMissLast, missingParts } from '../shared/parts.js';
  import type { CheckedLink, RouteView, SessionView } from '../shared/types.js';
  import { Action, api, Load } from './api.svelte.js';
  import { bytes, KINDS } from './format.js';
  import IconButton from './IconButton.svelte';
  import LinesField from './LinesField.svelte';
  import PasswordField from './PasswordField.svelte';
  import Problem from './Problem.svelte';
  import TickField from './TickField.svelte';

  /** A link with the password that was used to check it. */
  type Checked = CheckedLink & { linkPassword?: string };

  let { user }: { user: NonNullable<SessionView['user']> } = $props();
  const id = $props.id();
  const routes = new Load<RouteView[]>('/routes');
  const check = new Action();
  const add = new Action();
  let text = $state('');
  let folder = $state('');
  let unpack = $state(true);
  let deleteArchives = $state(false);
  let password = $state('');
  let routeId = $state<number | null>(null);
  let links = $state.raw<Checked[] | null>(null);
  let linkPassword = $state('');

  // The check already went through a route, so its answers only count for that one.
  const pickRoute = (value: string) => {
    routeId = value === 'site' ? null : Number(value);
    links = null;
  };
  const runCheck = (event: SubmitEvent) => {
    event.preventDefault();
    links = null;
    void check.run(async () => {
      links = await api<CheckedLink[]>('POST', '/check', { text, routeId });
    });
  };
  const locked = $derived(links?.filter((link) => link.locked && (link.error || !link.linkPassword)) ?? []);
  /** Checks what is still locked again. A folder turns into its files, so the new answers can be more. */
  const unlock = (event: SubmitEvent) => {
    event.preventDefault();
    void check.run(async () => {
      const [before, asked, used] = [links!, locked, linkPassword];
      const answers: Checked[] = [];
      for (const routeId of new Set(asked.map((link) => link.routeId))) {
        const urls = asked.filter((link) => link.routeId === routeId).map((link) => link.url);
        const checked = await api<CheckedLink[]>('POST', '/check', { text: urls.join('\n'), routeId, password: used });
        answers.push(...checked.map((link) => ({ ...link, linkPassword: used })));
      }
      links = [...before.filter((link) => !asked.includes(link)), ...answers];
      linkPassword = '';
    });
  };
  const good = $derived(links?.filter((link) => !link.error) ?? []);
  const start = () =>
    void add.run(async () => {
      const items = good.map(({ url, name, size, routeId, unnamed, locked, linkPassword: used }) => {
        return { url, name, size, routeId, unnamed, linkPassword: locked ? used || linkPassword : '' };
      });
      await api('POST', '/downloads', { folder, items, unpack, password, deleteArchives: unpack && deleteArchives });
      location.hash = '#/';
    });
  const routeName = (id: number) => routes.data?.find((route) => route.id === id)?.name ?? '';
  const chosen = $derived(routes.data?.find((route) => route.id === routeId));
  const groups = $derived(
    [...new Set(good.map((link) => link.routeId))].flatMap((id) => groupParts(good.filter((link) => link.routeId === id))),
  );
  const warnings = $derived(
    groups.flatMap(({ name, items }) => {
      if (items.some((item) => item.unnamed)) return [];
      const missing = missingParts(items.map((item) => item.name));
      if (missing) return [`${name}: ${missing}. You can start now and add it later.`];
      return mayMissLast(items) ? [`${name}: the last part may be missing, because the last one here is as big as the others.`] : [];
    }),
  );
  const archives = $derived(
    groups.some(({ items }) => {
      if (items.some((item) => item.unnamed)) return true;
      const names = items.map((item) => item.name);
      return archiveOf(names) ?? missingParts(names);
    }),
  );
  const choices = $derived([
    { value: 'site', name: 'Set for each site', about: 'Direct when a site has none', disabled: false },
    ...(routes.data ?? []).map((route) => ({
      value: String(route.id),
      name: route.name,
      about: route.checkError ? 'Not working right now' : (route.location ?? KINDS[route.type]),
      disabled: !route.available,
    })),
  ]);
</script>

<div>
  <h1 class="text-2xl font-bold tracking-tight">Add links</h1>
  <p class="text-muted-foreground text-sm">Paste links to files. Parts of the same archive are grouped for you.</p>
</div>
<form onsubmit={runCheck}>
  <Card.Root>
    <Card.Content class="flex flex-col gap-6">
      <LinesField label="Links" rows={5} bind:value={text} oninput={() => (links = null)} placeholder="https://" required />
      <Field.Set class="gap-3">
        <Field.Legend variant="label" class="mb-2">Download through</Field.Legend>
        <Problem text={routes.error} />
        <RadioGroup.Root
          value={routeId === null ? 'site' : String(routeId)}
          onValueChange={pickRoute}
          class="grid-cols-[repeat(auto-fill,minmax(12rem,1fr))] gap-2"
          aria-label="Download through"
        >
          {#each choices as { value, name, about, disabled } (value)}
            <Field.Label for="{id}-{value}">
              <Field.Field orientation="horizontal" data-disabled={disabled}>
                <Field.Content>
                  <Field.Title>{name}</Field.Title>
                  <Field.Description>{about}</Field.Description>
                </Field.Content>
                <RadioGroup.Item {value} {disabled} id="{id}-{value}" />
              </Field.Field>
            </Field.Label>
          {/each}
        </RadioGroup.Root>
      </Field.Set>
      {#if chosen && chosen.type !== 'direct'}
        <p class="bg-primary/10 rounded-md px-4 py-3">These downloads go through {chosen.name}. If it drops, they pause.</p>
      {/if}
      <Problem text={check.error} />
      <div class="flex items-center justify-end gap-3">
        <span class="text-muted-foreground" role="status">{check.busy ? 'Checking the links' : ''}</span>
        <IconButton type="submit" icon={SearchIcon} label="Check links" variant={links ? 'outline' : 'default'} disabled={check.busy || !text.trim()} />
      </div>
    </Card.Content>
  </Card.Root>
</form>
{#if links}
  <Card.Root>
    <Card.Header>
      <Card.Title><h2 class="text-base font-semibold">{good.length === 1 ? '1 file ready' : `${good.length} files ready`}</h2></Card.Title>
    </Card.Header>
    <Card.Content class="flex flex-col gap-5">
      <div class="rounded-md border">
        <Table.Root>
          <Table.Header>
            <Table.Row>
              {#each ['Name', 'Site', 'Size', 'Through', 'Check'] as name (name)}<Table.Head scope="col" class="px-3">{name}</Table.Head>{/each}
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {#each links as link (`${link.routeId} ${link.url}`)}
              <Table.Row>
                <Table.Head scope="row" class="min-w-48 px-3 py-2 wrap-anywhere whitespace-normal">{link.name}</Table.Head>
                <Table.Cell class="px-3">{link.host}</Table.Cell>
                <Table.Cell class="px-3">{link.size ? bytes(link.size) : 'Unknown'}</Table.Cell>
                <Table.Cell class="px-3">{routeName(link.routeId)}</Table.Cell>
                <Table.Cell class={['min-w-40 px-3 whitespace-normal', link.error && 'text-warning font-medium']}>
                  {link.error ?? (link.unnamed ? 'Ready, name follows' : 'Ready')}
                </Table.Cell>
              </Table.Row>
            {/each}
          </Table.Body>
        </Table.Root>
      </div>
      {#if locked.length}
        <form class="flex items-end gap-2" onsubmit={unlock}>
          <PasswordField
            label={locked.length === 1 ? 'Password for the locked link' : `Password for the ${locked.length} locked links`}
            bind:value={linkPassword}
            required
          />
          <IconButton type="submit" icon={KeyIcon} label="Use this password" disabled={check.busy || !linkPassword} />
        </form>
      {/if}
      <Problem text={warnings} warning />
      {#if archives}
        <div class="flex flex-wrap gap-x-8 gap-y-3">
          <TickField label="Unpack when all parts are there" bind:checked={unpack} />
          {#if unpack}<TickField label="Delete the archives afterwards" bind:checked={deleteArchives} />{/if}
        </div>
        {#if unpack}<PasswordField label="Archive password, if any" bind:value={password} placeholder="Your saved ones are tried too" />{/if}
      {/if}
      {#if good.length}
        <Problem text={add.error} />
        <div class="flex items-end gap-2">
          <Field.Field>
            <Field.Label for="{id}-folder">Save in</Field.Label>
            <InputGroup.Root>
              <InputGroup.Addon class="font-normal">/downloads/{user.username.toLowerCase()}/</InputGroup.Addon>
              <InputGroup.Input id="{id}-folder" class="pl-0.5!" bind:value={folder} placeholder="folder, if you want one" maxlength={500} />
            </InputGroup.Root>
          </Field.Field>
          <IconButton
            icon={DownloadsIcon}
            label={groups.length === 1 ? 'Start 1 download' : `Start ${groups.length} downloads`}
            variant="default"
            disabled={add.busy}
            onclick={start}
          />
        </div>
      {/if}
    </Card.Content>
  </Card.Root>
{/if}
