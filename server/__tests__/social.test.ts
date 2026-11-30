import { describe, expect, it } from 'vitest';
import { cleanShareData } from '../shareData.js';
import { signUp, testApp, type TestApp } from './helpers.js';

const tactic = (id = 'tactic_1', name = 'High press', extra: Record<string, unknown> = {}) => ({
  id, name, description: '', format: 11, phase: 'attack', homeName: 'Us', awayName: 'Them', homeFormation: '4-3-3', awayFormation: '4-4-2',
  showOpponents: true, rules: { offside: true }, players: [{ id: 'h1', team: 'home', number: 1, name: '', role: 'GK', line: 'GK' }],
  initial: { h1: { x: 5, y: 34 } }, ballStart: { x: 5, y: 34 }, ballOwner: 'h1',
  steps: [{ id: 's1', duration: 2, note: 'Go', expectedOutcome: 'none', moves: { h1: [{ x: 10, y: 30 }] } }],
  createdAt: 1, updatedAt: 2, ...extra,
});
const board = (id = 'board_1', name = 'Team talk') => ({
  id, name, notes: '', format: 11, view: 'full', orientation: 'auto', homeName: 'Us', awayName: 'Them', squad: [],
  pieces: [{ id: 'p1', kind: 'ball', x: 50, y: 30 }], drawings: [], createdAt: 1, updatedAt: 2,
});

async function person(app: TestApp, email: string, username?: string) {
  const s = await signUp(app, email);
  if (username) {
    const r = await app.call('POST', 'profile', { cookie: s.cookie, body: { username, displayName: `${username} FC`, bio: 'Coach' } });
    if (r.status !== 200) throw new Error(JSON.stringify(r.body));
  }
  return s;
}

async function share(app: TestApp, cookie: string, kind: 'tactic' | 'board', visibility: string, data: unknown = kind === 'tactic' ? tactic() : board()) {
  const r = await app.call('POST', 'shares', { cookie, body: { kind, visibility, data } });
  if (r.status !== 201) throw new Error(`${r.status} ${JSON.stringify(r.body)}`);
  return r.body.share;
}

describe('profiles', () => {
  it('lets a user choose a unique username, case-insensitively, and shows it on the account', async () => {
    const app = await testApp();
    const a = await person(app, 'a@club.com');
    const b = await person(app, 'b@club.com');
    const ok = await app.call('POST', 'profile', { cookie: a.cookie, body: { username: 'Pep_G', displayName: '  Pep\u0007  G ', bio: 'Hi\nthere' } });
    expect(ok.status).toBe(200);
    expect(ok.body.profile).toEqual({ username: 'Pep_G', displayName: 'Pep G', bio: 'Hi\nthere' });
    expect((await app.call('GET', 'auth/me', { cookie: a.cookie })).body.user).toMatchObject({ username: 'Pep_G', displayName: 'Pep G' });
    expect((await app.call('POST', 'profile', { cookie: b.cookie, body: { username: 'pep_g' } })).status).toBe(409);
    // Keeping your own name while changing the rest is fine.
    expect((await app.call('POST', 'profile', { cookie: a.cookie, body: { username: 'pep_G', bio: 'x' } })).status).toBe(200);
  });

  it('refuses bad and reserved usernames', async () => {
    const app = await testApp();
    const a = await person(app, 'a@club.com');
    for (const username of ['ab', 'a'.repeat(21), 'has space', 'émile', 'Admin', 'FEED', 42]) {
      const r = await app.call('POST', 'profile', { cookie: a.cookie, body: { username } });
      expect(r.status, String(username)).toBe(400);
    }
    expect((await app.call('POST', 'profile', { body: { username: 'nobody_here' } })).status).toBe(401);
  });

  it('shows public profiles without emails, and finds people by username or display name', async () => {
    const app = await testApp();
    await person(app, 'secret@club.com', 'klopp');
    const r = await app.call('GET', 'users/KLOPP');
    expect(r.status).toBe(200);
    expect(r.body.profile).toMatchObject({ username: 'klopp', displayName: 'klopp FC', followers: 0, following: 0, isFollowing: false, isMe: false });
    expect(JSON.stringify(r.body)).not.toContain('secret@');
    const search = await app.call('GET', 'users?q=KLO');
    expect(search.body.users).toEqual([{ username: 'klopp', displayName: 'klopp FC' }]);
    expect(JSON.stringify(search.body)).not.toContain('@club');
    expect((await app.call('GET', 'users?q=fc')).body.users).toHaveLength(1);
    expect((await app.call('GET', 'users?q=%25')).body.users).toHaveLength(0);
    expect((await app.call('GET', 'users/nobody')).status).toBe(404);
  });
});

