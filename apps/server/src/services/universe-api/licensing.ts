/**
 * Universe-wide licenses for game developers.
 *
 * An offer is the owner's standing permission to use the universe's IP in a
 * game: a duration (or none for BUY) and usage terms. Taking one up writes a
 * `contentDeals` row tagged `offerKind: 'universe_api'` with a frozen copy of
 * the terms. Only those rows count as a universe license in access.ts, so a
 * license for one clip never unlocks the whole universe.
 *
 * Offers are free. LOAR has no way to collect a license fee, so `priceWei`
 * must be '0'; the field stays in the API so existing clients keep working.
 * Offers that were priced before this can still be read but not taken up.
 */
import { randomUUID } from 'crypto';
import { db } from '../../lib/firebase';
import { normalizeUniverseId } from '../../lib/universe-id';
import { callerId, normalizeWallet, toDate, type Caller } from './access';
import { UniverseApiError } from './errors';
import {
  LICENSE_DEFAULT_TERMS,
  parseTerms,
  summarizeTerms,
  type UsageTerms,
  type UsageTermsInput,
} from './terms';

export const UNIVERSE_API_OFFER_KIND = 'universe_api';
const WEI = /^\d{1,40}$/;

function requireDb() {
  if (!db) throw new UniverseApiError('INTERNAL_SERVER_ERROR', 'Firebase is not configured');
  return db;
}

const offersCol = () => requireDb().collection('universeApiOffers');
const dealsCol = () => requireDb().collection('contentDeals');
const royaltiesCol = () => requireDb().collection('universeApiRoyaltyReports');

export interface OfferView {
  id: string;
  universeId: string;
  title: string;
  description: string;
  dealType: 'LICENSE' | 'BUY';
  priceWei: string;
  durationDays: number | null;
  terms: UsageTerms;
  termsSummary: string;
  payoutAddress: string;
  active: boolean;
  totalSales: number;
  createdAt: string | null;
  updatedAt: string | null;
}

export function offerView(id: string, d: Record<string, any>): OfferView {
  const terms = parseTerms(d.terms, LICENSE_DEFAULT_TERMS);
  return {
    id,
    universeId: String(d.universeId ?? ''),
    title: String(d.title ?? ''),
    description: String(d.description ?? ''),
    dealType: d.dealType === 'BUY' ? 'BUY' : 'LICENSE',
    priceWei: String(d.priceWei ?? '0'),
    durationDays: typeof d.durationDays === 'number' ? d.durationDays : null,
    terms,
    termsSummary: summarizeTerms(terms),
    payoutAddress: String(d.payoutAddress ?? ''),
    active: d.active === true,
    totalSales: Number(d.totalSales ?? 0),
    createdAt: toDate(d.createdAt)?.toISOString() ?? null,
    updatedAt: toDate(d.updatedAt)?.toISOString() ?? null,
  };
}

/** The universe's owner, who a license is granted by. */
export function payoutAddressFor(universe: Record<string, unknown>): string {
  return normalizeWallet(String(universe.creator ?? ''));
}

export interface OfferInput {
  title: string;
  description?: string;
  dealType: 'LICENSE' | 'BUY';
  priceWei: string;
  durationDays?: number | null;
  terms?: UsageTermsInput;
}

export function validateOfferInput(input: OfferInput): void {
  if (!WEI.test(input.priceWei)) {
    throw new UniverseApiError('BAD_REQUEST', 'priceWei must be a whole number of wei');
  }
  if (!/^0+$/.test(input.priceWei)) {
    throw new UniverseApiError(
      'BAD_REQUEST',
      'Paid licenses are not available: priceWei must be 0'
    );
  }
  if (input.dealType === 'LICENSE' && !input.durationDays) {
    throw new UniverseApiError('BAD_REQUEST', 'A LICENSE offer needs durationDays');
  }
}

