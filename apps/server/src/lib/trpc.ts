/**
 * tRPC initialization and base procedure definitions.
 * Exports public (unauthenticated) and protected (auth-required) procedures.
 */
import { randomUUID } from 'node:crypto';
import { initTRPC, TRPCError } from '@trpc/server';
import { checksumAccountId } from './account-id';
import type { Context } from './context';
import { withCostScope } from '../services/cost-tracker/scope';
import {
  hasScope,
  isMcpServerKey,
  trackApiKeyUsage,
  acquireKeyConcurrencySlot,
  releaseKeyConcurrencySlot,
} from './apiKeys';
import { apiKeyMutationRefusal, markScopeMiddleware } from './api-key-guard';
import { NoKeyAvailableError } from '../services/provider-keys';
import { InsufficientCreditsError } from '../services/credits/types';

export const t = initTRPC.context<Context>().create({
  /**
   * Surface BYOK-required failures structurally instead of as an opaque
   * 500. Every generation dispatch throws `NoKeyAvailableError` (directly,
   * or as `error.cause` when tRPC wraps an unexpected throw) once a user
   * lacks a key for the model's provider — since dispatch is BYOK-only
   * end-to-end (no server-pool fallback), this is the single choke point
   * that lets the client reliably detect "show the add-key modal" instead
   * of pattern-matching error strings per call site.
   */
  errorFormatter({ shape, error }) {
    // Walk the cause chain: routes that catch a provider error and re-wrap it
    // in a TRPCError (`{ cause: err }`) would otherwise hide it from the client.
    let cause: unknown = error.cause;
    for (let depth = 0; cause && depth < 5; depth++) {
      if (cause instanceof InsufficientCreditsError) {
        // Hybrid credits: no own key and not enough credits for a server-key
        // run. The client offers "buy credits" or "add your key".
        return {
          ...shape,
          data: {
            ...shape.data,
            insufficientCredits: true,
            creditsRequired: cause.requested,
            creditsAvailable: cause.available,
          },
        };
      }
      if (cause instanceof NoKeyAvailableError) {
        return {
          ...shape,
          data: {
            ...shape.data,
            byokRequired: true,
            provider: cause.provider,
          },
        };
      }
      cause = (cause as { cause?: unknown }).cause;
    }
    return shape;
  },
});

export const router = t.router;

/**
 * Cost-scope middleware — attaches (userId, apiKeyId, aiAgentId, route) to
 * the async context so every provider call during this request auto-tags
 * its ledger entry. Runs on every procedure via publicProcedure/protectedProcedure.
 */
const costScopeMiddleware = t.middleware(async ({ ctx, path, next }) => {
  const u = ctx.user;
  // Fire-and-forget usage record — only when the caller is using an API key.
  // JWT / cookie sessions don't generate apiKeyUsage rows.
  if (u?.apiKeyId) {
    const keyType: 'mcp_server' | 'direct' = isMcpServerKey(u.apiKeyPermissions)
      ? 'mcp_server'
      : 'direct';
    trackApiKeyUsage({
      keyId: u.apiKeyId,
      endpoint: `trpc:${path}`,
      keyType,
      endUserAddress: u.endUserAddress,
    }).catch(() => {
      /* already logged inside helper */
    });
  }
  return withCostScope(
    {
      userId: u?.uid ?? null,
      apiKeyId: u?.apiKeyId ?? null,
      aiAgentId: u?.aiAgentId ?? null,
      route: `trpc:${path}`,
      // One id per inbound tRPC call — correlates ledger / prompt-log /
      // points-award rows produced while handling this request. (REST and
      // worker scopes already set their own.)
      requestId: randomUUID(),
    },
    () => next()
  );
});

export const publicProcedure = t.procedure.use(costScopeMiddleware);

/**
 * Signed-in callers. An API key may only call a mutation or query that also
 * declares a scope with `requirePermission(...)`; see ./api-key-guard.ts.
 */
export const protectedProcedure = t.procedure
  .use(costScopeMiddleware)
  .use(({ ctx, next, type, path }) => {
    if (!ctx.user) {
      throw new TRPCError({
        code: 'UNAUTHORIZED',
        message: 'Authentication required',
      });
    }
    let user = ctx.user;
    if ((type === 'mutation' || type === 'query') && user.apiKeyId) {
      const refusal = apiKeyMutationRefusal(user, path);
      if (refusal) throw new TRPCError({ code: 'FORBIDDEN', message: refusal });
      user = { ...user, apiKeyMutationAllowed: true };
    }
    return next({ ctx: { ...ctx, user } });
  });

/** Session cookie or bearer JWT. API keys cannot call these — they move
 *  credentials or platform funds that a limited key must not touch. */
export const sessionProcedure = protectedProcedure.use(({ ctx, next }) => {
  if (ctx.user.apiKeyId) {
    throw new TRPCError({
      code: 'FORBIDDEN',
      message: 'This action requires a session, not an API key',
    });
  }
  return next();
});

/**
 * INF-6: per-key concurrency slot — wrap tRPC procedures that hit expensive
 * paid external APIs (image / video / voice / 3D / VLM). Caps how many jobs a
 * single API key can have in flight regardless of the rate-limit window. JWT
 * / cookie sessions are not gated here (they use an IP-level rate limit
 * upstream); only API-key-authenticated calls acquire a slot.
 *
 * Usage:
 *
 *     export const imageRouter = router({
 *       generate: expensiveProcedure.mutation(async ({ ctx, input }) => { ... }),
 *     });
 */
