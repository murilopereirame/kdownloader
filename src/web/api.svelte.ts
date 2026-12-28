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

/** Loads from the server, and again every `every` ms while the page is visible. Create it while a component starts. */
export class Load<T> {
  data = $state.raw<T | null>(null);
  error = $state<string | null>(null);
  #latest = 0;
  readonly #path: string;

  constructor(path: string, every?: number) {
    this.#path = path;
    $effect(() => {
      void this.reload();
      if (!every) return;
      const timer = setInterval(() => {
        if (!document.hidden) void this.reload();
      }, every);
      return () => clearInterval(timer);
    });
  }

  reload = async () => {
    const turn = ++this.#latest;
    try {
      const next = await api<T>('GET', this.#path);
      // An older answer that arrives late must not undo a newer one.
      if (turn !== this.#latest) return;
      this.data = next;
      this.error = null;
    } catch (cause) {
      if (turn === this.#latest) this.error = (cause as Error).message;
    }
  };
}

/** Runs an action, keeps its error message, and knows whether it's still going. */
export class Action {
  busy = $state(false);
  error = $state<string | null>(null);

  run = async (work: () => Promise<unknown>) => {
    this.busy = true;
    this.error = null;
    try {
      await work();
      return true;
    } catch (cause) {
      this.error = (cause as Error).message;
      return false;
    } finally {
      this.busy = false;
    }
  };
}
