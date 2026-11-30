import { useBoards } from '../boardStore';
import { createBoard, type Board } from '../model/board';
import type { Tactic } from '../model/types';
import { PRESET_TACTICS } from '../presets/tactics';
import { useStore } from '../store';
import { emptySync, useAccount, type SyncKind } from './accountStore';
import { ApiError, api, type AccountUser } from './api';
import { applyRemote, changesToPush, isDirty, syncable, type KnownMap, type LocalItem, type SyncItem } from './syncLogic';

/**
 * Keeps this browser's tactics and boards in step with the signed-in account.
 *
 * Without an account nothing here runs and the app works from localStorage as before. When signed in, local
 * changes are sent a couple of seconds after they're made, the server is checked every minute, on focus and
 * when the connection comes back, and newer versions from other devices replace the local ones.
 */

const BACKUP_KEY = 'ftm-anon-backup-v1';
const DEBOUNCE_MS = 2000;
const POLL_MS = 60_000;

const acct = () => useAccount.getState();
const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v));

// ---- The two kinds of synced item -------------------------------------------------------------

const validTactic = (d: unknown): boolean => {
  const t = d as Partial<Tactic>;
  return !!t && typeof t.id === 'string' && Array.isArray(t.players) && Array.isArray(t.steps) && !!t.initial && typeof t.initial === 'object';
};
const validBoard = (d: unknown): boolean => {
  const b = d as Partial<Board>;
  return !!b && typeof b.id === 'string' && Array.isArray(b.pieces) && Array.isArray(b.drawings) && Array.isArray(b.squad);
};

const defaultTactic = () => clone(PRESET_TACTICS.find((t) => t.id === 'preset_11v11-buildup') ?? PRESET_TACTICS[0]);
const defaultBoard = () => createBoard({ format: 11, name: 'My board', homeFormation: '4-3-3', awayFormation: '4-4-2' });

interface Adapter {
  read: () => LocalItem[];
  write: (items: LocalItem[], replaced: string[]) => void;
  valid: (d: unknown) => boolean;
}

const ADAPTERS: Record<SyncKind, Adapter> = {
  tactics: {
    read: () => useStore.getState().library,
    valid: validTactic,
    write: (items, replaced) => {
      const library = items as Tactic[];
      const s = useStore.getState();
      const patch: Partial<ReturnType<typeof useStore.getState>> = { library };
      if (replaced.includes(s.current.id)) {
        const fresh = library.find((t) => t.id === s.current.id);
        Object.assign(patch, {
          current: fresh ? clone(fresh) : library[0] ? clone(library[0]) : defaultTactic(),
          past: [], future: [], stepIndex: -1, playing: false, time: 0,
        });
      }
      useStore.setState(patch);
    },
  },
  boards: {
    read: () => useBoards.getState().boards,
    valid: validBoard,
    write: (items, replaced) => {
      let boards = items as Board[];
      // The account's boards replace the starter board.
      if (boards.some((b) => !isPlaceholder(b))) boards = boards.filter((b) => !isPlaceholder(b));
      if (!boards.length) boards = [defaultBoard()];
      const s = useBoards.getState();
      const keep = boards.some((b) => b.id === s.currentId);
      useBoards.setState({
        boards,
        currentId: keep ? s.currentId : boards[0].id,
        ...(replaced.includes(s.currentId) || !keep ? { past: [], future: [], selection: [] } : {}),
      });
    },
  },
};
const KINDS: SyncKind[] = ['tactics', 'boards'];

// ---- This browser's own data, kept aside while an account's data is shown ---------------------------

interface Backup {
  library: Tactic[];
  current: Tactic;
  boards: Board[];
  currentId: string;
}

function saveBackup() {
  const s = useStore.getState();
  const b = useBoards.getState();
  const backup: Backup = { library: s.library, current: s.current, boards: b.boards, currentId: b.currentId };
  try {
    localStorage.setItem(BACKUP_KEY, JSON.stringify(backup));
  } catch {
    // Storage full or unavailable: nothing more we can do.
  }
}

/** Put back what this browser had before signing in (or a fresh start if there was nothing). */
function restoreBackup() {
  let backup: Backup | undefined;
  try {
    backup = JSON.parse(localStorage.getItem(BACKUP_KEY) ?? 'null') ?? undefined;
    localStorage.removeItem(BACKUP_KEY);
  } catch {
    backup = undefined;
  }
  const boards = backup?.boards?.length ? backup.boards : [defaultBoard()];
  useStore.setState({
    library: backup?.library ?? [], current: backup?.current ?? defaultTactic(),
    past: [], future: [], stepIndex: -1, playing: false, playbackView: false, time: 0, dirty: false,
  });
  useBoards.setState({ boards, currentId: boards.some((b) => b.id === backup?.currentId) ? backup!.currentId : boards[0].id, past: [], future: [], selection: [] });
}

