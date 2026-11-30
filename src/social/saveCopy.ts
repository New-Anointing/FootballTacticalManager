import { useBoards } from '../boardStore';
import type { Board } from '../model/board';
import { cloneTactic, uid } from '../model/tactic';
import type { Tactic } from '../model/types';
import { useStore } from '../store';
import type { Share } from './socialApi';

/**
 * Add a shared tactic or board to this browser's own collection as a new copy. What is open stays open, so
 * nothing the viewer is working on is replaced; when signed in the copy syncs like anything else.
 * Returns the new id.
 */
export function saveCopy(share: Pick<Share, 'kind' | 'data' | 'owner'>): string {
  const now = Date.now();
  if (share.kind === 'tactic') {
    const t = share.data as Tactic;
    const copy = cloneTactic(t, { name: t.name || 'Shared tactic', builtIn: false });
    delete copy.source;
    useStore.setState({ library: [copy, ...useStore.getState().library] });
    return copy.id;
  }
  const b = JSON.parse(JSON.stringify(share.data)) as Board;
  const copy: Board = { ...b, id: uid('board'), name: b.name || 'Shared board', createdAt: now, updatedAt: now };
  useBoards.setState({ boards: [copy, ...useBoards.getState().boards] });
  return copy.id;
}

/** Open a saved copy in the editor. */
export function openCopy(kind: Share['kind'], id: string) {
  if (kind === 'tactic') {
    useBoards.getState().setMode('tactics');
    useStore.getState().openTactic(id);
  } else {
    useBoards.getState().openBoard(id);
    useBoards.getState().setMode('board');
  }
}
