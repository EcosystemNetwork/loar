/**
 * Private Section — Access Resolution
 *
 * Determines a user's access level to a universe's private section
 * by checking (in order): creator → team membership → subscription.
 *
 * Used by all privateSection procedures to gate reads and writes.
 */
import { db } from '../../lib/firebase';
import { isUniverseAdmin } from '../../lib/universe-admin';
import { canReadUniverse } from '../../lib/universe-access';
import { normalizeUniverseId } from '../../lib/universe-id';

export type AccessLevel = 'admin' | 'team' | 'holders' | 'none';

const TIER_RANKS: Record<string, number> = { FREE: 0, BASIC: 1, PREMIUM: 2, VIP: 3 };

/** Paid tiers (BASIC+) grant holder-level private-section access. FREE does not. */
export function subscriptionGrantsHolderAccess(tier: unknown): boolean {
  return (TIER_RANKS[String(tier ?? 'FREE')] ?? 0) >= TIER_RANKS.BASIC;
}

// ── Firestore helpers ───────────────────────────────────────────────

const universesCol = () => db.collection('cinematicUniverses');
const teamCol = () => db.collection('universeTeamMembers');
const configCol = () => db.collection('privateSectionConfig');

export interface PrivateSectionConfig {
  universeId: string;
  vaultEnabled: boolean;
  notesEnabled: boolean;
  holderMinPercentage: number;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * Resolve the caller's access level for a universe's private section.
 *
 * Priority:
 *   1. Universe creator → 'admin'
 *   2. Active team member with admin role → 'admin'
 *   3. Active team member (contributor/moderator) → 'team'
 *   4. Paid subscriber → 'holders'
 *   5. Everyone else → 'none'
 */
export async function resolveAccessLevel(
  universeId: string,
  userUid: string
): Promise<AccessLevel> {
  const id = normalizeUniverseId(universeId);
  const uid = userUid.toLowerCase();

  // 1. Check if caller is universe admin
  const universeDoc = await universesCol().doc(id).get();
  if (!universeDoc.exists) return 'none';

  const universeData = universeDoc.data();
  if (await isUniverseAdmin(id, uid)) return 'admin';

  // A private or hidden universe's Creator's Room is not opened by
  // accessModel "open". Only the owner, admins, and team get past this.
  if (universeData?.isPrivate || universeData?.isHidden) {
    if (!(await canReadUniverse(id, { uid, address: uid }))) return 'none';
  }

  // 2. Check team membership
  const teamDocId = `${id}-${uid}`;
  const teamDoc = await teamCol().doc(teamDocId).get();
  if (teamDoc.exists) {
    const teamData = teamDoc.data();
    if (teamData?.status === 'active') {
      if (teamData.role === 'admin') return 'admin';
      return 'team'; // contributor or moderator
    }
  }

  // Determine access model — universe owner can set: open | subscription
  const accessModel = (universeData?.accessModel as string) || 'open';

  // Open access — everyone gets holder-level access
  if (accessModel === 'open') return 'holders';

  // 3. Check subscription ("both" is an old value that also allowed tokens).
  // FREE is rank 0 in subscriptions.hasAccess and must not unlock the vault.
  if (accessModel === 'subscription' || accessModel === 'both') {
    try {
      const subDoc = await db.collection('subscriptions').doc(`${uid}-${id}`).get();
      if (subDoc.exists) {
        const subData = subDoc.data()!;
        const expiresAt = subData.expiresAt?.toDate?.() || new Date(0);
        if (expiresAt > new Date() && subscriptionGrantsHolderAccess(subData.tier)) {
          return 'holders';
        }
      }
    } catch (err) {
      console.error('[resolveAccessLevel] Subscription check failed:', err);
    }
  }

  return 'none';
}

/**
 * Check if an access level meets the minimum required tier.
 * Tier hierarchy: admin > team > holders > none
 */
export function meetsAccessTier(
  userLevel: AccessLevel,
  requiredTier: 'admin' | 'team' | 'holders'
): boolean {
  const hierarchy: Record<AccessLevel, number> = {
    admin: 3,
    team: 2,
    holders: 1,
    none: 0,
  };
  return hierarchy[userLevel] >= hierarchy[requiredTier];
}
