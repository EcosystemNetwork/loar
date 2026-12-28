/**
 * What the customer-facing pages (Discover, Videos, Wiki, World, mobile home)
 * may show.
 *
 * Nothing a user uploads or generates reaches those pages by itself. A universe
 * is approved when an admin features it or a platform admin owns it. An item is
 * approved when an admin pins it, or when it belongs to an approved universe
 * and its owner made it. Every site-wide list must read through this module;
 * lists scoped to one universe or creator are not affected.
 *
 * Reads start from the approved universes, not from "newest public first", so a
 * flood of user uploads cannot push approved work out of the scan window.
 */
import { db } from '../lib/firebase';
import { isAdminAddress } from '../lib/trpc';
import { normalizeUniverseId } from '../lib/universe-id';
import { universeIdQueryKeys } from '../lib/universe-id-keys';
import { getPublicFeatured } from './platformConfig';
import type { Entity } from '../routers/entities/entities.types';

/**
 * Items already in approved universes before this date were seeded by our own
 * scripts under several wallets, or with no creator, so they stay visible.
 * Anything newer needs an approved author.
 */
export const SEEDED_BEFORE_MS = Date.parse('2026-12-13T00:00:00Z');

export const HIDDEN_STATUSES = ['flagged', 'under_review', 'hidden', 'removed'];
const CACHE_TTL_MS = Number(process.env.SHOWCASE_CACHE_TTL_MS ?? '30000');
/** Firestore allows 30 values in one `in` filter. */
const IN_LIMIT = 30;
const MAX_CONTENT_PER_QUERY = 1000;

export function createdAtMs(value: any): number {
  if (typeof value?.toMillis === 'function') return value.toMillis();
  if (value == null) return NaN;
  return new Date(value).getTime();
}

export function cached<T>(
  load: () => Promise<T>,
  ttlMs = CACHE_TTL_MS
): (() => Promise<T>) & { clear: () => void } {
  let entry: { at: number; value: Promise<T> } | null = null;
  const read = () => {
    if (entry && Date.now() - entry.at < ttlMs) return entry.value;
    const value = load();
    const mine = (entry = { at: Date.now(), value });
    value.catch(() => {
      if (entry === mine) entry = null;
    });
    return value;
  };
  return Object.assign(read, { clear: () => void (entry = null) });
}

/** Approved universe id (normalized) → owner address, lowercased. */
export const approvedUniverses = cached(async (): Promise<Map<string, string>> => {
  const [{ featuredUniverseIds }, snap] = await Promise.all([
    getPublicFeatured(),
    db.collection('cinematicUniverses').select('creator', 'isHidden', 'isPrivate').get(),
  ]);
  const featured = new Set((featuredUniverseIds ?? []).map(normalizeUniverseId));
  const approved = new Map<string, string>();
  for (const doc of snap.docs) {
    const { creator, isHidden, isPrivate } = doc.data();
    if (isHidden || isPrivate) continue;
    if (featured.has(doc.id) || isAdminAddress(creator)) {
      approved.set(doc.id, String(creator ?? '').toLowerCase());
    }
  }
  return approved;
});

export async function isUniverseApproved(id: string | null | undefined): Promise<boolean> {
  return !!id && (await approvedUniverses()).has(normalizeUniverseId(id));
}

export function isApprovedItem(
  universes: Map<string, string>,
  item: { universeId?: string | null; author?: string | null; createdAt?: unknown }
): boolean {
  if (!item.universeId) return false;
  const owner = universes.get(normalizeUniverseId(item.universeId));
  if (owner === undefined) return false;
  if (createdAtMs(item.createdAt) < SEEDED_BEFORE_MS) return true;
  return !!item.author && (item.author.toLowerCase() === owner || isAdminAddress(item.author));
}

function universeKeyChunks(universes: Map<string, string>): string[][] {
  const keys = [...universes.keys()].flatMap(universeIdQueryKeys);
  const chunks: string[][] = [];
  for (let i = 0; i < keys.length; i += IN_LIMIT) chunks.push(keys.slice(i, i + IN_LIMIT));
  return chunks;
}

const byNewest = (a: { createdAt?: unknown }, b: { createdAt?: unknown }) =>
  (createdAtMs(b.createdAt) || 0) - (createdAtMs(a.createdAt) || 0);

/** Public content docs approved for site-wide lists, newest first. */
export const approvedContent = cached(async (): Promise<FirebaseFirestore.DocumentSnapshot[]> => {
  const [universes, featured] = await Promise.all([approvedUniverses(), getPublicFeatured()]);
  const content = db.collection('content');
  const pinnedIds = [
    ...new Set([
      ...(featured.featuredDiscoverContentIds ?? []),
      ...(featured.featuredVideoContentIds ?? []),
    ]),
  ];
  const [snaps, pinned] = await Promise.all([
    Promise.all(
      universeKeyChunks(universes).map((keys) =>
        content
          .where('visibility', '==', 'public')
          .where('universeId', 'in', keys)
          .orderBy('createdAt', 'desc')
          .limit(MAX_CONTENT_PER_QUERY)
          .get()
      )
    ),
    Promise.all(pinnedIds.map((id) => content.doc(id).get())),
  ]);

  const byId = new Map<string, FirebaseFirestore.DocumentSnapshot>();
  for (const doc of snaps.flatMap((s) => s.docs)) {
    const d = doc.data();
    if (isApprovedItem(universes, { ...d, author: d.creatorUid })) byId.set(doc.id, doc);
  }
  for (const doc of pinned) {
    if (doc.exists && doc.data()!.visibility === 'public') byId.set(doc.id, doc);
  }
  return [...byId.values()]
    .filter((doc) => !HIDDEN_STATUSES.includes(doc.data()!.contentStatus))
    .sort((a, b) => byNewest(a.data()!, b.data()!));
});

/** Wiki entities approved for site-wide lists, newest first. */
export const approvedEntities = cached(async (): Promise<Entity[]> => {
  const universes = await approvedUniverses();
  const snaps = await Promise.all(
    universeKeyChunks(universes).map((keys) =>
      db.collection('entities').where('universeAddress', 'in', keys).get()
    )
  );
  return snaps
    .flatMap((s) => s.docs)
    .map((doc) => ({ id: doc.id, ...doc.data() }) as Entity)
    .filter((e) =>
      isApprovedItem(universes, {
        universeId: e.universeAddress,
        author: e.creator,
        createdAt: e.createdAt,
      })
    )
    .sort(byNewest);
});

/** Slice an in-memory list the way the Firestore cursors do: resume after `cursor`. */
export function pageAfter<T extends { id: string }>(
  items: T[],
  limit: number,
  cursor?: string | null
): { page: T[]; nextCursor: string | null } {
  const start = cursor ? items.findIndex((i) => i.id === cursor) + 1 : 0;
  const page = items.slice(start, start + limit);
  const more = start + limit < items.length;
  return { page, nextCursor: more ? page[page.length - 1].id : null };
}

export function clearShowcaseCache(): void {
  approvedUniverses.clear();
  approvedContent.clear();
  approvedEntities.clear();
}
