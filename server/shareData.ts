/**
 * What a share may hold: one tactic or one board, rebuilt from known fields only. Anything else that came with
 * it (settings, API keys, unknown fields) is dropped, and sizes are capped so a share can't be used as storage.
 */

export type ShareKind = 'tactic' | 'board';
export const SHARE_KINDS: ShareKind[] = ['tactic', 'board'];
export const MAX_SHARE_BYTES = 512 * 1024;

type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown, max: number): string | undefined => (typeof v === 'string' ? v.slice(0, max) : undefined);
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const bool = (v: unknown): boolean | undefined => (typeof v === 'boolean' ? v : undefined);
const id = (v: unknown): string | undefined => (typeof v === 'string' && /^[\w-]{1,100}$/.test(v) ? v : undefined);

function vec(v: unknown): { x: number; y: number } | undefined {
  if (!isObj(v)) return undefined;
  const x = num(v.x);
  const y = num(v.y);
  return x === undefined || y === undefined ? undefined : { x, y };
}

/** Drop undefined values so the stored JSON stays small and plain. */
function compact<T extends Obj>(o: T): T {
  for (const k of Object.keys(o)) if (o[k] === undefined) delete o[k];
  return o;
}

function list<T>(v: unknown, max: number, each: (x: unknown) => T | undefined): T[] | undefined {
  if (!Array.isArray(v) || v.length > max) return undefined;
  return v.map(each).filter((x): x is T => x !== undefined);
}

function vecMap(v: unknown, max: number): Record<string, { x: number; y: number }> | undefined {
  if (!isObj(v)) return undefined;
  const out: Record<string, { x: number; y: number }> = {};
  const keys = Object.keys(v);
  if (keys.length > max) return undefined;
  for (const k of keys) {
    const p = vec(v[k]);
    if (id(k) && p) out[k] = p;
  }
  return out;
}

function cleanTactic(d: Obj): Obj | undefined {
  const format = num(d.format);
  if (!id(d.id) || format === undefined || format < 3 || format > 11 || !isObj(d.initial)) return undefined;
  const players = list(d.players, 60, (p) =>
    isObj(p) && id(p.id)
      ? compact({ id: p.id, team: p.team === 'away' ? 'away' : 'home', number: num(p.number) ?? 0, name: str(p.name, 60) ?? '', role: str(p.role, 12) ?? '', line: str(p.line, 4) ?? 'MID' })
      : undefined,
  );
  const steps = list(d.steps, 300, (st) => {
    if (!isObj(st) || !id(st.id)) return undefined;
    const moves: Record<string, { x: number; y: number }[]> = {};
    if (isObj(st.moves)) {
      for (const [k, path] of Object.entries(st.moves).slice(0, 60)) {
        const pts = list(path, 50, vec);
        if (id(k) && pts) moves[k] = pts;
      }
    }
    const b = st.ball;
    const ball = isObj(b) && id(b.from)
      ? compact({ type: str(b.type, 12) ?? 'pass', from: b.from, to: id(b.to), target: vec(b.target), releaseAt: num(b.releaseAt) ?? 0.4 })
      : undefined;
    return compact({ id: st.id, duration: num(st.duration) ?? 2, note: str(st.note, 1000) ?? '', expectedOutcome: str(st.expectedOutcome, 20) ?? 'none', moves, ball });
  });
  const initial = vecMap(d.initial, 60);
  if (!players || !steps || !initial) return undefined;
  const rules = isObj(d.rules) ? { offside: bool(d.rules.offside) ?? true } : { offside: true };
  return compact({
    id: d.id, name: str(d.name, 120) ?? 'Shared tactic', description: str(d.description, 2000) ?? '', format,
    phase: str(d.phase, 20) ?? 'attack', homeName: str(d.homeName, 40) ?? 'Home', awayName: str(d.awayName, 40) ?? 'Away',
    homeFormation: str(d.homeFormation, 20) ?? '', awayFormation: str(d.awayFormation, 20) ?? '',
    showOpponents: bool(d.showOpponents) ?? true, rules, players, initial, ballOwner: id(d.ballOwner),
    ballStart: vec(d.ballStart) ?? { x: 0, y: 0 }, steps,
    createdAt: num(d.createdAt) ?? 0, updatedAt: num(d.updatedAt) ?? 0,
  });
}

function cleanBoard(d: Obj): Obj | undefined {
  const format = num(d.format);
  if (!id(d.id) || format === undefined || format < 3 || format > 11) return undefined;
  const squad = list(d.squad, 80, (m) =>
    isObj(m) && id(m.id)
      ? compact({ id: m.id, team: m.team === 'away' ? 'away' : 'home', number: str(m.number, 4) ?? '', name: str(m.name, 60) ?? '', role: str(m.role, 12) ?? '', gk: bool(m.gk) })
      : undefined,
  );
  const pieces = list(d.pieces, 500, (p) => {
    if (!isObj(p) || !id(p.id)) return undefined;
    const x = num(p.x);
    const y = num(p.y);
    if (x === undefined || y === undefined) return undefined;
    return compact({
      id: p.id, kind: str(p.kind, 12) ?? 'player', x, y, team: p.team === 'away' ? 'away' : p.team === 'home' ? 'home' : undefined,
      gk: bool(p.gk), number: str(p.number, 4), label: str(p.label, 12), squadId: id(p.squadId), color: str(p.color, 30), angle: num(p.angle),
    });
  });
  const drawings = list(d.drawings, 2000, (dr) => {
    if (!isObj(dr) || !id(dr.id)) return undefined;
    const points = list(dr.points, 2000, vec);
    if (!points) return undefined;
    return compact({ id: dr.id, kind: str(dr.kind, 12) ?? 'line', points, color: str(dr.color, 30) ?? '#ffffff', style: str(dr.style, 12), head: bool(dr.head), text: str(dr.text, 300) });
  });
  if (!squad || !pieces || !drawings) return undefined;
  const view = ['full', 'attack', 'defence'].includes(d.view as string) ? d.view : 'full';
  const orientation = ['auto', 'horizontal', 'vertical'].includes(d.orientation as string) ? d.orientation : 'auto';
  return compact({
    id: d.id, name: str(d.name, 120) ?? 'Shared board', notes: str(d.notes, 4000) ?? '', format, view, orientation,
    homeName: str(d.homeName, 40) ?? 'Home', awayName: str(d.awayName, 40) ?? 'Away', squad, pieces, drawings,
    createdAt: num(d.createdAt) ?? 0, updatedAt: num(d.updatedAt) ?? 0,
  });
}

/** The tactic or board to store, or undefined when it isn't one. */
export function cleanShareData(kind: ShareKind, data: unknown): Obj | undefined {
  if (!isObj(data)) return undefined;
  return kind === 'tactic' ? cleanTactic(data) : cleanBoard(data);
}
