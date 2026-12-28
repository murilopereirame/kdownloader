<script lang="ts">
  import { onMount } from 'svelte';
  import { on } from 'svelte/events';
  import type { PageInput } from '../shared/types.js';
  import { api } from './api.svelte.js';
  import Problem from './Problem.svelte';

  const SPECIAL = ['Backspace', 'Tab', 'Enter', 'Escape', 'ArrowLeft', 'ArrowUp', 'ArrowRight', 'ArrowDown', 'Delete'];

  /** Shows a page from the browser on the server, and passes on what the person does. */
  let { id, opening = $bindable(), ondone }: { id: number; opening: boolean; ondone: () => Promise<void> } = $props();
  let screen: HTMLDivElement;
  let canvas: HTMLCanvasElement;
  let phase = $state<'opening' | 'open' | 'closed'>('opening');
  let error = $state<string | null>(null);
  // svelte-ignore state_referenced_locally
  const path = `/files/${id}/page`;

  const show = (next: typeof phase) => {
    phase = next;
    opening = next === 'opening';
  };

  onMount(() => {
    let stopped = false;
    const watch = async () => {
      show('opening');
      const { clientWidth, clientHeight } = screen;
      const width = Math.round(Math.min(1600, Math.max(320, clientWidth)));
      const height = Math.round(Math.min(1200, Math.max(320, clientHeight)));
      await api('POST', path, { width, height });
      let count = 0;
      while (!stopped) {
        const reply = await fetch(`/api${path}?after=${count}`);
        if (stopped) return;
        if (reply.status === 204) continue;
        if (reply.status === 410) {
          await ondone();
          if (!stopped) show('closed');
          return;
        }
        if (!reply.ok) throw new Error('The page could not be shown.');
        count = Number(reply.headers.get('x-picture'));
        const image = await createImageBitmap(await reply.blob());
        if (stopped) return;
        if (canvas.width !== image.width || canvas.height !== image.height) Object.assign(canvas, { width: image.width, height: image.height });
        canvas.getContext('2d')!.drawImage(image, 0, 0);
        show('open');
      }
    };
    watch().catch((cause) => {
      if (stopped) return;
      error = (cause as Error).message;
      show('closed');
    });
    // Svelte's own "onwheel" could be passive, and then the page behind would scroll too.
    const off = on(canvas, 'wheel', wheel, { passive: false });
    return () => {
      stopped = true;
      off();
      void api('DELETE', path).catch(() => {});
    };
  });

  const waiting: PageInput[] = [];
  let sending = false;
  const flush = async () => {
    if (sending) return;
    sending = true;
    try {
      while (waiting.length) await api('POST', `${path}/input`, { events: waiting.splice(0, 200) });
    } catch (cause) {
      error = (cause as Error).message;
    } finally {
      sending = false;
    }
  };
  const send = (event: PageInput) => {
    // Only the newest position matters while the last batch is on its way.
    if (event.type === 'move' && waiting.at(-1)?.type === 'move') waiting.pop();
    waiting.push(event);
    void flush();
  };
  const at = (event: { clientX: number; clientY: number }) => {
    const box = canvas.getBoundingClientRect();
    return {
      x: Math.max(0, ((event.clientX - box.left) / box.width) * canvas.width),
      y: Math.max(0, ((event.clientY - box.top) / box.height) * canvas.height),
    };
  };
  /** A tap is a click. Dragging scrolls the page, as on any phone. */
  let touch: { from: { x: number; y: number }; y: number; scrolled: boolean } | null = null;
  const finger = (type: 'move' | 'down' | 'up', event: PointerEvent) => {
    if (type === 'down') {
      canvas.setPointerCapture(event.pointerId);
      touch = { from: at(event), y: event.clientY, scrolled: false };
    }
    const now = touch;
    if (!now) return;
    if (type === 'move' && Math.abs(event.clientY - now.y) > 30) {
      send({ type: event.clientY > now.y ? 'wheelUp' : 'wheelDown', ...now.from });
      Object.assign(now, { y: event.clientY, scrolled: true });
    }
    if (type !== 'up') return;
    touch = null;
    if (!now.scrolled) for (const step of ['move', 'down', 'up'] as const) send({ type: step, ...now.from });
  };
  const pointer = (type: 'move' | 'down' | 'up') => (event: PointerEvent) => {
    if (event.button > 0) return;
    if (event.pointerType === 'touch') return finger(type, event);
    if (type === 'down') {
      canvas.focus();
      canvas.setPointerCapture(event.pointerId);
    }
    send({ type, ...at(event) });
  };
  const key = (event: KeyboardEvent) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (SPECIAL.includes(event.key)) send({ type: 'key', key: event.key });
    else if (event.key.length === 1) send({ type: 'text', text: event.key });
    else return;
    event.preventDefault();
  };
  let turned = 0;
  const wheel = (event: WheelEvent) => {
    event.preventDefault();
    // Touchpads send many tiny steps, a mouse sends a few big ones.
    turned += event.deltaMode ? event.deltaY * 40 : event.deltaY;
    if (Math.abs(turned) < 50) return;
    send({ type: turned < 0 ? 'wheelUp' : 'wheelDown', ...at(event) });
    turned = 0;
  };
</script>

<Problem text={error} />
<div bind:this={screen} class="bg-muted relative grid min-h-0 flex-1 place-items-start justify-items-center overflow-hidden rounded-md border">
  <!-- svelte-ignore a11y_no_interactive_element_to_noninteractive_role -->
  <canvas
    bind:this={canvas}
    class="focus-visible:ring-ring max-h-full max-w-full touch-none outline-none focus-visible:ring-2"
    tabindex="0"
    role="application"
    aria-label="Page of the file site"
    onpointerdown={pointer('down')}
    onpointermove={pointer('move')}
    onpointerup={pointer('up')}
    onkeydown={key}
    oncontextmenu={(event) => event.preventDefault()}
  ></canvas>
  {#if phase !== 'open'}
    <p role="status" class="bg-muted text-muted-foreground absolute inset-0 grid place-items-center p-5 text-center">
      {phase === 'opening' ? 'Opening the page' : 'The page has closed. Start it again if the file still waits.'}
    </p>
  {/if}
</div>
