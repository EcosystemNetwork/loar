/**
 * Usage terms: what a game dev or artist may do with a universe's IP.
 *
 * Access (access.ts) decides who can download. Terms decide what they may do
 * with it. Every non-owner path into a universe carries terms:
 *
 *   grant    terms the owner set on the grant (default: non-commercial, credit required)
 *   license  the terms frozen on the deal when the dev bought the offer
 *   public   reference only unless the owner sets public terms
 *   team     covered by the team agreement, no API terms
 *   owner    the rights holder, no terms
 *
 * Terms are identified by `termsId`, a hash of the universe, basis, and terms.
 * Assets are withheld until the caller has accepted the current termsId; any
 * change to the terms makes a new id and needs a new acceptance. Acceptances
 * are kept in `universeApiTermsAcceptances` as the record of who agreed to what.
 */
import { createHash } from 'crypto';
import { z } from 'zod';
import { db } from '../../lib/firebase';
import { normalizeUniverseId } from '../../lib/universe-id';
import type { AccessLevel, GrantFact, LicenseFact, UniverseAccess } from './access';
import { normalizeWallet, toDate } from './access';
import { UniverseApiError } from './errors';

export const COVERED_KINDS = ['lore', 'images', 'models', 'animations', 'audio'] as const;
export type CoveredKind = (typeof COVERED_KINDS)[number];

export interface UsageTerms {
  /** May be used in a work that is sold or monetized. */
  commercial: boolean;
  /** May be modified: remeshed, restyled, re-rigged, adapted. */
  derivatives: boolean;
  /** Owed to the universe on revenue from the work, in basis points (100 = 1%). */
  royaltyBps: number;
  attribution: 'required' | 'none';
  /** Credit line to use, e.g. "Characters from Brassport by …". */
  attributionText: string | null;
  /** Which parts of the universe these terms cover. */
  covers: CoveredKind[];
  /** Anything else the owner wants to say, in plain words. */
  notes: string | null;
}

export type TermsBasis = Exclude<AccessLevel, 'none'>;

/** Owner input for grant and public terms. Missing fields take the defaults. */
export const usageTermsInput = z.object({
  commercial: z.boolean().optional(),
  derivatives: z.boolean().optional(),
  royaltyBps: z.number().int().min(0).max(5000).optional(),
  attribution: z.enum(['required', 'none']).optional(),
  attributionText: z.string().max(300).nullable().optional(),
  covers: z.array(z.enum(COVERED_KINDS)).min(1).max(COVERED_KINDS.length).optional(),
  notes: z.string().max(2000).nullable().optional(),
});
export type UsageTermsInput = z.infer<typeof usageTermsInput>;

export const DEFAULT_GRANT_TERMS: UsageTerms = {
  commercial: false,
  derivatives: true,
  royaltyBps: 0,
  attribution: 'required',
  attributionText: null,
  covers: [...COVERED_KINDS],
  notes: null,
};

/** Starting point for a paid license offer: commercial, credit required, no royalty. */
export const LICENSE_DEFAULT_TERMS: UsageTerms = {
  commercial: true,
  derivatives: true,
  royaltyBps: 0,
  attribution: 'required',
  attributionText: null,
  covers: [...COVERED_KINDS],
  notes: null,
};

export function defaultPublicTerms(publicAssets: boolean): UsageTerms {
  return {
    commercial: false,
    derivatives: false,
    royaltyBps: 0,
    attribution: 'required',
    attributionText: null,
    covers: publicAssets ? [...COVERED_KINDS] : ['lore', 'images'],
    notes:
      'Reference only. Using this IP in a released work needs a grant from the owner or a license.',
  };
}

/** Fill a stored or submitted terms object over a base. Unknown values fall back. */
export function parseTerms(raw: unknown, base: UsageTerms): UsageTerms {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const covers = Array.isArray(r.covers)
    ? (r.covers.filter((c) =>
        (COVERED_KINDS as readonly string[]).includes(String(c))
      ) as CoveredKind[])
    : [];
  const bps = typeof r.royaltyBps === 'number' ? Math.round(r.royaltyBps) : NaN;
  return {
    commercial: typeof r.commercial === 'boolean' ? r.commercial : base.commercial,
    derivatives: typeof r.derivatives === 'boolean' ? r.derivatives : base.derivatives,
    royaltyBps: Number.isFinite(bps) && bps >= 0 && bps <= 5000 ? bps : base.royaltyBps,
    attribution:
      r.attribution === 'required' || r.attribution === 'none' ? r.attribution : base.attribution,
    attributionText:
      typeof r.attributionText === 'string' && r.attributionText.trim()
        ? r.attributionText.slice(0, 300)
        : r.attributionText === null
          ? null
          : base.attributionText,
    covers: covers.length ? COVERED_KINDS.filter((k) => covers.includes(k)) : [...base.covers],
    notes:
      typeof r.notes === 'string' && r.notes.trim()
        ? r.notes.slice(0, 2000)
        : r.notes === null
          ? null
          : base.notes,
  };
}

export interface TermsContext {
  level: AccessLevel;
  universe: Record<string, unknown>;
  publicAssets: boolean;
  grant: GrantFact | null;
  license: LicenseFact | null;
}

