import { createHash } from 'node:crypto';
import type { Ctx } from './http.js';

/** Attempts are kept by a hash of the key, so the table never holds raw addresses or emails. */
const hashKey = (key: string) => createHash('sha256').update(key).digest('base64url');

export interface Limit {
  /** e.g. `signin-email:alice@example.com` */
  key: string;
  max: number;
  windowMs: number;
}

export const LIMITS = {
  signinEmail: (email: string): Limit => ({ key: `signin-email:${email}`, max: 8, windowMs: 15 * 60_000 }),
  signinIp: (ip: string): Limit => ({ key: `signin-ip:${ip}`, max: 30, windowMs: 15 * 60_000 }),
  signupIp: (ip: string): Limit => ({ key: `signup-ip:${ip}`, max: 10, windowMs: 60 * 60_000 }),
  shareWrite: (userId: string): Limit => ({ key: `share-write:${userId}`, max: 60, windowMs: 60 * 60_000 }),
  follow: (userId: string): Limit => ({ key: `follow:${userId}`, max: 60, windowMs: 60 * 60_000 }),
  like: (userId: string): Limit => ({ key: `like:${userId}`, max: 200, windowMs: 60 * 60_000 }),
  profile: (userId: string): Limit => ({ key: `profile:${userId}`, max: 20, windowMs: 60 * 60_000 }),
  /** One "saved a copy" per address per share a day counts towards the share's save count. */
  saveCount: (ip: string, shareId: string): Limit => ({ key: `save:${ip}:${shareId}`, max: 1, windowMs: 23 * 60 * 60_000 }),
};

/** True when any of the limits has been reached in its window. */
export async function limited(ctx: Ctx, limits: Limit[]): Promise<boolean> {
  for (const l of limits) {
    const rows = await ctx.db.query<{ n: number }>('SELECT count(*)::int AS n FROM auth_attempts WHERE key = $1 AND at > $2', [
      hashKey(l.key), ctx.now() - l.windowMs,
    ]);
    if (Number(rows[0]?.n ?? 0) >= l.max) return true;
  }
  return false;
}

export async function recordAttempt(ctx: Ctx, limits: Limit[]) {
  for (const l of limits) await ctx.db.query('INSERT INTO auth_attempts (key, at) VALUES ($1, $2)', [hashKey(l.key), ctx.now()]);
}

export async function clearAttempts(ctx: Ctx, limit: Limit) {
  await ctx.db.query('DELETE FROM auth_attempts WHERE key = $1', [hashKey(limit.key)]);
}

/** Drop attempts older than a day (the longest window is an hour). */
export async function pruneAttempts(ctx: Ctx) {
  await ctx.db.query('DELETE FROM auth_attempts WHERE at < $1', [ctx.now() - 24 * 60 * 60_000]);
}
