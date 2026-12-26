import { CARTESIA_FLAGS, type CartesiaFeature } from '../lib/cartesia-flags';

/** Platform config with these Cartesia switches on (and the master switch). */
export const cartesiaConfig = (...features: CartesiaFeature[]) =>
  Object.fromEntries(['voices' as const, ...features].map((f) => [CARTESIA_FLAGS[f], true]));