describe('following', () => {
  it('follows and unfollows, with counts and lists, and needs a username', async () => {
    const app = await testApp();
    const a = await person(app, 'a@club.com', 'alpha');
    const b = await person(app, 'b@club.com');
    expect((await app.call('POST', 'users/alpha/follow', { cookie: b.cookie })).status).toBe(403);
    await app.call('POST', 'profile', { cookie: b.cookie, body: { username: 'bravo' } });
    const f = await app.call('POST', 'users/alpha/follow', { cookie: b.cookie });
    expect(f.body).toEqual({ following: true, followers: 1 });
    expect((await app.call('POST', 'users/alpha/follow', { cookie: b.cookie })).body.followers).toBe(1);
    expect((await app.call('GET', 'users/alpha', { cookie: b.cookie })).body.profile).toMatchObject({ followers: 1, isFollowing: true });
    expect((await app.call('GET', 'users/bravo', { cookie: a.cookie })).body.profile).toMatchObject({ following: 1, followsYou: true });
    expect((await app.call('GET', 'users/alpha/followers')).body.users).toEqual([{ username: 'bravo', displayName: null }]);
    expect((await app.call('GET', 'users/bravo/following')).body.users).toEqual([{ username: 'alpha', displayName: 'alpha FC' }]);
    expect((await app.call('POST', 'users/alpha/follow', { cookie: a.cookie })).status).toBe(400);
    expect((await app.call('POST', 'users/alpha/follow')).status).toBe(401);
    expect((await app.call('DELETE', 'users/alpha/follow', { cookie: b.cookie })).body).toEqual({ following: false, followers: 0 });
  });

  it('rate limits following', async () => {
    const app = await testApp();
    const b = await person(app, 'b@club.com', 'bravo');
    await person(app, 'a@club.com', 'alpha');
    let last = 0;
    for (let i = 0; i < 61; i++) last = (await app.call(i % 2 ? 'DELETE' : 'POST', 'users/alpha/follow', { cookie: b.cookie })).status;
    expect(last).toBe(429);
  });
});

