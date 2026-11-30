import { randomBytes } from 'node:crypto';
import { HttpError, clientIp, json, readJson, type Ctx } from './http.js';
import { getSession, logEvent, requireSession, toPublic, type Session } from './auth.js';
import { LIMITS, limited, recordAttempt, type Limit } from './rateLimit.js';
import { MAX_SHARE_BYTES, SHARE_KINDS, cleanShareData, type ShareKind } from './shareData.js';

/**
 * Profiles, following and sharing.
 *
 * Every permission is decided here from the session: who may see a share (its visibility and whether the viewer
 * follows the owner), and that only the owner may change or stop it. Nothing public ever includes an email
 * address; people are known by username and display name.
 */

export type Visibility = 'public' | 'followers' | 'unlisted';
export const VISIBILITIES: Visibility[] = ['public', 'followers', 'unlisted'];

export const MAX_SHARES_PER_USER = 300;
const PAGE = 20;
const TOO_MANY = 'You are doing that too often. Please wait a while and try again.';

export const RESERVED_USERNAMES = new Set([
  'admin', 'administrator', 'root', 'system', 'support', 'help', 'api', 'settings', 'me', 'you', 'feed', 'discover',
  'share', 'shares', 'user', 'users', 'u', 's', 'login', 'logout', 'signin', 'signup', 'signout', 'register', 'account',
  'profile', 'null', 'undefined', 'moderator', 'mod', 'staff', 'official', 'team', 'ftm', 'tacticalmanager', 'about',
  'terms', 'privacy', 'security', 'anonymous', 'everyone', 'nobody', 'owner', 'claude', 'anthropic',
]);

export function usernameProblem(v: unknown): string | undefined {
  if (typeof v !== 'string' || !/^[A-Za-z0-9_]{3,20}$/.test(v)) return 'Use 3 to 20 letters, numbers or underscores for the username.';
  if (RESERVED_USERNAMES.has(v.toLowerCase())) return 'That username is reserved. Please choose another.';
  return undefined;
}

