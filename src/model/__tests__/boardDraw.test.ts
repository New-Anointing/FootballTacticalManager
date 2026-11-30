import { describe, expect, it } from 'vitest';
import type { BoardDrawing, BoardPiece } from '../board';
import { arrowHeadPoints, drawingMarks, smoothPoints, trimmedEnds, wavyPoints } from '../boardDraw';

const drawing = (d: Partial<BoardDrawing>): BoardDrawing => ({ id: 'd', kind: 'arrow', points: [], color: '#ffd54a', ...d });

describe('board drawing geometry', () => {
  it('points an arrowhead along the last segment, tip first', () => {
    const h = arrowHeadPoints([{ x: 0, y: 0 }, { x: 10, y: 0 }], 2)!;
    expect(h[0]).toEqual({ x: 10, y: 0 });
    expect(h[1].x).toBeCloseTo(8);
    expect(h[2].x).toBeCloseTo(8);
    expect(Math.abs(h[1].y - h[2].y)).toBeCloseTo(2 * 2 * 0.55);
    expect(arrowHeadPoints([{ x: 0, y: 0 }], 2)).toBeNull();
  });

  it('starts and ends a wavy dribble on the line, and waves in between', () => {
    const w = wavyPoints([{ x: 0, y: 0 }, { x: 20, y: 0 }], 0.5, 2);
    expect(w[0].y).toBeCloseTo(0);
    expect(w[w.length - 1]).toMatchObject({ x: 20 });
    expect(w[w.length - 1].y).toBeCloseTo(0);
    expect(Math.max(...w.map((p) => Math.abs(p.y)))).toBeGreaterThan(0.3);
    expect(Math.max(...w.map((p) => Math.abs(p.y)))).toBeLessThanOrEqual(0.5 + 1e-9);
  });

  it('smooths a stroke through its ends', () => {
    const pts = [{ x: 0, y: 0 }, { x: 5, y: 5 }, { x: 10, y: 0 }];
    const s = smoothPoints(pts);
    expect(s[0]).toEqual(pts[0]);
    expect(s[s.length - 1]).toEqual(pts[2]);
    expect(s.length).toBeGreaterThan(pts.length);
    // A curve, not the polyline: it never reaches the middle control point.
    expect(Math.max(...s.map((p) => p.y))).toBeLessThan(5);
  });

  it('pulls arrow ends back off the pieces they start and finish on', () => {
    const pieces = [{ id: 'a', kind: 'player', x: 0, y: 0 }, { id: 'b', kind: 'player', x: 10, y: 0 }] as BoardPiece[];
    const t = trimmedEnds([{ x: 0, y: 0 }, { x: 10, y: 0 }], pieces, 1);
    expect(t[0].x).toBeCloseTo(1.1);
    expect(t[1].x).toBeCloseTo(10 - 1.15);
    expect(trimmedEnds([{ x: 3, y: 3 }, { x: 6, y: 3 }], pieces, 1)[0]).toEqual({ x: 3, y: 3 });
  });

  it('dashes runs, keeps passes solid and heads both', () => {
    const run = drawingMarks(drawing({ points: [{ x: 0, y: 0 }, { x: 10, y: 0 }], style: 'run' }), [], 1);
    expect(run.map((m) => m.kind)).toEqual(['stroke', 'fill']);
    expect(run[0].kind === 'stroke' && run[0].dash).toBeTruthy();
    const pass = drawingMarks(drawing({ points: [{ x: 0, y: 0 }, { x: 10, y: 0 }], style: 'pass' }), [], 1);
    expect(pass[0].kind === 'stroke' && pass[0].dash).toBeFalsy();
    const line = drawingMarks(drawing({ kind: 'line', points: [{ x: 0, y: 0 }, { x: 10, y: 0 }] }), [], 1);
    expect(line.map((m) => m.kind)).toEqual(['stroke']);
    const pen = drawingMarks(drawing({ kind: 'pen', head: true, points: [{ x: 0, y: 0 }, { x: 4, y: 3 }, { x: 8, y: 0 }] }), [], 1);
    expect(pen.map((m) => m.kind)).toEqual(['stroke', 'fill']);
  });

  it('turns zones into normalised boxes and keeps notes at their anchor', () => {
    const z = drawingMarks(drawing({ kind: 'ellipse', points: [{ x: 10, y: 8 }, { x: 4, y: 2 }] }), [], 1)[0];
    expect(z).toMatchObject({ kind: 'zone', shape: 'ellipse', min: { x: 4, y: 2 }, max: { x: 10, y: 8 } });
    const t = drawingMarks(drawing({ kind: 'text', text: 'Press!', points: [{ x: 3, y: 4 }] }), [], 1)[0];
    expect(t).toMatchObject({ kind: 'text', text: 'Press!', at: { x: 3, y: 4 } });
  });
});