export async function createOffer(
  universeId: string,
  universe: Record<string, unknown>,
  owner: Caller,
  input: OfferInput
): Promise<OfferView> {
  validateOfferInput(input);
  const id = randomUUID();
  const now = new Date();
  const doc = {
    universeId: normalizeUniverseId(universeId),
    title: input.title.slice(0, 200),
    description: (input.description ?? '').slice(0, 4000),
    dealType: input.dealType,
    priceWei: input.priceWei,
    durationDays: input.dealType === 'BUY' ? null : (input.durationDays ?? null),
    terms: parseTerms(input.terms ?? {}, LICENSE_DEFAULT_TERMS),
    payoutAddress: payoutAddressFor(universe),
    createdBy: callerId(owner),
    active: true,
    totalSales: 0,
    createdAt: now,
    updatedAt: now,
  };
  await offersCol().doc(id).set(doc);
  return offerView(id, doc);
}

/** Terms changes apply to future licensees only; past deals keep their copy. */
export async function updateOffer(
  universeId: string,
  offerId: string,
  patch: Partial<OfferInput> & { active?: boolean }
): Promise<OfferView> {
  const ref = offersCol().doc(offerId);
  const doc = await ref.get();
  const prior = (doc.data() ?? {}) as Record<string, any>;
  if (!doc.exists || prior.universeId !== normalizeUniverseId(universeId)) {
    throw new UniverseApiError('NOT_FOUND', 'Offer not found');
  }
  const merged: OfferInput = {
    title: patch.title ?? prior.title,
    description: patch.description ?? prior.description,
    dealType: patch.dealType ?? prior.dealType,
    priceWei: patch.priceWei ?? prior.priceWei,
    durationDays: patch.durationDays !== undefined ? patch.durationDays : prior.durationDays,
  };
  // A priced offer from before licenses became free can still be switched off.
  if (patch.active !== false) validateOfferInput(merged);
  const update: Record<string, unknown> = {
    title: merged.title,
    description: merged.description ?? '',
    dealType: merged.dealType,
    priceWei: merged.priceWei,
    durationDays: merged.dealType === 'BUY' ? null : (merged.durationDays ?? null),
    updatedAt: new Date(),
  };
  if (patch.terms) {
    update.terms = parseTerms(patch.terms, parseTerms(prior.terms, LICENSE_DEFAULT_TERMS));
  }
  if (typeof patch.active === 'boolean') update.active = patch.active;
  await ref.update(update);
  return offerView(doc.id, { ...prior, ...update });
}

export async function listOffers(universeId: string, opts: { includeInactive: boolean }) {
  const snap = await offersCol()
    .where('universeId', '==', normalizeUniverseId(universeId))
    .limit(100)
    .get();
  return snap.docs
    .map((d) => offerView(d.id, d.data()))
    .filter((o) => opts.includeInactive || o.active)
    .sort((a, b) => (BigInt(a.priceWei) < BigInt(b.priceWei) ? -1 : 1));
}

export interface DealView {
  id: string;
  offerId: string;
  universeId: string;
  buyer: string;
  dealType: string;
  pricePaid: string;
  txHash: string | null;
  terms: UsageTerms;
  startTime: string | null;
  endTime: string | null;
  status: string;
}

export function dealView(id: string, d: Record<string, any>): DealView {
  return {
    id,
    offerId: String(d.offerId ?? ''),
    universeId: String(d.universeId ?? ''),
    buyer: String(d.buyerUid ?? ''),
    dealType: String(d.dealType ?? ''),
    pricePaid: String(d.pricePaid ?? '0'),
    txHash: d.txHash ?? null,
    terms: parseTerms(d.terms, LICENSE_DEFAULT_TERMS),
    startTime: toDate(d.startTime)?.toISOString() ?? null,
    endTime: toDate(d.endTime)?.toISOString() ?? null,
    status: String(d.status ?? ''),
  };
}

