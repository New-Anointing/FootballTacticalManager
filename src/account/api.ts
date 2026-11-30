/** Talking to the app's own server under /api. Status 0 means the server couldn't be reached (offline). */
export class ApiError extends Error {
  /** The server's JSON answer, when there was one (some errors say more, e.g. whose share it is). */
  constructor(public status: number, message: string, public body?: unknown) {
    super(message);
  }
}

export interface AccountUser {
  id: string;
  email: string;
  isAdmin: boolean;
  /** Public name for sharing and following; null until chosen. */
  username?: string | null;
  displayName?: string | null;
}

export async function api<T>(path: string, opts: { method?: string; body?: unknown } = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api/${path}`, {
      method: opts.method ?? (opts.body === undefined ? 'GET' : 'POST'),
      credentials: 'same-origin',
      headers: opts.body === undefined ? undefined : { 'content-type': 'application/json' },
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    });
  } catch {
    throw new ApiError(0, 'You appear to be offline.');
  }
  let data: unknown = null;
  try {
    data = await res.json();
  } catch {
    // Not JSON: an outage page or no server (e.g. plain `vite` without the API).
    throw new ApiError(res.status >= 500 || res.status === 404 ? 0 : res.status, 'The server could not be reached.');
  }
  if (!res.ok) throw new ApiError(res.status, (data as { error?: string })?.error ?? `Request failed (${res.status})`, data);
  return data as T;
}
