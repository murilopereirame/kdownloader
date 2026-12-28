import { type KeyboardEvent, type PointerEvent, useEffect, useRef, useState } from 'react';
import type { FileView, PageInput } from '../shared/types.js';
import { api } from './api.js';
import { IconButton, Problem } from './ui.js';

const SPECIAL = ['Backspace', 'Tab', 'Enter', 'Escape', 'ArrowLeft', 'ArrowUp', 'ArrowRight', 'ArrowDown', 'Delete'];

/** Shows a page from the browser on the server, and passes on what the person does. */
export function Captcha({ file, left, onClose, onDone }: { file: FileView; left: number; onClose: () => void; onDone: () => Promise<void> }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const screen = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const waiting = useRef<PageInput[]>([]);
  const sending = useRef(false);
  const touch = useRef<{ from: { x: number; y: number }; y: number; scrolled: boolean } | null>(null);
  const [state, setState] = useState<'opening' | 'open' | 'closed'>('opening');
  const [error, setError] = useState<string | null>(null);
  const [round, setRound] = useState(0);
  const path = `/files/${file.id}/page`;

  useEffect(() => dialog.current?.showModal(), []);
  useEffect(() => {
    let stopped = false;
    const watch = async () => {
      setState('opening');
      setError(null);
      const { clientWidth, clientHeight } = screen.current!;
      const width = Math.round(Math.min(1600, Math.max(320, clientWidth)));
      const height = Math.round(Math.min(1200, Math.max(320, clientHeight)));
      await api('POST', path, { width, height });
      let count = 0;
      while (!stopped) {
        const reply = await fetch(`/api${path}?after=${count}`);
        if (stopped) return;
        if (reply.status === 204) continue;
        if (reply.status === 410) {
          await onDone();
          return setState('closed');
        }
        if (!reply.ok) throw new Error('The page could not be shown.');
        count = Number(reply.headers.get('x-picture'));
        const image = await createImageBitmap(await reply.blob());
        const target = canvas.current;
        if (stopped || !target) return;
        if (target.width !== image.width || target.height !== image.height) Object.assign(target, { width: image.width, height: image.height });
        target.getContext('2d')!.drawImage(image, 0, 0);
        setState('open');
      }
    };
    watch().catch((cause) => {
      if (stopped) return;
      setError((cause as Error).message);
      setState('closed');
    });
    return () => {
      stopped = true;
      void api('DELETE', path).catch(() => {});
    };
  }, [path, round]);

  const flush = async () => {
    if (sending.current) return;
    sending.current = true;
    try {
      while (waiting.current.length) await api('POST', `${path}/input`, { events: waiting.current.splice(0, 200) });
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      sending.current = false;
    }
  };
  const send = (event: PageInput) => {
    const last = waiting.current.at(-1);
    // Only the newest position matters while the last batch is on its way.
    if (event.type === 'move' && last?.type === 'move') waiting.current.pop();
    waiting.current.push(event);
    void flush();
  };
  const at = (event: { clientX: number; clientY: number }) => {
    const target = canvas.current!;
    const box = target.getBoundingClientRect();
    return {
      x: Math.max(0, ((event.clientX - box.left) / box.width) * target.width),
      y: Math.max(0, ((event.clientY - box.top) / box.height) * target.height),
    };
  };
  /** A tap is a click. Dragging scrolls the page, as on any phone. */
  const finger = (type: 'move' | 'down' | 'up', event: PointerEvent) => {
    if (type === 'down') {
      canvas.current!.setPointerCapture(event.pointerId);
      touch.current = { from: at(event), y: event.clientY, scrolled: false };
    }
    const now = touch.current;
    if (!now) return;
    if (type === 'move' && Math.abs(event.clientY - now.y) > 30) {
      send({ type: event.clientY > now.y ? 'wheelUp' : 'wheelDown', ...now.from });
      Object.assign(now, { y: event.clientY, scrolled: true });
    }
    if (type !== 'up') return;
    touch.current = null;
    if (!now.scrolled) for (const step of ['move', 'down', 'up'] as const) send({ type: step, ...now.from });
  };
  const pointer = (type: 'move' | 'down' | 'up') => (event: PointerEvent) => {
    if (event.button > 0) return;
    if (event.pointerType === 'touch') return finger(type, event);
    if (type === 'down') {
      canvas.current!.focus();
      canvas.current!.setPointerCapture(event.pointerId);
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
  useEffect(() => {
    const target = canvas.current!;
    let turned = 0;
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      // Touchpads send many tiny steps, a mouse sends a few big ones.
      turned += event.deltaMode ? event.deltaY * 40 : event.deltaY;
      if (Math.abs(turned) < 50) return;
      send({ type: turned < 0 ? 'wheelUp' : 'wheelDown', ...at(event) });
      turned = 0;
    };
    target.addEventListener('wheel', wheel, { passive: false });
    return () => target.removeEventListener('wheel', wheel);
  }, [path]);

  return (
    <dialog ref={dialog} className="captcha" onClose={onClose} aria-labelledby="captcha-title">
      <div className="section-title">
        <div className="grow">
          <h2 id="captcha-title">Solve the captcha</h2>
          <p className="muted">
            {file.name}
            {left > 1 && `, and ${left - 1} more after it`}
          </p>
        </div>
        <IconButton icon="refresh" label="Start the page again" disabled={state === 'opening'} onClick={() => setRound(round + 1)} />
        <IconButton icon="close" label="Close" onClick={() => dialog.current?.close()} />
      </div>
      <Problem>{error}</Problem>
      <div ref={screen} className="screen">
        <canvas
          ref={canvas}
          tabIndex={0}
          role="application"
          aria-label="Page of the file site"
          onPointerDown={pointer('down')}
          onPointerMove={pointer('move')}
          onPointerUp={pointer('up')}
          onKeyDown={key}
          onContextMenu={(event) => event.preventDefault()}
        />
        {state !== 'open' && (
          <p role="status">
            {state === 'opening' ? 'Opening the page' : 'The page has closed. Start it again if the file still waits.'}
          </p>
        )}
      </div>
      <p className="hint">The download starts by itself once the site lets it. Ads that open are closed for you.</p>
    </dialog>
  );
}