describe('shares', () => {
  it('needs a session and a username to share, and checks the data', async () => {
    const app = await testApp();
    const a = await person(app, 'a@club.com');
    expect((await app.call('POST', 'shares', { body: { kind: 'tactic', visibility: 'public', data: tactic() } })).status).toBe(401);
    expect((await app.call('POST', 'shares', { cookie: a.cookie, body: { kind: 'tactic', visibility: 'public', data: tactic() } })).status).toBe(403);
    await app.call('POST', 'profile', { cookie: a.cookie, body: { username: 'alpha' } });
    const bad = [
      { kind: 'tactic', visibility: 'public', data: { id: 'x' } },
      { kind: 'tactic', visibility: 'everyone', data: tactic() },
      { kind: 'video', visibility: 'public', data: tactic() },
      { kind: 'board', visibility: 'public', data: tactic() },
    ];
    for (const body of bad) expect((await app.call('POST', 'shares', { cookie: a.cookie, body })).status).toBe(400);
    const huge = tactic('t_big', 'Big', { description: 'x'.repeat(1500), steps: Array.from({ length: 300 }, (_, i) => ({ id: `s${i}`, duration: 2, note: 'n'.repeat(1000), expectedOutcome: 'none', moves: { h1: Array.from({ length: 50 }, () => ({ x: 10.123456, y: 20.123456 })) } })) });
    expect((await app.call('POST', 'shares', { cookie: a.cookie, body: { kind: 'tactic', visibility: 'public', data: huge } })).status).toBe(413);
  });

  it('stores only the tactic itself: no settings, keys or unknown fields', async () => {
    const app = await testApp();
    const a = await person(app, 'a@club.com', 'alpha');
    const data = tactic('t1', 'Press', { apiKey: 'sk-ant-secret', settings: { apiKey: 'sk-ant-secret' }, builtIn: true, players: [{ id: 'h1', team: 'home', number: 1, role: 'GK', line: 'GK', token: 'sk-ant-secret' }] });
    const s = await share(app, a.cookie, 'tactic', 'public', data);
    const got = await app.call('GET', `shares/${s.id}`);
    expect(JSON.stringify(got.body)).not.toContain('sk-ant');
    expect(got.body.share.data).not.toHaveProperty('builtIn');
    expect(got.body.share.data.players[0]).toEqual({ id: 'h1', team: 'home', number: 1, name: '', role: 'GK', line: 'GK' });
    expect(cleanShareData('board', { ...board(), extra: 1 })).not.toHaveProperty('extra');
  });

  it('applies visibility: public and unlisted for anyone with the link, followers-only for followers', async () => {
    const app = await testApp();
    const a = await person(app, 'a@club.com', 'alpha');
    const b = await person(app, 'b@club.com', 'bravo');
    const c = await person(app, 'c@club.com', 'charlie');
    const pub = await share(app, a.cookie, 'tactic', 'public');
    app.advance(10);
    const unl = await share(app, a.cookie, 'tactic', 'unlisted', tactic('t2', 'Secret drill'));
    app.advance(10);
    const fol = await share(app, a.cookie, 'board', 'followers');
    expect(pub.id).toMatch(/^[\w-]{12}$/);
    await app.call('POST', 'users/alpha/follow', { cookie: b.cookie });

    // Signed out
    expect((await app.call('GET', `shares/${pub.id}`)).body.share).toMatchObject({ name: 'High press', owner: { username: 'alpha' }, isOwner: false });
    expect((await app.call('GET', `shares/${unl.id}`)).status).toBe(200);
    const anon = await app.call('GET', `shares/${fol.id}`);
    expect(anon.status).toBe(401);
    expect(anon.body).toMatchObject({ reason: 'followers', owner: { username: 'alpha' } });
    expect(anon.body).not.toHaveProperty('share');
    // Signed in, not following
    expect((await app.call('GET', `shares/${fol.id}`, { cookie: c.cookie })).status).toBe(403);
    // Following
    const ok = await app.call('GET', `shares/${fol.id}`, { cookie: b.cookie });
    expect(ok.status).toBe(200);
    expect(ok.body.share.data.pieces).toHaveLength(1);
    expect(ok.body.share).not.toHaveProperty('sourceId');
    // Owner
    expect((await app.call('GET', `shares/${fol.id}`, { cookie: a.cookie })).body.share).toMatchObject({ isOwner: true, sourceId: 'board_1' });

    // Profiles list what each viewer may see; unlisted only for the owner.
    const names = async (cookie?: string) => (await app.call('GET', 'users/alpha', { cookie })).body.shares.map((s: { id: string }) => s.id).sort();
    expect(await names()).toEqual([pub.id]);
    expect(await names(c.cookie)).toEqual([pub.id]);
    expect(await names(b.cookie)).toEqual([pub.id, fol.id].sort());
    expect(await names(a.cookie)).toEqual([pub.id, unl.id, fol.id].sort());

    // Feeds: followers see public + followers-only from people they follow; discover is public only.
    const feedB = await app.call('GET', 'feed', { cookie: b.cookie });
    expect(feedB.body.shares.map((s: { id: string }) => s.id)).toEqual([fol.id, pub.id]);
    expect(feedB.body.shares[0]).not.toHaveProperty('data');
    expect((await app.call('GET', 'feed', { cookie: c.cookie })).body.shares).toEqual([]);
    expect((await app.call('GET', 'feed')).status).toBe(401);
    expect((await app.call('GET', 'discover')).body.shares.map((s: { id: string }) => s.id)).toEqual([pub.id]);
    expect(JSON.stringify(feedB.body)).not.toContain('@club.com');

    // Unfollowing takes access away again.
    await app.call('DELETE', 'users/alpha/follow', { cookie: b.cookie });
    expect((await app.call('GET', `shares/${fol.id}`, { cookie: b.cookie })).status).toBe(403);
    expect((await app.call('GET', 'shares/doesnotexist')).status).toBe(404);
  });

  it('lets only the owner update, change visibility or stop sharing; the link then says it is gone', async () => {
    const app = await testApp();
    const a = await person(app, 'a@club.com', 'alpha');
    const b = await person(app, 'b@club.com', 'bravo');
    const s = await share(app, a.cookie, 'tactic', 'public');
    app.advance(1000);
    expect((await app.call('POST', `shares/${s.id}`, { cookie: b.cookie, body: { visibility: 'unlisted' } })).status).toBe(403);
    expect((await app.call('DELETE', `shares/${s.id}`, { cookie: b.cookie })).status).toBe(403);
    expect((await app.call('DELETE', `shares/${s.id}`)).status).toBe(401);
    const up = await app.call('POST', `shares/${s.id}`, { cookie: a.cookie, body: { data: tactic('tactic_1', 'High press v2'), visibility: 'unlisted' } });
    expect(up.status).toBe(200);
    expect(up.body.share).toMatchObject({ id: s.id, name: 'High press v2', visibility: 'unlisted' });
    expect(up.body.share.publishedAt).toBeGreaterThan(s.publishedAt);
    expect((await app.call('POST', `shares/${s.id}`, { cookie: a.cookie, body: { data: board() } })).status).toBe(400);
    const mine = await app.call('GET', 'shares/mine?kind=tactic&source=tactic_1', { cookie: a.cookie });
    expect(mine.body.shares.map((x: { id: string }) => x.id)).toEqual([s.id]);
    expect((await app.call('GET', `shares/${s.id}`)).body.share.name).toBe('High press v2');

    expect((await app.call('DELETE', `shares/${s.id}`, { cookie: a.cookie })).status).toBe(200);
    const gone = await app.call('GET', `shares/${s.id}`);
    expect(gone.status).toBe(410);
    expect(gone.body).toMatchObject({ reason: 'gone' });
    expect((await app.call('GET', 'shares/mine', { cookie: a.cookie })).body.shares).toEqual([]);
    const [row] = await app.ctx.db.query<{ data: unknown }>('SELECT data FROM shares WHERE id = $1', [s.id]);
    expect(row.data).toBeNull();
  });

  it('counts likes and saves', async () => {
    const app = await testApp();
    const a = await person(app, 'a@club.com', 'alpha');
    const b = await person(app, 'b@club.com', 'bravo');
    const s = await share(app, a.cookie, 'tactic', 'public');
    expect((await app.call('POST', `shares/${s.id}/like`)).status).toBe(401);
    expect((await app.call('POST', `shares/${s.id}/like`, { cookie: b.cookie })).body).toEqual({ liked: true, likes: 1 });
    expect((await app.call('POST', `shares/${s.id}/like`, { cookie: b.cookie })).body.likes).toBe(1);
    expect((await app.call('GET', `shares/${s.id}`, { cookie: b.cookie })).body.share).toMatchObject({ likes: 1, liked: true });
    expect((await app.call('POST', `shares/${s.id}/saved`)).body.saves).toBe(1);
    expect((await app.call('POST', `shares/${s.id}/saved`)).body.saves).toBe(1);
    expect((await app.call('POST', `shares/${s.id}/saved`, { cookie: b.cookie })).body.saves).toBe(2);
    expect((await app.call('POST', `shares/${s.id}/saved`, { cookie: a.cookie })).body.saves).toBe(2);
    expect((await app.call('DELETE', `shares/${s.id}/like`, { cookie: b.cookie })).body).toEqual({ liked: false, likes: 0 });
  });

  it('pages feeds newest first', async () => {
    const app = await testApp();
    const a = await person(app, 'a@club.com', 'alpha');
    const ids: string[] = [];
    for (let i = 0; i < 25; i++) {
      app.advance(10);
      ids.unshift((await share(app, a.cookie, 'tactic', 'public', tactic(`t${i}`, `T${i}`))).id);
    }
    const p1 = await app.call('GET', 'discover');
    expect(p1.body.shares).toHaveLength(20);
    expect(p1.body.next).toBeTruthy();
    const p2 = await app.call('GET', `discover?before=${encodeURIComponent(p1.body.next)}`);
    expect([...p1.body.shares, ...p2.body.shares].map((s: { id: string }) => s.id)).toEqual(ids);
    expect(p2.body.next).toBeNull();
  });

  it('rate limits sharing and hides shares of disabled or deleted accounts', async () => {
    const app = await testApp();
    const a = await person(app, 'a@club.com', 'alpha');
    let status = 0;
    const s = await share(app, a.cookie, 'tactic', 'public');
    for (let i = 0; i < 60 && status !== 429; i++) {
      status = (await app.call('POST', 'shares', { cookie: a.cookie, body: { kind: 'tactic', visibility: 'unlisted', data: tactic(`t${i}`) } })).status;
    }
    expect(status).toBe(429);
    await app.ctx.db.query("UPDATE users SET disabled = true WHERE email = 'a@club.com'");
    expect((await app.call('GET', `shares/${s.id}`)).status).toBe(404);
    expect((await app.call('GET', 'users/alpha')).status).toBe(404);
    expect((await app.call('GET', 'discover')).body.shares).toEqual([]);
  });
});

