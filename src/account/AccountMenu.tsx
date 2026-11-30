import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useAccount, type SyncStatus } from './accountStore';
import { ApiError, api } from './api';
import { answerMerge, deleteAccount, signIn, signOut, syncNow } from './sync';

function ago(t?: number): string {
  if (!t) return '';
  const s = Math.round((Date.now() - t) / 1000);
  if (s < 45) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return new Date(t).toLocaleDateString();
}

const STATUS: Record<SyncStatus, string> = {
  off: 'Saved in this browser only',
  syncing: 'Syncing…',
  synced: 'Synced',
  offline: 'Offline: changes will sync when you reconnect',
  error: 'Sync problem',
  'signed-out': 'Signed out: sign in again to sync',
};

function statusDot(status: SyncStatus, pending: number) {
  if (status === 'error' || status === 'signed-out') return 'bad';
  if (status === 'offline' || pending > 0 || status === 'syncing') return 'busy';
  return 'ok';
}

/** Header button: "Sign in", or the account with its sync status and menu. */
export function AccountMenu() {
  const { user, status, pending, lastSyncedAt, error, syncUserId, mergeOffer, authDialog, set } = useAccount();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('pointerdown', close);
    window.addEventListener('keydown', esc);
    return () => {
      window.removeEventListener('pointerdown', close);
      window.removeEventListener('keydown', esc);
    };
  }, [open]);

  const doSignOut = async () => {
    setOpen(false);
    if (!(await signOut())) {
      const ok = window.confirm(
        `${useAccount.getState().pending} change(s) haven't reached your account yet (you seem to be offline). Sign out anyway and lose them on this browser?`,
      );
      if (ok) await signOut(true);
    }
  };

  const signedIn = !!user;
  const dot = statusDot(status, pending);
  return (
    <div className="account" ref={ref}>
      {signedIn || syncUserId ? (
        <button
          className="account-btn" onClick={() => setOpen(!open)} aria-haspopup="menu" aria-expanded={open}
          title={user ? `${user.email}: ${STATUS[status]}` : STATUS[status]} data-tour="account"
        >
          <span className={`sync-dot ${dot}`} aria-hidden />
          <span className="account-email wide">{user?.email ?? 'Account'}</span>
          <span className="account-initial" aria-hidden>{(user?.email ?? '?')[0].toUpperCase()}</span>
        </button>
      ) : (
        <button onClick={() => set({ authDialog: 'signin' })} data-tour="account" title="Sign in to keep your tactics and boards on all your devices">
          Sign in
        </button>
      )}
      {open && (
        <div className="account-menu" role="menu">
          {user ? (
            <div className="account-who">
              <small className="muted">Signed in as</small><b>{user.email}</b>
              {user.username && <small>@{user.username}</small>}
            </div>
          ) : (
            <div className="account-who"><b>Not signed in</b></div>
          )}
          <div className={`account-status ${dot}`}>
            {STATUS[status]}
            {status === 'synced' && lastSyncedAt ? ` · ${ago(lastSyncedAt)}` : ''}
            {pending > 0 && status !== 'syncing' ? ` · ${pending} change${pending === 1 ? '' : 's'} waiting` : ''}
            {status === 'error' && error ? <div className="small">{error}</div> : null}
          </div>
          {user ? (
            <>
              <button role="menuitem" onClick={() => void syncNow()} disabled={status === 'syncing'}>Sync now</button>
              {user.username ? (
                <button role="menuitem" onClick={() => { setOpen(false); location.hash = `#/u/${user.username}`; }}>My profile &amp; shares</button>
              ) : null}
              <button role="menuitem" onClick={() => { setOpen(false); set({ authDialog: 'profile' }); }}>
                {user.username ? 'Edit profile' : 'Choose a username'}
              </button>
              <button role="menuitem" onClick={() => { setOpen(false); set({ authDialog: 'password' }); }}>Password &amp; account</button>
              {user.isAdmin && (
                <button role="menuitem" onClick={() => { setOpen(false); location.hash = '#/admin'; }}>Admin portal</button>
              )}
            </>
          ) : (
            <button role="menuitem" className="primary" onClick={() => { setOpen(false); set({ authDialog: 'signin' }); }}>Sign in</button>
          )}
          <button role="menuitem" onClick={() => void doSignOut()}>Sign out</button>
        </div>
      )}
      {(authDialog === 'signin' || authDialog === 'signup') && <AuthDialog mode={authDialog} />}
      {authDialog === 'password' && <PasswordDialog />}
      {user && mergeOffer && <MergeDialog offer={mergeOffer} />}
    </div>
  );
}