const concurrencySlotMiddleware = t.middleware(async ({ ctx, next }) => {
  const keyId = ctx.user?.apiKeyId;
  if (!keyId) {
    // JWT or anonymous path — no per-key slot applies.
    return next();
  }
  const isMcp = isMcpServerKey(ctx.user?.apiKeyPermissions);
  const acquired = acquireKeyConcurrencySlot(keyId, isMcp);
  if (!acquired) {
    throw new TRPCError({
      code: 'TOO_MANY_REQUESTS',
      message:
        'Per-key concurrency cap reached for this API key. Wait for in-flight jobs to finish before starting new ones.',
    });
  }
  try {
    return await next();
  } finally {
    releaseKeyConcurrencySlot(keyId);
  }
});

export const expensiveProcedure = protectedProcedure.use(concurrencySlotMiddleware);

/**
 * Admin addresses — consolidated from ADMIN_ADDRESSES (comma-separated list)
 * with fallback to legacy ADMIN_WALLET (single address).
 * Validated at load time: invalid addresses are rejected with a warning.
 */
const ETH_ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
/**
 * Public helper (SRV-9): returns true if the given wallet address is in the
 * admin allowlist derived at module load from `ADMIN_ADDRESSES` +
 * `ADMIN_WALLET`. Case-insensitive. Callers outside tRPC (Hono routes, scripts)
 * should use this instead of re-parsing the env themselves — avoids the risk
 * of a second parser diverging from the authoritative one.
 */
export function isAdminAddress(address: string | null | undefined): boolean {
  if (!address) return false;
  return ADMIN_ADDRESSES.includes(address.toLowerCase());
}
const ADMIN_ADDRESSES: string[] = (() => {
  const raw = [
    ...(process.env.ADMIN_ADDRESSES ?? '').split(','),
    ...(process.env.ADMIN_WALLET ? [process.env.ADMIN_WALLET] : []),
  ]
    .map((a) => a.trim())
    .filter(Boolean);
  // Deduplicate (case-insensitive)
  const seen = new Set<string>();
  const unique: string[] = [];
  for (const addr of raw) {
    const lower = addr.toLowerCase();
    if (!seen.has(lower)) {
      seen.add(lower);
      unique.push(addr);
    }
  }
  // Validate and checksum each address
  const valid: string[] = [];
  for (const addr of unique) {
    if (!ETH_ADDRESS_RE.test(addr)) {
      console.warn(`[trpc] Invalid admin address ignored: ${addr}`);
      continue;
    }
    try {
      // Checksum via checksumAccountId, then lowercase for consistent comparison
      valid.push(checksumAccountId(addr).toLowerCase());
    } catch {
      console.warn(`[trpc] Failed to checksum admin address: ${addr}`);
    }
  }
  return valid;
})();

/**
 * Enforce API key permissions. JWT users bypass (full access).
 * Use in routes: `protectedProcedure.use(requirePermission('entities.update'))`.
 * With several permissions, a key needs any one of them.
 */
export function requirePermission(...anyOf: [string, ...string[]]) {
  const middleware = t.middleware(({ ctx, next }) => {
    // ctx.user is guaranteed non-null here (chained after protectedProcedure)
    const user = ctx.user as NonNullable<typeof ctx.user>;
    const perms = user.apiKeyPermissions;
    // hasScope handles JWT users (no perms → pass), admin.all, and mcp_server
    // inheritance of all non-admin scopes.
    if (!anyOf.some((permission) => hasScope(perms, permission))) {
      throw new TRPCError({
        code: 'FORBIDDEN',
        message: `API key lacks required permission: ${anyOf.join(' or ')}`,
      });
    }
    return next({ ctx: { ...ctx, user } });
  });
  middleware._middlewares.forEach((fn) => markScopeMiddleware(fn));
  return middleware;
}

/** Protected procedure that also requires admin role */
export const adminProcedure = protectedProcedure.use(({ ctx, next }) => {
  // API-key authenticated requests must NEVER reach admin routes. The
  // mint-time scope check in `apiKeys.ts` already forbids granting
  // `admin.all` to any API key, so this branch is defense-in-depth: any
  // direct-Firestore-inserted or legacy key that somehow carries `admin.all`
  // must still be rejected by the middleware. Admin actions require a
  // freshly-minted session JWT (cookie or bearer on mobile).
  if (ctx.user.apiKeyId) {
    throw new TRPCError({
      code: 'FORBIDDEN',
      message: 'Admin routes require a session token, not an API key',
    });
  }
  const rawAddress = ctx.user.address;
  if (!rawAddress) {
    throw new TRPCError({ code: 'FORBIDDEN', message: 'Admin access requires an account' });
  }
  if (ADMIN_ADDRESSES.length === 0) {
    throw new TRPCError({
      code: 'FORBIDDEN',
      message: 'Admin access not configured. Set ADMIN_ADDRESSES or ADMIN_WALLET env var.',
    });
  }
  // Normalize via checksumAccountId() for checksummed comparison consistency.
  // Wrap in try/catch: a legacy JWT issued before the canonical sub
  // normalization could carry a malformed address, in which case checksumAccountId
  // throws — we want a clean FORBIDDEN, not an uncaught 500 that leaks the
  // pre-vs-post-check timing distinction to a probing attacker.
  let address: string;
  try {
    address = checksumAccountId(rawAddress).toLowerCase();
  } catch {
    throw new TRPCError({ code: 'FORBIDDEN', message: 'Admin access required' });
  }
  if (!ADMIN_ADDRESSES.includes(address)) {
    throw new TRPCError({ code: 'FORBIDDEN', message: 'Admin access required' });
  }
  return next({ ctx });
});
