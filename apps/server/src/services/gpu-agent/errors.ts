import { TRPCError } from '@trpc/server';

export class GpuAgentError extends Error {
  constructor(
    readonly status: 400 | 401 | 402 | 403 | 404 | 409 | 429,
    message: string
  ) {
    super(message);
    this.name = 'GpuAgentError';
  }
}

const CODES = {
  400: 'BAD_REQUEST',
  401: 'UNAUTHORIZED',
  402: 'PRECONDITION_FAILED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  409: 'CONFLICT',
  429: 'TOO_MANY_REQUESTS',
} as const;

/** Run `fn`, turning a GpuAgentError into the matching tRPC error. */
export async function withTrpcErrors<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof GpuAgentError) {
      throw new TRPCError({ code: CODES[err.status], message: err.message });
    }
    throw err;
  }
}
