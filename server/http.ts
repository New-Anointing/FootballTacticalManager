import type { Db } from './db.js';

export interface Env {
  ADMIN_EMAIL?: string;
  [key: string]: string | undefined;
}

/** Everything a request handler can use; tests pass an in-memory database and a fake clock. */
export interface Ctx {
  db: Db;
  env: Env;
  now: () => number;
}

export class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers },
  });
}

/** Responses carry extra cookies to set (several Set-Cookie headers need `append`). */
export function withCookies(res: Response, cookies: string[]): Response {
  for (const c of cookies) res.headers.append('set-cookie', c);
  return res;
}

const MAX_BODY = 3 * 1024 * 1024;

export async function readJson<T = Record<string, unknown>>(req: Request): Promise<T> {
  const type = req.headers.get('content-type') ?? '';
  // Requiring JSON also means a plain HTML form on another site cannot post here.
  if (!type.includes('application/json')) throw new HttpError(415, 'Expected JSON');
  const text = await req.text();
  if (text.length > MAX_BODY) throw new HttpError(413, 'Request too large');
  try {
    const v = JSON.parse(text || '{}');
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error();
    return v as T;
  } catch {
    throw new HttpError(400, 'Invalid JSON');
  }
}

export function parseCookies(req: Request): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (req.headers.get('cookie') ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    if (k) out[k] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

/** The caller's address; Vercel's edge sets x-forwarded-for itself, so the first entry is the client. */
export function clientIp(req: Request): string {
  const fwd = req.headers.get('x-forwarded-for');
  if (fwd) return fwd.split(',')[0].trim();
  return req.headers.get('x-real-ip') ?? 'unknown';
}

/** State-changing requests from another site's page are refused (on top of SameSite cookies). */
export function checkOrigin(req: Request) {
  if (req.method === 'GET' || req.method === 'HEAD') return;
  const origin = req.headers.get('origin');
  if (!origin) return;
  const host = req.headers.get('x-forwarded-host') ?? req.headers.get('host') ?? new URL(req.url).host;
  let originHost = '';
  try {
    originHost = new URL(origin).host;
  } catch {
    // fall through
  }
  if (originHost !== host) throw new HttpError(403, 'Cross-site request refused');
}
