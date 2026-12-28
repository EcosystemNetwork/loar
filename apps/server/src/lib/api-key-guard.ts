/**
 * Fail-closed API-key rule for tRPC mutations.
 *
 * Scope checks used to be opt-in per route, so any mutation that forgot
 * `requirePermission(...)` ran with the key owner's full authority, even for a
 * read-only key. Now a key may only call a mutation that declares a scope.
 * A mutation without one is session-only, except for `mcp_server` relay keys,
 * which inherit every non-admin scope by definition.
 *
 * `requirePermission` marks its middleware, and each root router registers the
 * paths of mutations that carry a marked middleware. An unregistered path is
 * refused, so forgetting either step denies access instead of granting it.
 */
type MutationCaller = {
  apiKeyId?: string;
  apiKeyPermissions?: string[];
  apiKeyMutationAllowed?: boolean;
};

const scopeMiddlewares = new WeakSet<object>();
const scopedMutationPaths = new Set<string>();

export function markScopeMiddleware<T extends object>(middleware: T): T {
  scopeMiddlewares.add(middleware);
  return middleware;
}

/** Call once on every router that is served or called with full procedure paths. */
export function registerScopedMutations(rootRouter: { _def: { procedures: object } }): void {
  for (const [path, procedure] of Object.entries(rootRouter._def.procedures)) {
    const def = (procedure as { _def: { type: string; middlewares?: object[] } })._def;
    if (def.type === 'mutation' && def.middlewares?.some((m) => scopeMiddlewares.has(m))) {
      scopedMutationPaths.add(path);
    }
  }
}

/** Why this key may not call the mutation, or null when it may proceed. */
export function apiKeyMutationRefusal(user: MutationCaller, path: string): string | null {
  if (!user.apiKeyId) return null;
  const permissions = user.apiKeyPermissions ?? [];
  // hasScope() reads "no permissions" as a session, so never let a key through on that.
  if (permissions.length === 0) return 'API key has no permissions; this action requires a session';
  // An outer mutation already passed its own scope check and is calling this one.
  if (user.apiKeyMutationAllowed) return null;
  if (permissions.includes('mcp_server') || scopedMutationPaths.has(path)) return null;
  return `${path} requires a session, not an API key`;
}
