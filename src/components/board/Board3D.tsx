import { useEffect, useMemo, useRef, useState } from 'react';
import { useBoards } from '../../boardStore';
import { playerText, type Board } from '../../model/board';
import { pitchFor } from '../../model/pitch';
import { useStore } from '../../store';
import { boardFrame, boardSnapshot, isVertical } from '../../three/boardScene';
import { Scene3D } from '../../three/Scene3D';
import type { CameraPreset } from '../../three/views';

/** The cameras offered for a static board (no "follow": nothing moves). */
export const BOARD_CAMERAS: { id: CameraPreset; label: string; title: string }[] = [
  { id: 'broadcast', label: 'TV', title: 'Broadcast camera from the stand' },
  { id: 'tactical', label: 'Tactical', title: 'High camera showing the part of the pitch the board shows' },
  { id: 'top', label: 'Top', title: 'Straight down, like the 2D board' },
  { id: 'behind', label: 'Behind goal', title: 'From behind our goal, looking up the pitch' },
  { id: 'orbit', label: 'Orbit', title: 'Circle slowly round the board' },
  { id: 'player', label: 'Player', title: "See the board through a player's eyes (pick who below, or tap a player)" },
  { id: 'free', label: 'Free', title: 'Drag to look around, scroll or pinch to zoom' },
];

interface Prefs {
  camera: CameraPreset;
  names: boolean;
  /** Drag players across the grass in 3D. */
  move: boolean;
  pov: { player?: string; shoulder: boolean };
}

const PREFS_KEY = 'ftm-board3d-v1';

function loadPrefs(): Prefs {
  const fallback: Prefs = { camera: 'tactical', names: true, move: false, pov: { shoulder: false } };
  try {
    const v = JSON.parse(localStorage.getItem(PREFS_KEY) || '{}');
    return {
      camera: BOARD_CAMERAS.some((c) => c.id === v.camera) ? v.camera : fallback.camera,
      names: v.names ?? true,
      move: v.move === true,
      pov: { shoulder: v.pov?.shoulder === true },
    };
  } catch {
    return fallback;
  }
}

/** Is the element taller than it is wide (a phone held upright)? */
function usePortrait(ref: React.RefObject<HTMLElement>): boolean {
  const [portrait, setPortrait] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const check = () => setPortrait(el.clientHeight > el.clientWidth * 1.05);
    check();
    const ro = new ResizeObserver(check);
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return portrait;
}

