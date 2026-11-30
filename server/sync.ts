import { ITEM_TABLES, type ItemTable } from './db.js';
import { HttpError, json, readJson, type Ctx } from './http.js';
import { logEvent, requireSession, touch } from './auth.js';

/** A tactic or board as it travels between browser and server. `deleted` items are tombstones with no data. */
export interface SyncItem {
  id: string;
  name: string;
  updatedAt: number;
  deleted?: boolean;
  data?: Record<string, unknown> | null;
}

export interface SyncRequest {
  cursors?: Partial<Record<ItemTable, number>>;
  changes?: Partial<Record<ItemTable, SyncItem[]>>;
}

export interface SyncResponse {
  /** Pass back next time to get only what changed since. */
  cursors: Record<ItemTable, number>;
  /** Items changed on the server since the cursors, plus the server's copy of any change it refused as older. */
  items: Record<ItemTable, SyncItem[]>;
  accepted: Record<ItemTable, string[]>;
  /** More changes are waiting: call again with the new cursors. */
  more: boolean;
}

export const MAX_CHANGES = 200;
export const MAX_ITEMS_PER_USER = 1000;
export const MAX_ITEM_BYTES = 1024 * 1024;
const PAGE = 300;

const EVENT: Record<ItemTable, string> = { tactics: 'tactic_created', boards: 'board_created' };

function cleanItem(raw: unknown, now: number): SyncItem | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== 'string' || !/^[\w-]{1,100}$/.test(r.id)) return undefined;
  // Built-in library tactics are never stored per user.
  if (r.id.startsWith('preset_')) return undefined;
  const updatedAt = Number(r.updatedAt);
  if (!Number.isFinite(updatedAt) || updatedAt <= 0) return undefined;
  // A device with its clock far ahead can't win every future conflict.
  const at = Math.min(Math.round(updatedAt), now + 60_000);
  if (r.deleted) return { id: r.id, name: '', updatedAt: at, deleted: true, data: null };
  const data = r.data;
  if (!data || typeof data !== 'object' || Array.isArray(data)) return undefined;
  if ((data as { builtIn?: unknown }).builtIn === true) return undefined;
  const name = typeof r.name === 'string' ? r.name.slice(0, 200) : '';
  return { id: r.id, name, updatedAt: at, data: data as Record<string, unknown> };
}

interface Row {
  id: string;
  name: string;
  data: unknown;
  updated_at: number;
  deleted_at: number | null;
  rev: number;
}

const toItem = (r: Row): SyncItem => {
  const data = typeof r.data === 'string' ? JSON.parse(r.data) : r.data;
  return r.deleted_at != null
    ? { id: r.id, name: '', updatedAt: Number(r.updated_at), deleted: true, data: null }
    : { id: r.id, name: r.name, updatedAt: Number(r.updated_at), data: data as Record<string, unknown> };
};

/** Apply one change, last write wins by updatedAt. Returns whether it was stored, and whether the row is new. */
async function upsert(ctx: Ctx, table: ItemTable, userId: string, item: SyncItem) {
  const rows = await ctx.db.query<{ inserted: boolean }>(
    `INSERT INTO ${table} AS t (user_id, id, name, data, created_at, updated_at, deleted_at, rev)
     VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7, nextval('sync_rev'))
     ON CONFLICT (user_id, id) DO UPDATE
       SET name = EXCLUDED.name, data = EXCLUDED.data, updated_at = EXCLUDED.updated_at,
           deleted_at = EXCLUDED.deleted_at, rev = EXCLUDED.rev
     WHERE t.updated_at < EXCLUDED.updated_at
     RETURNING (xmax = 0) AS inserted`,
    [
      userId, item.id, item.name, item.deleted ? null : JSON.stringify(item.data),
      ctx.now(), item.updatedAt, item.deleted ? item.updatedAt : null,
    ],
  );
  return { stored: rows.length > 0, inserted: rows.length > 0 && !!rows[0].inserted };
}

export async function sync(ctx: Ctx, req: Request): Promise<Response> {
  const { user } = await requireSession(ctx, req);
  const body = await readJson<SyncRequest>(req);
  const now = ctx.now();
  await touch(ctx, user);

  const res: SyncResponse = {
    cursors: { tactics: 0, boards: 0 },
    items: { tactics: [], boards: [] },
    accepted: { tactics: [], boards: [] },
    more: false,
  };

  for (const table of ITEM_TABLES) {
    const rawChanges = body.changes?.[table] ?? [];
    if (!Array.isArray(rawChanges)) throw new HttpError(400, 'Invalid changes');
    if (rawChanges.length > MAX_CHANGES) throw new HttpError(413, `Send at most ${MAX_CHANGES} changes at a time`);
    const changes = rawChanges.map((c) => cleanItem(c, now)).filter((c): c is SyncItem => !!c);
    const tooBig = changes.find((c) => c.data && JSON.stringify(c.data).length > MAX_ITEM_BYTES);
    if (tooBig) throw new HttpError(413, `"${tooBig.name || tooBig.id}" is too large to sync`);

    if (changes.some((c) => !c.deleted)) {
      const [{ n }] = await ctx.db.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM ${table} WHERE user_id = $1 AND deleted_at IS NULL`, [user.id],
      );
      if (Number(n) + changes.filter((c) => !c.deleted).length > MAX_ITEMS_PER_USER + MAX_CHANGES) {
        throw new HttpError(413, `An account can hold up to ${MAX_ITEMS_PER_USER} ${table}`);
      }
    }

    const refused: string[] = [];
    for (const item of changes) {
      const { stored, inserted } = await upsert(ctx, table, user.id, item);
      if (stored) res.accepted[table].push(item.id);
      else refused.push(item.id);
      if (inserted && !item.deleted) await logEvent(ctx, user.id, EVENT[table], { name: item.name });
    }

    const since = Math.max(0, Number(body.cursors?.[table]) || 0);
    const rows = await ctx.db.query<Row>(
      `SELECT id, name, data, updated_at, deleted_at, rev FROM ${table} WHERE user_id = $1 AND rev > $2 ORDER BY rev LIMIT ${PAGE}`,
      [user.id, since],
    );
    res.items[table] = rows.map(toItem);
    res.cursors[table] = rows.length ? Number(rows[rows.length - 1].rev) : since;
    if (rows.length === PAGE) res.more = true;
    // The newer server copy of anything refused, so the browser can take it.
    const seen = new Set(res.items[table].map((i) => i.id));
    const missing = refused.filter((id) => !seen.has(id));
    if (missing.length) {
      const extra = await ctx.db.query<Row>(
        `SELECT id, name, data, updated_at, deleted_at, rev FROM ${table} WHERE user_id = $1 AND id = ANY($2::text[])`,
        [user.id, missing],
      );
      res.items[table].push(...extra.map(toItem));
    }
  }
  return json(res);
}
