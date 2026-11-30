import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useAccount } from '../account/accountStore';
import type { Board } from '../model/board';
import type { Tactic } from '../model/types';
import { go } from './route';
import {
  VISIBILITY_HINT, VISIBILITY_LABEL, shareLink, socialApi, type ShareKind, type ShareSummary, type Visibility,
} from './socialApi';

const VISIBILITIES: Visibility[] = ['public', 'followers', 'unlisted'];

const when = (t: number) => new Date(t).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

/** Copy text to the clipboard; falls back to selecting it in the given input. */
export async function copyText(text: string, input?: HTMLInputElement | null): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    input?.select();
    try {
      return document.execCommand('copy');
    } catch {
      return false;
    }
  }
}

/** A read-only link with a Copy button. */
export function CopyLink({ url }: { url: string }) {
  const ref = useRef<HTMLInputElement>(null);
  const [copied, setCopied] = useState(false);
  return (
    <div className="row tight-input copy-link">
      <input ref={ref} readOnly value={url} aria-label="Share link" onFocus={(e) => e.target.select()} />
      <button
        type="button" className="primary"
        onClick={async () => {
          setCopied(await copyText(url, ref.current));
          setTimeout(() => setCopied(false), 2000);
        }}
      >
        {copied ? 'Copied' : 'Copy link'}
      </button>
    </div>
  );
}