/** Nothing worth keeping here: no own tactics and only the untouched starter board. */
export function localIsPristine(): boolean {
  const lib = useStore.getState().library.filter(syncable);
  const boards = useBoards.getState().boards;
  return lib.length === 0 && boards.length <= 1 && boards.every((b) => b.updatedAt === b.createdAt);
}

function clearLocal() {
  useStore.setState({ library: [], current: defaultTactic(), past: [], future: [], stepIndex: -1, dirty: false });
  const b = defaultBoard();
  // The board mode needs a board; this one stands in until the account's boards arrive.
  useBoards.setState({ boards: [b], currentId: b.id, past: [], future: [], selection: [] });
  acct().set({ placeholderBoard: b.id });
}

/** The stand-in starter board, while nobody has drawn on it. */
function isPlaceholder(b: LocalItem): boolean {
  const board = b as Board;
  return board.id === acct().placeholderBoard && board.updatedAt === board.createdAt;
}

// ---- Syncing ------------------------------------------------------------------------------------

interface SyncResponse {
  cursors: Record<SyncKind, number>;
  items: Record<SyncKind, SyncItem[]>;
  accepted: Record<SyncKind, string[]>;
  more: boolean;
}

/** The starter board that `clearLocal` puts in isn't uploaded until it's edited. */
const placeholder = (kind: SyncKind, item: LocalItem, known: KnownMap) => kind === 'boards' && !known[item.id] && isPlaceholder(item);

function pendingCount(): number {
  const { known } = acct();
  let n = 0;
  for (const kind of KINDS) {
    const items = ADAPTERS[kind].read().filter((i) => syncable(i) && !placeholder(kind, i, known[kind]));
    const ids = new Set(items.map((i) => i.id));
    n += items.filter((i) => isDirty(i, known[kind][i.id])).length;
    n += Object.entries(known[kind]).filter(([id, k]) => !k.deleted && !ids.has(id)).length;
  }
  return n;
}

let running: Promise<void> | undefined;
let again = false;
let applying = false;

/** Send local changes and fetch remote ones until both sides agree. Safe to call any time. */
export function syncNow(): Promise<void> {
  if (running) {
    again = true;
    return running;
  }
  running = (async () => {
    try {
      do {
        again = false;
        await syncOnce();
      } while (again);
    } finally {
      running = undefined;
    }
  })();
  return running;
}

async function syncOnce() {
  const a = acct();
  if (!a.user || a.syncUserId !== a.user.id || a.mergeOffer) return;
  a.set({ status: 'syncing', error: undefined });
  try {
    for (let round = 0; round < 50; round++) {
      const { known, cursors } = acct();
      const now = Date.now();
      const pushes = Object.fromEntries(
        KINDS.map((kind) => {
          const items = ADAPTERS[kind].read().filter((i) => !placeholder(kind, i, known[kind]));
          return [kind, changesToPush(items, known[kind], now, 100)];
        }),
      ) as Record<SyncKind, ReturnType<typeof changesToPush>>;
      const res = await api<SyncResponse>('sync', {
        body: { cursors, changes: { tactics: pushes.tactics.items, boards: pushes.boards.items } },
      });
      // A sign-out or account switch while the request was out: drop the answer.
      if (acct().syncUserId !== a.user.id) return;

      const nextKnown = { ...acct().known };
      for (const kind of KINDS) {
        const k: KnownMap = { ...nextKnown[kind] };
        for (const id of res.accepted[kind]) k[id] = pushes[kind].sent[id];
        const refused = new Set(pushes[kind].items.map((i) => i.id).filter((id) => !res.accepted[kind].includes(id)));
        const applied = applyRemote(ADAPTERS[kind].read(), k, res.items[kind], { refused, valid: ADAPTERS[kind].valid });
        nextKnown[kind] = applied.known;
        if (applied.changed) {
          applying = true;
          try {
            ADAPTERS[kind].write(applied.local, applied.replaced);
          } finally {
            applying = false;
          }
        }
      }
      acct().set({ known: nextKnown, cursors: res.cursors });
      const sentSome = pushes.tactics.items.length + pushes.boards.items.length > 0;
      if (!res.more && !(sentSome && pendingCount() > 0)) break;
    }
    acct().set({ status: 'synced', lastSyncedAt: Date.now(), pending: pendingCount() });
  } catch (e) {
    const err = e instanceof ApiError ? e : new ApiError(-1, String(e));
    if (err.status === 401) acct().set({ user: null, status: 'signed-out', pending: pendingCount() });
    else if (err.status === 0) acct().set({ status: 'offline', pending: pendingCount() });
    else acct().set({ status: 'error', error: err.message, pending: pendingCount() });
  }
}

