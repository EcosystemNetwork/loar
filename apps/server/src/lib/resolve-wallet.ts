import { getAddress, isAddress } from 'viem';
import { db, firebaseAvailable } from './firebase';

/** Resolve the Circle wallet behind a session address, or null for external wallets. */
export async function resolveWalletByAddress(
  address: string
): Promise<{ walletId: string; address: string } | null> {
  // The session `sub` is checksummed (issueSessionToken), but Circle returns
  // lowercase addresses and circle-auth stores them verbatim — an exact `==`
  // match never resolved, so every Circle-backed tx failed with "No Circle
  // wallet found". Match every casing the address could have been stored in.
  const variants = [
    ...new Set([
      address,
      address.toLowerCase(),
      isAddress(address) ? getAddress(address) : address,
    ]),
  ];

  // Look up by wallet address → find the user account
  if (firebaseAvailable) {
    const snapshot = await db
      .collection('userAccounts')
      .where('walletAddress', 'in', variants)
      .limit(1)
      .get();

    if (!snapshot.empty) {
      const data = snapshot.docs[0].data();
      return { walletId: data.walletId, address: data.walletAddress };
    }

    // Also check circleWallets collection
    const walletSnapshot = await db
      .collection('circleWallets')
      .where('address', 'in', variants)
      .limit(1)
      .get();

    if (!walletSnapshot.empty) {
      const data = walletSnapshot.docs[0].data();
      return { walletId: data.walletId, address: data.address };
    }
  }

  return null;
}
