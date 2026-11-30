import { describe, expect, it } from 'vitest';
import { hashPassword, verifyPassword } from '../password.js';
import { signUp, testApp } from './helpers.js';

describe('passwords', () => {
  it('hashes with scrypt and a fresh salt, and verifies', async () => {
    const a = await hashPassword('s3cret-password');
    const b = await hashPassword('s3cret-password');
    expect(a).toMatch(/^scrypt\$32768\$8\$1\$/);
    expect(a).not.toBe(b);
    expect(await verifyPassword('s3cret-password', a)).toBe(true);
    expect(await verifyPassword('s3cret-passwore', a)).toBe(false);
    expect(await verifyPassword('x', 'garbage')).toBe(false);
  });
});

describe('accounts', () => {
  it('signs up, keeps the session in a secure httpOnly cookie, and knows who you are', async () => {
    const app = await testApp();
    const r = await app.call('POST', 'auth/signup', { body: { email: '  Coach@Club.com ', password: 'a good long password' } });
    expect(r.status).toBe(201);
    expect(r.body.user).toMatchObject({ email: 'coach@club.com', isAdmin: false });
    expect(r.setCookie[0]).toMatch(/^__Host-ftm_session=[\w-]{40,};/);
    expect(r.setCookie[0]).toContain('HttpOnly');
    expect(r.setCookie[0]).toContain('Secure');
    expect(r.setCookie[0]).toContain('SameSite=Lax');

    expect((await app.call('GET', 'auth/me', { cookie: r.cookie })).body.user.email).toBe('coach@club.com');
    expect((await app.call('GET', 'auth/me')).body.user).toBeNull();
    expect((await app.call('GET', 'auth/me', { cookie: '__Host-ftm_session=forged' })).body.user).toBeNull();

    // The raw token is never stored, and neither is the password.
    const [s] = await app.ctx.db.query<{ token_hash: string }>('SELECT token_hash FROM sessions');
    expect(r.cookie).not.toContain(s.token_hash);
    const [u] = await app.ctx.db.query<{ password_hash: string }>('SELECT password_hash FROM users');
    expect(u.password_hash).not.toContain('a good long password');
  });

  it('validates sign up details', async () => {
    const app = await testApp();
    expect((await app.call('POST', 'auth/signup', { body: { email: 'not-an-email', password: 'long enough pw' } })).status).toBe(400);
    const short = await app.call('POST', 'auth/signup', { body: { email: 'a@b.co', password: 'short' } });
    expect(short.status).toBe(400);
    expect(short.body.error).toMatch(/at least 8/);
    expect((await app.call('POST', 'auth/signup', { body: { email: 'a@b.co', password: 'x'.repeat(201) } })).status).toBe(400);
    expect((await app.call('POST', 'auth/signup', { body: { email: 'abc@def.com', password: 'ABC@def.com' } })).status).toBe(400);
  });

  it('does not create a second account for the same email', async () => {
    const app = await testApp();
    await signUp(app, 'one@club.com');
    const again = await app.call('POST', 'auth/signup', { body: { email: 'ONE@club.com', password: 'another password' } });
    expect(again.status).toBe(400);
    expect(again.body.error).toMatch(/Could not create an account/);
    expect(again.cookie).toBeUndefined();
  });

  it('signs in with the right password only, with the same message for unknown emails', async () => {
    const app = await testApp();
    await signUp(app, 'player@club.com', 'right password!');
    const wrong = await app.call('POST', 'auth/signin', { body: { email: 'player@club.com', password: 'wrong password' } });
    const nobody = await app.call('POST', 'auth/signin', { body: { email: 'nobody@club.com', password: 'wrong password' } });
    expect(wrong.status).toBe(401);
    expect(nobody.status).toBe(401);
    expect(wrong.body).toEqual(nobody.body);
    const ok = await app.call('POST', 'auth/signin', { body: { email: 'Player@Club.com', password: 'right password!' } });
    expect(ok.status).toBe(200);
    expect(ok.cookie).toBeTruthy();
    expect((await app.call('GET', 'auth/me', { cookie: ok.cookie })).body.user.email).toBe('player@club.com');
  });

  it('signs out by deleting the session', async () => {
    const app = await testApp();
    const { cookie } = await signUp(app, 'out@club.com');
    const r = await app.call('POST', 'auth/signout', { cookie, body: {} });
    expect(r.setCookie[0]).toContain('Max-Age=0');
    expect((await app.call('GET', 'auth/me', { cookie })).body.user).toBeNull();
  });

  it('expires sessions after 30 days without use', async () => {
    const app = await testApp();
    const { cookie } = await signUp(app, 'old@club.com');
    app.advance(29 * 86400_000);
    expect((await app.call('GET', 'auth/me', { cookie })).body.user).not.toBeNull();
    // Using it extended it.
    app.advance(29 * 86400_000);
    expect((await app.call('GET', 'auth/me', { cookie })).body.user).not.toBeNull();
    app.advance(31 * 86400_000);
    expect((await app.call('GET', 'auth/me', { cookie })).body.user).toBeNull();
  });

  it('changes the password, checking the old one, and signs out other devices', async () => {
    const app = await testApp();
    const { cookie } = await signUp(app, 'change@club.com', 'first password');
    const other = (await app.call('POST', 'auth/signin', { body: { email: 'change@club.com', password: 'first password' } })).cookie;
    const bad = await app.call('POST', 'auth/password', { cookie, body: { currentPassword: 'nope nope', newPassword: 'second password' } });
    expect(bad.status).toBe(400);
    const ok = await app.call('POST', 'auth/password', { cookie, body: { currentPassword: 'first password', newPassword: 'second password' } });
    expect(ok.status).toBe(200);
    expect((await app.call('GET', 'auth/me', { cookie })).body.user).not.toBeNull();
    expect((await app.call('GET', 'auth/me', { cookie: other })).body.user).toBeNull();
    expect((await app.call('POST', 'auth/signin', { body: { email: 'change@club.com', password: 'first password' } })).status).toBe(401);
    expect((await app.call('POST', 'auth/signin', { body: { email: 'change@club.com', password: 'second password' } })).status).toBe(200);
    expect((await app.call('POST', 'auth/password', { body: { currentPassword: 'x', newPassword: 'yyyyyyyyy' } })).status).toBe(401);
  });

  it('lets a user delete their own account with their password', async () => {
    const app = await testApp();
    const { cookie } = await signUp(app, 'leaving@club.com', 'leaving password');
    await app.call('POST', 'sync', { cookie, body: { changes: { tactics: [{ id: 't1', name: 'T', updatedAt: 1, data: {} }] } } });
    expect((await app.call('POST', 'auth/delete', { cookie, body: { password: 'wrong password' } })).status).toBe(400);
    expect((await app.call('POST', 'auth/delete', { body: { password: 'leaving password' } })).status).toBe(401);
    const ok = await app.call('POST', 'auth/delete', { cookie, body: { password: 'leaving password' } });
    expect(ok.status).toBe(200);
    expect(await app.ctx.db.query('SELECT 1 FROM users')).toEqual([]);
    expect(await app.ctx.db.query('SELECT 1 FROM tactics')).toEqual([]);
    expect((await app.call('GET', 'auth/me', { cookie })).body.user).toBeNull();
    expect((await app.call('POST', 'auth/signup', { body: { email: 'leaving@club.com', password: 'a new password' } })).status).toBe(201);
  });

  it('refuses cross-site posts and non-JSON bodies', async () => {
    const app = await testApp();
    const cross = await app.call('POST', 'auth/signin', {
      body: { email: 'a@b.co', password: 'whatever!' }, headers: { origin: 'https://evil.example' },
    });
    expect(cross.status).toBe(403);
    const same = await app.call('POST', 'auth/signin', { body: { email: 'a@b.co', password: 'whatever!' }, headers: { origin: 'https://ftm.test' } });
    expect(same.status).toBe(401);
    const form = await app.call('POST', 'auth/signin', {
      body: { email: 'a@b.co', password: 'whatever!' }, headers: { 'content-type': 'text/plain' },
    });
    expect(form.status).toBe(415);
  });

  it('answers health checks and unknown routes', async () => {
    const app = await testApp();
    expect((await app.call('GET', 'health')).body).toEqual({ ok: true, db: true });
    expect((await app.call('GET', 'nope')).status).toBe(404);
    expect((await app.call('GET', 'auth/signin')).status).toBe(405);
  });
});