let timer: ReturnType<typeof setTimeout> | undefined;
function scheduleSync() {
  if (applying) return;
  const a = acct();
  if (!a.user || a.syncUserId !== a.user.id) return;
  acct().set({ pending: pendingCount() });
  clearTimeout(timer);
  timer = setTimeout(() => void syncNow(), DEBOUNCE_MS);
}

// ---- Signing in and out --------------------------------------------------------------------------

/** After signing in: start syncing, or first ask whether to add this browser's work to the account. */
export async function connectAccount(user: AccountUser) {
  const a = acct();
  if (a.syncUserId && a.syncUserId !== user.id) {
    // Another account's data is on screen: put this browser's own data back first.
    restoreBackup();
    a.set({ syncUserId: null, ...emptySync() });
  }
  if (acct().syncUserId === user.id) {
    acct().set({ user, status: 'syncing' });
    await syncNow();
    return;
  }
  saveBackup();
  if (localIsPristine()) {
    clearLocal();
    acct().set({ user, syncUserId: user.id, ...emptySync(), mergeOffer: undefined });
    await syncNow();
    openLatest();
    return;
  } else {
    const tactics = useStore.getState().library.filter(syncable).length;
    const all = useBoards.getState().boards;
    const untouched = all.length === 1 && all[0].updatedAt === all[0].createdAt;
    const boards = untouched ? 0 : all.length;
    // A starter board nobody drew on isn't worth adding to the account.
    acct().set({
      user, syncUserId: user.id, ...emptySync(), mergeOffer: { tactics, boards }, placeholderBoard: untouched ? all[0].id : undefined,
    });
    return;
  }
  await syncNow();
}

/** Answer to the first-sign-in question: add this browser's tactics and boards to the account, or not. */
export async function answerMerge(merge: boolean) {
  if (!merge) clearLocal();
  acct().set({ mergeOffer: undefined });
  await syncNow();
  if (!merge) openLatest();
}

/** On a device that's new to the account, open the account's most recent tactic and board. */
function openLatest() {
  const s = useStore.getState();
  const latest = [...s.library].sort((x, y) => y.updatedAt - x.updatedAt)[0];
  if (latest && s.current.builtIn) s.openTactic(latest.id);
  const b = useBoards.getState();
  const board = [...b.boards].sort((x, y) => y.updatedAt - x.updatedAt)[0];
  if (board && board.id !== b.currentId) b.openBoard(board.id);
}

/** Sign out: send what's left, then put this browser's own data back. Returns false if changes would be lost. */
export async function signOut(force = false): Promise<boolean> {
  if (acct().user && !acct().mergeOffer) await syncNow();
  if (!force && acct().user && pendingCount() > 0) return false;
  try {
    await api('auth/signout', { body: {} });
  } catch {
    // Offline: the cookie is cleared by the server next time; locally we're signed out regardless.
  }
  forgetAccount();
  return true;
}

/** Back to this browser's own data, with no account. */
function forgetAccount() {
  clearTimeout(timer);
  restoreBackup();
  acct().set({
    user: null, syncUserId: null, ...emptySync(), mergeOffer: undefined, status: 'off', pending: 0,
    lastSyncedAt: undefined, error: undefined, placeholderBoard: undefined, authDialog: undefined,
  });
}

/** Delete the account on the server (password needed), then carry on without one. */
export async function deleteAccount(password: string) {
  await api('auth/delete', { body: { password } });
  forgetAccount();
}

export async function signIn(mode: 'signin' | 'signup', email: string, password: string) {
  const { user } = await api<{ user: AccountUser }>(mode === 'signin' ? 'auth/signin' : 'auth/signup', { body: { email, password } });
  await connectAccount(user);
  return user;
}

// ---- Start-up -----------------------------------------------------------------------------------

let started = false;

/** Check the session, start syncing and keep listening for changes. Called once when the app loads. */
export function startSync() {
  if (started || typeof window === 'undefined') return;
  started = true;
  const a = acct();
  // Status isn't stored: work it out from what is.
  a.set({ status: a.user ? 'offline' : a.syncUserId ? 'signed-out' : 'off', authDialog: undefined });

  useStore.subscribe((s, prev) => s.library !== prev.library && scheduleSync());
  useBoards.subscribe((s, prev) => s.boards !== prev.boards && scheduleSync());
  window.addEventListener('online', () => void syncNow());
  window.addEventListener('focus', () => void syncNow());
  document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && void syncNow());
  setInterval(() => document.visibilityState === 'visible' && void syncNow(), POLL_MS);

  void (async () => {
    try {
      const { user } = await api<{ user: AccountUser | null }>('auth/me');
      if (user) await connectAccount(user);
      else if (acct().user || acct().syncUserId) acct().set({ user: null, status: acct().syncUserId ? 'signed-out' : 'off', pending: pendingCount() });
    } catch {
      // Offline or no API (local dev): carry on as before; a remembered account syncs when back online.
      if (acct().user) acct().set({ status: 'offline', pending: pendingCount() });
    }
  })();
}
