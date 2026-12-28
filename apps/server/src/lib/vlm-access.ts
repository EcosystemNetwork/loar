/**
 * Ownership checks for VLM extractions, jobs and proposals.
 *
 * A caller may read VLM data only if they created it, own the linked
 * `content/{contentId}` document, or administer the linked universe
 * (creator, Safe owner or platform admin via `isUniverseAdmin`).
 */

import { TRPCError } from '@trpc/server';
import { db, firebaseAvailable } from './firebase';
import { isUniverseAdmin } from './universe-admin';

export interface VlmCaller {
  uid: string;
  address?: string | null;
}

function callerIds(caller: VlmCaller): string[] {
  const ids = [caller.uid, caller.address].filter((v): v is string => !!v);
  return ids.map((v) => v.toLowerCase());
}

function forbidden(message = 'Forbidden'): TRPCError {
  return new TRPCError({ code: 'FORBIDDEN', message });
}

/** True when the caller is the `creatorUid` of `content/{contentId}`. */
export async function isContentOwner(contentId: string, caller: VlmCaller): Promise<boolean> {
  if (!contentId || !firebaseAvailable) return false;
  const doc = await db.collection('content').doc(contentId).get();
  if (!doc.exists) return false;
  const owner = (doc.data()?.creatorUid as string | undefined)?.toLowerCase();
  return !!owner && callerIds(caller).includes(owner);
}

/** True when the caller administers the universe (creator, Safe owner or platform admin). */
export async function isUniverseMember(
  universeAddress: string,
  caller: VlmCaller
): Promise<boolean> {
  if (!universeAddress) return false;
  for (const id of [caller.address, caller.uid]) {
    if (id && (await isUniverseAdmin(universeAddress, id))) return true;
  }
  return false;
}

export async function assertContentOwner(contentId: string, caller: VlmCaller): Promise<void> {
  if (!(await isContentOwner(contentId, caller))) {
    throw forbidden('You do not own this content');
  }
}

export async function assertUniverseMember(
  universeAddress: string,
  caller: VlmCaller
): Promise<void> {
  if (!(await isUniverseMember(universeAddress, caller))) {
    throw forbidden('You are not a member of this universe');
  }
}

/**
 * Allow the record's creator, the owner of its linked content, or an admin of
 * its linked universe. `record` is a vlmJobs / vlmExtractions document.
 */
export async function canReadVlmRecord(
  record: {
    creatorUid?: string | null;
    contentId?: string | null;
    universeAddress?: string | null;
    input?: { contentId?: string | null; universeAddress?: string | null } | null;
  },
  caller: VlmCaller
): Promise<boolean> {
  const creator = record.creatorUid?.toLowerCase();
  if (creator && callerIds(caller).includes(creator)) return true;

  const contentId = record.contentId ?? record.input?.contentId ?? null;
  if (contentId && (await isContentOwner(contentId, caller))) return true;

  const universe = record.universeAddress ?? record.input?.universeAddress ?? null;
  if (universe && (await isUniverseMember(universe, caller))) return true;

  return false;
}

export async function assertCanReadVlmRecord(
  record: Parameters<typeof canReadVlmRecord>[0],
  caller: VlmCaller
): Promise<void> {
  if (!(await canReadVlmRecord(record, caller))) throw forbidden();
}

/** Load an extraction and assert the caller may read it. */
export async function loadReadableExtraction(
  extractionId: string,
  caller: VlmCaller
): Promise<Record<string, any>> {
  const doc = await db.collection('vlmExtractions').doc(extractionId).get();
  if (!doc.exists) throw new TRPCError({ code: 'NOT_FOUND', message: 'Extraction not found' });
  const data = doc.data() as Record<string, any>;
  await assertCanReadVlmRecord(data, caller);
  return data;
}
