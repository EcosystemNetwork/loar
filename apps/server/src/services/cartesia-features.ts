/** Reads the Cartesia admin switches. See lib/cartesia-flags.ts for the list. */
import { TRPCError } from '@trpc/server';
import {
  resolveCartesiaFeatures,
  type CartesiaFeature,
  type CartesiaFeatures,
} from '../lib/cartesia-flags';
import { getPlatformConfig } from './platformConfig';

export async function getCartesiaFeatures(): Promise<CartesiaFeatures> {
  return resolveCartesiaFeatures(await getPlatformConfig());
}

export async function assertCartesiaFeature(...features: CartesiaFeature[]): Promise<void> {
  const enabled = await getCartesiaFeatures();
  if (features.every((f) => enabled[f])) return;
  throw new TRPCError({
    code: 'FORBIDDEN',
    message: 'This voice feature is not available right now.',
  });
}
