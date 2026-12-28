import { describe, expect, it } from 'vitest';
import { attachableUniverses } from './EntityUniverseField';

describe('attachableUniverses', () => {
  const owned = { id: '0xowned', name: 'Mine', roles: ['creator'] };
  const teamOnly = { id: '0xteam', name: 'Collab', roles: ['team_member'] };
  const both = { id: '0xboth', name: 'Both', roles: ['team_member', 'creator'] };

  it('keeps universes the person created', () => {
    expect(attachableUniverses([owned, both]).map((u) => u.id)).toEqual(['0xowned', '0xboth']);
  });

  it('drops team-only universes, which entities.update rejects', () => {
    expect(attachableUniverses([teamOnly, owned]).map((u) => u.id)).toEqual(['0xowned']);
  });

  it('drops rows with no admin role so an unlabeled team universe cannot slip through', () => {
    expect(attachableUniverses([{ id: '0xnoroles', name: 'Unknown' }])).toEqual([]);
  });
});
