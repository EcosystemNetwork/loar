import type { TRPC_ERROR_CODE_KEY } from '@trpc/server/rpc';

/** Thrown by universe-api services; the router maps it to a TRPCError. */
export class UniverseApiError extends Error {
  constructor(
    readonly code: TRPC_ERROR_CODE_KEY,
    message: string
  ) {
    super(message);
    this.name = 'UniverseApiError';
  }
}
