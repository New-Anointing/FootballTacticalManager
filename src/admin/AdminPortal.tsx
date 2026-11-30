import { useCallback, useEffect, useMemo, useState } from 'react';
import { useAccount } from '../account/accountStore';
import { api } from '../account/api';

/** Only reachable from the admin's account menu; every request is checked against ADMIN_EMAIL on the server. */

interface Stats {
  users: number;
  disabled: number;
  active7: number;
  active30: number;
  tactics: number;
  boards: number;
  signups: { day: number; count: number }[];
}
interface AdminUser {
  id: string;
  email: string;
  createdAt: number;
  lastActiveAt: number;
  disabled: boolean;
  tactics: number;
  boards: number;
  isAdmin: boolean;
}
interface AdminEvent {
  id: number;
  kind: string;
  at: number;
  email: string | null;
  meta: { name?: string; email?: string } | null;
}

type SortKey = 'email' | 'created' | 'active' | 'tactics' | 'boards';
const DAY = 86400_000;

const date = (t: number) => new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
const dateTime = (t: number) => new Date(t).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

function relative(t: number): string {
  const d = Date.now() - t;
  if (d < 60_000) return 'just now';
  if (d < 3600_000) return `${Math.round(d / 60_000)} min ago`;
  if (d < DAY) return `${Math.round(d / 3600_000)} h ago`;
  if (d < 30 * DAY) return `${Math.round(d / DAY)} days ago`;
  return date(t);
}

const EVENT_TEXT: Record<string, (e: AdminEvent) => string> = {
  signup: () => 'signed up',
  signin: () => 'signed in',
  tactic_created: (e) => `created tactic “${e.meta?.name || 'Untitled'}”`,
  board_created: (e) => `created board “${e.meta?.name || 'Untitled'}”`,
  password_changed: () => 'changed their password',
  admin_disabled_user: (e) => `disabled ${e.meta?.email ?? 'an account'}`,
  admin_enabled_user: (e) => `enabled ${e.meta?.email ?? 'an account'}`,
  admin_deleted_user: () => 'deleted an account',
  account_deleted: () => 'An account was deleted by its owner',
};

