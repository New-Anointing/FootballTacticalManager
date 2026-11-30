import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { useBoards, useCurrentBoard } from './boardStore';
import { AccountMenu } from './account/AccountMenu';
import { startSync } from './account/sync';
import { AnalysisPanel } from './components/AnalysisPanel';
import { BoardMode } from './components/board/BoardMode';
import { HelpDialog, WelcomeDialog } from './tutorial/HelpDialog';
import { TourOverlay } from './tutorial/TourOverlay';
import { useTour } from './tutorial/tourStore';
import { useAccount } from './account/accountStore';
import { closePage, go, useRoute } from './social/route';
import { ProfileDialog, ShareDialog } from './social/ShareDialog';
import { CoachPanel } from './components/CoachPanel';
import { EditPanel } from './components/EditPanel';
import { Library } from './components/Library';
import { NewTacticDialog } from './components/NewTacticDialog';
import { Pitch } from './components/Pitch';
import { PresentView } from './components/PresentView';
import { SettingsDialog } from './components/SettingsDialog';
import { Timeline } from './components/Timeline';
import { Toolbar } from './components/Toolbar';
import { frameAtTime } from './engine/animation';
import { totalDuration } from './model/tactic';
import { reportOf, statesOf } from './derived';
import { useStore, type Tool } from './store';

/** Advances playback time with requestAnimationFrame while playing. */
function usePlayback() {
  const playing = useStore((s) => s.playing);
  const last = useRef<number | null>(null);
  useEffect(() => {
    if (!playing) {
      last.current = null;
      return;
    }
    let raf = 0;
    const tick = (now: number) => {
      const s = useStore.getState();
      const dt = last.current == null ? 0 : (now - last.current) / 1000;
      last.current = now;
      const total = totalDuration(s.current);
      let t = s.time + dt * s.speed;
      if (t >= total) {
        if (s.loop) t = 0;
        else {
          s.setTime(total);
          s.setPlaying(false);
          return;
        }
      }
      s.setTime(t);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing]);
}

const TOOL_KEYS: Record<string, Tool> = { v: 'select', r: 'run', p: 'pass', c: 'cross', d: 'dribble', s: 'shot', l: 'clearance' };

function useShortcuts() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      if (target.closest('input, textarea, select, [contenteditable]')) return;
      // The tactics board has its own shortcuts.
      if (useBoards.getState().mode === 'board') return;
      const s = useStore.getState();
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) s.redo();
        else s.undo();
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === ' ') {
        e.preventDefault();
        if (!s.current.steps.length) return;
        if (!s.playing && s.time >= totalDuration(s.current)) s.setTime(0);
        s.setPlaying(!s.playing);
      } else if (e.key === 'ArrowRight') s.setStepIndex(s.stepIndex + 1);
      else if (e.key === 'ArrowLeft') s.setStepIndex(s.stepIndex - 1);
      else if (e.key === 'Escape') {
        s.setToolSource(undefined);
        s.selectPlayer(undefined);
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && s.selectedPlayer && s.stepIndex >= 0) {
        s.clearMove(s.selectedPlayer);
      } else if (e.key.toLowerCase() === 'h') {
        s.setSettings({ showPrevStep: s.settings.showPrevStep === false });
      } else if (TOOL_KEYS[e.key.toLowerCase()]) s.setTool(TOOL_KEYS[e.key.toLowerCase()]);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
}

// The 3D engine is only downloaded the first time someone switches to 3D.
const Pitch3D = lazy(() => import('./components/Pitch3D'));
// So is the admin portal, which only the admin ever opens.
const AdminPortal = lazy(() => import('./admin/AdminPortal'));

// Feed, profiles and shared tactics / boards, opened from links like #/s/<id>.
const SocialPage = lazy(() => import('./social/SocialPages'));

