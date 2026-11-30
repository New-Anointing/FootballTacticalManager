import { describe, expect, it } from 'vitest';
import { applyRemote, canonical, changesToPush, fingerprint, isDirty, type KnownMap } from '../syncLogic';

interface Item {
  id: string;
  name: string;
  updatedAt: number;
  builtIn?: boolean;
  body?: string;
}
const item = (id: string, body = 'x', updatedAt = 100): Item => ({ id, name: id.toUpperCase(), updatedAt, body });

describe('sync merge logic', () => {
  it('fingerprints content regardless of key order', () => {
    expect(canonical({ b: 1, a: [1, { d: 2, c: undefined }] })).toBe('{"a":[1,{"d":2}],"b":1}');
    expect(fingerprint({ a: 1, b: 2 })).toBe(fingerprint({ b: 2, a: 1 }));
    expect(fingerprint({ a: 1 })).not.toBe(fingerprint({ a: 2 }));
  });

  it('sends new and edited items and tombstones for deleted ones, but never presets', () => {
    const a = item('a');
    const b = item('b');
    const known: KnownMap = {
      a: { h: fingerprint(a), at: 50 },
      b: { h: 'old', at: 60 },
      gone: { h: 'x', at: 70 },
      dead: { h: '', at: 80, deleted: true },
    };
    const local = [a, b, item('new', 'n', 90), { ...item('preset_x'), builtIn: true }, item('preset_y')];
    const push = changesToPush(local, known, 1000);
    const byId = Object.fromEntries(push.items.map((i) => [i.id, i]));
    expect(Object.keys(byId).sort()).toEqual(['b', 'gone', 'new']);
    expect(byId.b.updatedAt).toBe(1000);
    // Never confirmed by the server: keeps its own time so a stale copy can't beat newer work elsewhere.
    expect(byId.new.updatedAt).toBe(90);
    expect(byId.gone).toMatchObject({ deleted: true, updatedAt: 1000 });
    expect(push.sent.b.h).toBe(fingerprint(b));
  });

  it('makes an edit newer than the version it was based on, even with a slow clock', () => {
    const a = item('a', 'edited');
    const push = changesToPush([a], { a: { h: 'before', at: 5000 } }, 1000);
    expect(push.items[0].updatedAt).toBe(5001);
  });

  it('caps the number of changes in one go', () => {
    const local = Array.from({ length: 10 }, (_, i) => item(`t${i}`));
    expect(changesToPush(local, {}, 1000, 4).items).toHaveLength(4);
  });

  it('takes remote changes for items that have no local edits', () => {
    const a = item('a', 'mine');
    const known: KnownMap = { a: { h: fingerprint(a), at: 100 } };
    const remoteA = item('a', 'from phone', 200);
    const r = applyRemote([a], known, [
      { id: 'a', name: 'A', updatedAt: 200, data: remoteA as never },
      { id: 'c', name: 'C', updatedAt: 300, data: item('c') as never },
    ]);
    expect(r.local.map((i) => [i.id, i.body])).toEqual([['c', 'x'], ['a', 'from phone']]);
    expect(r.known.a).toEqual({ h: fingerprint(remoteA), at: 200 });
    expect(r.replaced.sort()).toEqual(['a', 'c']);
    expect(isDirty(r.local[1], r.known.a)).toBe(false);
  });

  it('removes items deleted elsewhere and remembers the tombstone', () => {
    const a = item('a');
    const r = applyRemote([a], { a: { h: fingerprint(a), at: 100 } }, [{ id: 'a', name: '', updatedAt: 200, deleted: true, data: null }]);
    expect(r.local).toEqual([]);
    expect(r.known.a).toEqual({ h: '', at: 200, deleted: true });
  });

  it('keeps unsent local edits unless the server refused them as older', () => {
    const a = item('a', 'edited here');
    const known: KnownMap = { a: { h: 'base', at: 100 } };
    const remote = [{ id: 'a', name: 'A', updatedAt: 200, data: item('a', 'edited there', 200) as never }];
    expect(applyRemote([a], known, remote).local[0].body).toBe('edited here');
    expect(applyRemote([a], known, remote, { refused: new Set(['a']) }).local[0].body).toBe('edited there');
    // A local deletion not yet sent survives a remote edit too.
    expect(applyRemote([], known, remote).local).toEqual([]);
  });

  it('recognises its own changes coming back without touching anything', () => {
    const a = item('a', 'same');
    const r = applyRemote([a], { a: { h: 'stale', at: 100 } }, [{ id: 'a', name: 'A', updatedAt: 150, data: JSON.parse(JSON.stringify(a)) }]);
    expect(r.changed).toBe(false);
    expect(r.local[0]).toBe(a);
    expect(r.known.a).toEqual({ h: fingerprint(a), at: 150 });
  });

  it('skips remote data that is not a valid item', () => {
    const r = applyRemote<Item>([], {}, [{ id: 'z', name: 'Z', updatedAt: 1, data: { nope: true } }], { valid: (d) => 'body' in (d as object) });
    expect(r.local).toEqual([]);
    expect(r.known.z).toBeUndefined();
  });

  it('two devices converge on the last write', () => {
    // Device 1 and 2 both start from the server's version.
    const base = item('a', 'v1', 100);
    let known1: KnownMap = { a: { h: fingerprint(base), at: 100 } };
    let known2: KnownMap = { ...known1 };
    const server: Record<string, { updatedAt: number; data: Item }> = { a: { updatedAt: 100, data: base } };
    const send = (local: Item[], known: KnownMap, now: number) => {
      const push = changesToPush(local, known, now);
      const accepted: string[] = [];
      for (const ch of push.items) {
        if (!server[ch.id] || server[ch.id].updatedAt < ch.updatedAt) {
          server[ch.id] = { updatedAt: ch.updatedAt, data: JSON.parse(JSON.stringify(ch.data)) };
          accepted.push(ch.id);
        }
      }
      const k = { ...known };
      for (const id of accepted) k[id] = push.sent[id];
      const refused = new Set(push.items.map((i) => i.id).filter((id) => !accepted.includes(id)));
      const remote = Object.entries(server).map(([id, s]) => ({ id, name: id, updatedAt: s.updatedAt, data: s.data as never }));
      return applyRemote(local, k, remote, { refused });
    };
    const r1 = send([item('a', 'device 1 edit')], known1, 1000);
    known1 = r1.known;
    const r2 = send([item('a', 'device 2 later edit')], known2, 2000);
    known2 = r2.known;
    expect(r2.local[0].body).toBe('device 2 later edit');
    const r1b = send(r1.local, known1, 3000);
    expect(r1b.local[0].body).toBe('device 2 later edit');
    expect(changesToPush(r1b.local, r1b.known, 4000).items).toEqual([]);
  });
});
