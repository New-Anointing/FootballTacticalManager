import { describe, expect, it } from 'vitest';
import { signUp, testApp } from './helpers.js';

const tactic = (id: string, name: string, updatedAt: number, extra: Record<string, unknown> = {}) => ({
  id, name, updatedAt, data: { id, name, players: [], steps: [], initial: {}, updatedAt, ...extra },
});

describe('sync', () => {
  it('needs a session', async () => {
    const app = await testApp();
    expect((await app.call('POST', 'sync', { body: {} })).status).toBe(401);
  });

  it('stores changes, hands them to another device, and only sends what changed since the cursor', async () => {
    const app = await testApp();
    const { cookie } = await signUp(app, 'sync@club.com');
    const push = await app.call('POST', 'sync', {
      cookie, body: { changes: { tactics: [tactic('tactic_a', 'High press', 1000)], boards: [{ id: 'board_1', name: 'Board', updatedAt: 5, data: { id: 'board_1' } }] } },
    });
    expect(push.status).toBe(200);
    expect(push.body.accepted).toEqual({ tactics: ['tactic_a'], boards: ['board_1'] });

    const other = await app.call('POST', 'sync', { cookie, body: {} });
    expect(other.body.items.tactics).toHaveLength(1);
    expect(other.body.items.tactics[0]).toMatchObject({ id: 'tactic_a', name: 'High press', updatedAt: 1000 });
    expect(other.body.items.tactics[0].data.name).toBe('High press');
    expect(other.body.items.boards[0].id).toBe('board_1');

    const again = await app.call('POST', 'sync', { cookie, body: { cursors: other.body.cursors } });
    expect(again.body.items).toEqual({ tactics: [], boards: [] });
  });

  it('keeps the newest write and returns the newer copy when a change is older', async () => {
    const app = await testApp();
    const { cookie } = await signUp(app, 'lww@club.com');
    await app.call('POST', 'sync', { cookie, body: { changes: { tactics: [tactic('t1', 'v2', 2000)] } } });
    const stale = await app.call('POST', 'sync', { cookie, body: { cursors: { tactics: 999999 }, changes: { tactics: [tactic('t1', 'v1', 1000)] } } });
    expect(stale.body.accepted.tactics).toEqual([]);
    expect(stale.body.items.tactics).toEqual([expect.objectContaining({ id: 't1', name: 'v2', updatedAt: 2000 })]);
    const newer = await app.call('POST', 'sync', { cookie, body: { changes: { tactics: [tactic('t1', 'v3', 3000)] } } });
    expect(newer.body.accepted.tactics).toEqual(['t1']);
  });

  it('deletes with tombstones that win over older edits and drop the content', async () => {
    const app = await testApp();
    const { cookie } = await signUp(app, 'tomb@club.com');
    await app.call('POST', 'sync', { cookie, body: { changes: { tactics: [tactic('t1', 'Old', 1000)] } } });
    const del = await app.call('POST', 'sync', { cookie, body: { changes: { tactics: [{ id: 't1', updatedAt: 2000, deleted: true }] } } });
    expect(del.body.accepted.tactics).toEqual(['t1']);
    const late = await app.call('POST', 'sync', { cookie, body: { changes: { tactics: [tactic('t1', 'Edit from offline phone', 1500)] } } });
    expect(late.body.accepted.tactics).toEqual([]);
    expect(late.body.items.tactics.at(-1)).toMatchObject({ id: 't1', deleted: true, data: null });
    const [row] = await app.ctx.db.query<{ data: unknown }>("SELECT data FROM tactics WHERE id = 't1'");
    expect(row.data).toBeNull();
  });

  it('never stores built-in presets or malformed items, and caps clocks running ahead', async () => {
    const app = await testApp();
    const { cookie } = await signUp(app, 'presets@club.com');
    const r = await app.call('POST', 'sync', {
      cookie,
      body: {
        changes: {
          tactics: [
            tactic('preset_11v11-buildup', 'Preset', 10),
            tactic('t_builtin', 'Built in', 10, { builtIn: true }),
            { id: 'bad id!', name: 'x', updatedAt: 1, data: {} },
            { id: 'no_data', name: 'x', updatedAt: 1 },
            tactic('future', 'Future', Date.UTC(2030, 0, 1)),
          ],
        },
      },
    });
    expect(r.body.accepted.tactics).toEqual(['future']);
    expect(r.body.items.tactics[0].updatedAt).toBeLessThanOrEqual(app.ctx.now() + 60_000);
  });

  it('keeps each account to its own data', async () => {
    const app = await testApp();
    const a = await signUp(app, 'a@club.com');
    const b = await signUp(app, 'b@club.com');
    await app.call('POST', 'sync', { cookie: a.cookie, body: { changes: { tactics: [tactic('shared_id', 'A', 1000)] } } });
    const fromB = await app.call('POST', 'sync', { cookie: b.cookie, body: { changes: { tactics: [tactic('shared_id', 'B', 500)] } } });
    expect(fromB.body.accepted.tactics).toEqual(['shared_id']);
    expect(fromB.body.items.tactics.map((i: { name: string }) => i.name)).toEqual(['B']);
    const fromA = await app.call('POST', 'sync', { cookie: a.cookie, body: {} });
    expect(fromA.body.items.tactics.map((i: { name: string }) => i.name)).toEqual(['A']);
  });

  it('refuses too many changes at once', async () => {
    const app = await testApp();
    const { cookie } = await signUp(app, 'big@club.com');
    const many = Array.from({ length: 201 }, (_, i) => tactic(`t${i}`, 'x', 1));
    expect((await app.call('POST', 'sync', { cookie, body: { changes: { tactics: many } } })).status).toBe(413);
  });
});

