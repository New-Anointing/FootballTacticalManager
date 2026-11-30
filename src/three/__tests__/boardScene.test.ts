import { describe, expect, it } from 'vitest';
import { createBoard } from '../../model/board';
import { pitchFor } from '../../model/pitch';
import { boardFrame, boardMarks, boardSnapshot, isVertical, pieceHeading, propYaw } from '../boardScene';
import { marksCanvasMap, paintMarks } from '../marksTexture';
import { apronFor } from '../pitchTexture';
import { fullFrame, framedView, frameCorners, orbitView, seesPoint, toWorld } from '../views';

/** Where a figure with this heading faces, as a pitch direction (x along, y across). */
const facing = (h: number) => ({ x: Math.sin(h), y: Math.cos(h) });

describe('tactics board in 3D', () => {
  it('maps board angles to the way a player faces', () => {
    const along = facing(pieceHeading(0));
    expect(along.x).toBeCloseTo(1);
    expect(along.y).toBeCloseTo(0);
    const near = facing(pieceHeading(90));
    expect(near.x).toBeCloseTo(0);
    expect(near.y).toBeCloseTo(1);
    expect(facing(pieceHeading(180)).x).toBeCloseTo(-1);
  });

  it('rotates kit the same way the 2D board does', () => {
    // three.js rotation.y = θ takes local +X to (cos θ, -sin θ) in world X/Z;
    // SVG rotate(a) takes +x to (cos a, sin a) in pitch x/y (world X/Z).
    for (const a of [0, 30, 90, 200]) {
      const t = propYaw(a);
      const rad = (a * Math.PI) / 180;
      expect(Math.cos(t)).toBeCloseTo(Math.cos(rad));
      expect(-Math.sin(t)).toBeCloseTo(Math.sin(rad));
    }
  });

  it('turns every board piece into a player, the ball or kit', () => {
    const b = createBoard({ format: 7 });
    b.pieces.push(
      { id: 'c1', kind: 'cone', x: 10, y: 10, color: '#ffd54a' },
      { id: 'g1', kind: 'goal', x: 20, y: 20, angle: 90 },
      { id: 'b2', kind: 'ball', x: 5, y: 5 },
      { id: 'p1', kind: 'player', team: 'away', x: 30, y: 12, number: '9', label: 'ST', angle: 180 },
    );
    const s = boardSnapshot(b);
    expect(s.players).toHaveLength(b.pieces.filter((pc) => pc.kind === 'player').length);
    const p = pitchFor(7);
    expect(s.ball).toMatchObject({ x: p.length / 2, y: p.width / 2, height: 0 });
    expect(s.props?.map((x) => x.kind)).toEqual(['cone', 'goal', 'ball']);
    expect(s.props?.find((x) => x.id === 'c1')?.color).toBe('#ffd54a');
    expect(s.props?.find((x) => x.id === 'g1')?.yaw).toBeCloseTo(-Math.PI / 2);
    const st = s.players.find((a) => a.id === 'p1')!;
    expect(st).toMatchObject({ team: 'away', number: '9', label: 'ST' });
    expect(facing(st.heading!).x).toBeCloseTo(-1);
    // Squad players take their number from the squad; without an angle they watch the ball.
    const gk = s.players.find((a) => a.gk && a.team === 'home')!;
    expect(gk.number).toBe('1');
    expect(gk.heading).toBeUndefined();
    expect(s.playing).toBe(false);
  });

  it('faces players towards the goal they attack when there is no ball', () => {
    const b = createBoard({ format: 5 });
    b.pieces = b.pieces.filter((pc) => pc.kind !== 'ball');
    const s = boardSnapshot(b);
    expect(s.ball).toBeUndefined();
    for (const a of s.players) expect(facing(a.heading!).x).toBeCloseTo(a.team === 'home' ? 1 : -1);
  });

  it('frames the half of the pitch the board shows', () => {
    const b = createBoard({ format: 11 });
    const p = pitchFor(11);
    expect(boardFrame(b, false)).toEqual({ x0: 0, x1: p.length, vertical: false });
    b.view = 'attack';
    expect(boardFrame(b, true)).toEqual({ x0: p.length / 2, x1: p.length, vertical: true });
    b.view = 'defence';
    expect(boardFrame(b, false)).toMatchObject({ x0: 0, x1: p.length / 2 });
    expect(isVertical('auto', true)).toBe(true);
    expect(isVertical('auto', false)).toBe(false);
    expect(isVertical('horizontal', true)).toBe(false);
    expect(isVertical('vertical', false)).toBe(true);
  });

  it('keeps the framed area in shot from the high cameras, on wide and tall screens', () => {
    for (const format of [5, 7, 11]) {
      const p = pitchFor(format);
      for (const f of [fullFrame(p), { x0: p.length / 2, x1: p.length, vertical: false }, { x0: 0, x1: p.length / 2, vertical: true }, { ...fullFrame(p), vertical: true }]) {
        for (const aspect of [16 / 9, 0.5]) {
          for (const preset of ['tactical', 'top'] as const) {
            const v = framedView(preset, p, f, aspect);
            for (const c of frameCorners(p, f, 0)) expect(seesPoint(v, aspect, c), `${format} ${preset} ${JSON.stringify(f)} ${aspect}`).toBe(true);
            expect(v.target.x).toBeCloseTo((f.x0 + f.x1) / 2 - p.length / 2);
          }
          for (const angle of [0, 1.3, Math.PI, 4.4]) {
            const v = orbitView(p, f, angle, aspect);
            expect(v.position.y).toBeGreaterThan(2);
          }
        }
        // Upright boards: home attacks up the screen, so the top camera leans back towards our goal.
        if (f.vertical) expect(framedView('top', p, f).position.x).toBeLessThan(framedView('top', p, f).target.x);
        else expect(framedView('top', p, f).position.z).toBeGreaterThan(0);
      }
    }
  });

  it('circles the board at a steady distance', () => {
    const p = pitchFor(11);
    const f = fullFrame(p);
    const d = (a: number) => {
      const v = orbitView(p, f, a);
      return Math.hypot(v.position.x - v.target.x, v.position.y - v.target.y, v.position.z - v.target.z);
    };
    expect(d(0)).toBeCloseTo(d(2));
    const side = orbitView(p, f, Math.PI / 2);
    expect(side.position.x).toBeGreaterThan(Math.abs(side.position.z));
  });

  it('paints drawings onto the grass where the pitch texture has those points', () => {
    const p = pitchFor(11);
    const map = marksCanvasMap(p);
    const M = apronFor(p);
    expect(map.width).toBeLessThanOrEqual(3072);
    expect(map.px({ x: 0, y: 0 })).toEqual({ x: M * map.ppm, y: M * map.ppm });
    expect(map.px({ x: p.length, y: p.width }).x).toBeCloseTo(map.width - M * map.ppm, 0);
    // The canvas's centre is the centre spot, which is the world origin.
    const c = map.px({ x: p.length / 2, y: p.width / 2 });
    expect(c.x).toBeCloseTo(map.width / 2, 0);
    expect(c.y).toBeCloseTo(map.height / 2, 0);
    expect(toWorld(p, { x: p.length / 2, y: p.width / 2 })).toEqual({ x: 0, y: 0, z: 0 });
  });

  it('paints each mark with the canvas', () => {
    const b = createBoard({ format: 11 });
    b.drawings = [
      { id: '1', kind: 'arrow', style: 'run', points: [{ x: 10, y: 10 }, { x: 30, y: 10 }], color: '#ffd54a' },
      { id: '2', kind: 'rect', points: [{ x: 40, y: 10 }, { x: 50, y: 20 }], color: '#ff6b6b' },
      { id: '3', kind: 'text', points: [{ x: 60, y: 30 }], color: '#ffffff', text: 'Press' },
    ];
    const marks = boardMarks(b);
    // Zones go underneath the lines.
    expect(marks[0].kind).toBe('zone');
    const calls: string[] = [];
    const ctx = new Proxy({}, {
      get: (_t, k: string) => (k === 'roundRect' || typeof k !== 'string' ? undefined : (...args: unknown[]) => calls.push(`${k}${k === 'fillText' ? `:${args[0]}` : ''}`)),
      set: () => true,
    }) as unknown as CanvasRenderingContext2D;
    paintMarks(ctx, marksCanvasMap(pitchFor(11)), marks, true);
    expect(calls).toContain('rect');
    expect(calls).toContain('fillText:Press');
    expect(calls).toContain('rotate');
    expect(calls.filter((c) => c === 'stroke').length).toBeGreaterThanOrEqual(2);
  });
});