describe('rate limiting', () => {
  it('locks an email after repeated wrong passwords, even with the right one, until the window passes', async () => {
    const app = await testApp();
    await signUp(app, 'target@club.com', 'the real password');
    for (let i = 0; i < 8; i++) {
      const r = await app.call('POST', 'auth/signin', {
        body: { email: 'target@club.com', password: `guess ${i} wrong` }, headers: { 'x-forwarded-for': `198.51.100.${i}` },
      });
      expect(r.status).toBe(401);
    }
    const locked = await app.call('POST', 'auth/signin', { body: { email: 'target@club.com', password: 'the real password' } });
    expect(locked.status).toBe(429);
    app.advance(16 * 60_000);
    expect((await app.call('POST', 'auth/signin', { body: { email: 'target@club.com', password: 'the real password' } })).status).toBe(200);
  });

  it('limits one address trying many emails', async () => {
    const app = await testApp();
    for (let i = 0; i < 30; i++) {
      await app.call('POST', 'auth/signin', { body: { email: `user${i}@club.com`, password: 'guess guess' } });
    }
    expect((await app.call('POST', 'auth/signin', { body: { email: 'fresh@club.com', password: 'guess guess' } })).status).toBe(429);
    // Someone else is not affected.
    const other = await app.call('POST', 'auth/signin', {
      body: { email: 'fresh@club.com', password: 'guess guess' }, headers: { 'x-forwarded-for': '192.0.2.1' },
    });
    expect(other.status).toBe(401);
  });

  it('limits sign ups per address per hour', async () => {
    const app = await testApp();
    for (let i = 0; i < 10; i++) await signUp(app, `new${i}@club.com`);
    expect((await app.call('POST', 'auth/signup', { body: { email: 'new10@club.com', password: 'long enough pw' } })).status).toBe(429);
    app.advance(61 * 60_000);
    expect((await app.call('POST', 'auth/signup', { body: { email: 'new10@club.com', password: 'long enough pw' } })).status).toBe(201);
  });

  it('stores only hashes of the limited keys', async () => {
    const app = await testApp();
    await app.call('POST', 'auth/signin', { body: { email: 'private@club.com', password: 'guess guess' } });
    const rows = await app.ctx.db.query<{ key: string }>('SELECT key FROM auth_attempts');
    expect(rows.length).toBe(2);
    expect(rows.map((r) => r.key).join()).not.toMatch(/private|203\.0/);
  });
});
