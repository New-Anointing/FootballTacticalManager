import { PGlite } from '@electric-sql/pglite';
import { handle } from '../app.js';
import type { Db } from '../db.js';
import type { Ctx } from '../http.js';

/** An in-memory Postgres for tests, behind the same interface as Neon. */
export async function testDb(): Promise<Db> {
  const pg = new PGlite();
  await pg.waitReady;
  return { query: async (text, params) => (await pg.query(text, params ?? [])).rows as never };
}

export interface TestApp {
  ctx: Ctx;
  /** Move the fake clock on. */
  advance: (ms: number) => void;
  call: (method: string, path: string, opts?: { body?: unknown; cookie?: string; headers?: Record<string, string> }) => Promise<{
    status: number;
    body: any;
    cookie?: string;
    setCookie: string[];
  }>;
}

export async function testApp(env: Record<string, string> = { ADMIN_EMAIL: 'Boss@Example.com' }): Promise<TestApp> {
  let now = Date.UTC(2026, 10, 1, 12);
  const ctx: Ctx = { db: await testDb(), env, now: () => now };
  return {
    ctx,
    advance: (ms) => void (now += ms),
    call: async (method, path, opts = {}) => {
      const headers: Record<string, string> = {
        host: 'ftm.test', 'x-forwarded-for': '203.0.113.7',
        ...(opts.body === undefined ? {} : { 'content-type': 'application/json' }),
        ...opts.headers,
      };
      if (opts.cookie) headers.cookie = opts.cookie;
      const res = await handle(
        new Request(`https://ftm.test/api/${path}`, { method, headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) }),
        ctx,
      );
      const setCookie = res.headers.getSetCookie();
      const session = setCookie.map((c) => c.split(';')[0]).find((c) => c.startsWith('__Host-ftm_session=') && !c.endsWith('='));
      return { status: res.status, body: await res.json(), cookie: session, setCookie };
    },
  };
}

export async function signUp(app: TestApp, email: string, password = 'correct horse battery') {
  const r = await app.call('POST', 'auth/signup', { body: { email, password } });
  if (r.status !== 201) throw new Error(`sign up failed: ${r.status} ${JSON.stringify(r.body)}`);
  return { cookie: r.cookie!, user: r.body.user };
}
