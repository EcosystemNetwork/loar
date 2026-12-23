import { describe, expect, it, vi } from 'vitest';
import { Batcher, buildEnvelope } from '../../batcher';
import { db } from '../../firestore';
import { universeHandlers } from '../../handlers/universe';

const mockDb = db as any;
const universe = '0x2222222222222222222222222222222222222222';
const creator = '0x3333333333333333333333333333333333333333';
const stranger = '0x4444444444444444444444444444444444444444';

function findHandler(event: string) {
  const h = universeHandlers.find((x) => x.event === event);
  if (!h) throw new Error(`Missing handler for ${event}`);
  return h;
}

function createCtx(args: Record<string, any>) {
  return {
    log: { address: universe } as any,
    args,
    address: universe,
    block: { number: 123, hash: '0xblock', timestamp: 1_700_000_000 },
    txHash: '0xtx',
    logIndex: 4,
    eventId: '0xtx:4',
    envelope: buildEnvelope({
      blockNumber: 123,
      blockHash: '0xblock',
      txHash: '0xtx',
      logIndex: 4,
      unconfirmed: false,
    }),
    batcher: new Batcher(),
    client: { readContract: vi.fn() },
  } as any;
}

describe('NodeCreated fun-universe auto-canon', () => {
  it('does not auto-canon a private or script URL', async () => {
    mockDb.collection.mockImplementation((name: string) => ({
      doc: (id: string) => ({
        id,
        get: vi
          .fn()
          .mockResolvedValue(
            name === 'cinematicUniverses'
              ? { exists: true, data: () => ({ universeType: 'fun', creator }) }
              : { exists: false, data: () => null }
          ),
      }),
    }));
    mockDb.runTransaction.mockImplementation(async (fn: any) => {
      const tx = {
        get: vi.fn().mockResolvedValue({ exists: true, data: () => ({ nodeCount: 0 }) }),
        set: vi.fn(),
        update: vi.fn(),
        create: vi.fn(),
      };
      await fn(tx);
      return true;
    });

    const ctx = createCtx({
      id: 1n,
      previous: 0n,
      creator,
      contentHash: '0x' + '11'.repeat(32),
      plotHash: '0x' + '22'.repeat(32),
      link: 'https://127.0.0.1/secret.mp4',
      plot: 'Hello',
    });
    await findHandler('NodeCreated').run(ctx);
    await ctx.batcher.commit();
    const batch = mockDb.batch.mock.results.at(-1)?.value;
    const episodeWrites = (batch?._ops.set ?? []).filter((op: any) =>
      String(op.ref?.id ?? '').startsWith('auto-')
    );
    expect(episodeWrites).toHaveLength(0);
  });

  it('does not auto-canon when the node creator is not the universe owner', async () => {
    mockDb.collection.mockImplementation((name: string) => ({
      doc: (id: string) => ({
        id,
        get: vi
          .fn()
          .mockResolvedValue(
            name === 'cinematicUniverses'
              ? { exists: true, data: () => ({ universeType: 'fun', creator }) }
              : { exists: false, data: () => null }
          ),
      }),
    }));
    mockDb.runTransaction.mockImplementation(async (fn: any) => {
      const tx = {
        get: vi.fn().mockResolvedValue({ exists: true, data: () => ({ nodeCount: 0 }) }),
        set: vi.fn(),
        update: vi.fn(),
        create: vi.fn(),
      };
      await fn(tx);
      return true;
    });

    const ctx = createCtx({
      id: 1n,
      previous: 0n,
      creator: stranger,
      contentHash: '0x' + '11'.repeat(32),
      plotHash: '0x' + '22'.repeat(32),
      link: 'https://cdn.example/clip.mp4',
      plot: 'Hello',
    });
    await findHandler('NodeCreated').run(ctx);
    await ctx.batcher.commit();
    const batch = mockDb.batch.mock.results.at(-1)?.value;
    const episodeWrites = (batch?._ops.set ?? []).filter((op: any) =>
      String(op.ref?.id ?? '').startsWith('auto-')
    );
    expect(episodeWrites).toHaveLength(0);
  });
});
