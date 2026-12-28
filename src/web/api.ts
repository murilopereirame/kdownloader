import { useCallback, useEffect, useRef, useState } from 'react';

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

/** Set by App, so any call that finds the session gone leads back to the sign-in page. */
export const session = { onSignedOut: () => {} };

export async function api<T>(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, body?: unknown): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api${path}`, {
      method,
      headers: { 'x-kdownloader': '1', ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError('KDownloader is not answering. Is it still running?', 0);
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    if (response.status === 401 && path !== '/login') session.onSignedOut();
    throw new ApiError(data.error ?? `The server answered ${response.status}.`, response.status);
  }
  return data as T;
}

/** Loads from the server, and again every `every` ms while the page is visible. */
export function useLoad<T>(path: string, every?: number) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const latest = useRef(0);
  const reload = useCallback(async () => {
    const turn = ++latest.current;
    try {
      const next = await api<T>('GET', path);
      // An older answer that arrives late must not undo a newer one.
      if (turn !== latest.current) return;
      setData(next);
      setError(null);
    } catch (cause) {
      if (turn === latest.current) setError((cause as Error).message);
    }
  }, [path]);
  useEffect(() => {
    void reload();
    if (!every) return;
    const timer = setInterval(() => {
      if (!document.hidden) void reload();
    }, every);
    return () => clearInterval(timer);
  }, [reload, every]);
  return { data, error, reload };
}

/** Runs an action, keeps its error message, and knows whether it's still going. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
      return true;
    } catch (cause) {
      setError((cause as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, run };
}
