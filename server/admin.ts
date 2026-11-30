import { HttpError, json, readJson, type Ctx } from './http.js';
import { isAdmin, logEvent, requireSession, type Session } from './auth.js';

const DAY = 24 * 60 * 60_000;

/** Checked on every admin request, from the session and ADMIN_EMAIL only. */
export async function requireAdmin(ctx: Ctx, req: Request): Promise<Session> {
  const s = await requireSession(ctx, req);
  if (!isAdmin(s.user, ctx.env)) throw new HttpError(403, 'Not allowed.');
  return s;
}

const count = async (ctx: Ctx, sql: string, params: unknown[] = []) =>
  Number((await ctx.db.query<{ n: number }>(sql, params))[0]?.n ?? 0);

export async function stats(ctx: Ctx, req: Request): Promise<Response> {
  await requireAdmin(ctx, req);
  const now = ctx.now();
  const days = 90;
  const signups = await ctx.db.query<{ day: number; n: number }>(
    `SELECT floor(created_at / ${DAY})::int AS day, count(*)::int AS n FROM users WHERE created_at >= $1 GROUP BY 1 ORDER BY 1`,
    [Math.floor(now / DAY - days + 1) * DAY],
  );
  return json({
    users: await count(ctx, 'SELECT count(*)::int AS n FROM users'),
    disabled: await count(ctx, 'SELECT count(*)::int AS n FROM users WHERE disabled'),
    active7: await count(ctx, 'SELECT count(*)::int AS n FROM users WHERE last_active_at >= $1', [now - 7 * DAY]),
    active30: await count(ctx, 'SELECT count(*)::int AS n FROM users WHERE last_active_at >= $1', [now - 30 * DAY]),
    tactics: await count(ctx, 'SELECT count(*)::int AS n FROM tactics WHERE deleted_at IS NULL'),
    boards: await count(ctx, 'SELECT count(*)::int AS n FROM boards WHERE deleted_at IS NULL'),
    shares: await count(ctx, 'SELECT count(*)::int AS n FROM shares WHERE deleted_at IS NULL'),
    publicShares: await count(ctx, `SELECT count(*)::int AS n FROM shares WHERE deleted_at IS NULL AND visibility = 'public'`),
    follows: await count(ctx, 'SELECT count(*)::int AS n FROM follows'),
    profiles: await count(ctx, 'SELECT count(*)::int AS n FROM users WHERE username IS NOT NULL'),
    /** One entry per day for the last 90 days, oldest first; `day` is days since 1970 (UTC). */
    signups: Array.from({ length: days }, (_, i) => {
      const day = Math.floor(now / DAY) - days + 1 + i;
      return { day, count: Number(signups.find((r) => Number(r.day) === day)?.n ?? 0) };
    }),
  });
}

const SORTS: Record<string, string> = {
  email: 'u.email',
  created: 'u.created_at',
  active: 'u.last_active_at',
  tactics: 'tactics',
  boards: 'boards',
};

export async function listUsers(ctx: Ctx, req: Request): Promise<Response> {
  await requireAdmin(ctx, req);
  const url = new URL(req.url);
  const q = (url.searchParams.get('q') ?? '').trim().toLowerCase().slice(0, 100);
  const sort = SORTS[url.searchParams.get('sort') ?? ''] ?? 'u.created_at';
  const dir = url.searchParams.get('dir') === 'asc' ? 'ASC' : 'DESC';
  const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const rows = await ctx.db.query<Record<string, unknown>>(
    `SELECT u.id, u.email, u.username, u.created_at, u.last_active_at, u.disabled,
            (SELECT count(*)::int FROM tactics t WHERE t.user_id = u.id AND t.deleted_at IS NULL) AS tactics,
            (SELECT count(*)::int FROM boards b WHERE b.user_id = u.id AND b.deleted_at IS NULL) AS boards
       FROM users u
      WHERE u.email LIKE $1 OR lower(coalesce(u.username, '')) LIKE $1
      ORDER BY ${sort} ${dir}, u.id
      LIMIT 500`,
    [like],
  );
  return json({
    users: rows.map((r) => ({
      id: r.id,
      email: r.email,
      username: r.username ?? null,
      createdAt: Number(r.created_at),
      lastActiveAt: Number(r.last_active_at),
      disabled: !!r.disabled,
      tactics: Number(r.tactics),
      boards: Number(r.boards),
      isAdmin: isAdmin({ email: String(r.email), disabled: !!r.disabled }, ctx.env),
    })),
  });
}

async function targetUser(ctx: Ctx, admin: Session, id: string) {
  if (id === admin.user.id) throw new HttpError(400, 'You cannot change your own account here.');
  const rows = await ctx.db.query<{ id: string; email: string }>('SELECT id, email FROM users WHERE id = $1', [id]);
  if (!rows[0]) throw new HttpError(404, 'No such user.');
  return rows[0];
}