/** Plain one-line text: control characters removed, spaces collapsed. */
function plain(v: unknown, max: number, multiline = false): string {
  if (typeof v !== 'string') return '';
  // eslint-disable-next-line no-control-regex
  const s = v.replace(multiline ? /[\u0000-\u0009\u000b-\u001f\u007f]/g : /[\u0000-\u001f\u007f]/g, ' ');
  return (multiline ? s.replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n') : s.replace(/\s+/g, ' ')).trim().slice(0, max);
}

async function rateLimit(ctx: Ctx, limit: Limit) {
  if (await limited(ctx, [limit])) throw new HttpError(429, TOO_MANY);
  await recordAttempt(ctx, [limit]);
}

function needUsername(s: Session) {
  if (!s.user.username) throw new HttpError(403, 'Choose a username first (Account menu → Profile).');
}

// ---- Cursors: newest first, by (time, id) -------------------------------------------------------

function parseCursor(v: string | null): [number, string] | undefined {
  const m = v?.match(/^(\d{1,16})\.([\w-]{1,64})$/);
  return m ? [Number(m[1]), m[2]] : undefined;
}
const cursorOf = (t: unknown, id: unknown) => `${Number(t)}.${id}`;

// ---- Shapes sent to the browser --------------------------------------------------------------------

export interface PublicProfile {
  username: string;
  displayName: string | null;
}

interface ShareRow {
  id: string;
  kind: ShareKind;
  name: string;
  visibility: Visibility;
  created_at: number;
  published_at: number;
  save_count: number;
  owner_id: string;
  username: string;
  display_name: string | null;
  likes: number;
  liked: boolean;
  format: string | null;
  steps: number | null;
  data?: unknown;
  source_id?: string;
  deleted_at?: number | null;
  disabled?: boolean;
}

export function shareSummary(r: ShareRow, viewerId?: string) {
  const own = !!viewerId && r.owner_id === viewerId;
  return {
    id: r.id,
    kind: r.kind,
    name: r.name,
    visibility: r.visibility,
    createdAt: Number(r.created_at),
    publishedAt: Number(r.published_at),
    owner: { username: r.username, displayName: r.display_name ?? null } satisfies PublicProfile,
    likes: Number(r.likes ?? 0),
    saves: Number(r.save_count ?? 0),
    liked: !!r.liked,
    isOwner: own,
    format: r.format == null ? null : Number(r.format),
    steps: r.steps == null ? null : Number(r.steps),
    ...(own && r.source_id ? { sourceId: r.source_id } : {}),
  };
}

/** Columns for a share list; $1 is the viewer's id (or ''). */
const SHARE_COLS = `s.id, s.kind, s.name, s.visibility, s.created_at, s.published_at, s.save_count, s.owner_id, s.source_id,
  u.username, u.display_name,
  (SELECT count(*)::int FROM share_likes l WHERE l.share_id = s.id) AS likes,
  EXISTS (SELECT 1 FROM share_likes l WHERE l.share_id = s.id AND l.user_id = $1) AS liked,
  s.data->>'format' AS format,
  CASE WHEN s.kind = 'tactic' AND jsonb_typeof(s.data->'steps') = 'array' THEN jsonb_array_length(s.data->'steps') END AS steps`;

/** One page of shares matching `where` (which may use $1 = viewer and later parameters), newest first. */
async function sharePage(ctx: Ctx, req: Request, viewerId: string, where: string, params: unknown[]) {
  const cursor = parseCursor(new URL(req.url).searchParams.get('before'));
  const all = [viewerId, ...params];
  let cond = where;
  if (cursor) {
    all.push(cursor[0], cursor[1]);
    cond += ` AND (s.published_at, s.id) < ($${all.length - 1}, $${all.length})`;
  }
  const rows = await ctx.db.query<ShareRow>(
    `SELECT ${SHARE_COLS} FROM shares s JOIN users u ON u.id = s.owner_id
      WHERE s.deleted_at IS NULL AND NOT u.disabled AND u.username IS NOT NULL AND ${cond}
      ORDER BY s.published_at DESC, s.id DESC LIMIT ${PAGE + 1}`,
    all,
  );
  const page = rows.slice(0, PAGE);
  const last = page[page.length - 1];
  return {
    shares: page.map((r) => shareSummary(r, viewerId)),
    next: rows.length > PAGE && last ? cursorOf(last.published_at, last.id) : null,
  };
}

// ---- Profiles --------------------------------------------------------------------------------------

/** The signed-in user's own profile. */
export async function getMyProfile(ctx: Ctx, req: Request): Promise<Response> {
  const s = await requireSession(ctx, req);
  const [row] = await ctx.db.query<{ username: string | null; display_name: string | null; bio: string | null }>(
    'SELECT username, display_name, bio FROM users WHERE id = $1', [s.user.id],
  );
  return json({ profile: { username: row?.username ?? null, displayName: row?.display_name ?? null, bio: row?.bio ?? '' } });
}

export async function updateMyProfile(ctx: Ctx, req: Request): Promise<Response> {
  const s = await requireSession(ctx, req);
  const body = await readJson(req);
  const problem = usernameProblem(body.username);
  if (problem) throw new HttpError(400, problem);
  const username = body.username as string;
  const displayName = plain(body.displayName, 40) || null;
  const bio = plain(body.bio, 200, true);
  await rateLimit(ctx, LIMITS.profile(s.user.id));
  const taken = await ctx.db.query('SELECT 1 FROM users WHERE lower(username) = lower($1) AND id <> $2', [username, s.user.id]);
  if (taken.length) throw new HttpError(409, 'That username is taken. Please choose another.');
  try {
    await ctx.db.query('UPDATE users SET username = $2, display_name = $3, bio = $4 WHERE id = $1', [s.user.id, username, displayName, bio]);
  } catch (e) {
    // Two people claiming the same name at once: the unique index decides.
    if (String((e as { code?: string }).code) === '23505' || /unique/i.test(String(e))) throw new HttpError(409, 'That username is taken. Please choose another.');
    throw e;
  }
  if (!s.user.username) await logEvent(ctx, s.user.id, 'profile_created', { username });
  const user = toPublic({ ...s.user, username, display_name: displayName }, ctx.env);
  return json({ user, profile: { username, displayName, bio } });
}

interface ProfileRow {
  id: string;
  username: string;
  display_name: string | null;
  bio: string | null;
  created_at: number;
}

async function findUser(ctx: Ctx, username: string): Promise<ProfileRow> {
  const [row] = await ctx.db.query<ProfileRow>(
    'SELECT id, username, display_name, bio, created_at FROM users WHERE lower(username) = lower($1) AND NOT disabled', [username],
  );
  if (!row) throw new HttpError(404, 'No one has that username.');
  return row;
}

async function isFollowing(ctx: Ctx, followerId: string | undefined, followeeId: string): Promise<boolean> {
  if (!followerId) return false;
  return (await ctx.db.query('SELECT 1 FROM follows WHERE follower_id = $1 AND followee_id = $2', [followerId, followeeId])).length > 0;
}

const countOf = async (ctx: Ctx, sql: string, params: unknown[]) => Number((await ctx.db.query<{ n: number }>(sql, params))[0]?.n ?? 0);

/** The shares of `owner` that `viewer` may list on the profile. */
function profileWhere(viewerId: string, ownerId: string, follows: boolean): string {
  if (viewerId === ownerId) return 's.owner_id = $2';
  return follows ? `s.owner_id = $2 AND s.visibility IN ('public', 'followers')` : `s.owner_id = $2 AND s.visibility = 'public'`;
}

export async function getProfile(ctx: Ctx, req: Request, username: string): Promise<Response> {
  const viewer = (await getSession(ctx, req))?.user;
  const u = await findUser(ctx, username);
  const following = await isFollowing(ctx, viewer?.id, u.id);
  const followsYou = viewer ? await isFollowing(ctx, u.id, viewer.id) : false;
  const page = await sharePage(ctx, req, viewer?.id ?? '', profileWhere(viewer?.id ?? '', u.id, following), [u.id]);
  return json({
    profile: {
      username: u.username,
      displayName: u.display_name ?? null,
      bio: u.bio ?? '',
      joinedAt: Number(u.created_at),
      followers: await countOf(ctx, 'SELECT count(*)::int AS n FROM follows f JOIN users x ON x.id = f.follower_id WHERE f.followee_id = $1 AND NOT x.disabled', [u.id]),
      following: await countOf(ctx, 'SELECT count(*)::int AS n FROM follows f JOIN users x ON x.id = f.followee_id WHERE f.follower_id = $1 AND NOT x.disabled', [u.id]),
      isFollowing: following,
      followsYou,
      isMe: viewer?.id === u.id,
    },
    ...page,
  });
}

/** More of a profile's shares: GET users/:username/shares?before=… */
export async function getProfileShares(ctx: Ctx, req: Request, username: string): Promise<Response> {
  const viewer = (await getSession(ctx, req))?.user;
  const u = await findUser(ctx, username);
  const following = await isFollowing(ctx, viewer?.id, u.id);
  return json(await sharePage(ctx, req, viewer?.id ?? '', profileWhere(viewer?.id ?? '', u.id, following), [u.id]));
}

async function followList(ctx: Ctx, req: Request, username: string, dir: 'followers' | 'following'): Promise<Response> {
  const u = await findUser(ctx, username);
  const cursor = parseCursor(new URL(req.url).searchParams.get('before'));
  const [mine, theirs] = dir === 'followers' ? ['followee_id', 'follower_id'] : ['follower_id', 'followee_id'];
  const params: unknown[] = [u.id];
  let cond = '';
  if (cursor) {
    params.push(cursor[0], cursor[1]);
    cond = `AND (f.created_at, x.id) < ($2, $3)`;
  }
  const rows = await ctx.db.query<{ id: string; username: string; display_name: string | null; created_at: number }>(
    `SELECT x.id, x.username, x.display_name, f.created_at FROM follows f JOIN users x ON x.id = f.${theirs}
      WHERE f.${mine} = $1 AND NOT x.disabled AND x.username IS NOT NULL ${cond}
      ORDER BY f.created_at DESC, x.id DESC LIMIT 51`,
    params,
  );
  const page = rows.slice(0, 50);
  const last = page[page.length - 1];
  return json({
    users: page.map((r) => ({ username: r.username, displayName: r.display_name ?? null })),
    next: rows.length > 50 && last ? cursorOf(last.created_at, last.id) : null,
  });
}

export const getFollowers = (ctx: Ctx, req: Request, username: string) => followList(ctx, req, username, 'followers');
export const getFollowing = (ctx: Ctx, req: Request, username: string) => followList(ctx, req, username, 'following');

/** GET users?q=… : people by username or display name. */
export async function searchUsers(ctx: Ctx, req: Request): Promise<Response> {
  const q = plain(new URL(req.url).searchParams.get('q'), 40).toLowerCase();
  if (!q) return json({ users: [] });
  const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const rows = await ctx.db.query<{ username: string; display_name: string | null }>(
    `SELECT username, display_name FROM users
      WHERE username IS NOT NULL AND NOT disabled AND (lower(username) LIKE $1 OR lower(coalesce(display_name, '')) LIKE $1)
      ORDER BY (lower(username) = $2) DESC, (lower(username) LIKE $3) DESC, lower(username) LIMIT 20`,
    [like, q, `${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`],
  );
  return json({ users: rows.map((r) => ({ username: r.username, displayName: r.display_name ?? null })) });
}

// ---- Following ---------------------------------------------------------------------------------------

async function followCounts(ctx: Ctx, userId: string) {
  return countOf(ctx, 'SELECT count(*)::int AS n FROM follows f JOIN users x ON x.id = f.follower_id WHERE f.followee_id = $1 AND NOT x.disabled', [userId]);
}

export async function follow(ctx: Ctx, req: Request, username: string): Promise<Response> {
  const s = await requireSession(ctx, req);
  needUsername(s);
  const u = await findUser(ctx, username);
  if (u.id === s.user.id) throw new HttpError(400, 'You cannot follow yourself.');
  await rateLimit(ctx, LIMITS.follow(s.user.id));
  const added = await ctx.db.query(
    'INSERT INTO follows (follower_id, followee_id, created_at) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING RETURNING 1',
    [s.user.id, u.id, ctx.now()],
  );
  if (added.length) await logEvent(ctx, s.user.id, 'followed', { username: u.username });
  return json({ following: true, followers: await followCounts(ctx, u.id) });
}

export async function unfollow(ctx: Ctx, req: Request, username: string): Promise<Response> {
  const s = await requireSession(ctx, req);
  const u = await findUser(ctx, username);
  await rateLimit(ctx, LIMITS.follow(s.user.id));
  await ctx.db.query('DELETE FROM follows WHERE follower_id = $1 AND followee_id = $2', [s.user.id, u.id]);
  return json({ following: false, followers: await followCounts(ctx, u.id) });
}

// ---- Shares ------------------------------------------------------------------------------------------

function cleanBody(body: Record<string, unknown>, kind: ShareKind) {
  const data = cleanShareData(kind, body.data);
  if (!data) throw new HttpError(400, `That is not a valid ${kind}.`);
  if (JSON.stringify(data).length > MAX_SHARE_BYTES) throw new HttpError(413, `This ${kind} is too large to share.`);
  return data;
}

function visibilityOf(v: unknown): Visibility {
  if (!VISIBILITIES.includes(v as Visibility)) throw new HttpError(400, 'Choose who can see it: public, followers or unlisted.');
  return v as Visibility;
}

/** POST shares {kind, data, visibility} → 201 {share} */
export async function createShare(ctx: Ctx, req: Request): Promise<Response> {
  const s = await requireSession(ctx, req);
  needUsername(s);
  const body = await readJson(req);
  if (!SHARE_KINDS.includes(body.kind as ShareKind)) throw new HttpError(400, 'Share a tactic or a board.');
  const kind = body.kind as ShareKind;
  const visibility = visibilityOf(body.visibility);
  const data = cleanBody(body, kind);
  await rateLimit(ctx, LIMITS.shareWrite(s.user.id));
  const active = await countOf(ctx, 'SELECT count(*)::int AS n FROM shares WHERE owner_id = $1 AND deleted_at IS NULL', [s.user.id]);
  if (active >= MAX_SHARES_PER_USER) throw new HttpError(413, `You can have up to ${MAX_SHARES_PER_USER} shares. Stop sharing some first.`);
  const id = randomBytes(9).toString('base64url');
  const now = ctx.now();
  await ctx.db.query(
    `INSERT INTO shares (id, owner_id, kind, source_id, name, data, visibility, created_at, published_at)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $8)`,
    [id, s.user.id, kind, data.id, data.name, JSON.stringify(data), visibility, now],
  );
  await logEvent(ctx, s.user.id, 'share_created', { kind, name: data.name, visibility });
  return json({ share: await loadSummary(ctx, id, s.user.id) }, 201);
}

async function loadSummary(ctx: Ctx, id: string, viewerId: string) {
  const [row] = await ctx.db.query<ShareRow>(`SELECT ${SHARE_COLS} FROM shares s JOIN users u ON u.id = s.owner_id WHERE s.id = $2`, [viewerId, id]);
  return shareSummary(row, viewerId);
}

/** GET shares/mine?kind=&source= : your own shares, e.g. to find the share of the tactic you have open. */
export async function myShares(ctx: Ctx, req: Request): Promise<Response> {
  const s = await requireSession(ctx, req);
  const url = new URL(req.url);
  const kind = url.searchParams.get('kind');
  const source = url.searchParams.get('source');
  const params: unknown[] = [s.user.id];
  let cond = 's.owner_id = $1 AND s.deleted_at IS NULL';
  if (kind && SHARE_KINDS.includes(kind as ShareKind)) {
    params.push(kind);
    cond += ` AND s.kind = $${params.length}`;
  }
  if (source) {
    params.push(source.slice(0, 100));
    cond += ` AND s.source_id = $${params.length}`;
  }
  const rows = await ctx.db.query<ShareRow>(
    `SELECT ${SHARE_COLS} FROM shares s JOIN users u ON u.id = s.owner_id WHERE ${cond} ORDER BY s.published_at DESC LIMIT ${MAX_SHARES_PER_USER}`,
    params,
  );
  return json({ shares: rows.map((r) => shareSummary(r, s.user.id)) });
}

interface Access {
  row: ShareRow & { data: unknown };
  viewer?: Session;
}

/**
 * The share if this viewer may see it. Unknown → 404; stopped or removed → 410; followers-only → 401 for
 * someone signed out and 403 for someone who doesn't follow the owner (both say whose share it is, so the
 * page can offer to sign in or follow).
 */
async function access(ctx: Ctx, req: Request, id: string): Promise<Access | Response> {
  const viewer = await getSession(ctx, req);
  const [row] = await ctx.db.query<ShareRow & { data: unknown }>(
    `SELECT ${SHARE_COLS}, s.data, s.deleted_at, u.disabled FROM shares s JOIN users u ON u.id = s.owner_id WHERE s.id = $2`,
    [viewer?.user.id ?? '', id],
  );
  if (!row || row.disabled) return json({ error: 'This share does not exist.', reason: 'missing' }, 404);
  if (row.deleted_at != null) return json({ error: 'This is no longer shared.', reason: 'gone' }, 410);
  const own = viewer?.user.id === row.owner_id;
  if (row.visibility === 'followers' && !own) {
    const owner = { username: row.username, displayName: row.display_name ?? null };
    if (!viewer) return json({ error: `Only people who follow @${row.username} can see this. Sign in to see it.`, reason: 'followers', owner }, 401);
    if (!(await isFollowing(ctx, viewer.user.id, row.owner_id))) {
      return json({ error: `Only people who follow @${row.username} can see this.`, reason: 'followers', owner }, 403);
    }
  }
  return { row, viewer };
}

/** GET shares/:id → {share: summary + data} */
export async function getShare(ctx: Ctx, req: Request, id: string): Promise<Response> {
  const a = await access(ctx, req, id);
  if (a instanceof Response) return a;
  const data = typeof a.row.data === 'string' ? JSON.parse(a.row.data) : a.row.data;
  return json({ share: { ...shareSummary(a.row, a.viewer?.user.id), data } });
}

async function ownShare(ctx: Ctx, req: Request, id: string) {
  const s = await requireSession(ctx, req);
  const [row] = await ctx.db.query<{ owner_id: string; kind: ShareKind; deleted_at: number | null }>(
    'SELECT owner_id, kind, deleted_at FROM shares WHERE id = $1', [id],
  );
  if (!row) throw new HttpError(404, 'This share does not exist.');
  if (row.owner_id !== s.user.id) throw new HttpError(403, 'Only the person who shared this can change it.');
  if (row.deleted_at != null) throw new HttpError(410, 'This is no longer shared.');
  return { s, row };
}

/** POST shares/:id {data?, visibility?} : republish the latest version and/or change who can see it. Owner only. */
export async function updateShare(ctx: Ctx, req: Request, id: string): Promise<Response> {
  const { s, row } = await ownShare(ctx, req, id);
  const body = await readJson(req);
  if (body.data === undefined && body.visibility === undefined) throw new HttpError(400, 'Nothing to change.');
  const visibility = body.visibility === undefined ? undefined : visibilityOf(body.visibility);
  const data = body.data === undefined ? undefined : cleanBody(body, row.kind);
  await rateLimit(ctx, LIMITS.shareWrite(s.user.id));
  if (visibility) await ctx.db.query('UPDATE shares SET visibility = $2 WHERE id = $1', [id, visibility]);
  if (data) {
    await ctx.db.query('UPDATE shares SET data = $2::jsonb, name = $3, source_id = $4, published_at = $5 WHERE id = $1', [
      id, JSON.stringify(data), data.name, data.id, ctx.now(),
    ]);
  }
  return json({ share: await loadSummary(ctx, id, s.user.id) });
}

/** DELETE shares/:id : stop sharing. The link then says it is no longer shared. Owner only. */
export async function stopShare(ctx: Ctx, req: Request, id: string): Promise<Response> {
  const { s } = await ownShare(ctx, req, id);
  await ctx.db.query('UPDATE shares SET deleted_at = $2, data = NULL WHERE id = $1', [id, ctx.now()]);
  await ctx.db.query('DELETE FROM share_likes WHERE share_id = $1', [id]);
  await logEvent(ctx, s.user.id, 'share_stopped');
  return json({ ok: true });
}

export async function like(ctx: Ctx, req: Request, id: string): Promise<Response> {
  const a = await access(ctx, req, id);
  if (a instanceof Response) return a;
  if (!a.viewer) throw new HttpError(401, 'Sign in to like shares.');
  await rateLimit(ctx, LIMITS.like(a.viewer.user.id));
  await ctx.db.query('INSERT INTO share_likes (share_id, user_id, created_at) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [id, a.viewer.user.id, ctx.now()]);
  return json({ liked: true, likes: await countOf(ctx, 'SELECT count(*)::int AS n FROM share_likes WHERE share_id = $1', [id]) });
}

export async function unlike(ctx: Ctx, req: Request, id: string): Promise<Response> {
  const a = await access(ctx, req, id);
  if (a instanceof Response) return a;
  if (!a.viewer) throw new HttpError(401, 'Sign in to like shares.');
  await rateLimit(ctx, LIMITS.like(a.viewer.user.id));
  await ctx.db.query('DELETE FROM share_likes WHERE share_id = $1 AND user_id = $2', [id, a.viewer.user.id]);
  return json({ liked: false, likes: await countOf(ctx, 'SELECT count(*)::int AS n FROM share_likes WHERE share_id = $1', [id]) });
}

/** POST shares/:id/saved : someone saved a copy (counted once per address a day; owners don't count). */
export async function countSave(ctx: Ctx, req: Request, id: string): Promise<Response> {
  const a = await access(ctx, req, id);
  if (a instanceof Response) return a;
  const limit = LIMITS.saveCount(a.viewer?.user.id ?? clientIp(req), id);
  if (a.viewer?.user.id !== a.row.owner_id && !(await limited(ctx, [limit]))) {
    await recordAttempt(ctx, [limit]);
    await ctx.db.query('UPDATE shares SET save_count = save_count + 1 WHERE id = $1', [id]);
  }
  return json({ saves: await countOf(ctx, 'SELECT save_count AS n FROM shares WHERE id = $1', [id]) });
}

// ---- Feeds ---------------------------------------------------------------------------------------------

/** GET feed?before=… : public and followers-only shares from people you follow, newest first. */
export async function feed(ctx: Ctx, req: Request): Promise<Response> {
  const s = await requireSession(ctx, req);
  return json(await sharePage(ctx, req, s.user.id,
    `s.visibility IN ('public', 'followers') AND s.owner_id IN (SELECT followee_id FROM follows WHERE follower_id = $1)`, []));
}

/** GET discover?before=… : everyone's public shares, newest first. Works signed out. */
export async function discover(ctx: Ctx, req: Request): Promise<Response> {
  const viewer = (await getSession(ctx, req))?.user;
  return json(await sharePage(ctx, req, viewer?.id ?? '', `s.visibility = 'public'`, []));
}
