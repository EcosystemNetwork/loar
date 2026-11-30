import { describe, expect, it } from 'vitest';
import {
  chunkBlockRange,
  INCOMPLETE_MINT_SCAN,
  scanRanges,
  selectUnregisteredMints,
  type CreatedMint,
} from '../routers/universes/recover-mints';

const CALLER = '0x4bba5713f31c6ac6e0f9b8d1221259f3191f0b1f' as const;
const OTHER = '0x1111111111111111111111111111111111111111' as const;
const HASH = `0x${'ab'.repeat(32)}` as const;

function mint(partial: Partial<CreatedMint> & Pick<CreatedMint, 'universe'>): CreatedMint {
  return {
    universe: partial.universe,
    creator: partial.creator ?? CALLER,
    txHash: partial.txHash ?? HASH,
    blockNumber: partial.blockNumber ?? 1n,
  };
}

describe('unregistered mint recovery', () => {
  it('chunks log ranges so a provider block-span limit is not exceeded', () => {
    expect(chunkBlockRange(0n, 4500n, 2000n)).toEqual([
      { from: 0n, to: 1999n },
      { from: 2000n, to: 3999n },
      { from: 4000n, to: 4500n },
    ]);
  });

  it('keeps only the caller’s mints that are missing from Firestore, newest first per address', () => {
    const a = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    const b = '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
    const newer = ('0x' + 'cd'.repeat(32)) as `0x${string}`;
    const selected = selectUnregisteredMints(
      [
        mint({ universe: a, blockNumber: 1n }),
        mint({ universe: a, blockNumber: 5n, txHash: newer }),
        mint({ universe: b, creator: OTHER }),
        mint({ universe: '0xcccccccccccccccccccccccccccccccccccccccc', blockNumber: 3n }),
      ],
      CALLER,
      new Set()
    );
    expect(selected.map((m) => m.universe.toLowerCase())).toEqual([
      '0xcccccccccccccccccccccccccccccccccccccccc',
      a,
    ]);
    expect(selected.find((m) => m.universe.toLowerCase() === a)?.txHash).toBe(newer);
  });

  it('rejects a scan when any log range fails, instead of returning a partial list', async () => {
    await expect(
      scanRanges(
        [
          { from: 0n, to: 1n },
          { from: 2n, to: 3n },
        ],
        async (range) => {
          if (range.from === 2n) throw new Error('rate limited');
          return ['ok'];
        }
      )
    ).rejects.toThrow(INCOMPLETE_MINT_SCAN);
  });
});
