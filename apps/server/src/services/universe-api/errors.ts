import type { TRPC_ERROR_CODE_KEY } from '@trpc/server/rpc';
import { InsufficientCreditsError } from '../credits/types';

/**
 * Finer-grained, stable error reasons for API clients. `code` is the HTTP-ish
 * tRPC code; `reason` says which rule failed, so a client can branch on it
 * without parsing the message. Not every error has one.
 */
export const ERROR_REASONS = [
  'MISSING_SCOPE',
  'NO_SUBMIT_ACCESS',
  'ENTITY_NOT_FOUND',
  'URL_NOT_FETCHABLE',
  'FILE_TOO_LARGE',
  'UNSUPPORTED_FORMAT',
  'TOO_MANY_PENDING',
  'IDEMPOTENCY_KEY_REUSED',
  'METADATA_TOO_LARGE',
  'NPC_UNAVAILABLE',
  'NPC_NOT_OFFERED',
  'NO_ASSET_ACCESS',
  'TERMS_NOT_ACCEPTED',
  'QUEST_NOT_FOUND',
  'TOO_MANY_QUESTS',
  'INSUFFICIENT_CREDITS',
] as const;
export type ErrorReason = (typeof ERROR_REASONS)[number];

/** Thrown by universe-api services; the router maps it to a TRPCError. */
export class UniverseApiError extends Error {
  constructor(
    readonly code: TRPC_ERROR_CODE_KEY,
    message: string,
    readonly reason?: ErrorReason
  ) {
    super(message);
    this.name = 'UniverseApiError';
  }
}

/** The reason carried by an error, or its tRPC cause. */
export function reasonOf(err: unknown): ErrorReason | undefined {
  if (err instanceof UniverseApiError) return err.reason;
  const cause = (err as { cause?: unknown } | null)?.cause;
  if (cause instanceof UniverseApiError) return cause.reason;
  if (cause instanceof InsufficientCreditsError) return 'INSUFFICIENT_CREDITS';
  const message = err instanceof Error ? err.message : '';
  if (message.startsWith('API key lacks required permission')) return 'MISSING_SCOPE';
  return undefined;
}