describe('admin', () => {
  it('is refused to anyone who is not signed in as ADMIN_EMAIL', async () => {
    const app = await testApp();
    const user = await signUp(app, 'user@club.com');
    for (const [method, path] of [['GET', 'admin/stats'], ['GET', 'admin/users'], ['GET', 'admin/events'], ['DELETE', `admin/users/${user.user.id}`]]) {
      expect((await app.call(method, path)).status).toBe(401);
      expect((await app.call(method, path, { cookie: user.cookie })).status).toBe(403);
    }
    const disable = await app.call('POST', `admin/users/${user.user.id}`, { cookie: user.cookie, body: { disabled: true } });
    expect(disable.status).toBe(403);
  });

  it('is refused to everyone when ADMIN_EMAIL is not set', async () => {
    const app = await testApp({});
    const u = await signUp(app, 'boss@example.com');
    expect(u.user.isAdmin).toBe(false);
    expect((await app.call('GET', 'admin/stats', { cookie: u.cookie })).status).toBe(403);
  });

  it('shows totals, sign-ups, users and activity to the admin', async () => {
    const app = await testApp();
    const admin = await signUp(app, 'boss@example.com');
    expect(admin.user.isAdmin).toBe(true);
    const coach = await signUp(app, 'coach@club.com');
    await app.call('POST', 'sync', { cookie: coach.cookie, body: { changes: { tactics: [tactic('t1', 'Press', 1), tactic('t2', 'Build', 1)], boards: [{ id: 'b1', name: 'B', updatedAt: 1, data: {} }] } } });
    await app.call('POST', 'sync', { cookie: coach.cookie, body: { changes: { tactics: [{ id: 't2', updatedAt: 2, deleted: true }] } } });
    app.advance(10 * 86400_000);
    await app.call('GET', 'auth/me', { cookie: admin.cookie });

    const stats = (await app.call('GET', 'admin/stats', { cookie: admin.cookie })).body;
    expect(stats).toMatchObject({ users: 2, active7: 1, active30: 2, tactics: 1, boards: 1, disabled: 0 });
    expect(stats.signups).toHaveLength(90);
    expect(stats.signups.reduce((s: number, d: { count: number }) => s + d.count, 0)).toBe(2);

    const users = (await app.call('GET', 'admin/users?sort=tactics&dir=desc', { cookie: admin.cookie })).body.users;
    expect(users[0]).toMatchObject({ email: 'coach@club.com', tactics: 1, boards: 1, disabled: false });
    expect(users[0]).not.toHaveProperty('password_hash');
    expect(JSON.stringify(users)).not.toContain('scrypt');
    const found = (await app.call('GET', 'admin/users?q=COACH', { cookie: admin.cookie })).body.users;
    expect(found.map((u: { email: string }) => u.email)).toEqual(['coach@club.com']);
    expect((await app.call('GET', 'admin/users?q=%25', { cookie: admin.cookie })).body.users).toEqual([]);

    const events = (await app.call('GET', 'admin/events', { cookie: admin.cookie })).body.events;
    expect(events.map((e: { kind: string }) => e.kind).sort()).toEqual(['board_created', 'signup', 'signup', 'tactic_created', 'tactic_created']);
  });

  it('disables (signing the user out), enables and deletes accounts, but not its own', async () => {
    const app = await testApp();
    const admin = await signUp(app, 'boss@example.com');
    const coach = await signUp(app, 'coach@club.com', 'coach password');
    await app.call('POST', 'sync', { cookie: coach.cookie, body: { changes: { tactics: [tactic('t1', 'Press', 1)] } } });

    expect((await app.call('POST', `admin/users/${coach.user.id}`, { cookie: admin.cookie, body: { disabled: true } })).status).toBe(200);
    expect((await app.call('GET', 'auth/me', { cookie: coach.cookie })).body.user).toBeNull();
    const blocked = await app.call('POST', 'auth/signin', { body: { email: 'coach@club.com', password: 'coach password' } });
    expect(blocked.status).toBe(403);
    expect((await app.call('POST', 'auth/signin', { body: { email: 'coach@club.com', password: 'wrong one!' } })).status).toBe(401);

    await app.call('POST', `admin/users/${coach.user.id}`, { cookie: admin.cookie, body: { disabled: false } });
    const back = await app.call('POST', 'auth/signin', { body: { email: 'coach@club.com', password: 'coach password' } });
    expect(back.status).toBe(200);

    expect((await app.call('POST', `admin/users/${admin.user.id}`, { cookie: admin.cookie, body: { disabled: true } })).status).toBe(400);
    expect((await app.call('DELETE', `admin/users/${admin.user.id}`, { cookie: admin.cookie })).status).toBe(400);
    expect((await app.call('DELETE', 'admin/users/nobody', { cookie: admin.cookie })).status).toBe(404);

    expect((await app.call('DELETE', `admin/users/${coach.user.id}`, { cookie: admin.cookie })).status).toBe(200);
    expect((await app.call('GET', 'auth/me', { cookie: back.cookie })).body.user).toBeNull();
    expect(await app.ctx.db.query('SELECT 1 FROM tactics')).toEqual([]);
    expect((await app.call('GET', 'admin/stats', { cookie: admin.cookie })).body.users).toBe(1);
  });
});
