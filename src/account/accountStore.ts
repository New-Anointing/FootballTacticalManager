import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import type { AccountUser } from './api';
import type { KnownMap } from './syncLogic';

export type SyncKind = 'tactics' | 'boards';

export type SyncStatus =
  /** Not signed in: everything stays in this browser. */
  | 'off'
  | 'syncing'
  | 'synced'
  /** Changes are saved here and will go up when the connection is back. */
  | 'offline'
  | 'error'
  /** This browser holds an account's data but the session ended; sign in again to carry on syncing. */
  | 'signed-out';

interface AccountState {
  /** The signed-in user (remembered so the menu works offline). */
  user: AccountUser | null;
  /** Whose account this browser's tactics and boards belong to; null = this browser's own (anonymous) data. */
  syncUserId: string | null;
  cursors: Record<SyncKind, number>;
  known: Record<SyncKind, KnownMap>;
  lastSyncedAt?: number;
  status: SyncStatus;
  error?: string;
  /** First sign-in on this browser with tactics or boards already here: asking whether to add them. */
  mergeOffer?: { tactics: number; boards: number };
  /** Number of local changes not yet on the server. */
  pending: number;
  /** The empty starter board shown until the account's boards arrive; never uploaded unless edited. */
  placeholderBoard?: string;
  authDialog?: 'signin' | 'signup' | 'password' | 'profile';
  set: (s: Partial<AccountState>) => void;
}

export const emptySync = () => ({
  cursors: { tactics: 0, boards: 0 },
  known: { tactics: {}, boards: {} },
});

export const useAccount = create<AccountState>()(
  persist(
    (set) => ({
      user: null,
      syncUserId: null,
      ...emptySync(),
      status: 'off',
      pending: 0,
      set: (s) => set(s),
    }),
    {
      name: 'ftm-account-v1',
      storage: createJSONStorage(() => {
        try {
          return window.localStorage;
        } catch {
          const mem = new Map<string, string>();
          return {
            getItem: (k: string) => mem.get(k) ?? null,
            setItem: (k: string, v: string) => void mem.set(k, v),
            removeItem: (k: string) => void mem.delete(k),
          };
        }
      }),
      partialize: (s) => ({
        user: s.user, syncUserId: s.syncUserId, cursors: s.cursors, known: s.known, lastSyncedAt: s.lastSyncedAt, mergeOffer: s.mergeOffer,
        placeholderBoard: s.placeholderBoard,
      }),
    },
  ),
);