/** Username, display name and bio. Used on its own (account menu) and before a first share or follow. */
export function ProfileForm({ onDone, intro }: { onDone?: () => void; intro?: string }) {
  const user = useAccount((s) => s.user);
  const set = useAccount((s) => s.set);
  const [username, setUsername] = useState(user?.username ?? '');
  const [displayName, setDisplayName] = useState(user?.displayName ?? '');
  const [bio, setBio] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string }>();

  useEffect(() => {
    if (!user) return;
    socialApi.myProfile().then(({ profile }) => {
      if (profile.username) setUsername(profile.username);
      setDisplayName(profile.displayName ?? '');
      setBio(profile.bio ?? '');
    }, () => undefined);
  }, [user?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setMsg(undefined);
    if (!/^[A-Za-z0-9_]{3,20}$/.test(username)) return setMsg({ ok: false, text: 'Use 3 to 20 letters, numbers or underscores for the username.' });
    setBusy(true);
    try {
      const res = await socialApi.saveProfile({ username, displayName, bio });
      set({ user: res.user });
      setMsg({ ok: true, text: 'Profile saved.' });
      onDone?.();
    } catch (ex) {
      setMsg({ ok: false, text: (ex as Error).message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} className="profile-form">
      {intro && <p className="muted small">{intro}</p>}
      <label htmlFor="pf-username">Username</label>
      <div className="row tight-input">
        <span className="at" aria-hidden>@</span>
        <input
          id="pf-username" value={username} onChange={(e) => setUsername(e.target.value.trim())} maxLength={20} required
          autoComplete="username" autoCapitalize="none" spellCheck={false} pattern="[A-Za-z0-9_]{3,20}"
        />
      </div>
      <small className="muted">3–20 letters, numbers or underscores. People find and follow you by it.</small>
      <label htmlFor="pf-display">Display name (optional)</label>
      <input id="pf-display" value={displayName} onChange={(e) => setDisplayName(e.target.value)} maxLength={40} />
      <label htmlFor="pf-bio">Short bio (optional)</label>
      <textarea id="pf-bio" value={bio} onChange={(e) => setBio(e.target.value)} maxLength={200} rows={2} />
      <small className="muted">Your email is never shown to anyone.</small>
      {msg && <p className={msg.ok ? 'form-ok' : 'form-error'} role="status">{msg.text}</p>}
      <div className="foot">
        <button type="submit" className="primary" disabled={busy}>{busy ? 'Saving…' : 'Save profile'}</button>
      </div>
    </form>
  );
}

export function ProfileDialog() {
  const set = useAccount((s) => s.set);
  const user = useAccount((s) => s.user);
  const close = () => set({ authDialog: undefined });
  return (
    <div className="modal-backdrop" onClick={close}>
      <div className="modal auth-modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label="Your profile">
        <h1>Your profile</h1>
        <ProfileForm />
        <div className="foot">
          {user?.username && <button type="button" onClick={() => { close(); go(`#/u/${user.username}`); }}>View my profile</button>}
          <button type="button" onClick={close}>Close</button>
        </div>
      </div>
    </div>
  );
}

/** Share the open tactic or board: choose who can see it, copy the link, update or stop it later. */
export function ShareDialog({ kind, item, onClose }: { kind: ShareKind; item: Tactic | Board; onClose: () => void }) {
  const user = useAccount((s) => s.user);
  const set = useAccount((s) => s.set);
  const [share, setShare] = useState<ShareSummary | null | undefined>(undefined);
  /** Every live share of this tactic / board (usually one). */
  const [all, setAll] = useState<ShareSummary[]>([]);
  const [visibility, setVisibility] = useState<Visibility>('public');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string }>();
  const what = kind === 'tactic' ? 'tactic' : 'board';

  useEffect(() => {
    if (!user?.username) return;
    let live = true;
    socialApi.mine(kind, item.id).then(
      (r) => {
        if (!live) return;
        setAll(r.shares);
        setShare(r.shares[0] ?? null);
      },
      (e) => live && (setShare(null), setMsg({ ok: false, text: (e as Error).message })),
    );
    return () => void (live = false);
  }, [user?.username, kind, item.id]);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setMsg(undefined);
    try {
      await fn();
    } catch (ex) {
      setMsg({ ok: false, text: (ex as Error).message });
    } finally {
      setBusy(false);
    }
  };

  let body;
  if (!user) {
    body = (
      <>
        <p>Sign in to share your {what}s with other coaches. People you share with can open it from a link, and followers see it in their feed.</p>
        <div className="foot">
          <button onClick={onClose}>Cancel</button>
          <button className="primary" onClick={() => { onClose(); set({ authDialog: 'signin' }); }}>Sign in</button>
        </div>
      </>
    );
  } else if (!user.username) {
    body = <ProfileForm intro="Choose a username first. It is shown on everything you share." />;
  } else if (share === undefined) {
    body = <p className="muted">Loading…</p>;
  } else if (share === null) {
    body = (
      <>
        <p className="muted small">Sharing makes a copy of “{item.name}” as it is now. Your own {what} stays yours; you can update the shared copy later.</p>
        <fieldset className="visibility-choice">
          <legend className="sr-only">Who can see it</legend>
          {VISIBILITIES.map((v) => (
            <label key={v} className={visibility === v ? 'active' : ''}>
              <input type="radio" name="visibility" value={v} checked={visibility === v} onChange={() => setVisibility(v)} />
              <span><b>{VISIBILITY_LABEL[v]}</b><small>{VISIBILITY_HINT[v]}</small></span>
            </label>
          ))}
        </fieldset>
        {msg && <p className={msg.ok ? 'form-ok' : 'form-error'} role="alert">{msg.text}</p>}
        <div className="foot">
          <button onClick={onClose}>Cancel</button>
          <button
            className="primary" disabled={busy}
            onClick={() => run(async () => {
              const r = await socialApi.create(kind, item, visibility);
              setShare(r.share);
              setAll([r.share]);
              setMsg({ ok: true, text: 'Shared. Copy the link to send it to someone.' });
            })}
          >
            {busy ? 'Sharing…' : `Share ${what}`}
          </button>
        </div>
      </>
    );
  } else {
    const changed = item.updatedAt > share.publishedAt;
    body = (
      <>
        {all.length > 1 && (
          <>
            <label htmlFor="share-pick">You have shared this {what} {all.length} times. Showing:</label>
            <select id="share-pick" value={share.id} onChange={(e) => setShare(all.find((x) => x.id === e.target.value) ?? share)}>
              {all.map((x) => <option key={x.id} value={x.id}>{VISIBILITY_LABEL[x.visibility]} · {when(x.publishedAt)}</option>)}
            </select>
          </>
        )}
        <CopyLink url={shareLink(share.id)} />
        <label htmlFor="share-vis">Who can see it</label>
        <select
          id="share-vis" value={share.visibility} disabled={busy}
          onChange={(e) => run(async () => {
            const next = (await socialApi.update(share.id, { visibility: e.target.value as Visibility })).share;
            setShare(next);
            setAll((xs) => xs.map((x) => (x.id === next.id ? next : x)));
          })}
        >
          {VISIBILITIES.map((v) => <option key={v} value={v}>{VISIBILITY_LABEL[v]}</option>)}
        </select>
        <small className="muted">{VISIBILITY_HINT[share.visibility]}</small>
        <p className="small share-version">
          Shared version from {when(share.publishedAt)}. {changed ? `You have changed this ${what} since; update the share to publish the latest version.` : 'It matches what you have now.'}
          {' '}{share.likes} like{share.likes === 1 ? '' : 's'} · {share.saves} save{share.saves === 1 ? '' : 's'}
        </p>
        {msg && <p className={msg.ok ? 'form-ok' : 'form-error'} role="status">{msg.text}</p>}
        <div className="foot wrap">
          <button
            className="danger" disabled={busy}
            onClick={() => {
              if (!window.confirm(`Stop sharing “${share.name}”? The link will stop working for everyone.`)) return;
              void run(async () => {
                await socialApi.stop(share.id);
                const rest = all.filter((x) => x.id !== share.id);
                setAll(rest);
                setShare(rest[0] ?? null);
                setMsg({ ok: true, text: 'No longer shared.' });
              });
            }}
          >
            Stop sharing
          </button>
          <button onClick={() => { onClose(); go(`#/s/${share.id}`); }}>Open</button>
          <button
            className={changed ? 'primary' : ''} disabled={busy}
            onClick={() => run(async () => {
              const next = (await socialApi.update(share.id, { data: item })).share;
              setShare(next);
              setAll((xs) => xs.map((x) => (x.id === next.id ? next : x)));
              setMsg({ ok: true, text: 'The share now shows your latest version.' });
            })}
          >
            Update share
          </button>
        </div>
      </>
    );
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal share-modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label={`Share ${what}`}>
        <div className="share-head">
          <h1>Share {what}</h1>
          <button className="ghost" onClick={onClose} aria-label="Close">✕</button>
        </div>
        <p className="share-name">{item.name}</p>
        {body}
      </div>
    </div>
  );
}
