import { describe, expect, it } from 'vitest';
import { cancelJobWithRefund } from './jobs-cancel-refund';

type Doc = Record<string, unknown>;

function createDb(initial: Record<string, Record<string, Doc>>) {
  const state = structuredClone(initial);
  let chain = Promise.resolve();

  const snap = (col: string, id: string) => ({
    exists: Boolean(state[col]?.[id]),
    data: () => (state[col]?.[id] ? structuredClone(state[col][id]) : undefined),
  });

  const db = {
    collection: (col: string) => ({
      doc: (id: string) => ({ col, id }),
    }),
    runTransaction: async (cb: (tx: any) => Promise<unknown>) => {
      const run = chain.then(async () => {
        const writes: Array<() => void> = [];
        const result = await cb({
          get: async (ref: { col: string; id: string }) => snap(ref.col, ref.id),
          update: (ref: { col: string; id: string }, data: Doc) => {
            writes.push(() => {
              const prev = state[ref.col][ref.id] ?? {};
              const next = { ...prev };
              for (const [k, v] of Object.entries(data)) {
                const increment =
                  v && typeof v === 'object'
                    ? ((v as any).operand ?? (v as any)._increment ?? (v as any).delta)
                    : undefined;
                if (typeof increment === 'number') {
                  next[k] = Number(prev[k] ?? 0) + increment;
                } else {
                  next[k] = v;
                }
              }
              state[ref.col][ref.id] = next;
            });
          },
          set: (ref: { col: string; id: string }, data: Doc) => {
            writes.push(() => {
              state[ref.col] = state[ref.col] ?? {};
              state[ref.col][ref.id] = { ...(state[ref.col][ref.id] ?? {}), ...data };
            });
          },
        });
        for (const w of writes) w();
        return result;
      });
      chain = run.then(
        () => undefined,
        () => undefined
      );
      return run;
    },
  };

  return { db: db as any, state };
}

// firebase-admin FieldValue.increment is used by the helper. Provide a tiny stand-in
// by monkey-patching after import if the real module is present.
import { FieldValue } from 'firebase-admin/firestore';

describe('cancelJobWithRefund', () => {
  it('refunds credits once and marks the job cancelled', async () => {
    const { db, state } = createDb({
      videoGenerations: {
        j1: { userId: 'u1', status: 'running', creditsCharged: 7, actualDebited: 7 },
      },
      userCredits: {
        u1: { balance: 10, totalSpent: 7 },
      },
    });

    const out = await cancelJobWithRefund(db, {
      collection: 'videoGenerations',
      jobId: 'j1',
      userId: 'u1',
      kind: 'video',
      reason: 'stop',
    });

    expect(out).toEqual({ refunded: 7, alreadyTerminal: false, status: 'cancelled' });
    expect(state.videoGenerations.j1).toMatchObject({
      status: 'cancelled',
      creditsRefunded: true,
    });
    expect(state.userCredits.u1.balance).toBe(17);
  });

  it('does not double-refund concurrent cancel requests', async () => {
    const { db, state } = createDb({
      videoGenerations: {
        j1: { userId: 'u1', status: 'running', creditsCharged: 7, actualDebited: 7 },
      },
      userCredits: {
        u1: { balance: 10, totalSpent: 7 },
      },
    });

    const [a, b] = await Promise.all([
      cancelJobWithRefund(db, {
        collection: 'videoGenerations',
        jobId: 'j1',
        userId: 'u1',
        kind: 'video',
      }),
      cancelJobWithRefund(db, {
        collection: 'videoGenerations',
        jobId: 'j1',
        userId: 'u1',
        kind: 'video',
      }),
    ]);

    const refunds = [a.refunded, b.refunded].sort();
    expect(refunds).toEqual([0, 7]);
    expect(state.userCredits.u1.balance).toBe(17);
    expect(state.videoGenerations.j1.creditsRefunded).toBe(true);
  });

  it('does not refund the quoted amount for a legacy video job missing actualDebited', async () => {
    const { db, state } = createDb({
      videoGenerations: {
        j1: { userId: 'u1', status: 'running', creditsCharged: 7 },
      },
      userCredits: {
        u1: { balance: 0, totalSpent: 0 },
      },
    });

    const out = await cancelJobWithRefund(db, {
      collection: 'videoGenerations',
      jobId: 'j1',
      userId: 'u1',
      kind: 'video',
    });

    expect(out.refunded).toBe(0);
    expect(state.userCredits.u1.balance).toBe(0);
  });
});

void FieldValue;