describe('admin and shares', () => {
  it('counts shares and follows, lists shares with owners, and removes a share', async () => {
    const app = await testApp();
    const boss = await signUp(app, 'boss@example.com');
    const a = await person(app, 'a@club.com', 'alpha');
    const b = await person(app, 'b@club.com', 'bravo');
    const s = await share(app, a.cookie, 'tactic', 'public');
    await app.call('POST', 'users/alpha/follow', { cookie: b.cookie });

    expect((await app.call('GET', 'admin/shares', { cookie: a.cookie })).status).toBe(403);
    expect((await app.call('DELETE', `admin/shares/${s.id}`, { cookie: a.cookie })).status).toBe(403);
    const stats = await app.call('GET', 'admin/stats', { cookie: boss.cookie });
    expect(stats.body).toMatchObject({ shares: 1, publicShares: 1, follows: 1, profiles: 2 });
    const list = await app.call('GET', 'admin/shares', { cookie: boss.cookie });
    expect(list.body.shares[0]).toMatchObject({ id: s.id, name: 'High press', status: 'active', owner: { email: 'a@club.com', username: 'alpha' } });

    expect((await app.call('DELETE', `admin/shares/${s.id}`, { cookie: boss.cookie })).status).toBe(200);
    expect((await app.call('GET', `shares/${s.id}`)).status).toBe(410);
    expect((await app.call('GET', 'admin/shares', { cookie: boss.cookie })).body.shares[0].status).toBe('removed');
    expect((await app.call('GET', 'admin/stats', { cookie: boss.cookie })).body.shares).toBe(0);
    // The owner cannot bring it back.
    expect((await app.call('POST', `shares/${s.id}`, { cookie: a.cookie, body: { visibility: 'public' } })).status).toBe(410);
  });

  it('deleting an account takes its shares, follows and likes with it', async () => {
    const app = await testApp();
    const a = await person(app, 'a@club.com', 'alpha');
    const b = await person(app, 'b@club.com', 'bravo');
    const s = await share(app, a.cookie, 'tactic', 'public');
    await app.call('POST', 'users/alpha/follow', { cookie: b.cookie });
    await app.call('POST', 'users/bravo/follow', { cookie: a.cookie });
    await app.call('POST', `shares/${s.id}/like`, { cookie: b.cookie });
    expect((await app.call('POST', 'auth/delete', { cookie: a.cookie, body: { password: 'correct horse battery' } })).status).toBe(200);
    expect((await app.call('GET', `shares/${s.id}`)).status).toBe(404);
    expect((await app.call('GET', 'users/bravo')).body.profile).toMatchObject({ followers: 0, following: 0 });
    const [n] = await app.ctx.db.query<{ n: number }>('SELECT count(*)::int AS n FROM share_likes');
    expect(n.n).toBe(0);
  });
});
