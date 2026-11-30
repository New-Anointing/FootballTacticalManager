import type { Mark } from '../model/boardDraw';
import type { PitchSpec } from '../model/pitch';
import type { Vec } from '../model/types';
import { apronFor } from './pitchTexture';

/**
 * The board's drawings painted onto a transparent canvas the size of the grass (pitch
 * plus apron), laid over the pitch in 3D. It uses the same mapping as the pitch texture,
 * so a line drawn on the 2D board lands on the same spot of the 3D grass.
 */

export interface CanvasMap {
  /** Pixels per metre. */
  ppm: number;
  width: number;
  height: number;
  /** Pitch metres to canvas pixels. */
  px: (v: Vec) => Vec;
}

export function marksCanvasMap(p: PitchSpec, maxSize = 3072): CanvasMap {
  const M = apronFor(p);
  const totalL = p.length + 2 * M;
  const totalW = p.width + 2 * M;
  const ppm = Math.min(24, maxSize / totalL);
  return {
    ppm,
    width: Math.round(totalL * ppm),
    height: Math.round(totalW * ppm),
    px: (v) => ({ x: (v.x + M) * ppm, y: (v.y + M) * ppm }),
  };
}

function withAlpha(hex: string, a: number): string {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m) return hex;
  const n = parseInt(m[1], 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}

/**
 * Paint marks (pitch metres) with a 2D context. Notes are written to read from the near
 * touchline, or with home attacking up the screen when the board is upright.
 */
export function paintMarks(g: CanvasRenderingContext2D, map: CanvasMap, marks: Mark[], vertical: boolean): void {
  const { ppm, px } = map;
  g.lineCap = 'round';
  g.lineJoin = 'round';
  const path = (points: Vec[]) => {
    g.beginPath();
    points.forEach((v, i) => {
      const q = px(v);
      if (i) g.lineTo(q.x, q.y);
      else g.moveTo(q.x, q.y);
    });
  };
  for (const m of marks) {
    g.setLineDash([]);
    switch (m.kind) {
      case 'stroke':
        if (m.points.length < 2) break;
        path(m.points);
        g.strokeStyle = m.color;
        g.lineWidth = Math.max(1, m.width * ppm);
        if (m.dash) g.setLineDash(m.dash.map((d) => d * ppm));
        g.stroke();
        break;
      case 'fill':
        path(m.points);
        g.closePath();
        g.fillStyle = m.color;
        g.fill();
        break;
      case 'zone': {
        const a = px(m.min);
        const b = px(m.max);
        g.beginPath();
        if (m.shape === 'ellipse') g.ellipse((a.x + b.x) / 2, (a.y + b.y) / 2, Math.max(0.5, (b.x - a.x) / 2), Math.max(0.5, (b.y - a.y) / 2), 0, 0, Math.PI * 2);
        else if (typeof g.roundRect === 'function') g.roundRect(a.x, a.y, b.x - a.x, b.y - a.y, m.corner * ppm);
        else g.rect(a.x, a.y, b.x - a.x, b.y - a.y);
        g.fillStyle = withAlpha(m.color, 0.22);
        g.fill();
        g.strokeStyle = m.color;
        g.lineWidth = Math.max(1, m.width * ppm);
        g.setLineDash(m.dash.map((d) => d * ppm));
        g.stroke();
        break;
      }
      case 'text': {
        const q = px(m.at);
        g.save();
        g.translate(q.x, q.y);
        if (vertical) g.rotate(Math.PI / 2);
        g.font = `700 ${Math.max(8, m.size * ppm)}px system-ui, -apple-system, Segoe UI, Roboto, sans-serif`;
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        g.lineWidth = Math.max(1, m.size * 0.18 * ppm);
        g.strokeStyle = 'rgba(0,0,0,0.7)';
        g.strokeText(m.text, 0, 0);
        g.fillStyle = m.color;
        g.fillText(m.text, 0, 0);
        g.restore();
        break;
      }
    }
  }
  g.setLineDash([]);
}
