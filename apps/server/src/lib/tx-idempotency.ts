/**
 * Remembers a Circle tx id for a client-supplied idempotency key so a retry
 * of the same universe create returns the original transaction instead of
 * deploying another contract.
 *
 * Firestore when configured, process memory otherwise (single-instance dev).
 */
import { db, firebaseAvailable } from './firebase';

const COLLECTION = 'circleIdempotency';

export interface IdempotentTxRecord {
  txId?: string;
  pending?: boolean;
  createdAtMs: number;
  walletAddress?: string;
  /** sha256 of the transaction the key was first claimed for. */
  payloadHash?: string;
}

export class IdempotencyPayloadMismatch extends Error {
  constructor() {
    super('Idempotency key was already used for a different transaction');
    this.name = 'IdempotencyPayloadMismatch';
  }
}

const mem = new Map<string, IdempotentTxRecord>();
const claimLocks = new Set<string>();

/** Pending claims older than this can be resubmitted. Circle dedupes by key. */
export const IDEMPOTENCY_PENDING_TTL_MS = 3 * 60_000;

export function idempotencyDocId(walletId: string, key: string): string {
  return `${walletId}__${key}`;
}

export function isValidIdempotencyKey(key: string): boolean {
  return /^[A-Za-z0-9_-]{8,80}$/.test(key);
}

async function read(docId: string): Promise<IdempotentTxRecord | null> {
  if (!firebaseAvailable) return mem.get(docId) ?? null;
  const snap = await db.collection(COLLECTION).doc(docId).get();
  if (!snap.exists) return null;
  const data = snap.data() ?? {};
  const createdAt = data.createdAt;
  const createdAtMs =
    typeof createdAt?.toMillis === 'function'
      ? createdAt.toMillis()
      : typeof data.createdAtMs === 'number'
        ? data.createdAtMs
        : 0;
  return {
    txId: typeof data.txId === 'string' ? data.txId : undefined,
    pending: data.pending === true,
    createdAtMs,
    walletAddress: typeof data.walletAddress === 'string' ? data.walletAddress : undefined,
    payloadHash: typeof data.payloadHash === 'string' ? data.payloadHash : undefined,
  };
}

async function write(docId: string, record: IdempotentTxRecord): Promise<void> {
  if (!firebaseAvailable) {
    mem.set(docId, record);
    return;
  }
  await db
    .collection(COLLECTION)
    .doc(docId)
    .set({
      txId: record.txId ?? null,
      pending: record.pending === true,
      createdAtMs: record.createdAtMs,
      walletAddress: record.walletAddress ?? null,
      payloadHash: record.payloadHash ?? null,
      updatedAt: new Date(),
    });
}

export async function readIdempotentTx(docId: string): Promise<IdempotentTxRecord | null> {
  return read(docId);
}

/**
 * Claim the key before calling Circle. Returns the existing record when a
 * previous attempt is still authoritative (has a tx id, or a fresh pending
 * claim). Returns null when the caller should submit.
 */
export function assertSameIdempotencyPayload(
  existingHash: string | undefined,
  nextHash: string | undefined
): void {
  if (!nextHash || !existingHash) return;
  if (existingHash !== nextHash) throw new IdempotencyPayloadMismatch();
}

function assertPayload(existing: IdempotentTxRecord, payloadHash?: string): void {
  assertSameIdempotencyPayload(existing.payloadHash, payloadHash);
}

export async function claimIdempotencyKey(
  docId: string,
  walletAddress: string,
  nowOrPayload?: number | string,
  payloadHash?: string
): Promise<IdempotentTxRecord | null> {
  const now = typeof nowOrPayload === 'number' ? nowOrPayload : Date.now();
  const hash = typeof nowOrPayload === 'string' ? nowOrPayload : payloadHash;
  while (claimLocks.has(docId)) {
    await new Promise((r) => setTimeout(r, 15));
  }
  claimLocks.add(docId);
  try {
    const existing = await read(docId);
    if (existing?.txId) {
      assertPayload(existing, hash);
      return existing;
    }
    if (
      existing?.pending &&
      existing.createdAtMs > 0 &&
      now - existing.createdAtMs < IDEMPOTENCY_PENDING_TTL_MS
    ) {
      assertPayload(existing, hash);
      return existing;
    }
    await write(docId, { pending: true, createdAtMs: now, walletAddress, payloadHash: hash });
    return null;
  } finally {
    claimLocks.delete(docId);
  }
}

export async function saveIdempotentTxId(
  docId: string,
  txId: string,
  walletAddress: string
): Promise<void> {
  const existing = await read(docId);
  await write(docId, {
    txId,
    pending: false,
    createdAtMs: existing?.createdAtMs ?? Date.now(),
    walletAddress,
    payloadHash: existing?.payloadHash,
  });
}

/** Test helper. */
export function resetIdempotencyMemory(): void {
  mem.clear();
  claimLocks.clear();
}
