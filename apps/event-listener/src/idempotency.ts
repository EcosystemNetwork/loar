import type { DocumentReference, Firestore, Transaction } from 'firebase-admin/firestore';
import { COLLECTIONS, type EventEnvelope } from './schema.js';

export interface AggregateEventClaim {
  id: string;
  eventId: string;
  scope: string;
  _event: EventEnvelope;
}

export async function runClaimedAggregateMutation(
  firestore: Firestore,
  scope: string,
  envelope: EventEnvelope,
  mutate: (tx: Transaction) => Promise<boolean>
): Promise<boolean> {
  const eventId = `${envelope.txHash}:${envelope.logIndex}`;
  const claimRef = firestore
    .collection(COLLECTIONS.aggregateEventClaims)
    .doc(`${envelope.chainId}:${eventId}:${scope}`);

  return firestore.runTransaction(async (tx) => {
    if ((await tx.get(claimRef)).exists) return false;
    if (!(await mutate(tx))) return false;

    const claim: AggregateEventClaim = {
      id: claimRef.id,
      eventId,
      scope,
      _event: envelope,
    };
    tx.create(claimRef, claim);
    return true;
  });
}

/**
 * Persist a creation document without clobbering later aggregates.
 *
 * Live ingest re-reads the finality boundary and unconfirmed window on every
 * poll. A naive `batcher.set(fullDoc)` would reset `nodeCount`, bonding-curve
 * totals, vote tallies, and similar mutable fields, while Pass-2 child events
 * are skipped by `runClaimedAggregateMutation` because their claims already
 * exist. Create-if-absent keeps the first write and leaves later state intact.
 *
 * When the document already exists, optional `immutablePatch` refreshes
 * creation metadata only — never aggregate or status fields. The event
 * envelope is also refreshed so a later confirmed replay can clear
 * `_event.unconfirmed`; indexer reads hide unconfirmed docs by default.
 * A confirmed envelope is never flipped back to unconfirmed.
 */
export async function writeCreationDoc(
  firestore: Firestore,
  ref: DocumentReference,
  data: FirebaseFirestore.DocumentData,
  immutablePatch?: FirebaseFirestore.DocumentData
): Promise<boolean> {
  return firestore.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) {
      tx.set(ref, data);
      return true;
    }
    const patch: FirebaseFirestore.DocumentData = { ...(immutablePatch ?? {}) };
    const incomingEvent = data._event as EventEnvelope | undefined;
    if (incomingEvent) {
      const existingEvent = (snap.data() as { _event?: EventEnvelope } | undefined)?._event;
      const existingConfirmed = existingEvent?.unconfirmed === false;
      if (!existingConfirmed || incomingEvent.unconfirmed === false) {
        patch._event = incomingEvent;
      }
    }
    if (Object.keys(patch).length > 0) {
      tx.update(ref, patch);
    }
    return false;
  });
}
