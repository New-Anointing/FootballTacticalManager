import type { IncomingMessage, ServerResponse } from 'node:http';
import { PGlite } from '@electric-sql/pglite';
import { handle } from './app.js';
import type { Db } from './db.js';

/**
 * `npm run dev:api`: serve /api from the Vite dev server with an in-memory Postgres, so accounts and sync can
 * be tried locally without the real database. Data is lost when the dev server stops.
 */
export function devApi(env: Record<string, string | undefined>) {
  let db: Promise<Db> | undefined;
  const getDb = () =>
    (db ??= (async () => {
      const pg = new PGlite();
      await pg.waitReady;
      return { query: async (text: string, params?: unknown[]) => (await pg.query(text, params ?? [])).rows as never };
    })());

  return async (req: IncomingMessage, res: ServerResponse, next: () => void) => {
    if (!req.url?.startsWith('/api/')) return next();
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string') headers.set(k, v);
    const request = new Request(`http://${req.headers.host}${req.url}`, {
      method: req.method, headers, body: chunks.length && req.method !== 'GET' ? Buffer.concat(chunks) : undefined,
    });
    const response = await handle(request, { db: await getDb(), env, now: Date.now });
    res.statusCode = response.status;
    response.headers.forEach((v, k) => k !== 'set-cookie' && res.setHeader(k, v));
    const cookies = response.headers.getSetCookie();
    if (cookies.length) res.setHeader('set-cookie', cookies);
    res.end(Buffer.from(await response.arrayBuffer()));
  };
}
