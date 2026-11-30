import type { BoardDrawing, BoardPiece } from './board';
import type { Vec } from './types';

/**
 * Geometry of the board's drawings, in pitch metres. The 2D board turns it into SVG and
 * the 3D view paints it onto the grass, so both show the same arrows, lines and zones.
 */

const dist = (a: Vec, b: Vec) => Math.hypot(a.x - b.x, a.y - b.y);

/** Points along a freehand stroke, smoothed with quadratic curves through the midpoints. */
export function smoothPoints(points: Vec[], perCurve = 6): Vec[] {
  if (points.length < 3) return points.map((p) => ({ ...p }));
  const out: Vec[] = [{ ...points[0] }];
  let from = points[0];
  for (let i = 1; i < points.length - 1; i++) {
    const c = points[i];
    const to = { x: (points[i].x + points[i + 1].x) / 2, y: (points[i].y + points[i + 1].y) / 2 };
    for (let k = 1; k <= perCurve; k++) {
      const t = k / perCurve;
      const u = 1 - t;
      out.push({ x: u * u * from.x + 2 * u * t * c.x + t * t * to.x, y: u * u * from.y + 2 * u * t * c.y + t * t * to.y });
    }
    from = to;
  }
  out.push({ ...points[points.length - 1] });
  return out;
}

/** A wavy line along the points, for dribbles; the wave fades out at both ends. */
export function wavyPoints(points: Vec[], amp: number, wave: number): Vec[] {
  const out: Vec[] = [];
  let travelled = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    const len = dist(a, b);
    if (len < 1e-6) continue;
    const ux = (b.x - a.x) / len;
    const uy = (b.y - a.y) / len;
    const steps = Math.max(2, Math.ceil(len / (wave / 8)));
    for (let k = 0; k <= steps; k++) {
      const s = (k / steps) * len;
      const total = travelled + s;
      const off = Math.sin((total / wave) * Math.PI * 2) * amp * Math.min(1, s / wave, (len - s) / wave + (i < points.length - 1 ? 1 : 0));
      out.push({ x: a.x + ux * s - uy * off, y: a.y + uy * s + ux * off });
    }
    travelled += len;
  }
  return out;
}

/** Shorten the start / end of a line when it begins or finishes on a piece. */
export function trimmedEnds(points: Vec[], pieces: BoardPiece[], r: number): Vec[] {
  if (points.length < 2) return points;
  const out = points.map((p) => ({ ...p }));
  const onPiece = (pt: Vec) => pieces.find((pc) => Math.hypot(pc.x - pt.x, pc.y - pt.y) < 0.3);
  const cut = (i: number, j: number, by: number) => {
    const a = out[i];
    const b = out[j];
    const d = dist(a, b);
    if (d > by * 1.5) out[i] = { x: a.x + ((b.x - a.x) / d) * by, y: a.y + ((b.y - a.y) / d) * by };
  };
  if (onPiece(out[0])) cut(0, 1, r * 1.1);
  if (onPiece(out[out.length - 1])) cut(out.length - 1, out.length - 2, r * 1.15);
  return out;
}

/** The three corners of an arrowhead at the end of a path (tip first). */
export function arrowHeadPoints(points: Vec[], size: number): Vec[] | null {
  if (points.length < 2) return null;
  const b = points[points.length - 1];
  let a = points[points.length - 2];
  for (let k = points.length - 2; k >= 0 && dist(a, b) < size * 0.5; k--) a = points[k];
  const d = dist(a, b) || 1;
  const ux = (b.x - a.x) / d;
  const uy = (b.y - a.y) / d;
  const base = { x: b.x - ux * size, y: b.y - uy * size };
  const w = size * 0.55;
  return [b, { x: base.x - uy * w, y: base.y + ux * w }, { x: base.x + uy * w, y: base.y - ux * w }];
}

/** One thing to paint: a stroked path, a filled polygon, a shaded zone or a note. */
export type Mark =
  | { kind: 'stroke'; points: Vec[]; width: number; color: string; dash?: [number, number] }
  | { kind: 'fill'; points: Vec[]; color: string }
  | { kind: 'zone'; shape: 'rect' | 'ellipse'; min: Vec; max: Vec; color: string; width: number; dash: [number, number]; corner: number }
  | { kind: 'text'; at: Vec; text: string; size: number; color: string };

/**
 * What a drawing looks like, as marks in pitch metres, with the same line widths, dashes
 * and arrowheads as the 2D board (`r` is the piece radius of the board).
 */
export function drawingMarks(d: BoardDrawing, pieces: BoardPiece[], r: number): Mark[] {
  const sw = r * 0.24;
  const pts = d.kind === 'arrow' || d.kind === 'line' ? trimmedEnds(d.points, pieces, r) : d.points;
  const head = (size: number): Mark[] => {
    const h = arrowHeadPoints(pts, size);
    return h ? [{ kind: 'fill', points: h, color: d.color }] : [];
  };
  switch (d.kind) {
    case 'arrow': {
      const style = d.style ?? 'run';
      const body = style === 'dribble' ? wavyPoints(pts, r * 0.32, r * 1.5) : pts.length > 2 ? smoothPoints(pts) : pts;
      const dash: [number, number] | undefined = style === 'run' ? [sw * 3.2, sw * 2.2] : undefined;
      return [{ kind: 'stroke', points: body, width: sw, color: d.color, ...(dash ? { dash } : {}) }, ...head(r * 0.95)];
    }
    case 'line':
      return [{ kind: 'stroke', points: pts, width: sw, color: d.color }];
    case 'pen':
      return [{ kind: 'stroke', points: smoothPoints(pts), width: sw, color: d.color }, ...(d.head ? head(r * 0.95) : [])];
    case 'rect':
    case 'ellipse': {
      const [a, b] = pts;
      if (!a || !b) return [];
      return [{
        kind: 'zone', shape: d.kind, color: d.color, width: sw * 0.8, dash: [sw * 2, sw * 1.4], corner: d.kind === 'rect' ? r * 0.3 : 0,
        min: { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y) }, max: { x: Math.max(a.x, b.x), y: Math.max(a.y, b.y) },
      }];
    }
    case 'text': {
      const at = pts[0];
      return at ? [{ kind: 'text', at: { ...at }, text: d.text || 'Text', size: r * 1.25, color: d.color }] : [];
    }
  }
}
