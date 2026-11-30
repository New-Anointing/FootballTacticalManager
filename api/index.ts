import { handle } from '../server/app.js';
import { neonDb } from '../server/neon.js';

/** Every /api/* request is rewritten here (see vercel.json) and routed in server/app.ts. */
async function entry(req: Request): Promise<Response> {
  const env = process.env;
  return handle(req, { db: neonDb(env.FTM_DATABASE_URL ?? env.DATABASE_URL), env, now: Date.now });
}

export const GET = entry;
export const POST = entry;
export const DELETE = entry;
