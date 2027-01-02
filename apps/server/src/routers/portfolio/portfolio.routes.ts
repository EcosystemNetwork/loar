/**
 * Portfolio Router — unified BFF aggregation endpoint for the mobile vault.
 *
 * PRD 2 requirement: "Create a unified portfolio endpoint or BFF layer that merges:
 *   - Firestore profile/content records
 *   - subscription status
 *   - credits balance
 *   - marketplace state
 *   - revenue state"
 *
 * This is called once on portfolio load to reduce mobile round-trips.
 */
import { protectedProcedure, requirePermission, router } from '../../lib/trpc';
import { db } from '../../lib/firebase';

const creditsCol = () => {
  if (!db) throw new Error('Firebase is not configured');
  return db.collection('userCredits');
};
const subscriptionsCol = () => {
  if (!db) throw new Error('Firebase is not configured');
  return db.collection('subscriptions');
};
const sandboxCol = () => {
  if (!db) throw new Error('Firebase is not configured');
  return db.collection('sandboxDrafts');
};
const universesCol = () => {
  if (!db) throw new Error('Firebase is not configured');
  return db.collection('cinematicUniverses');
};

export const portfolioRouter = router({
  /**
   * Unified portfolio summary — single endpoint for the mobile vault home screen.
   * Returns aggregated counts and balances in one round-trip.
   */
  summary: protectedProcedure.use(requirePermission('credits.read')).query(async ({ ctx }) => {
    const uid = ctx.user.uid;
    const address = ctx.user.address?.toLowerCase();
    const now = new Date();

    const [creditsDoc, universesSnap, subscriptionsSnap, draftsSnap] = await Promise.all([
      creditsCol().doc(uid).get(),
      address ? universesCol().where('creator', '==', address).get() : Promise.resolve(null),
      subscriptionsCol().where('uid', '==', uid).get(),
      sandboxCol()
        .where('creatorAddress', '==', address ?? '')
        .get(),
    ]);

    // Credits
    const credits = creditsDoc.exists ? creditsDoc.data()! : {};
    const creditsBalance = (credits.balance as number) || 0;

    // Universes
    const universes = (universesSnap?.docs ?? []).map((d) => ({
      id: d.id,
      ...d.data(),
    }));

    // Subscriptions
    const allSubs = subscriptionsSnap.docs.map((d) => d.data());
    const activeSubs = allSubs.filter((s) => s.expiresAt?.toDate?.() > now);

    // Drafts
    const pendingDrafts = draftsSnap.docs.filter((d) => d.data().status === 'draft');

    return {
      creditsBalance,
      totalCreditsSpent: (credits.totalSpent as number) || 0,

      universesOwned: universes.length,
      universes: universes.slice(0, 5).map((u: any) => ({
        id: u.id,
        address: u.address,
        creator: u.creator,
        description: u.description,
        imageUrl: u.imageUrl,
      })),

      activeSubscriptions: activeSubs.length,
      totalSubscriptions: allSubs.length,

      draftsCount: pendingDrafts.length,
      promotedDraftsCount: draftsSnap.docs.length - pendingDrafts.length,
    };
  }),
});
