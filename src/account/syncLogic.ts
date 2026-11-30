/**
 * Pure merge logic for syncing tactics and boards with the server (no stores, no network), so it can be tested.
 *
 * For every item the browser remembers the last version both sides agreed on (`Known`: a fingerprint of the
 * content and its timestamp). An item whose content no longer matches is a local change to send; an item that
 * was known but is gone was deleted here and is sent as a tombstone. The server keeps whichever write has the
 * later `updatedAt` (last write wins) and sends back anything newer than what this browser has.
 */

export interface SyncItem {
  id: string;
  name: string;
  updatedAt: number;
  deleted?: boolean;
  data?: Record<string, unknown> | null;
}

export interface Known {
  /** Fingerprint of the agreed content ('' for a deletion). */
  h: string;
  at: number;
  deleted?: boolean;
}
export type KnownMap = Record<string, Known>;

/** What sync needs from a tactic or board. */
export interface LocalItem {
  id: string;
  name: string;
  updatedAt?: number;
  builtIn?: boolean;
}

/** Built-in library tactics are never uploaded. */
export const syncable = (item: LocalItem) => !item.builtIn && !item.id.startsWith('preset_');

/** JSON with object keys sorted, so the same content always gives the same text (Postgres reorders keys). */
export function canonical(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v) ?? 'null';
  if (Array.isArray(v)) return `[${v.map((x) => (x === undefined ? 'null' : canonical(x))).join(',')}]`;
  const obj = v as Record<string, unknown>;
  const keys = Object.keys(obj).filter((k) => obj[k] !== undefined).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonical(obj[k])}`).join(',')}}`;
}

/** A 53-bit hash (cyrb53) of a string, as base36 text. */
function cyrb53(str: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

const cache = new WeakMap<object, string>();
/** Fingerprint of an item's content. Store updates replace changed objects, so caching by identity is safe. */
export function fingerprint(item: object): string {
  let h = cache.get(item);
  if (h === undefined) {
    const text = canonical(item);
    h = `${cyrb53(text)}.${text.length}`;
    cache.set(item, h);
  }
  return h;
}

export interface Push {
  items: SyncItem[];
  /** Fingerprint sent for each item ('' for deletions), to record once the server accepts it. */
  sent: Record<string, Known>;
}

/** Local changes to send: new or edited items, and tombstones for items deleted here. */
export function changesToPush<T extends LocalItem>(local: T[], known: KnownMap, now: number, max = 200): Push {
  const push: Push = { items: [], sent: {} };
  const here = new Set<string>();
  for (const item of local) {
    if (!syncable(item)) continue;
    here.add(item.id);
    const h = fingerprint(item);
    const k = known[item.id];
    if (k && !k.deleted && k.h === h) continue;
    if (push.items.length >= max) continue;
    // An item the server has never confirmed (e.g. merged from this browser) keeps its own edit time, so a stale
    // copy can't overwrite newer work from another device; an edit to a synced item is newer than what it saw.
    const at = k ? Math.max(now, k.at + 1) : Math.min(item.updatedAt ?? now, now);
    push.items.push({ id: item.id, name: item.name, updatedAt: at, data: item as unknown as Record<string, unknown> });
    push.sent[item.id] = { h, at };
  }
  for (const [id, k] of Object.entries(known)) {
    if (k.deleted || here.has(id) || push.items.length >= max) continue;
    const at = Math.max(now, k.at + 1);
    push.items.push({ id, name: '', updatedAt: at, deleted: true });
    push.sent[id] = { h: '', at, deleted: true };
  }
  return push;
}

/** True if the item has changes here the server hasn't confirmed. */
export function isDirty(item: LocalItem | undefined, k: Known | undefined): boolean {
  if (item) return !k || !!k.deleted || k.h !== fingerprint(item);
  return !!k && !k.deleted;
}

export interface Applied<T> {
  local: T[];
  known: KnownMap;
  /** Something in `local` changed. */
  changed: boolean;
  /** Ids whose local content was replaced or removed. */
  replaced: string[];
}

/**
 * Bring server changes into the local list. Remote versions replace local ones unless the local copy has
 * unconfirmed changes of its own (those are sent next and the server decides by time) — except where the server
 * just refused our copy as older (`refused`), when its version wins.
 */
export function applyRemote<T extends LocalItem>(
  local: T[],
  known: KnownMap,
  remote: SyncItem[],
  opts: { refused?: Set<string>; valid?: (data: unknown) => boolean } = {},
): Applied<T> {
  const list = [...local];
  const nextKnown: KnownMap = { ...known };
  const replaced: string[] = [];
  for (const r of remote) {
    const idx = list.findIndex((x) => x.id === r.id);
    const cur = idx >= 0 ? list[idx] : undefined;
    const k = nextKnown[r.id];
    if (r.deleted) {
      if (!cur) {
        nextKnown[r.id] = { h: '', at: r.updatedAt, deleted: true };
        continue;
      }
    } else {
      if (!r.data || (opts.valid && !opts.valid(r.data))) continue;
      const h = fingerprint(r.data);
      if (cur && fingerprint(cur) === h) {
        nextKnown[r.id] = { h, at: r.updatedAt };
        continue;
      }
    }
    if (isDirty(cur, k) && !opts.refused?.has(r.id)) continue;
    if (r.deleted) {
      list.splice(idx, 1);
      nextKnown[r.id] = { h: '', at: r.updatedAt, deleted: true };
    } else {
      const data = r.data as unknown as T;
      if (idx >= 0) list[idx] = data;
      else list.unshift(data);
      nextKnown[r.id] = { h: fingerprint(data), at: r.updatedAt };
    }
    replaced.push(r.id);
  }
  return { local: list, known: nextKnown, changed: replaced.length > 0, replaced };
}
