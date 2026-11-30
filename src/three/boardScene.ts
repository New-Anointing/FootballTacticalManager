import { pieceRadius, playerText, type Board, type BoardOrientation } from '../model/board';
import { drawingMarks, type Mark } from '../model/boardDraw';
import { pitchFor } from '../model/pitch';
import type { Actor3D, Prop3D, Snapshot3D } from './Scene3D';
import type { PitchFrame } from './views';

/**
 * The free tactics board in 3D: pure mapping from a board to what the 3D scene shows
 * (no WebGL here, so it can be tested). Board pieces are in pitch metres, like tactics.
 *
 * Angles on the board are degrees as drawn in 2D: 0 points along the pitch towards the
 * goal home attack (+x), 90 towards the near touchline (+y, which is +Z in the world).
 */

const RAD = Math.PI / 180;

/**
 * A figure's heading (0 = facing world +Z, the near touchline; increasing turns towards
 * +X) for a board angle: angle 0 faces +x, so heading π/2.
 */
export function pieceHeading(angleDeg: number): number {
  const a = angleDeg * RAD;
  return Math.atan2(Math.cos(a), Math.sin(a));
}

/** Rotation about the vertical axis (three.js rotation.y) that matches a 2D rotate(angle). */
export function propYaw(angleDeg: number): number {
  const y = -angleDeg * RAD;
  return y === 0 ? 0 : y;
}

/** Is the board shown upright (home attacking up the screen)? Auto: when the space is taller than wide. */
export function isVertical(orientation: BoardOrientation | undefined, portrait: boolean): boolean {
  const o = orientation ?? 'auto';
  return o === 'vertical' || (o === 'auto' && portrait);
}

/** The part of the pitch the board shows, for the cameras that frame it. */
export function boardFrame(board: Board, vertical: boolean): PitchFrame {
  const p = pitchFor(board.format);
  return {
    x0: board.view === 'attack' ? p.length / 2 : 0,
    x1: board.view === 'defence' ? p.length / 2 : p.length,
    vertical,
  };
}

/** Everything drawn on the board, as marks to paint on the grass. */
export function boardMarks(board: Board): Mark[] {
  const r = pieceRadius(board);
  // Zones underneath, lines on top, as on the 2D board.
  const zones = board.drawings.filter((d) => d.kind === 'rect' || d.kind === 'ellipse');
  const lines = board.drawings.filter((d) => d.kind !== 'rect' && d.kind !== 'ellipse');
  return [...zones, ...lines].flatMap((d) => drawingMarks(d, board.pieces, r));
}

/**
 * The 3D scene for a board: its players standing idle (facing their angle if they have
 * one, otherwise the ball), the first ball, the kit (cones, poles, mini goals, dummies,
 * any extra balls) and the drawings on the grass.
 */
export function boardSnapshot(board: Board): Snapshot3D & { marks: Mark[] } {
  const r = pieceRadius(board);
  const players: Actor3D[] = [];
  const props: Prop3D[] = [];
  let ball: Snapshot3D['ball'];
  for (const pc of board.pieces) {
    if (pc.kind === 'player') {
      const team = pc.team ?? 'home';
      const { number, label } = playerText(board, pc);
      players.push({
        id: pc.id, team, gk: !!pc.gk, number, label, x: pc.x, y: pc.y,
        ...(typeof pc.angle === 'number' ? { heading: pieceHeading(pc.angle) } : {}),
      });
    } else if (pc.kind === 'ball' && !ball) {
      ball = { x: pc.x, y: pc.y, height: 0, attach: 0 };
    } else {
      props.push({ id: pc.id, kind: pc.kind, x: pc.x, y: pc.y, yaw: propYaw(pc.angle ?? 0), size: r, ...(pc.color ? { color: pc.color } : {}) });
    }
  }
  // Without a ball to watch, players face the goal they attack.
  if (!ball) for (const a of players) if (a.heading === undefined) a.heading = a.team === 'home' ? Math.PI / 2 : -Math.PI / 2;
  return { players, ball, props, playing: false, arrows: [], marks: boardMarks(board) };
}