export default function App() {
  const { current, stepIndex, playbackView, time, tab, setTab, update, presenting, setPlaying, settings } = useStore();
  const mode = useBoards((s) => s.mode);
  const setMode = useBoards((s) => s.setMode);
  const board = useCurrentBoard();
  const changeBoard = useBoards((s) => s.change);
  const [showNew, setShowNew] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const mobile = useStore((s) => s.mobileView);
  const setMobile = useStore((s) => s.setMobileView);
  const { welcomed, active: touring, helpOpen, setHelpOpen } = useTour();
  const [theme, setTheme] = useState<'dark' | 'light'>(() => {
    try {
      return (localStorage.getItem('ftm-theme') as 'dark' | 'light') || 'dark';
    } catch {
      return 'dark';
    }
  });
  const route = useRoute();
  const [sharing, setSharing] = useState(false);
  const authDialog = useAccount((s) => s.authDialog);
  usePlayback();
  useShortcuts();
  useEffect(() => startSync(), []);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem('ftm-theme', theme);
    } catch {
      /* storage unavailable */
    }
  }, [theme]);

  const states = statesOf(current);
  const report = reportOf(current);
  const frame = playbackView && current.steps.length ? frameAtTime(current, time, states) : undefined;
  const playingStep = frame ? current.steps[frame.stepIndex] : undefined;

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand"><span className="logo">⚽</span><span className="wide-brand">Tactical Manager</span></div>
        <div className="mode-switch" role="tablist" aria-label="Mode" data-tour="mode-switch">
          <button role="tab" aria-selected={mode === 'tactics'} className={mode === 'tactics' ? 'active' : ''} onClick={() => setMode('tactics')} title="Animated tactics, step by step, with analysis">
            Tactics
          </button>
          <button
            role="tab" aria-selected={mode === 'board'} className={mode === 'board' ? 'active' : ''}
            onClick={() => { setPlaying(false); setMode('board'); }} title="Free tactics board: move players and draw, no steps"
          >
            Board
          </button>
        </div>
        <div className="title">
          {mode === 'board' ? (
            <input type="text" value={board.name} onChange={(e) => changeBoard((b) => void (b.name = e.target.value))} aria-label="Board name" />
          ) : (
            <input type="text" value={current.name} onChange={(e) => update((t) => void (t.name = e.target.value))} aria-label="Tactic name" />
          )}
        </div>
        <div className="actions">
          {mode === 'tactics' && (
            <span
              className={`sev ${report.counts.error ? 'error' : report.counts.warning > 2 ? 'warning' : 'good'} wide`} style={{ alignSelf: 'center' }}
              title={report.verdict} data-tour="score"
            >
              {report.score} · {report.grade}
            </span>
          )}
          <button onClick={() => { setPlaying(false); setSharing(true); }} title={`Share this ${mode === 'board' ? 'board' : 'tactic'} with other coaches`} data-tour="share" aria-label="Share">
            <span aria-hidden>↗</span><span className="wide"> Share</span>
          </button>
          <button onClick={() => go('#/feed')} title="Feed: what the coaches you follow have shared" data-tour="feed" aria-label="Feed">
            <span aria-hidden>☰</span><span className="wide"> Feed</span>
          </button>
          <AccountMenu />
          <button className="help-btn" onClick={() => setHelpOpen(true)} title="Help and tutorials" aria-label="Help and tutorials" data-tour="help">?</button>
          <button className="ghost wide" onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')} title="Toggle light / dark">{theme === 'dark' ? '☀' : '☾'}</button>
          <button onClick={() => setShowSettings(true)} title="Settings" aria-label="Settings"><span className="narrow-inline" aria-hidden>⚙</span><span className="wide-inline">Settings</span></button>
        </div>
      </header>
      <nav className="mobile-tabs">
        <button className={mobile === 'library' ? 'active' : ''} onClick={() => setMobile('library')}>{mode === 'board' ? 'Boards & squad' : 'Library'}</button>
        <button className={mobile === 'board' ? 'active' : ''} onClick={() => setMobile('board')}>Pitch</button>
        <button className={mobile === 'panel' ? 'active' : ''} onClick={() => setMobile('panel')}>Details</button>
      </nav>
      {mode === 'board' ? (
        <BoardMode mobile={mobile} />
      ) : (
      <main className="main" data-mobile={mobile}>
        <aside className="sidebar" data-tour="library">
          <Library onNew={() => setShowNew(true)} />
        </aside>
        <section className="center">
          <Toolbar />
          <div className="pitch-wrap" data-tour="pitch">
            {settings.view3d ? (
              <Suspense fallback={<div className="pitch3d-loading">Loading the 3D view…</div>}>
                <Pitch3D tactic={current} states={states} frame={frame} stepIndex={stepIndex} />
              </Suspense>
            ) : (
              <Pitch tactic={current} states={states} frame={frame} stepIndex={frame ? frame.stepIndex : stepIndex} interactive={!frame} />
            )}
            {frame && playingStep?.note && (
              <div className="caption"><b>Step {frame.stepIndex + 1}</b>{playingStep.note}</div>
            )}
          </div>
          <Timeline />
        </section>
        <aside className="panel">
          <div className="tabs">
            <button className={tab === 'edit' ? 'active' : ''} onClick={() => setTab('edit')} data-tour="tab-edit">Edit</button>
            <button className={tab === 'analysis' ? 'active' : ''} onClick={() => setTab('analysis')} data-tour="tab-analysis">
              Analysis {report.counts.error ? `(${report.counts.error})` : ''}
            </button>
            <button className={tab === 'coach' ? 'active' : ''} onClick={() => setTab('coach')} data-tour="tab-coach">Coach</button>
          </div>
          {tab === 'edit' && <EditPanel />}
          {tab === 'analysis' && <AnalysisPanel />}
          {tab === 'coach' && <CoachPanel onOpenSettings={() => setShowSettings(true)} />}
        </aside>
      </main>
      )}
      {showNew && <NewTacticDialog onClose={() => { setShowNew(false); setMobile('board'); }} />}
      {showSettings && <SettingsDialog onClose={() => setShowSettings(false)} theme={theme} onTheme={setTheme} />}
      {presenting && mode === 'tactics' && <PresentView />}
      {!welcomed && !touring && <WelcomeDialog />}
      {helpOpen && <HelpDialog />}
      <TourOverlay />
      {sharing && <ShareDialog kind={mode === 'board' ? 'board' : 'tactic'} item={mode === 'board' ? board : current} onClose={() => setSharing(false)} />}
      {authDialog === 'profile' && <ProfileDialog />}
      {route.page === 'admin' && (
        <Suspense fallback={<div className="admin"><p className="muted" style={{ padding: 20 }}>Loading…</p></div>}>
          <AdminPortal onClose={closePage} />
        </Suspense>
      )}
      {route.page !== 'app' && route.page !== 'admin' && (
        <Suspense fallback={<div className="social"><p className="muted" style={{ padding: 20 }}>Loading…</p></div>}>
          <SocialPage route={route} />
        </Suspense>
      )}
    </div>
  );
}