/** The terms that apply to this caller, or null when none do (owner, team, none). */
export function termsFor(ctx: TermsContext): UsageTerms | null {
  switch (ctx.level) {
    case 'grant':
      return parseTerms(ctx.grant?.terms, DEFAULT_GRANT_TERMS);
    case 'license':
      // The copy frozen on the deal: later edits to the offer do not change
      // what an existing licensee bought.
      return parseTerms(ctx.license?.terms, LICENSE_DEFAULT_TERMS);
    case 'public': {
      const gameApi = (ctx.universe.gameApi ?? {}) as Record<string, unknown>;
      return parseTerms(gameApi.publicTerms, defaultPublicTerms(ctx.publicAssets));
    }
    default:
      return null;
  }
}

export function computeTermsId(universeId: string, basis: TermsBasis, terms: UsageTerms): string {
  const canonical = JSON.stringify({
    u: normalizeUniverseId(universeId),
    b: basis,
    t: [
      terms.commercial,
      terms.derivatives,
      terms.royaltyBps,
      terms.attribution,
      terms.attributionText,
      [...terms.covers].sort(),
      terms.notes,
    ],
  });
  return `trm_${createHash('sha256').update(canonical).digest('hex').slice(0, 20)}`;
}

/** One plain sentence a developer can read before accepting. */
export function summarizeTerms(terms: UsageTerms): string {
  const parts = [
    terms.commercial ? 'Commercial use allowed' : 'Non-commercial use only',
    terms.derivatives ? 'changes and adaptations allowed' : 'no changes or adaptations',
    terms.royaltyBps > 0
      ? `${(terms.royaltyBps / 100).toFixed(terms.royaltyBps % 100 ? 2 : 0)}% royalty on revenue`
      : 'no royalty',
    terms.attribution === 'required' ? 'credit required' : 'credit optional',
  ];
  return `${parts.join('; ')}. Covers: ${terms.covers.join(', ')}.`;
}

export interface LicenseBlock {
  /** How the caller got access. */
  basis: AccessLevel;
  termsId: string | null;
  terms: UsageTerms | null;
  summary: string;
  /** Assets need an accepted termsId. */
  acceptRequired: boolean;
  accepted: boolean;
  acceptedAt: string | null;
  /** True when this response left assets out because the terms are not accepted yet. */
  assetsWithheld: boolean;
}

export function buildLicenseBlock(args: {
  universeId: string;
  access: UniverseAccess;
  terms: UsageTerms | null;
  acceptedAt: Date | null;
}): LicenseBlock {
  const { access, terms } = args;
  const basis = access.level;
  if (!terms || basis === 'none') {
    const summary =
      basis === 'owner'
        ? 'You hold the rights to this universe.'
        : basis === 'team'
          ? 'Covered by your agreement with the universe team.'
          : 'No rights granted.';
    return {
      basis,
      termsId: null,
      terms: null,
      summary,
      acceptRequired: false,
      accepted: false,
      acceptedAt: null,
      assetsWithheld: false,
    };
  }
  const termsId = computeTermsId(args.universeId, basis, terms);
  const accepted = args.acceptedAt !== null;
  return {
    basis,
    termsId,
    terms,
    summary: summarizeTerms(terms),
    acceptRequired: true,
    accepted,
    acceptedAt: args.acceptedAt?.toISOString() ?? null,
    assetsWithheld: access.canReadAssets && !accepted,
  };
}

// ── Acceptance records ─────────────────────────────────────────────────

function requireDb() {
  if (!db) throw new UniverseApiError('INTERNAL_SERVER_ERROR', 'Firebase is not configured');
  return db;
}

const acceptances = () => requireDb().collection('universeApiTermsAcceptances');

export function acceptanceDocId(universeId: string, wallet: string, termsId: string) {
  return `${normalizeUniverseId(universeId)}__${normalizeWallet(wallet)}__${termsId}`;
}

export async function getAcceptedAt(
  universeId: string,
  wallet: string,
  termsId: string
): Promise<Date | null> {
  const doc = await acceptances()
    .doc(acceptanceDocId(universeId, wallet, termsId))
    .get();
  return doc.exists ? (toDate(doc.data()?.acceptedAt) ?? new Date(0)) : null;
}

export async function recordAcceptance(args: {
  universeId: string;
  wallet: string;
  basis: AccessLevel;
  termsId: string;
  terms: UsageTerms;
  apiKeyId: string | null;
}): Promise<Date> {
  const ref = acceptances().doc(acceptanceDocId(args.universeId, args.wallet, args.termsId));
  const existing = await ref.get();
  if (existing.exists) return toDate(existing.data()?.acceptedAt) ?? new Date(0);
  const acceptedAt = new Date();
  // Keep a full copy of the terms: the record must stand on its own even if
  // the grant is later edited or deleted.
  await ref.set({
    universeId: normalizeUniverseId(args.universeId),
    wallet: normalizeWallet(args.wallet),
    basis: args.basis,
    termsId: args.termsId,
    terms: args.terms,
    summary: summarizeTerms(args.terms),
    apiKeyId: args.apiKeyId,
    acceptedAt,
  });
  return acceptedAt;
}

export async function listAcceptances(universeId: string, wallet?: string) {
  let query = acceptances().where('universeId', '==', normalizeUniverseId(universeId));
  if (wallet) query = query.where('wallet', '==', normalizeWallet(wallet));
  const snap = await query.limit(500).get();
  return snap.docs
    .map((d) => {
      const data = d.data();
      return {
        wallet: String(data.wallet ?? ''),
        basis: String(data.basis ?? ''),
        termsId: String(data.termsId ?? ''),
        terms: data.terms as UsageTerms,
        summary: String(data.summary ?? ''),
        acceptedAt: toDate(data.acceptedAt)?.toISOString() ?? null,
      };
    })
    .sort((a, b) => (b.acceptedAt ?? '').localeCompare(a.acceptedAt ?? ''));
}
