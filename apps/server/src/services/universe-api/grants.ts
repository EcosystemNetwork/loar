/**
 * Owner-issued access to a universe, one doc per (universe, wallet) in
 * `universeApiGrants`. A grant lets a game studio or artist read canon and
 * assets, and optionally submit, even when the universe is private.
 *
 * Status: pending (requested by the grantee) → active (owner approved or
 * created) → revoked. Doc id is deterministic so access checks are one read.
 */
import { db } from '../../lib/firebase';
import { normalizeUniverseId } from '../../lib/universe-id';
import {
  callerId,
  grantDocId,
  normalizeWallet,
  readSettings,
  toDate,
  type Caller,
  type GrantPermission,
  type UniverseApiSettings,
} from './access';
import { UniverseApiError } from './errors';
import {
  DEFAULT_GRANT_TERMS,
  defaultPublicTerms,
  parseTerms,
  summarizeTerms,
  type UsageTerms,
  type UsageTermsInput,
} from './terms';

export type GrantStatus = 'pending' | 'active' | 'revoked';

export interface GrantView {
  universeId: string;
  grantee: string;
  status: GrantStatus;
  permissions: string[];
  expiresAt: string | null;
  label: string | null;
  message: string | null;
  /** What the grantee may do with the IP. */
  terms: UsageTerms;
  termsSummary: string;
  createdBy: string | null;
  createdAt: string | null;
  updatedAt: string | null;
}

function requireDb() {
  if (!db) throw new UniverseApiError('INTERNAL_SERVER_ERROR', 'Firebase is not configured');
  return db;
}

const col = () => requireDb().collection('universeApiGrants');

function view(data: Record<string, unknown>): GrantView {
  return {
    universeId: String(data.universeId ?? ''),
    grantee: String(data.grantee ?? ''),
    status: (data.status as GrantStatus) ?? 'pending',
    permissions: Array.isArray(data.permissions) ? data.permissions.map(String) : [],
    expiresAt: toDate(data.expiresAt)?.toISOString() ?? null,
    label: typeof data.label === 'string' ? data.label : null,
    message: typeof data.message === 'string' ? data.message : null,
    terms: parseTerms(data.terms, DEFAULT_GRANT_TERMS),
    termsSummary: summarizeTerms(parseTerms(data.terms, DEFAULT_GRANT_TERMS)),
    createdBy: typeof data.createdBy === 'string' ? data.createdBy : null,
    createdAt: toDate(data.createdAt)?.toISOString() ?? null,
    updatedAt: toDate(data.updatedAt)?.toISOString() ?? null,
  };
}

/** A wallet asks the owner for access. Idempotent; never downgrades an active grant. */
export async function requestGrant(
  universeId: string,
  user: Caller,
  input: { wantSubmit: boolean; message?: string }
): Promise<GrantView> {
  const id = normalizeUniverseId(universeId);
  const grantee = callerId(user);
  const ref = col().doc(grantDocId(id, grantee));
  const existing = await ref.get();
  if (existing.exists) {
    const data = existing.data() ?? {};
    if (data.status === 'active' || data.status === 'pending') return view(data);
    // Revoked: the owner said no. A new request needs the owner to act, so
    // keep it revoked rather than letting the grantee reopen it at will.
    throw new UniverseApiError('FORBIDDEN', 'Access to this universe was revoked by its owner');
  }
  const now = new Date();
  const doc = {
    universeId: id,
    grantee,
    status: 'pending' as const,
    permissions: input.wantSubmit ? ['read', 'submit'] : ['read'],
    expiresAt: null,
    label: null,
    message: input.message?.slice(0, 2000) ?? null,
    createdBy: grantee,
    createdAt: now,
    updatedAt: now,
  };
  await ref.set(doc);
  return view(doc);
}

