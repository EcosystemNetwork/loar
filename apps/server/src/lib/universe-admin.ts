/**
 * Who may manage a universe: its creator, platform admins and team members.
 */
import { db } from './firebase';
import { isAdminAddress } from './trpc';
import { isEvmAddress, normalizeUniverseId } from './universe-id';

const universesCol = () => db.collection('cinematicUniverses');

// ── Public API ────────────────────────────────────────────────────────

/**
 * Check whether `callerAddress` is an admin of the given universe.
 *
 * A universe once handed to a Safe multi-sig has the Safe's address as its
 * `creator`. Nobody can sign in as a Safe any more, so the account that set it
 * up (`previousCreatorEoa`) is the owner.
 */
export async function isUniverseAdmin(universeId: string, callerAddress: string): Promise<boolean> {
  // EVM ids/addresses are case-insensitive (compare lowercased); Solana
  // base58 ids/addresses are case-sensitive (compare verbatim).
  const id = normalizeUniverseId(universeId);
  const evmCaller = isEvmAddress(callerAddress);
  const caller = evmCaller ? callerAddress.toLowerCase() : callerAddress;

  // Platform-level admin override — addresses listed in ADMIN_ADDRESSES /
  // ADMIN_WALLET get edit access to every universe. Decisions are logged to contentAuditLog by the
  // calling routes so admin actions are traceable.
  if (isAdminAddress(caller)) return true;

  const doc = await universesCol().doc(id).get();
  if (!doc.exists) return false;

  const data = doc.data()!;
  const creatorRaw = data.creator as string | undefined;
  const creator = evmCaller ? creatorRaw?.toLowerCase() : creatorRaw;

  // Fast path — single-owner universe
  if (creator === caller) return true;

  if (data.isMultiSig) {
    const previous = data.previousCreatorEoa as string | undefined;
    return !!previous && (evmCaller ? previous.toLowerCase() : previous) === caller;
  }

  return false;
}

/** The owner's account ID, or null when the universe does not exist. */
export async function getUniverseAdminAddress(universeId: string): Promise<string | null> {
  const doc = await universesCol().doc(normalizeUniverseId(universeId)).get();
  const data = doc.data();
  const owner = (data?.isMultiSig ? data.previousCreatorEoa : data?.creator) as string | undefined;
  if (!owner) return null;
  return isEvmAddress(owner) ? owner.toLowerCase() : owner;
}

/**
 * Broader than `isUniverseAdmin` — returns true if the caller is the universe
 * admin (creator) OR an active member of the universe team.
 * This is the chokepoint for "can this viewer see draft (non-canon) episodes
 * and other team-only content?".
 *
 * Returns false when `callerAddress` is undefined (anonymous public viewer).
 */
export async function isUniverseCollaborator(
  universeId: string,
  callerAddress: string | undefined
): Promise<boolean> {
  if (!callerAddress) return false;
  if (await isUniverseAdmin(universeId, callerAddress)) return true;

  const caller = isEvmAddress(callerAddress) ? callerAddress.toLowerCase() : callerAddress;
  const docId = `${normalizeUniverseId(universeId)}-${caller}`;
  const teamDoc = await db.collection('universeTeamMembers').doc(docId).get();
  if (!teamDoc.exists) return false;
  return teamDoc.data()?.status === 'active';
}

/** Team roles the owner can grant that include publishing canon. */
const CANON_TEAM_ROLES = ['admin', 'moderator'];

/**
 * Who may decide what is canon: the universe admin, or an active team member
 * (person or agent wallet) the owner gave an `admin` or `moderator` role.
 * Contributors draft; they don't publish.
 */
export async function canPublishCanon(universeId: string, callerUid: string): Promise<boolean> {
  if (await isUniverseAdmin(universeId, callerUid)) return true;
  // universeTeam.addMember lowercases both halves of the doc id, Solana included.
  const docId = `${universeId.toLowerCase()}-${callerUid.toLowerCase()}`;
  const member = (await db.collection('universeTeamMembers').doc(docId).get()).data();
  return member?.status === 'active' && CANON_TEAM_ROLES.includes(member.role);
}