/** The free tactics board in 3D: the same pieces and drawings, seen from a choice of cameras. */
export default function Board3D({ board }: { board: Board }) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const engine = useRef<Scene3D | null>(null);
  const settings = useStore((s) => s.settings);
  const setSettings = useStore((s) => s.setSettings);
  const movePieces = useBoards((s) => s.movePieces);
  const [prefs, setPrefs] = useState<Prefs>(loadPrefs);
  const [error, setError] = useState<string | null>(null);
  const portrait = usePortrait(wrapRef);
  const vertical = isVertical(board.orientation, portrait);

  useEffect(() => {
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify({ ...prefs, pov: { shoulder: prefs.pov.shoulder } }));
    } catch {
      /* storage unavailable */
    }
  }, [prefs]);

  useEffect(() => {
    if (!hostRef.current) return;
    try {
      const e = new Scene3D(hostRef.current);
      e.pickAnywhere = true;
      e.onUserCamera = () => setPrefs((p) => ({ ...p, camera: 'free' }));
      // Tapping a player (in any camera) looks through their eyes.
      e.onPickPlayer = (id) => setPrefs((p) => ({ ...p, camera: 'player', pov: { ...p.pov, player: id } }));
      e.onMoveActor = (id, to) => movePieces({ [id]: to });
      engine.current = e;
    } catch {
      setError('The 3D view needs WebGL, which this browser or device has switched off.');
    }
    return () => {
      engine.current?.dispose();
      engine.current = null;
    };
  }, [movePieces]);

  useEffect(() => {
    engine.current?.setLook({ format: board.format, homeColor: settings.homeColor, awayColor: settings.awayColor, names: prefs.names, arrows: false });
  }, [board.format, settings.homeColor, settings.awayColor, prefs.names]);

  useEffect(() => {
    if (engine.current) engine.current.editable = prefs.move;
  }, [prefs.move]);

  const frame = useMemo(() => boardFrame(board, vertical), [board, vertical]);
  useEffect(() => {
    engine.current?.setFrame(frame);
  }, [frame]);

  const snapshot = useMemo(() => boardSnapshot(board), [board]);
  useEffect(() => {
    engine.current?.setSnapshot(snapshot);
    engine.current?.setMarks(snapshot.marks);
  }, [snapshot, frame.vertical]);

  // Player view: the chosen player, or whoever is nearest the ball.
  const people = snapshot.players;
  const nearest = useMemo(() => {
    const b = snapshot.ball ?? { x: pitchFor(board.format).length / 2, y: pitchFor(board.format).width / 2 };
    let best: string | undefined;
    let bd = Infinity;
    for (const a of people) {
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      if (d < bd) {
        bd = d;
        best = a.id;
      }
    }
    return best;
  }, [people, snapshot.ball, board.format]);
  const subject = people.some((a) => a.id === prefs.pov.player) ? prefs.pov.player : nearest;
  useEffect(() => {
    engine.current?.setPov({ player: subject, mode: prefs.pov.shoulder ? 'shoulder' : 'eyes' });
  }, [subject, prefs.pov.shoulder]);
  useEffect(() => {
    engine.current?.setCamera(prefs.camera);
  }, [prefs.camera]);

  const seen = prefs.camera === 'player' ? board.pieces.find((pc) => pc.id === subject) : undefined;
  const seenText = seen ? playerText(board, seen) : undefined;
  const teamName = (team: 'home' | 'away') => (team === 'home' ? board.homeName || 'Home' : board.awayName || 'Away');

  return (
    <div className="pitch3d board3d" ref={wrapRef}>
      <div ref={hostRef} className="pitch3d-canvas" aria-label={`${board.name} in 3D`} role="img" />
      <div className="pitch3d-bar" role="toolbar" aria-label="Camera">
        {seenText && (
          <div className="pitch3d-pov" aria-live="polite">
            Seeing as <b>#{seenText.number}</b>{seenText.label ? ` ${seenText.label}` : ''}
          </div>
        )}
        {BOARD_CAMERAS.map((c) => (
          <button key={c.id} className={prefs.camera === c.id ? 'active' : ''} onClick={() => setPrefs({ ...prefs, camera: c.id })} title={c.title}>
            {c.label}
          </button>
        ))}
        {prefs.camera === 'player' && (
          <>
            <select
              className="pitch3d-who"
              value={subject ?? ''}
              onChange={(e) => setPrefs({ ...prefs, pov: { ...prefs.pov, player: e.target.value } })}
              title="Whose eyes to see through (or tap a player)"
              aria-label="Whose eyes to see through"
            >
              {(['home', 'away'] as const).map((team) => (
                <optgroup key={team} label={teamName(team)}>
                  {board.pieces.filter((pc) => pc.kind === 'player' && (pc.team ?? 'home') === team).map((pc) => {
                    const t = playerText(board, pc);
                    return <option key={pc.id} value={pc.id}>#{t.number}{t.label ? ` ${t.label}` : ''}</option>;
                  })}
                </optgroup>
              ))}
            </select>
            <button className={prefs.pov.shoulder ? 'active' : ''} onClick={() => setPrefs({ ...prefs, pov: { ...prefs.pov, shoulder: !prefs.pov.shoulder } })} title="Over the shoulder: from just behind and above the player, instead of through their eyes">
              Shoulder
            </button>
          </>
        )}
        <span className="sep" />
        <button className={prefs.names ? 'active' : ''} onClick={() => setPrefs({ ...prefs, names: !prefs.names })} title="Show names under the shirt numbers">Names</button>
        <button className={prefs.move ? 'active' : ''} onClick={() => setPrefs({ ...prefs, move: !prefs.move })} title="Drag players across the grass (tap a player to see through their eyes)">Move</button>
      </div>
      {error && (
        <div className="pitch3d-error">
          <p>{error}</p>
          <button onClick={() => setSettings({ board3d: false })}>Back to 2D</button>
        </div>
      )}
    </div>
  );
}