/** Take up a free offer. */
export async function buyLicense(
  universeId: string,
  buyer: Caller,
  input: { offerId: string }
): Promise<DealView> {
  const id = normalizeUniverseId(universeId);
  const offerDoc = await offersCol().doc(input.offerId).get();
  const offer = (offerDoc.data() ?? {}) as Record<string, any>;
  if (!offerDoc.exists || offer.universeId !== id) {
    throw new UniverseApiError('NOT_FOUND', 'Offer not found');
  }
  if (offer.active !== true) {
    throw new UniverseApiError('PRECONDITION_FAILED', 'This offer is no longer available');
  }
  const buyerId = callerId(buyer);
  if (buyerId === normalizeWallet(String(offer.payoutAddress ?? ''))) {
    throw new UniverseApiError('BAD_REQUEST', 'You cannot buy a license from yourself');
  }

  if (!/^0+$/.test(String(offer.priceWei ?? '0'))) {
    throw new UniverseApiError('PRECONDITION_FAILED', 'Paid licenses are not available right now');
  }
  // One live deal per buyer, so the list of licensees stays clean.
  const mine = await dealsCol()
    .where('offerId', '==', input.offerId)
    .where('buyerUid', '==', buyerId)
    .limit(20)
    .get();
  const live = mine.docs.find((d) => {
    const data = d.data();
    const end = toDate(data.endTime);
    return data.status === 'ACTIVE' && (!end || end > new Date());
  });
  if (live) return dealView(live.id, live.data());

  const now = new Date();
  const durationDays = offer.dealType === 'BUY' ? null : Number(offer.durationDays ?? 0) || null;
  const terms = parseTerms(offer.terms, LICENSE_DEFAULT_TERMS);
  const deal = {
    offerKind: UNIVERSE_API_OFFER_KIND,
    offerId: input.offerId,
    universeId: id,
    contentHash: `universe-api:${input.offerId}`,
    contentId: null,
    registrationId: null,
    dealType: offer.dealType === 'BUY' ? 'BUY' : 'LICENSE',
    pricePaid: '0',
    txHash: null,
    buyerUid: buyerId,
    buyerAddress: buyer.address ?? null,
    sellerUid: String(offer.payoutAddress),
    terms,
    startTime: now,
    endTime: durationDays ? new Date(now.getTime() + durationDays * 86_400_000) : null,
    status: 'ACTIVE' as const,
    createdAt: now,
  };
  const ref = await dealsCol().add(deal);
  await offersCol()
    .doc(input.offerId)
    .update({ totalSales: Number(offer.totalSales ?? 0) + 1, updatedAt: now });
  return dealView(ref.id, deal);
}

export async function listDeals(universeId: string, opts: { buyer?: string }) {
  let query = dealsCol()
    .where('universeId', '==', normalizeUniverseId(universeId))
    .where('offerKind', '==', UNIVERSE_API_OFFER_KIND);
  if (opts.buyer) query = query.where('buyerUid', '==', normalizeWallet(opts.buyer));
  const snap = await query.limit(500).get();
  return snap.docs
    .map((d) => dealView(d.id, d.data()))
    .sort((a, b) => (b.startTime ?? '').localeCompare(a.startTime ?? ''));
}

// ── Royalties ─────────────────────────────────────────────────────────

export interface RoyaltyReportView {
  id: string;
  universeId: string;
  licensee: string;
  basis: string;
  royaltyBps: number;
  periodStart: string;
  periodEnd: string;
  grossRevenue: string;
  currency: string;
  amountWei: string;
  txHash: string;
  notes: string | null;
  createdAt: string | null;
}

export function royaltyView(id: string, d: Record<string, any>): RoyaltyReportView {
  return {
    id,
    universeId: String(d.universeId ?? ''),
    licensee: String(d.licensee ?? ''),
    basis: String(d.basis ?? ''),
    royaltyBps: Number(d.royaltyBps ?? 0),
    periodStart: toDate(d.periodStart)?.toISOString() ?? '',
    periodEnd: toDate(d.periodEnd)?.toISOString() ?? '',
    grossRevenue: String(d.grossRevenue ?? '0'),
    currency: String(d.currency ?? ''),
    amountWei: String(d.amountWei ?? '0'),
    txHash: String(d.txHash ?? ''),
    notes: d.notes ?? null,
    createdAt: toDate(d.createdAt)?.toISOString() ?? null,
  };
}

export async function listRoyaltyReports(universeId: string, opts: { licensee?: string }) {
  let query = royaltiesCol().where('universeId', '==', normalizeUniverseId(universeId));
  if (opts.licensee) query = query.where('licensee', '==', normalizeWallet(opts.licensee));
  const snap = await query.limit(500).get();
  return snap.docs
    .map((d) => royaltyView(d.id, d.data()))
    .sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? ''));
}
