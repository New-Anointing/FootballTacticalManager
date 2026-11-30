import { describe, expect, it } from 'vitest';
import { useBoards } from '../../boardStore';
import { createBoard } from '../../model/board';
import { PRESET_TACTICS } from '../../presets/tactics';
import { useStore } from '../../store';
import { parseRoute } from '../route';
import { saveCopy } from '../saveCopy';

describe('share links', () => {
  it('reads pages from the address', () => {
    expect(parseRoute('')).toEqual({ page: 'app' });
    expect(parseRoute('#/admin')).toEqual({ page: 'admin' });
    expect(parseRoute('#/feed')).toEqual({ page: 'feed', tab: 'following' });
    expect(parseRoute('#/feed/discover')).toEqual({ page: 'feed', tab: 'discover' });
    expect(parseRoute('#/u/Pep_G')).toEqual({ page: 'profile', username: 'Pep_G' });
    expect(parseRoute('#/s/AbC-12_xyz90')).toEqual({ page: 'share', id: 'AbC-12_xyz90' });
    expect(parseRoute('#/s/<script>')).toEqual({ page: 'app' });
    expect(parseRoute('#/u/a b')).toEqual({ page: 'app' });
  });
});

describe('saving a copy of a share', () => {
  const owner = { username: 'alpha', displayName: null };

  it('adds a shared tactic to the library as a new tactic without touching what is open', () => {
    const open = useStore.getState().current;
    const before = useStore.getState().library.length;
    const shared = { ...structuredClone(PRESET_TACTICS[0]), id: 'tactic_theirs', name: 'Their press', builtIn: true };
    const id = saveCopy({ kind: 'tactic', data: shared, owner });
    const s = useStore.getState();
    expect(s.current).toBe(open);
    expect(s.library).toHaveLength(before + 1);
    expect(s.library[0]).toMatchObject({ id, name: 'Their press', builtIn: false });
    expect(id).not.toBe('tactic_theirs');
    // A second save is another copy, not an overwrite.
    expect(saveCopy({ kind: 'tactic', data: shared, owner })).not.toBe(id);
  });

  it('adds a shared board without switching boards', () => {
    const { currentId, boards } = useBoards.getState();
    const shared = createBoard({ format: 7, name: 'Their board' });
    const id = saveCopy({ kind: 'board', data: shared, owner });
    const s = useBoards.getState();
    expect(s.currentId).toBe(currentId);
    expect(s.boards).toHaveLength(boards.length + 1);
    expect(s.boards[0]).toMatchObject({ id, name: 'Their board', format: 7 });
    expect(id).not.toBe(shared.id);
  });
});
