import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useAccount } from '../account/accountStore';
import { ApiError } from '../account/api';
import { BoardCanvas } from '../components/board/BoardCanvas';
import { Pitch } from '../components/Pitch';
import { reportOf, statesOf } from '../derived';
import { frameAtTime } from '../engine/animation';
import type { Board } from '../model/board';
import { totalDuration } from '../model/tactic';
import type { Tactic } from '../model/types';
import { useStore } from '../store';
import { closePage, go, type Route } from './route';
import { openCopy, saveCopy } from './saveCopy';
import { CopyLink, ProfileForm } from './ShareDialog';
import {
  VISIBILITY_HINT, VISIBILITY_LABEL, shareLink, showName, socialApi, type Profile, type PublicProfile, type Share, type SharePage,
  type ShareSummary, type Visibility,
} from './socialApi';

const Pitch3D = lazy(() => import('../components/Pitch3D'));

/** Pages for sharing: the feed, profiles and a shared tactic or board. Loaded only when one is opened. */

function ago(t: number): string {
  const s = Math.round((Date.now() - t) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  if (s < 7 * 86400) return `${Math.round(s / 86400)} d ago`;
  return new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

const errText = (e: unknown) =>
  e instanceof ApiError && e.status === 0 ? 'Could not reach the server. Check your connection and try again.' : (e as Error).message;

function Shell({ title, children, actions }: { title: ReactNode; children: ReactNode; actions?: ReactNode }) {
  const user = useAccount((s) => s.user);
  return (
    <div className="social" role="region" aria-label="Sharing">
      <header className="social-top">
        <button onClick={closePage} title="Back to your tactics and boards">← <span className="wide-inline">Back to the app</span><span className="narrow-inline">Back</span></button>
        <h1 className="social-title">{title}</h1>
        <div className="actions">
          {actions}
          <button onClick={() => go('#/feed')} className="wide-inline">Feed</button>
          {user?.username && <button onClick={() => go(`#/u/${user.username}`)} title="Your profile">@{user.username}</button>}
        </div>
      </header>
      <div className="social-body">{children}</div>
    </div>
  );
}

function OwnerLink({ owner }: { owner: PublicProfile }) {
  return (
    <a href={`#/u/${owner.username}`} className="owner-link">
      <span className="avatar" aria-hidden>{(owner.displayName || owner.username)[0].toUpperCase()}</span>
      <span>
        <b>{showName(owner)}</b>
        {owner.displayName && <small className="muted"> @{owner.username}</small>}
      </span>
    </a>
  );
}

function ShareCard({ s }: { s: ShareSummary }) {
  return (
    <li className="share-card">
      <a href={`#/s/${s.id}`} className="share-card-main">
        <span className={`kind-badge ${s.kind}`}>{s.kind === 'tactic' ? 'Tactic' : 'Board'}</span>
        <b className="share-card-name">{s.name || 'Untitled'}</b>
        <small className="muted">
          {s.format ? `${s.format}v${s.format}` : ''}{s.steps != null ? ` · ${s.steps} step${s.steps === 1 ? '' : 's'}` : ''} · {ago(s.publishedAt)}
          {s.visibility !== 'public' ? ` · ${VISIBILITY_LABEL[s.visibility]}` : ''}
        </small>
      </a>
      <div className="share-card-foot">
        <OwnerLink owner={s.owner} />
        <small className="muted">♥ {s.likes} · ⤓ {s.saves}</small>
      </div>
    </li>
  );
}

/** A list of shares with "Load more". */
function ShareList({ load, empty, deps }: { load: (before?: string | null) => Promise<SharePage>; empty: ReactNode; deps: unknown[] }) {
  const [items, setItems] = useState<ShareSummary[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'more'>('loading');
  const [err, setErr] = useState('');
  const fetchPage = useCallback(async (before?: string | null) => {
    setState(before ? 'more' : 'loading');
    setErr('');
    try {
      const p = await load(before);
      setItems((prev) => (before ? [...prev, ...p.shares] : p.shares));
      setNext(p.next);
    } catch (e) {
      setErr(errText(e));
    } finally {
      setState('ready');
    }
  }, deps); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => void fetchPage(), [fetchPage]);
  if (state === 'loading') return <p className="muted">Loading…</p>;
  return (
    <>
      {err && <p className="form-error" role="alert">{err}</p>}
      {!err && !items.length && <div className="empty-note">{empty}</div>}
      <ul className="share-list">{items.map((s) => <ShareCard key={s.id} s={s} />)}</ul>
      {next && (
        <button className="load-more" onClick={() => void fetchPage(next)} disabled={state === 'more'}>
          {state === 'more' ? 'Loading…' : 'Load more'}
        </button>
      )}
    </>
  );
}

function UserSearch() {
  const [q, setQ] = useState('');
  const [users, setUsers] = useState<PublicProfile[] | null>(null);
  const [err, setErr] = useState('');
  useEffect(() => {
    const term = q.trim();
    if (!term) {
      setUsers(null);
      return;
    }
    const t = setTimeout(() => {
      socialApi.search(term).then((r) => { setUsers(r.users); setErr(''); }, (e) => setErr(errText(e)));
    }, 250);
    return () => clearTimeout(t);
  }, [q]);
  return (
    <section className="user-search" aria-label="Find people">
      <input type="search" placeholder="Find coaches by username or name" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Find people" />
      {err && <p className="form-error">{err}</p>}
      {users && (
        <ul className="people-list">
          {users.length ? users.map((u) => <li key={u.username}><OwnerLink owner={u} /></li>) : <li className="muted small">No one found.</li>}
        </ul>
      )}
    </section>
  );
}

function FeedPage({ tab }: { tab: 'following' | 'discover' }) {
  const user = useAccount((s) => s.user);
  const set = useAccount((s) => s.set);
  const following = tab === 'following';
  const [named, setNamed] = useState(false);
  return (
    <Shell title="Feed">
      <div className="social-cols">
        <div className="social-main">
          <div className="mode-switch feed-tabs" role="tablist" aria-label="Feed">
            <button role="tab" aria-selected={following} className={following ? 'active' : ''} onClick={() => go('#/feed')}>Following</button>
            <button role="tab" aria-selected={!following} className={!following ? 'active' : ''} onClick={() => go('#/feed/discover')}>Discover</button>
          </div>
          {following && !user ? (
            <div className="empty-note">
              <p>Sign in to see what the coaches you follow have shared. Discover shows everyone’s public shares.</p>
              <button className="primary" onClick={() => set({ authDialog: 'signin' })}>Sign in</button>
            </div>
          ) : following ? (
            <ShareList key="following" load={socialApi.feed} deps={[user?.id, 'following']} empty={<p>Nothing here yet. Follow coaches to see their shares here, or look in Discover.</p>} />
          ) : (
            <ShareList key="discover" load={socialApi.discover} deps={[user?.id, 'discover']} empty={<p>No public shares yet.</p>} />
          )}
        </div>
        <aside className="social-side">
          <h2>Find people</h2>
          <UserSearch />
          {user && (!user.username || named) && (
            <>
              <h2>Your profile</h2>
              {user.username ? (
                <p className="form-ok" role="status">Profile saved. You are <a href={`#/u/${user.username}`}>@{user.username}</a>.</p>
              ) : (
                <ProfileForm intro="Choose a username so people can find and follow you." onDone={() => setNamed(true)} />
              )}
            </>
          )}
        </aside>
      </div>
    </Shell>
  );
}

function FollowButton({ profile, onChange }: { profile: Profile; onChange: (p: Profile) => void }) {
  const user = useAccount((s) => s.user);
  const set = useAccount((s) => s.set);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  if (profile.isMe) return null;
  const toggle = async () => {
    if (!user) return set({ authDialog: 'signin' });
    if (!user.username) return set({ authDialog: 'profile' });
    setBusy(true);
    setErr('');
    try {
      const r = await socialApi.follow(profile.username, !profile.isFollowing);
      onChange({ ...profile, isFollowing: r.following, followers: r.followers });
    } catch (e) {
      setErr(errText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <button className={profile.isFollowing ? '' : 'primary'} onClick={() => void toggle()} disabled={busy} data-follow>
        {profile.isFollowing ? 'Following ✓' : 'Follow'}
      </button>
      {err && <p className="form-error">{err}</p>}
    </>
  );
}

function PeopleDialog({ title, load, onClose }: { title: string; load: () => Promise<{ users: PublicProfile[] }>; onClose: () => void }) {
  const [users, setUsers] = useState<PublicProfile[] | null>(null);
  const [err, setErr] = useState('');
  useEffect(() => void load().then((r) => setUsers(r.users), (e) => setErr(errText(e))), [load]);
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label={title}>
        <h1>{title}</h1>
        {err && <p className="form-error">{err}</p>}
        {!users && !err && <p className="muted">Loading…</p>}
        {users && (
          <ul className="people-list">
            {users.length ? users.map((u) => <li key={u.username} onClick={onClose}><OwnerLink owner={u} /></li>) : <li className="muted small">No one yet.</li>}
          </ul>
        )}
        <div className="foot"><button onClick={onClose}>Close</button></div>
      </div>
    </div>
  );
}

function ProfilePage({ username }: { username: string }) {
  const user = useAccount((s) => s.user);
  const [data, setData] = useState<({ profile: Profile } & SharePage) | null>(null);
  const [err, setErr] = useState('');
  const [list, setList] = useState<'followers' | 'following' | null>(null);
  useEffect(() => {
    setData(null);
    setErr('');
    socialApi.profile(username).then(setData, (e) => setErr(errText(e)));
  }, [username, user?.id]);
  const loadFollowers = useCallback(() => socialApi.followers(username), [username]);
  const loadFollowing = useCallback(() => socialApi.following(username), [username]);

  if (err) return <Shell title="Profile"><div className="empty-note"><p>{err}</p><button onClick={() => go('#/feed/discover')}>Discover shares</button></div></Shell>;
  if (!data) return <Shell title="Profile"><p className="muted">Loading…</p></Shell>;
  const p = data.profile;
  return (
    <Shell title={showName(p)}>
      <section className="profile-head">
        <span className="avatar big" aria-hidden>{(p.displayName || p.username)[0].toUpperCase()}</span>
        <div className="profile-names">
          <h2 className="profile-name">{p.displayName || p.username}</h2>
          <div className="muted">@{p.username}{p.followsYou ? ' · follows you' : ''}</div>
          {p.bio && <p className="profile-bio">{p.bio}</p>}
          <div className="profile-counts">
            <button className="linkish" onClick={() => setList('followers')}><b>{p.followers}</b> follower{p.followers === 1 ? '' : 's'}</button>
            <button className="linkish" onClick={() => setList('following')}><b>{p.following}</b> following</button>
          </div>
        </div>
        <div className="profile-actions">
          <FollowButton profile={p} onChange={(np) => setData({ ...data, profile: np })} />
          {p.isMe && <button onClick={() => useAccount.getState().set({ authDialog: 'profile' })}>Edit profile</button>}
        </div>
      </section>
      <h2>{p.isMe ? 'Your shares' : 'Shares'}</h2>
      {p.isMe && <p className="muted small">Only you see unlisted and followers-only shares listed here with their label.</p>}
      <ShareList
        key={`${username}-${user?.id}-${p.isFollowing}`}
        load={async (before) => (before ? socialApi.profileShares(username, before) : { shares: data.shares, next: data.next })}
        deps={[username, data]}
        empty={<p>{p.isMe ? 'You haven’t shared anything yet. Use Share in Tactics or Board mode.' : 'Nothing shared yet.'}</p>}
      />
      {list && (
        <PeopleDialog
          title={list === 'followers' ? `Followers of @${p.username}` : `@${p.username} follows`}
          load={list === 'followers' ? loadFollowers : loadFollowing} onClose={() => setList(null)}
        />
      )}
    </Shell>
  );
}

// ---- Viewing a share ---------------------------------------------------------------------------------

/** Plays a shared tactic read-only, with its own clock so the viewer's editor is untouched. */
function TacticViewer({ tactic }: { tactic: Tactic }) {
  const settings = useStore((s) => s.settings);
  const setSettings = useStore((s) => s.setSettings);
  const states = useMemo(() => statesOf(tactic), [tactic]);
  const total = totalDuration(tactic);
  const [time, setTimeState] = useState(0);
  const timeRef = useRef(0);
  const setTime = (t: number) => {
    timeRef.current = t;
    setTimeState(t);
  };
  const [playing, setPlaying] = useState(false);
  const last = useRef<number | null>(null);
  const [panel, setPanel] = useState<'steps' | 'analysis'>('steps');
  const report = useMemo(() => reportOf(tactic), [tactic]);

  useEffect(() => {
    if (!playing) {
      last.current = null;
      return;
    }
    let raf = 0;
    const tick = (now: number) => {
      const dt = last.current == null ? 0 : (now - last.current) / 1000;
      last.current = now;
      const n = timeRef.current + dt;
      if (n >= total) {
        setTime(total);
        setPlaying(false);
        return;
      }
      setTime(n);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, total]);

  const frame = frameAtTime(tactic, Math.min(time, total), states);
  // Start of each step on the clock, to jump between steps.
  const starts = tactic.steps.reduce<number[]>((acc, _s, i) => [...acc, i ? acc[i - 1] + tactic.steps[i - 1].duration : 0], []);

  return (
    <div className="viewer">
      <div className="viewer-stage">
        <div className="toolbar">
          <span className="seg" role="group" aria-label="2D or 3D">
            <button className={!settings.view3d ? 'active' : ''} onClick={() => setSettings({ view3d: false })}>2D</button>
            <button className={settings.view3d ? 'active' : ''} onClick={() => setSettings({ view3d: true })}>3D</button>
          </span>
          <span className="sep" />
          <button
            className="primary" disabled={!tactic.steps.length}
            onClick={() => { if (time >= total) setTime(0); setPlaying(!playing); }}
          >
            {playing ? 'Pause' : 'Play'}
          </button>
          <button onClick={() => { setTime(0); setPlaying(false); }}>Restart</button>
          <span className="hint">Step {frame.stepIndex + 1} of {tactic.steps.length}</span>
        </div>
        <div className="pitch-wrap viewer-pitch">
          {settings.view3d ? (
            <Suspense fallback={<div className="pitch3d-loading">Loading the 3D view…</div>}>
              <Pitch3D tactic={tactic} states={states} frame={frame} stepIndex={frame.stepIndex} />
            </Suspense>
          ) : (
            <Pitch tactic={tactic} states={states} frame={frame} stepIndex={frame.stepIndex} interactive={false} />
          )}
          {tactic.steps[frame.stepIndex]?.note && (
            <div className="caption"><b>Step {frame.stepIndex + 1}</b>{tactic.steps[frame.stepIndex].note}</div>
          )}
        </div>
        <input
          type="range" min={0} max={total || 1} step={0.01} value={Math.min(time, total)} aria-label="Playback position"
          onChange={(e) => { setPlaying(false); setTime(parseFloat(e.target.value)); }} className="viewer-scrub"
        />
      </div>
      <aside className="viewer-side">
        <div className="tabs">
          <button className={panel === 'steps' ? 'active' : ''} onClick={() => setPanel('steps')}>Steps</button>
          <button className={panel === 'analysis' ? 'active' : ''} onClick={() => setPanel('analysis')}>Analysis</button>
        </div>
        {panel === 'steps' ? (
          <>
            {tactic.description && <p className="small">{tactic.description}</p>}
            <ol className="viewer-steps">
              {tactic.steps.map((s, i) => (
                <li key={s.id}>
                  <button className={frame.stepIndex === i ? 'active' : ''} onClick={() => { setPlaying(false); setTime(starts[i] + 0.001); }}>
                    <b>Step {i + 1}</b> {s.note || <span className="muted">No note</span>}
                  </button>
                </li>
              ))}
            </ol>
          </>
        ) : (
          <div className="viewer-analysis">
            <p><span className={`sev ${report.counts.error ? 'error' : report.counts.warning > 2 ? 'warning' : 'good'}`}>{report.score} · {report.grade}</span></p>
            <p className="small">{report.verdict}</p>
          </div>
        )}
      </aside>
    </div>
  );
}

function ManageShare({ share, onChange }: { share: Share; onChange: (s: Share | null) => void }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setErr('');
    try {
      await fn();
    } catch (e) {
      setErr(errText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="manage-share">
      <label htmlFor="mv-vis" className="inline-label">Visible to</label>
      <select
        id="mv-vis" value={share.visibility} disabled={busy} title={VISIBILITY_HINT[share.visibility]}
        onChange={(e) => run(async () => {
          const r = await socialApi.update(share.id, { visibility: e.target.value as Visibility });
          onChange({ ...share, visibility: r.share.visibility });
        })}
      >
        {(['public', 'followers', 'unlisted'] as Visibility[]).map((v) => <option key={v} value={v}>{VISIBILITY_LABEL[v]}</option>)}
      </select>
      <button
        className="danger" disabled={busy}
        onClick={() => {
          if (!window.confirm('Stop sharing? The link will stop working for everyone.')) return;
          void run(async () => {
            await socialApi.stop(share.id);
            onChange(null);
          });
        }}
      >
        Stop sharing
      </button>
      {err && <p className="form-error">{err}</p>}
    </div>
  );
}

interface Problem {
  status: number;
  message: string;
  owner?: PublicProfile;
}

function ShareView({ id }: { id: string }) {
  const user = useAccount((s) => s.user);
  const set = useAccount((s) => s.set);
  const [share, setShare] = useState<Share | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [savedId, setSavedId] = useState<string | null>(null);
  const [likeBusy, setLikeBusy] = useState(false);

  const load = useCallback(async () => {
    setProblem(null);
    try {
      const r = await socialApi.share(id);
      setShare(r.share);
    } catch (e) {
      setShare(null);
      const err = e as ApiError;
      setProblem({ status: err.status, message: errText(e), owner: (err.body as { owner?: PublicProfile } | undefined)?.owner });
    }
  }, [id]);
  useEffect(() => {
    setSavedId(null);
    void load();
  }, [load, user?.id]);

  if (problem) {
    const gone = problem.status === 410 || problem.status === 404;
    return (
      <Shell title="Shared with you">
        <div className="empty-note share-problem" role="alert">
          <h2>{problem.status === 410 ? 'No longer shared' : problem.status === 404 ? 'Not found' : problem.status === 401 || problem.status === 403 ? 'Followers only' : 'Could not open this'}</h2>
          <p>{problem.status === 410 ? 'This is no longer shared. The person who shared it has stopped sharing it, or it was removed.' : problem.message}</p>
          <div className="row wrap">
            {problem.status === 401 && <button className="primary" onClick={() => set({ authDialog: 'signin' })}>Sign in</button>}
            {problem.owner && <button className={problem.status === 403 ? 'primary' : ''} onClick={() => go(`#/u/${problem.owner!.username}`)}>See @{problem.owner.username}</button>}
            {gone && <button onClick={() => go('#/feed/discover')}>Discover shares</button>}
            {!gone && problem.status !== 401 && problem.status !== 403 && <button onClick={() => void load()}>Try again</button>}
          </div>
        </div>
      </Shell>
    );
  }
  if (!share) return <Shell title="Shared with you"><p className="muted">Loading…</p></Shell>;

  const what = share.kind === 'tactic' ? 'tactic' : 'board';
  const doSave = () => {
    const newId = saveCopy(share);
    setSavedId(newId);
    socialApi.saved(share.id).then((r) => setShare((s) => (s ? { ...s, saves: r.saves } : s)), () => undefined);
  };
  const doLike = async () => {
    if (!user) return set({ authDialog: 'signin' });
    setLikeBusy(true);
    try {
      const r = await socialApi.like(share.id, !share.liked);
      setShare({ ...share, liked: r.liked, likes: r.likes });
    } catch {
      /* the count stays as it was */
    } finally {
      setLikeBusy(false);
    }
  };

  return (
    <Shell title={share.name || `Shared ${what}`}>
      <section className="share-info">
        <div className="share-meta">
          <span className={`kind-badge ${share.kind}`}>{share.kind === 'tactic' ? 'Tactic' : 'Board'}</span>
          <OwnerLink owner={share.owner} />
          <small className="muted">
            {share.visibility === 'public' ? 'Public' : VISIBILITY_LABEL[share.visibility]} · shared {ago(share.publishedAt)}
          </small>
        </div>
        <div className="share-actions">
          {savedId ? (
            <>
              <span className="form-ok" role="status">Saved to your {share.kind === 'tactic' ? 'tactics' : 'boards'}{user ? '' : ' in this browser'}.</span>
              <button className="primary" onClick={() => { openCopy(share.kind, savedId); closePage(); }}>Open my copy</button>
            </>
          ) : (
            <button className="primary" onClick={doSave} data-save-copy title={`Add a copy of this ${what} to your own ${what}s. What you have open stays as it is.`}>
              Save a copy
            </button>
          )}
          <button onClick={() => void doLike()} disabled={likeBusy} aria-pressed={share.liked} title={user ? (share.liked ? 'Unlike' : 'Like') : 'Sign in to like'}>
            {share.liked ? '♥' : '♡'} {share.likes}
          </button>
          <small className="muted">⤓ {share.saves} saved</small>
        </div>
        {share.isOwner && <ManageShare share={share} onChange={(s) => (s ? setShare(s) : void load())} />}
        <CopyLink url={shareLink(share.id)} />
      </section>
      {share.kind === 'tactic' ? (
        <TacticViewer tactic={share.data as Tactic} />
      ) : (
        <div className="viewer board-viewer">
          <div className="pitch-wrap board-wrap viewer-pitch">
            <BoardCanvas board={share.data as Board} readOnly />
          </div>
          {(share.data as Board).notes && <div className="board-notes">{(share.data as Board).notes}</div>}
        </div>
      )}
    </Shell>
  );
}

export default function SocialPage({ route }: { route: Exclude<Route, { page: 'app' } | { page: 'admin' }> }) {
  if (route.page === 'feed') return <FeedPage tab={route.tab} />;
  if (route.page === 'profile') return <ProfilePage username={route.username} />;
  return <ShareView id={route.id} />;
}
