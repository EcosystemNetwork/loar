/** A .tsx file so it runs in jsdom: the hook's module loads the sign-in code, which reads localStorage. */
import { describe, expect, it } from 'vitest';
import { accountLabel } from '../useAccountName';

describe('accountLabel', () => {
  it('shows the username, or that there is none', () => {
    const data = { username: 'quiet-comet', name: 'Quiet Comet' };
    expect(accountLabel({ data, isPending: false })).toBe('@quiet-comet');
    expect(
      accountLabel({ data: { username: null, name: 'Unnamed creator' }, isPending: false })
    ).toBe('Unnamed creator');
  });

  it('is empty while loading and never falls back to the account ID', () => {
    expect(accountLabel({ isPending: true })).toBe('');
    expect(accountLabel({ isPending: false })).toBe('Unnamed creator');
  });
});