/** Owner creates or replaces a grant. Caller must already be checked as owner. */
export async function upsertGrant(
  universeId: string,
  owner: Caller,
  input: {
    grantee: string;
    permissions: GrantPermission[];
    expiresAt?: string | null;
    label?: string;
    /** Omitted: keep the grant's current terms (or the defaults for a new grant). */
    terms?: UsageTermsInput;
  }
): Promise<GrantView> {
  const id = normalizeUniverseId(universeId);
  const grantee = normalizeWallet(input.grantee);
  if (!grantee) throw new UniverseApiError('BAD_REQUEST', 'grantee is required');
  if (grantee === callerId(owner)) {
    throw new UniverseApiError('BAD_REQUEST', 'You already own this universe');
  }
  const expiresAt = input.expiresAt ? new Date(input.expiresAt) : null;
  if (expiresAt && (Number.isNaN(expiresAt.getTime()) || expiresAt <= new Date())) {
    throw new UniverseApiError('BAD_REQUEST', 'expiresAt must be a future ISO date');
  }
  const permissions = Array.from(new Set<GrantPermission>(['read', ...input.permissions]));
  const ref = col().doc(grantDocId(id, grantee));
  const existing = await ref.get();
  const now = new Date();
  const prior = existing.exists ? (existing.data() ?? {}) : {};
  const doc = {
    universeId: id,
    grantee,
    status: 'active' as const,
    permissions,
    expiresAt,
    label: input.label?.slice(0, 120) ?? (typeof prior.label === 'string' ? prior.label : null),
    message: typeof prior.message === 'string' ? prior.message : null,
    // Store the full terms, not the patch, so the grant reads the same even
    // if the defaults change later.
    terms: parseTerms(input.terms ?? {}, parseTerms(prior.terms, DEFAULT_GRANT_TERMS)),
    createdBy: typeof prior.createdBy === 'string' ? prior.createdBy : callerId(owner),
    approvedBy: callerId(owner),
    createdAt: prior.createdAt ?? now,
    updatedAt: now,
  };
  await ref.set(doc);
  return view(doc);
}

export async function revokeGrant(universeId: string, owner: Caller, grantee: string) {
  const ref = col().doc(grantDocId(universeId, grantee));
  const existing = await ref.get();
  if (!existing.exists) throw new UniverseApiError('NOT_FOUND', 'No grant for that account');
  const now = new Date();
  await ref.update({ status: 'revoked', revokedBy: callerId(owner), updatedAt: now });
  return view({ ...(existing.data() ?? {}), status: 'revoked', updatedAt: now });
}

export async function listGrants(universeId: string, status?: GrantStatus) {
  const snap = await col()
    .where('universeId', '==', normalizeUniverseId(universeId))
    .limit(500)
    .get();
  return snap.docs
    .map((d) => view(d.data() as Record<string, unknown>))
    .filter((g) => !status || g.status === status)
    .sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''));
}

export async function updateSettings(
  universeId: string,
  universe: Record<string, unknown>,
  patch: Partial<UniverseApiSettings> & { publicTerms?: UsageTermsInput | null }
): Promise<UniverseApiSettings & { publicTerms: UsageTerms }> {
  const { publicTerms: termsPatch, ...flags } = patch;
  const next = { ...readSettings(universe), ...flags };
  const stored = ((universe.gameApi ?? {}) as Record<string, unknown>).publicTerms;
  const base = defaultPublicTerms(next.publicAssets);
  // null resets to the defaults; omitted keeps what the owner set before.
  const publicTermsRaw =
    termsPatch === null
      ? null
      : termsPatch
        ? parseTerms(termsPatch, parseTerms(stored, base))
        : (stored ?? null);
  await requireDb()
    .collection('cinematicUniverses')
    .doc(normalizeUniverseId(universeId))
    .update({ gameApi: { ...next, publicTerms: publicTermsRaw }, updatedAt: new Date() });
  return { ...next, publicTerms: parseTerms(publicTermsRaw, base) };
}

/** Shape a stored grant for the API. Used by the sandbox. */
export const grantView = view;