function AuthDialog({ mode }: { mode: 'signin' | 'signup' }) {
  const set = useAccount((s) => s.set);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const close = () => set({ authDialog: undefined });

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setErr('');
    if (mode === 'signup' && password.length < 8) return setErr('Use at least 8 characters for the password.');
    setBusy(true);
    try {
      await signIn(mode, email, password);
      close();
    } catch (ex) {
      setErr(ex instanceof ApiError && ex.status === 0 ? 'Could not reach the server. Check your connection and try again.' : (ex as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={close}>
      <form className="modal auth-modal" onClick={(e) => e.stopPropagation()} onSubmit={submit} role="dialog" aria-modal="true" aria-label={mode === 'signin' ? 'Sign in' : 'Create account'}>
        <div className="mode-switch auth-switch" role="tablist">
          <button type="button" role="tab" aria-selected={mode === 'signin'} className={mode === 'signin' ? 'active' : ''} onClick={() => set({ authDialog: 'signin' })}>Sign in</button>
          <button type="button" role="tab" aria-selected={mode === 'signup'} className={mode === 'signup' ? 'active' : ''} onClick={() => set({ authDialog: 'signup' })}>Create account</button>
        </div>
        <p className="muted small">
          {mode === 'signin'
            ? 'Sign in to keep your tactics and boards in your account and open them on any device.'
            : 'An account keeps your tactics and boards safe and in sync on all your devices. You can keep using the app without one.'}
        </p>
        <label htmlFor="auth-email">Email</label>
        <input id="auth-email" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} autoFocus />
        <label htmlFor="auth-password">Password{mode === 'signup' ? ' (at least 8 characters)' : ''}</label>
        <div className="row tight-input">
          <input
            id="auth-password" type={show ? 'text' : 'password'} required value={password} onChange={(e) => setPassword(e.target.value)}
            autoComplete={mode === 'signin' ? 'current-password' : 'new-password'} minLength={mode === 'signup' ? 8 : undefined} maxLength={200}
          />
          <button type="button" className="ghost" onClick={() => setShow(!show)} aria-label={show ? 'Hide password' : 'Show password'}>{show ? 'Hide' : 'Show'}</button>
        </div>
        {err && <p className="form-error" role="alert">{err}</p>}
        {mode === 'signin' && <p className="muted small">Forgot your password? Password reset by email isn't available yet.</p>}
        <div className="foot">
          <button type="button" onClick={close}>Cancel</button>
          <button type="submit" className="primary" disabled={busy}>{busy ? 'Please wait…' : mode === 'signin' ? 'Sign in' : 'Create account'}</button>
        </div>
      </form>
    </div>
  );
}

function PasswordDialog() {
  const set = useAccount((s) => s.set);
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string }>();
  const close = () => set({ authDialog: undefined });

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setMsg(undefined);
    try {
      await api('auth/password', { body: { currentPassword: current, newPassword: next } });
      setMsg({ ok: true, text: 'Password changed. Other devices have been signed out.' });
      setCurrent('');
      setNext('');
    } catch (ex) {
      setMsg({ ok: false, text: (ex as Error).message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={close}>
      <form className="modal auth-modal" onClick={(e) => e.stopPropagation()} onSubmit={submit} role="dialog" aria-modal="true" aria-label="Change password">
        <h1>Change password</h1>
        <label htmlFor="pw-current">Current password</label>
        <input id="pw-current" type="password" autoComplete="current-password" required value={current} onChange={(e) => setCurrent(e.target.value)} autoFocus />
        <label htmlFor="pw-new">New password (at least 8 characters)</label>
        <input id="pw-new" type="password" autoComplete="new-password" required minLength={8} maxLength={200} value={next} onChange={(e) => setNext(e.target.value)} />
        {msg && <p className={msg.ok ? 'form-ok' : 'form-error'} role="status">{msg.text}</p>}
        <div className="foot">
          <button type="button" onClick={close}>Close</button>
          <button type="submit" className="primary" disabled={busy}>{busy ? 'Please wait…' : 'Change password'}</button>
        </div>
        <DeleteAccount />
      </form>
    </div>
  );
}

function DeleteAccount() {
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  if (!open) {
    return <p className="small"><button type="button" className="linkish" onClick={() => setOpen(true)}>Delete my account…</button></p>;
  }
  const go = async () => {
    setBusy(true);
    setErr('');
    try {
      await deleteAccount(password);
    } catch (ex) {
      setErr((ex as Error).message);
      setBusy(false);
    }
  };
  return (
    <div className="danger-zone">
      <h2>Delete account</h2>
      <p className="small">
        This deletes your account and every tactic and board stored in it, on all devices. This browser goes back to the work it had before you signed in.
      </p>
      <label htmlFor="del-password">Password</label>
      <input id="del-password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
      {err && <p className="form-error" role="alert">{err}</p>}
      <div className="foot">
        <button type="button" onClick={() => setOpen(false)}>Keep my account</button>
        <button type="button" className="danger" disabled={busy || !password} onClick={() => void go()}>Delete for good</button>
      </div>
    </div>
  );
}

function MergeDialog({ offer }: { offer: { tactics: number; boards: number } }) {
  const [busy, setBusy] = useState(false);
  const parts = [
    offer.tactics ? `${offer.tactics} tactic${offer.tactics === 1 ? '' : 's'}` : '',
    offer.boards ? `${offer.boards} board${offer.boards === 1 ? '' : 's'}` : '',
  ].filter(Boolean);
  const answer = async (merge: boolean) => {
    setBusy(true);
    await answerMerge(merge);
  };
  return (
    <div className="modal-backdrop">
      <div className="modal" role="dialog" aria-modal="true" aria-label="Add this browser's work to your account">
        <h1>Add this browser's work to your account?</h1>
        <p>
          This browser has {parts.join(' and ') || 'some work'} made before you signed in. Add them to your account so they sync to your other devices too?
        </p>
        <p className="muted small">
          If you don't, your account's tactics and boards are shown instead, and this browser's own work comes back when you sign out.
        </p>
        <div className="foot">
          <button onClick={() => void answer(false)} disabled={busy}>Not now</button>
          <button className="primary" onClick={() => void answer(true)} disabled={busy}>Add to my account</button>
        </div>
      </div>
    </div>
  );
}
