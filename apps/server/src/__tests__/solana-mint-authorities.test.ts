import { describe, it, expect } from 'vitest';
import { evaluateAuthorities, type AuthorityEntry } from '../lib/solana-mint-authorities';

const DEPLOYER = '7pawxCZ8njsvXd3ejVCGUdCVE7vskdnKecupaCgYgNhc';
const SQUADS = 'AKnL4NNf3DGWZJS6cPknBuEGnVsV4A4m5tgebLHaRSZ9';

const devnetToday: AuthorityEntry[] = [
  { name: 'mintAuthority', authority: DEPLOYER, present: true },
  { name: 'freezeAuthority', authority: null, present: true },
  { name: 'pausableConfig.authority', authority: DEPLOYER, present: true },
  { name: 'metadataPointer.authority', authority: DEPLOYER, present: true },
  { name: 'tokenMetadata.updateAuthority', authority: DEPLOYER, present: true },
];

describe('evaluateAuthorities', () => {
  it('fails every extension authority still on the deployer (devnet mint today)', () => {
    const f = evaluateAuthorities(devnetToday, { deployer: DEPLOYER, strict: true });
    const failed = f.filter((x) => x.verdict === 'fail').map((x) => x.name);
    expect(failed).toEqual([
      'mintAuthority',
      'pausableConfig.authority',
      'metadataPointer.authority',
      'tokenMetadata.updateAuthority',
    ]);
  });

  it('warns instead of failing when not strict', () => {
    const f = evaluateAuthorities(devnetToday, { deployer: DEPLOYER, strict: false });
    expect(f.some((x) => x.verdict === 'fail')).toBe(false);
    expect(f.filter((x) => x.verdict === 'warn')).toHaveLength(4);
  });

  it('passes when handed to the multisig or revoked', () => {
    const handed: AuthorityEntry[] = devnetToday.map((e) =>
      e.name === 'tokenMetadata.updateAuthority'
        ? { ...e, authority: null }
        : e.name === 'freezeAuthority'
          ? e
          : { ...e, authority: SQUADS }
    );
    const f = evaluateAuthorities(handed, { deployer: DEPLOYER, expected: SQUADS, strict: true });
    expect(f.every((x) => x.verdict === 'ok')).toBe(true);
  });

  it('fails a live authority that is neither the deployer nor the expected multisig', () => {
    const other = '9xWo4djcHmGFkJnLQF9phdpsUhj6BQFW6yR8sHUsKVbj';
    const f = evaluateAuthorities(
      [{ name: 'pausableConfig.authority', authority: other, present: true }],
      { deployer: DEPLOYER, expected: SQUADS, strict: true }
    );
    expect(f[0].verdict).toBe('fail');
  });

  it('fails a set freeze authority and ignores absent extensions', () => {
    const f = evaluateAuthorities(
      [
        { name: 'freezeAuthority', authority: SQUADS, present: true },
        { name: 'pausableConfig.authority', authority: null, present: false },
      ],
      { expected: SQUADS, strict: true }
    );
    expect(f[0].verdict).toBe('fail');
    expect(f[1].verdict).toBe('ok');
  });
});
