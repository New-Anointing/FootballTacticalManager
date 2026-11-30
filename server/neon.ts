import { neon } from '@neondatabase/serverless';
import type { Db } from './db.js';

let cached: Db | undefined;

/** Neon's HTTP driver: one round trip per query and no connection to hold open, which suits serverless functions. */
export function neonDb(url: string | undefined): Db {
  if (!url) throw new Error('Database is not configured');
  if (!cached) {
    const sql = neon(url);
    cached = { query: async (text, params) => (await sql.query(text, params ?? [])) as never };
  }
  return cached;
}