function SignupsChart({ data }: { data: Stats['signups'] }) {
  const [hover, setHover] = useState<number>();
  const W = 720;
  const H = 160;
  const pad = { l: 28, r: 6, t: 10, b: 22 };
  const max = Math.max(1, ...data.map((d) => d.count));
  const ticks = max <= 4 ? Array.from({ length: max + 1 }, (_, i) => i) : [0, Math.round(max / 2), max];
  const bw = (W - pad.l - pad.r) / data.length;
  const y = (v: number) => pad.t + (H - pad.t - pad.b) * (1 - v / max);
  const total = data.reduce((s, d) => s + d.count, 0);
  const h = hover !== undefined ? data[hover] : undefined;
  return (
    <figure className="admin-chart">
      <figcaption>
        <b>Sign-ups per day</b> <span className="muted small">last 90 days · {total} in total</span>
        <span className="admin-chart-readout small">{h ? `${date(h.day * DAY)}: ${h.count} sign-up${h.count === 1 ? '' : 's'}` : ' '}</span>
      </figcaption>
      <div className="admin-chart-scroll">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Sign-ups per day for the last 90 days, ${total} in total`} onMouseLeave={() => setHover(undefined)}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={pad.l} x2={W - pad.r} y1={y(t)} y2={y(t)} className="grid" />
            <text x={pad.l - 6} y={y(t) + 3} textAnchor="end" className="axis">{t}</text>
          </g>
        ))}
        {data.map((d, i) => {
          const x = pad.l + i * bw;
          const top = y(d.count);
          const bh = H - pad.b - top;
          const w = Math.max(1, bw - 2);
          const r = Math.min(4, w / 2, bh);
          return (
            <g key={d.day} onMouseEnter={() => setHover(i)}>
              {/* A full-height hit area, larger than the bar itself. */}
              <rect x={x} y={pad.t} width={bw} height={H - pad.t - pad.b} fill="transparent" />
              {d.count > 0 && (
                <path
                  className={`bar ${hover === i ? 'hover' : ''}`}
                  d={`M${x + 1},${H - pad.b} V${top + r} Q${x + 1},${top} ${x + 1 + r},${top} H${x + 1 + w - r} Q${x + 1 + w},${top} ${x + 1 + w},${top + r} V${H - pad.b} Z`}
                />
              )}
              <title>{`${date(d.day * DAY)}: ${d.count}`}</title>
            </g>
          );
        })}
        <line x1={pad.l} x2={W - pad.r} y1={H - pad.b} y2={H - pad.b} className="baseline" />
        {[0, 30, 60, 89].map((i) => data[i] && (
          <text key={i} x={pad.l + i * bw + bw / 2} y={H - 6} textAnchor={i === 0 ? 'start' : i === 89 ? 'end' : 'middle'} className="axis">
            {new Date(data[i].day * DAY).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}
          </text>
        ))}
      </svg>
      </div>
    </figure>
  );
}

export default function AdminPortal({ onClose }: { onClose: () => void }) {
  const user = useAccount((s) => s.user);
  const [stats, setStats] = useState<Stats>();
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [events, setEvents] = useState<AdminEvent[]>([]);
  const [error, setError] = useState('');
  const [q, setQ] = useState('');
  const [sort, setSort] = useState<{ key: SortKey; dir: 'asc' | 'desc' }>({ key: 'created', dir: 'desc' });
  const [busy, setBusy] = useState<string>();

  const load = useCallback(async () => {
    setError('');
    try {
      const [s, u, e] = await Promise.all([
        api<Stats>('admin/stats'),
        api<{ users: AdminUser[] }>('admin/users'),
        api<{ events: AdminEvent[] }>('admin/events?limit=60'),
      ]);
      setStats(s);
      setUsers(u.users);
      setEvents(e.events);
    } catch (ex) {
      setError((ex as Error).message);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const value = (u: AdminUser) =>
      sort.key === 'email' ? u.email : sort.key === 'created' ? u.createdAt : sort.key === 'active' ? u.lastActiveAt : u[sort.key];
    return users
      .filter((u) => !needle || u.email.includes(needle))
      .sort((a, b) => {
        const va = value(a);
        const vb = value(b);
        const c = typeof va === 'string' ? va.localeCompare(vb as string) : (va as number) - (vb as number);
        return sort.dir === 'asc' ? c : -c;
      });
  }, [users, q, sort]);

  const setDisabled = async (u: AdminUser, disabled: boolean) => {
    setBusy(u.id);
    try {
      await api(`admin/users/${u.id}`, { body: { disabled } });
      await load();
    } catch (ex) {
      setError((ex as Error).message);
    } finally {
      setBusy(undefined);
    }
  };

  const remove = async (u: AdminUser) => {
    if (!window.confirm(`Delete ${u.email} and all of their tactics and boards? This cannot be undone.`)) return;
    setBusy(u.id);
    try {
      await api(`admin/users/${u.id}`, { method: 'DELETE' });
      await load();
    } catch (ex) {
      setError((ex as Error).message);
    } finally {
      setBusy(undefined);
    }
  };

  const header = (key: SortKey, label: string, numeric = false) => (
    <th
      className={numeric ? 'num' : ''}
      aria-sort={sort.key === key ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}
    >
      <button
        className="th-sort"
        onClick={() => setSort({ key, dir: sort.key === key && sort.dir === 'desc' ? 'asc' : key === 'email' && sort.key !== key ? 'asc' : 'desc' })}
      >
        {label}{sort.key === key ? (sort.dir === 'asc' ? ' ▲' : ' ▼') : ''}
      </button>
    </th>
  );

  return (
    <div className="admin">
      <header className="admin-top">
        <div className="brand"><span className="logo">⚽</span>Admin</div>
        <span className="muted small wide">{user?.email}</span>
        <div className="actions">
          <button onClick={() => void load()}>Refresh</button>
          <button className="primary" onClick={onClose}>Back to the app</button>
        </div>
      </header>
      <main className="admin-body">
        {error && <p className="form-error" role="alert">{error}</p>}
        {!user?.isAdmin && !error && <p className="muted">Checking access…</p>}
        {stats && (
          <>
            <section className="admin-tiles" aria-label="Totals">
              <Tile label="Users" value={stats.users} note={stats.disabled ? `${stats.disabled} disabled` : undefined} />
              <Tile label="Active, last 7 days" value={stats.active7} />
              <Tile label="Active, last 30 days" value={stats.active30} />
              <Tile label="Tactics" value={stats.tactics} />
              <Tile label="Boards" value={stats.boards} />
            </section>
            <SignupsChart data={stats.signups} />
          </>
        )}
        <div className="admin-cols">
          <section className="admin-users" aria-label="Users">
            <div className="admin-section-head">
              <h2>Users</h2>
              <input type="search" placeholder="Search by email" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search users by email" />
            </div>
            <div className="admin-table-wrap">
              <table className="admin-table">
                <thead>
                  <tr>
                    {header('email', 'Email')}
                    {header('created', 'Signed up')}
                    {header('active', 'Last active')}
                    {header('tactics', 'Tactics', true)}
                    {header('boards', 'Boards', true)}
                    <th><span className="sr-only">Actions</span></th>
                  </tr>
                </thead>
                <tbody>
                  {shown.map((u) => (
                    <tr key={u.id} className={u.disabled ? 'disabled' : ''}>
                      <td>
                        {u.email}
                        {u.isAdmin && <span className="tag">admin</span>}
                        {u.disabled && <span className="tag">disabled</span>}
                      </td>
                      <td title={dateTime(u.createdAt)}>{date(u.createdAt)}</td>
                      <td title={dateTime(u.lastActiveAt)}>{relative(u.lastActiveAt)}</td>
                      <td className="num">{u.tactics}</td>
                      <td className="num">{u.boards}</td>
                      <td className="admin-row-actions">
                        {u.id !== user?.id && (
                          <>
                            <button disabled={busy === u.id} onClick={() => void setDisabled(u, !u.disabled)}>{u.disabled ? 'Enable' : 'Disable'}</button>
                            <button className="danger" disabled={busy === u.id} onClick={() => void remove(u)}>Delete</button>
                          </>
                        )}
                      </td>
                    </tr>
                  ))}
                  {!shown.length && (
                    <tr><td colSpan={6} className="muted">{users.length ? 'No users match.' : 'No users yet.'}</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </section>
          <section className="admin-events" aria-label="Recent activity">
            <h2>Recent activity</h2>
            <ul>
              {events.map((e) => (
                <li key={e.id}>
                  <span><b>{e.email ?? 'Deleted user'}</b> {(EVENT_TEXT[e.kind] ?? (() => e.kind))(e)}</span>
                  <time className="muted small" dateTime={new Date(e.at).toISOString()} title={dateTime(e.at)}>{relative(e.at)}</time>
                </li>
              ))}
              {!events.length && <li className="muted">Nothing yet.</li>}
            </ul>
          </section>
        </div>
      </main>
    </div>
  );
}

function Tile({ label, value, note }: { label: string; value: number; note?: string }) {
  return (
    <div className="admin-tile">
      <div className="muted small">{label}</div>
      <div className="admin-tile-value">{value.toLocaleString()}</div>
      {note && <div className="muted small">{note}</div>}
    </div>
  );
}
