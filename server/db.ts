/** The small slice of a Postgres client the server needs, so tests can run on an in-memory database. */
export interface Db {
  query<T = Record<string, unknown>>(text: string, params?: unknown[]): Promise<T[]>;
}

/** Bump when the schema below changes; every statement must stay idempotent (IF NOT EXISTS). */
export const SCHEMA_VERSION = 2;

/** Item tables that sync: one row per tactic / board, deletes kept as tombstones. */
export const ITEM_TABLES = ['tactics', 'boards'] as const;
export type ItemTable = (typeof ITEM_TABLES)[number];

/** Times are milliseconds since 1970 (bigint) so they compare directly with client timestamps. */
export const SCHEMA: string[] = [
  `CREATE TABLE IF NOT EXISTS users (
    id text PRIMARY KEY,
    email text NOT NULL UNIQUE,
    password_hash text,
    created_at bigint NOT NULL,
    last_active_at bigint NOT NULL,
    disabled boolean NOT NULL DEFAULT false
  )`,
  // Sign-in methods other than a password (e.g. Google) link here later: one row per provider account.
  `CREATE TABLE IF NOT EXISTS user_identities (
    provider text NOT NULL,
    subject text NOT NULL,
    user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at bigint NOT NULL,
    PRIMARY KEY (provider, subject)
  )`,
  `CREATE TABLE IF NOT EXISTS sessions (
    token_hash text PRIMARY KEY,
    user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at bigint NOT NULL,
    expires_at bigint NOT NULL,
    last_seen_at bigint NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id)`,
  `CREATE SEQUENCE IF NOT EXISTS sync_rev`,
  ...ITEM_TABLES.flatMap((t) => [
    `CREATE TABLE IF NOT EXISTS ${t} (
      user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      id text NOT NULL,
      name text NOT NULL DEFAULT '',
      data jsonb,
      created_at bigint NOT NULL,
      updated_at bigint NOT NULL,
      deleted_at bigint,
      rev bigint NOT NULL,
      PRIMARY KEY (user_id, id)
    )`,
    `CREATE INDEX IF NOT EXISTS ${t}_rev ON ${t}(user_id, rev)`,
  ]),
  `CREATE TABLE IF NOT EXISTS events (
    id bigserial PRIMARY KEY,
    user_id text REFERENCES users(id) ON DELETE CASCADE,
    kind text NOT NULL,
    at bigint NOT NULL,
    meta jsonb
  )`,
  `CREATE INDEX IF NOT EXISTS events_at ON events(at)`,
  `CREATE TABLE IF NOT EXISTS auth_attempts (
    id bigserial PRIMARY KEY,
    key text NOT NULL,
    at bigint NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS auth_attempts_key ON auth_attempts(key, at)`,
  // ---- Profiles, follows and shares (version 2) ----
  // A public name is optional until the user shares or follows; unique without regard to case.
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS username text`,
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS display_name text`,
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS bio text`,
  `CREATE UNIQUE INDEX IF NOT EXISTS users_username ON users (lower(username))`,
  `CREATE TABLE IF NOT EXISTS follows (
    follower_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    followee_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at bigint NOT NULL,
    PRIMARY KEY (follower_id, followee_id)
  )`,
  `CREATE INDEX IF NOT EXISTS follows_followee ON follows(followee_id, created_at)`,
  // A share is a snapshot of one tactic or board. Stopping a share (or an admin removing it) keeps the row
  // without its data, so the link can say it is no longer shared.
  `CREATE TABLE IF NOT EXISTS shares (
    id text PRIMARY KEY,
    owner_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind text NOT NULL,
    source_id text NOT NULL,
    name text NOT NULL DEFAULT '',
    data jsonb,
    visibility text NOT NULL,
    created_at bigint NOT NULL,
    published_at bigint NOT NULL,
    deleted_at bigint,
    removed_by_admin boolean NOT NULL DEFAULT false,
    save_count int NOT NULL DEFAULT 0
  )`,
  `CREATE INDEX IF NOT EXISTS shares_owner ON shares(owner_id, published_at)`,
  `CREATE INDEX IF NOT EXISTS shares_published ON shares(published_at)`,
  `CREATE TABLE IF NOT EXISTS share_likes (
    share_id text NOT NULL REFERENCES shares(id) ON DELETE CASCADE,
    user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at bigint NOT NULL,
    PRIMARY KEY (share_id, user_id)
  )`,
  `CREATE TABLE IF NOT EXISTS schema_version (id int PRIMARY KEY, version int NOT NULL)`,
];

const migrated = new WeakMap<Db, Promise<void>>();

/** Create the tables once per database client (i.e. once per cold start). Safe to run from several instances. */
export function migrate(db: Db): Promise<void> {
  let p = migrated.get(db);
  if (!p) {
    p = runMigrations(db).catch((e) => {
      migrated.delete(db);
      throw e;
    });
    migrated.set(db, p);
  }
  return p;
}

async function runMigrations(db: Db) {
  try {
    const rows = await db.query<{ version: number }>('SELECT version FROM schema_version WHERE id = 1');
    if (rows[0] && Number(rows[0].version) >= SCHEMA_VERSION) return;
  } catch {
    // No schema yet.
  }
  for (let attempt = 0; ; attempt++) {
    try {
      for (const stmt of SCHEMA) await db.query(stmt);
      break;
    } catch (e) {
      // Two cold starts creating the same table at once can collide; on a retry it already exists.
      if (attempt >= 2) throw e;
    }
  }
  await db.query(
    'INSERT INTO schema_version (id, version) VALUES (1, $1) ON CONFLICT (id) DO UPDATE SET version = EXCLUDED.version',
    [SCHEMA_VERSION],
  );
}