export async function setDisabled(ctx: Ctx, req: Request, id: string): Promise<Response> {
  const admin = await requireAdmin(ctx, req);
  const body = await readJson(req);
  if (typeof body.disabled !== 'boolean') throw new HttpError(400, 'Say whether the account is disabled.');
  const target = await targetUser(ctx, admin, id);
  await ctx.db.query('UPDATE users SET disabled = $2 WHERE id = $1', [id, body.disabled]);
  // A disabled account is signed out everywhere at once.
  if (body.disabled) await ctx.db.query('DELETE FROM sessions WHERE user_id = $1', [id]);
  await logEvent(ctx, admin.user.id, body.disabled ? 'admin_disabled_user' : 'admin_enabled_user', { email: target.email });
  return json({ ok: true });
}

export async function deleteUser(ctx: Ctx, req: Request, id: string): Promise<Response> {
  const admin = await requireAdmin(ctx, req);
  await targetUser(ctx, admin, id);
  // Sessions, tactics, boards and the user's own activity go with the account (ON DELETE CASCADE).
  await ctx.db.query('DELETE FROM users WHERE id = $1', [id]);
  await logEvent(ctx, admin.user.id, 'admin_deleted_user');
  return json({ ok: true });
}

export async function recentEvents(ctx: Ctx, req: Request): Promise<Response> {
  await requireAdmin(ctx, req);
  const limit = Math.min(200, Math.max(1, Number(new URL(req.url).searchParams.get('limit')) || 50));
  const rows = await ctx.db.query<Record<string, unknown>>(
    `SELECT e.id, e.kind, e.at, e.meta, u.email FROM events e LEFT JOIN users u ON u.id = e.user_id
      ORDER BY e.at DESC, e.id DESC LIMIT ${limit}`,
  );
  return json({
    events: rows.map((r) => ({
      id: Number(r.id),
      kind: r.kind,
      at: Number(r.at),
      email: r.email ?? null,
      meta: typeof r.meta === 'string' ? JSON.parse(r.meta) : r.meta ?? null,
    })),
  });
}

/** GET admin/shares?q=&limit= : recent shares (including stopped and removed ones) with their owner. */
export async function listShares(ctx: Ctx, req: Request): Promise<Response> {
  await requireAdmin(ctx, req);
  const url = new URL(req.url);
  const limit = Math.min(500, Math.max(1, Number(url.searchParams.get('limit')) || 100));
  const q = (url.searchParams.get('q') ?? '').trim().toLowerCase().slice(0, 100);
  const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const rows = await ctx.db.query<Record<string, unknown>>(
    `SELECT s.id, s.kind, s.name, s.visibility, s.created_at, s.published_at, s.deleted_at, s.removed_by_admin, s.save_count,
            u.id AS owner_id, u.email, u.username,
            (SELECT count(*)::int FROM share_likes l WHERE l.share_id = s.id) AS likes
       FROM shares s JOIN users u ON u.id = s.owner_id
      WHERE lower(s.name) LIKE $1 OR u.email LIKE $1 OR lower(coalesce(u.username, '')) LIKE $1
      ORDER BY s.published_at DESC, s.id DESC LIMIT ${limit}`,
    [like],
  );
  return json({
    shares: rows.map((r) => ({
      id: r.id,
      kind: r.kind,
      name: r.name,
      visibility: r.visibility,
      createdAt: Number(r.created_at),
      publishedAt: Number(r.published_at),
      status: r.deleted_at == null ? 'active' : r.removed_by_admin ? 'removed' : 'stopped',
      likes: Number(r.likes),
      saves: Number(r.save_count),
      owner: { id: r.owner_id, email: r.email, username: r.username ?? null },
    })),
  });
}

/** DELETE admin/shares/:id : take a share down. Its link then says it is no longer shared. */
export async function removeShare(ctx: Ctx, req: Request, id: string): Promise<Response> {
  const admin = await requireAdmin(ctx, req);
  const rows = await ctx.db.query<{ name: string; email: string }>(
    'SELECT s.name, u.email FROM shares s JOIN users u ON u.id = s.owner_id WHERE s.id = $1', [id],
  );
  if (!rows[0]) throw new HttpError(404, 'No such share.');
  await ctx.db.query('UPDATE shares SET deleted_at = coalesce(deleted_at, $2), data = NULL, removed_by_admin = true WHERE id = $1', [id, ctx.now()]);
  await ctx.db.query('DELETE FROM share_likes WHERE share_id = $1', [id]);
  await logEvent(ctx, admin.user.id, 'admin_removed_share', { name: rows[0].name, owner: rows[0].email });
  return json({ ok: true });
}
