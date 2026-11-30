import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { HttpError, clientIp, json, parseCookies, readJson, withCookies, type Ctx, type Env } from './http.js';
import { dummyHash, hashPassword, verifyPassword } from './password.js';
import { LIMITS, clearAttempts, limited, pruneAttempts, recordAttempt } from './rateLimit.js';

export interface User {
  id: string;
  email: string;
  created_at: number;
  last_active_at: number;
  disabled: boolean;
  username?: string | null;
  display_name?: string | null;
}

/** What the browser is told about the signed-in user. */
export interface PublicUser {
  id: string;
  email: string;
  isAdmin: boolean;
  /** Public name, once chosen (see server/social.ts). */
  username: string | null;
  displayName: string | null;
}

const SESSION_DAYS = 30;
const SESSION_MS = SESSION_DAYS * 24 * 60 * 60_000;
const DAY = 24 * 60 * 60_000;

export const MIN_PASSWORD = 8;
export const MAX_PASSWORD = 200;

const GENERIC_SIGNIN = 'Email or password is incorrect.';
const TOO_MANY = 'Too many attempts. Please wait a few minutes and try again.';

export function normalizeEmail(v: unknown): string {
  return typeof v === 'string' ? v.trim().toLowerCase() : '';
}

export function validEmail(email: string): boolean {
  return email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

export function passwordProblem(password: unknown, email = ''): string | undefined {
  if (typeof password !== 'string' || password.length < MIN_PASSWORD) return `Use at least ${MIN_PASSWORD} characters for the password.`;
  if (password.length > MAX_PASSWORD) return `Use at most ${MAX_PASSWORD} characters for the password.`;
  if (email && password.trim().toLowerCase() === email) return 'The password cannot be your email address.';
  return undefined;
}

/** The admin is whoever owns the email in ADMIN_EMAIL; nothing in the database or browser can grant it. */
export function isAdmin(user: Pick<User, 'email' | 'disabled'>, env: Env): boolean {
  const admin = normalizeEmail(env.ADMIN_EMAIL);
  return !!admin && !user.disabled && user.email === admin;
}

export const toPublic = (u: User, env: Env): PublicUser => ({
  id: u.id, email: u.email, isAdmin: isAdmin(u, env), username: u.username ?? null, displayName: u.display_name ?? null,
});

const hashToken = (token: string) => createHash('sha256').update(token).digest('base64url');

/** `__Host-` cookies must be Secure with no Domain, so other subdomains can never set or read them. */
function cookieName(req: Request) {
  return new URL(req.url).protocol === 'https:' ? '__Host-ftm_session' : 'ftm_session';
}

function sessionCookie(req: Request, token: string, maxAgeSec: number) {
  const secure = new URL(req.url).protocol === 'https:';
  return `${cookieName(req)}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}${secure ? '; Secure' : ''}`;
}

export async function logEvent(ctx: Ctx, userId: string | null, kind: string, meta?: Record<string, unknown>) {
  await ctx.db.query('INSERT INTO events (user_id, kind, at, meta) VALUES ($1, $2, $3, $4::jsonb)', [
    userId, kind, ctx.now(), meta ? JSON.stringify(meta) : null,
  ]);
}

async function startSession(ctx: Ctx, req: Request, userId: string): Promise<string> {
  const token = randomBytes(32).toString('base64url');
  const now = ctx.now();
  await ctx.db.query('INSERT INTO sessions (token_hash, user_id, created_at, expires_at, last_seen_at) VALUES ($1, $2, $3, $4, $3)', [
    hashToken(token), userId, now, now + SESSION_MS,
  ]);
  return sessionCookie(req, token, SESSION_DAYS * 24 * 60 * 60);
}

export interface Session {
  user: User;
  tokenHash: string;
  /** A refreshed cookie to send back when the session was extended. */
  cookie?: string;
}

/** The signed-in user for this request, or undefined. Disabled accounts have no valid sessions. */
export async function getSession(ctx: Ctx, req: Request): Promise<Session | undefined> {
  const token = parseCookies(req)[cookieName(req)];
  if (!token || token.length > 200) return undefined;
  const tokenHash = hashToken(token);
  const now = ctx.now();
  const rows = await ctx.db.query<User & { last_seen_at: number }>(
    `SELECT u.id, u.email, u.created_at, u.last_active_at, u.disabled, u.username, u.display_name, s.last_seen_at
       FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = $1 AND s.expires_at > $2 AND NOT u.disabled`,
    [tokenHash, now],
  );
  const row = rows[0];
  if (!row) return undefined;
  const user: User = { ...row, created_at: Number(row.created_at), last_active_at: Number(row.last_active_at) };
  let cookie: string | undefined;
  // Sliding expiry, written at most once a day.
  if (now - Number(row.last_seen_at) > DAY) {
    await ctx.db.query('UPDATE sessions SET last_seen_at = $2, expires_at = $3 WHERE token_hash = $1', [tokenHash, now, now + SESSION_MS]);
    cookie = sessionCookie(req, token, SESSION_DAYS * 24 * 60 * 60);
  }
  return { user, tokenHash, cookie };
}

export async function requireSession(ctx: Ctx, req: Request): Promise<Session> {
  const s = await getSession(ctx, req);
  if (!s) throw new HttpError(401, 'Please sign in.');
  return s;
}

/** Record that the user used the app; written at most every five minutes. */
export async function touch(ctx: Ctx, user: User) {
  const now = ctx.now();
  if (now - user.last_active_at < 5 * 60_000) return;
  await ctx.db.query('UPDATE users SET last_active_at = $2 WHERE id = $1', [user.id, now]);
  user.last_active_at = now;
}

export async function signUp(ctx: Ctx, req: Request): Promise<Response> {
  const body = await readJson(req);
  const email = normalizeEmail(body.email);
  if (!validEmail(email)) throw new HttpError(400, 'Enter a valid email address.');
  const problem = passwordProblem(body.password, email);
  if (problem) throw new HttpError(400, problem);
  const ipLimit = LIMITS.signupIp(clientIp(req));
  if (await limited(ctx, [ipLimit])) throw new HttpError(429, TOO_MANY);
  await recordAttempt(ctx, [ipLimit]);

  const hash = await hashPassword(body.password as string);
  const now = ctx.now();
  const id = randomUUID();
  const inserted = await ctx.db.query<{ id: string }>(
    `INSERT INTO users (id, email, password_hash, created_at, last_active_at) VALUES ($1, $2, $3, $4, $4)
     ON CONFLICT (email) DO NOTHING RETURNING id`,
    [id, email, hash, now],
  );
  if (!inserted.length) {
    // Same wording whatever the reason; there is no email verification to hide behind.
    throw new HttpError(400, 'Could not create an account with these details. If you already have an account, sign in instead.');
  }
  await logEvent(ctx, id, 'signup');
  const cookie = await startSession(ctx, req, id);
  const user: User = { id, email, created_at: now, last_active_at: now, disabled: false };
  return withCookies(json({ user: toPublic(user, ctx.env) }, 201), [cookie]);
}

export async function signIn(ctx: Ctx, req: Request): Promise<Response> {
  const body = await readJson(req);
  const email = normalizeEmail(body.email);
  const password = typeof body.password === 'string' ? body.password : '';
  const limits = [LIMITS.signinEmail(email), LIMITS.signinIp(clientIp(req))];
  if (await limited(ctx, limits)) throw new HttpError(429, TOO_MANY);

  const rows = email
    ? await ctx.db.query<User & { password_hash: string | null }>(
        'SELECT id, email, password_hash, created_at, last_active_at, disabled, username, display_name FROM users WHERE email = $1',
        [email],
      )
    : [];
  const row = rows[0];
  const ok = password.length > 0 && password.length <= MAX_PASSWORD && row?.password_hash
    ? await verifyPassword(password, row.password_hash)
    : (await verifyPassword(password.slice(0, MAX_PASSWORD), await dummyHash()), false);
  if (!row || !ok) {
    await recordAttempt(ctx, limits);
    throw new HttpError(401, GENERIC_SIGNIN);
  }
  // Only said once the password is right, so it reveals nothing to a guesser.
  if (row.disabled) throw new HttpError(403, 'This account has been disabled.');

  await clearAttempts(ctx, limits[0]);
  const now = ctx.now();
  await ctx.db.query('UPDATE users SET last_active_at = $2 WHERE id = $1', [row.id, now]);
  await ctx.db.query('DELETE FROM sessions WHERE expires_at < $1', [now]);
  await pruneAttempts(ctx);
  await logEvent(ctx, row.id, 'signin');
  const cookie = await startSession(ctx, req, row.id);
  const user: User = {
    id: row.id, email: row.email, created_at: Number(row.created_at), last_active_at: now, disabled: false,
    username: row.username, display_name: row.display_name,
  };
  return withCookies(json({ user: toPublic(user, ctx.env) }), [cookie]);
}

export async function signOut(ctx: Ctx, req: Request): Promise<Response> {
  const token = parseCookies(req)[cookieName(req)];
  if (token) await ctx.db.query('DELETE FROM sessions WHERE token_hash = $1', [hashToken(token)]);
  return withCookies(json({ ok: true }), [sessionCookie(req, '', 0)]);
}

export async function me(ctx: Ctx, req: Request): Promise<Response> {
  const s = await getSession(ctx, req);
  if (!s) return json({ user: null });
  await touch(ctx, s.user);
  return withCookies(json({ user: toPublic(s.user, ctx.env) }), s.cookie ? [s.cookie] : []);
}

export async function changePassword(ctx: Ctx, req: Request): Promise<Response> {
  const s = await requireSession(ctx, req);
  const body = await readJson(req);
  const limits = [LIMITS.signinEmail(s.user.email), LIMITS.signinIp(clientIp(req))];
  if (await limited(ctx, limits)) throw new HttpError(429, TOO_MANY);
  const problem = passwordProblem(body.newPassword, s.user.email);
  if (problem) throw new HttpError(400, problem);
  const rows = await ctx.db.query<{ password_hash: string | null }>('SELECT password_hash FROM users WHERE id = $1', [s.user.id]);
  const current = typeof body.currentPassword === 'string' ? body.currentPassword : '';
  const hash = rows[0]?.password_hash;
  if (!hash || current.length > MAX_PASSWORD || !(await verifyPassword(current, hash))) {
    await recordAttempt(ctx, limits);
    throw new HttpError(400, 'The current password is not right.');
  }
  await ctx.db.query('UPDATE users SET password_hash = $2 WHERE id = $1', [s.user.id, await hashPassword(body.newPassword as string)]);
  // Sign out everywhere else.
  await ctx.db.query('DELETE FROM sessions WHERE user_id = $1 AND token_hash <> $2', [s.user.id, s.tokenHash]);
  await logEvent(ctx, s.user.id, 'password_changed');
  return json({ ok: true });
}

/** Delete your own account and everything in it; needs the password again. */
export async function deleteAccount(ctx: Ctx, req: Request): Promise<Response> {
  const s = await requireSession(ctx, req);
  const body = await readJson(req);
  const limits = [LIMITS.signinEmail(s.user.email), LIMITS.signinIp(clientIp(req))];
  if (await limited(ctx, limits)) throw new HttpError(429, TOO_MANY);
  const rows = await ctx.db.query<{ password_hash: string | null }>('SELECT password_hash FROM users WHERE id = $1', [s.user.id]);
  const password = typeof body.password === 'string' ? body.password : '';
  const hash = rows[0]?.password_hash;
  if (!hash || password.length > MAX_PASSWORD || !(await verifyPassword(password, hash))) {
    await recordAttempt(ctx, limits);
    throw new HttpError(400, 'The password is not right.');
  }
  // Sessions, tactics, boards and activity go with it (ON DELETE CASCADE).
  await ctx.db.query('DELETE FROM users WHERE id = $1', [s.user.id]);
  await logEvent(ctx, null, 'account_deleted');
  return withCookies(json({ ok: true }), [sessionCookie(req, '', 0)]);
}
