import { TRPCError } from '@trpc/server';
import { hasScope } from './apiKeys';
import { canPublishCanon } from './safe-admin';

/** Throws unless the caller (and, for an API key, its scopes) may change this universe's canon. */
export async function assertCanPublishCanon(
  universeId: string,
  user: { uid: string; address?: string; apiKeyPermissions?: string[] }
): Promise<void> {
  if (!hasScope(user.apiKeyPermissions, 'universes.manage')) {
    throw new TRPCError({
      code: 'FORBIDDEN',
      message: 'API key lacks required permission: universes.manage',
    });
  }
  // `uid` is lowercased, which breaks case-sensitive Solana owners; prefer the wallet.
  if (!(await canPublishCanon(universeId, user.address ?? user.uid))) {
    throw new TRPCError({
      code: 'FORBIDDEN',
      message:
        'Only the universe owner, or a team admin or moderator they added, can publish or edit canon episodes.',
    });
  }
}
