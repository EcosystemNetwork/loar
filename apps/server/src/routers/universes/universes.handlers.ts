/**
 * Universes Firestore handlers — CRUD operations for universe documents.
 * Older documents are keyed by a lowercase `0x` address, newer ones by `fun_{uuid}`.
 *
 * Renamed from cinematicUniverses.handlers.ts — the Firestore collection name
 * remains 'cinematicUniverses' for data continuity.
 */
import { db } from '../../lib/firebase';
import { captureServerEvent } from '../../lib/analytics';
import { randomUUID } from 'crypto';
import { TRPCError } from '@trpc/server';
import { isEvmAddress, normalizeUniverseId } from '../../lib/universe-id';

/** Firestore collection name kept as 'cinematicUniverses' for data continuity. */
const collection = () => {
  if (!db) throw new Error('Firebase is not configured');
  return db.collection('cinematicUniverses');
};

export async function createUniverse(input: {
  creator: string;
  name: string;
  description: string;
  imageUrl: string;
  portraitImageUrl?: string;
  isPrivate?: boolean;
}) {
  // Existing links and MCP clients rely on the `fun_` prefix.
  const id = `fun_${randomUUID()}`;
  const now = new Date();
  const data = {
    address: id,
    creator: input.creator.toLowerCase(),
    name: input.name,
    description: input.description,
    image_url: input.imageUrl,
    portrait_image_url: input.portraitImageUrl ?? null,
    hasPrivateSection: true,
    accessModel: 'open',
    universeType: 'fun' as const,
    // Private until the owner publishes it.
    isPrivate: input.isPrivate ?? true,
    created_at: now,
    updated_at: now,
  };
  await collection().doc(id).set(data);

  // Funnel step 2.
  void captureServerEvent('universe:created', { distinctId: data.creator, universeId: id });

  try {
    await seedPrivateSectionConfig(id);
  } catch (err) {
    console.error(`[createUniverse] private section config failed for ${id}:`, err);
  }
  return { success: true as const, data: { id, ...data } };
}

export async function getUniverse(id: string) {
  try {
    // EVM addresses are stored lowercased; Solana PDAs (base58) are stored
    // case-sensitively (see createUniverse). Try the id as given first so
    // base58 ids resolve, then fall back to the lowercased form for EVM
    // addresses and mixed-case EVM input.
    let doc = await collection().doc(id).get();
    if (!doc.exists && id !== id.toLowerCase()) {
      doc = await collection().doc(id.toLowerCase()).get();
    }

    // Last resort: a base58 Solana PDA that some caller lowercased before
    // building the URL (older `/watch` and `/profile` links did this). The
    // original case can't be recovered from the id alone, so match
    // case-insensitively against stored doc ids. Skipped for EVM addresses
    // (`0x` + 40 hex), which are already canonically lowercased.
    if (!doc.exists && !/^0x[0-9a-f]{40}$/.test(id)) {
      const target = id.toLowerCase();
      const snapshot = await collection().select().limit(5000).get();
      const match = snapshot.docs.find((d) => d.id.toLowerCase() === target);
      if (match) {
        doc = await match.ref.get();
      }
    }

    if (!doc.exists) {
      throw new TRPCError({ code: 'NOT_FOUND', message: 'Universe not found' });
    }

    return {
      success: true,
      data: { id: doc.id, ...doc.data() },
    };
  } catch (error) {
    if (error instanceof TRPCError) throw error;
    if (error instanceof Error && !error.message.startsWith('Failed to')) throw error;
    console.error('Error fetching universe:', error);
    throw new Error('Failed to fetch universe', { cause: error });
  }
}

export async function getAllUniverses(options?: {
  /** Include admin-hidden docs (admin dashboards only). */
  includeHidden?: boolean;
  /**
   * If provided, universes where `creator === viewerAddress` are kept even when
   * `isPrivate` is true — owners always see their own stuff. `includeHidden`
   * still controls admin-hidden docs independently.
   */
  viewerAddress?: string;
}) {
  try {
    // No Firestore-level orderBy here: Firestore silently excludes documents
    // missing the ordered field, which would drop any universe whose
    // created_at is unset/malformed (e.g. legacy/imported docs) from the
    // homepage feed with no error. Sort in-memory instead, same pattern as
    // getUniversesByCreator below.
    const snapshot = await collection().limit(500).get();
    let data = snapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() })) as any[];
    data.sort((a, b) => {
      const aTime = a.created_at?.toMillis?.() ?? a.created_at ?? 0;
      const bTime = b.created_at?.toMillis?.() ?? b.created_at ?? 0;
      return aTime - bTime;
    });

    if (!options?.includeHidden) {
      data = data.filter((u) => !u.isHidden);
    }

    const viewer = options?.viewerAddress?.toLowerCase();
    // Nothing is private from a platform admin.
    const { isAdminAddress } = await import('../../lib/trpc');
    if (!isAdminAddress(viewer)) {
      data = data.filter((u) => !u.isPrivate || (viewer && u.creator?.toLowerCase() === viewer));
    }

    return {
      success: true,
      data,
      total: data.length,
    };
  } catch (error) {
    if (error instanceof Error && !error.message.startsWith('Failed to')) throw error;
    console.error('Error fetching all universes:', error);
    throw new Error('Failed to fetch universes', { cause: error });
  }
}

/** Merge a live timeline node count onto each universe, for admin metrics. `null` = count failed. */
export async function withNodeCounts<T extends { id: string }>(
  universes: T[]
): Promise<(T & { nodeCount: number | null })[]> {
  return Promise.all(
    universes.map(async (u) => ({
      ...u,
      nodeCount: await db
        .collection('offChainNodes')
        .where('universeId', '==', normalizeUniverseId(u.id))
        .count()
        .get()
        .then((snap) => snap.data().count as number)
        .catch(() => null),
    }))
  );
}

/**
 * Short-TTL in-process cache for the raw hidden/private universe scan.
 *
 * `getExcludedUniverseIds` is called on EVERY public content/gallery/entities
 * request, and each call is an O(N) `select().get()` over the whole universe
 * collection — a DoS / Firestore-cost amplifier at scale. We cache the raw
 * per-doc visibility facts (id → {creator, hidden, isPrivate}) for a few
 * seconds so a burst of public reads collapses to a single scan. The viewer
 * exemption is applied per-call against the cached facts, so per-viewer
 * correctness is preserved without keying the cache by viewer.
 *
 * Correctness is bounded by TTL: a newly hidden/unhidden/privated universe
 * becomes visible/invisible within EXCLUSION_CACHE_TTL_MS. The owner-side
 * write paths (setUniverseHidden/setUniversePrivate) proactively bust the
 * cache so the actor sees their own change immediately.
 */
interface ExcludedUniverseFact {
  creator: string | null;
  hidden: boolean;
  isPrivate: boolean;
}
const EXCLUSION_CACHE_TTL_MS = Number(process.env.EXCLUSION_CACHE_TTL_MS ?? '45000');
let exclusionCache: { facts: ExcludedUniverseFact[]; byId: string[]; ts: number } | null = null;
let exclusionCacheInflight: Promise<{ facts: ExcludedUniverseFact[]; byId: string[] }> | null =
  null;

/** Invalidate the exclusion cache (called by visibility write paths). */
function invalidateExcludedUniverseCache(): void {
  exclusionCache = null;
}

async function loadExcludedUniverseFacts(): Promise<{
  facts: ExcludedUniverseFact[];
  byId: string[];
}> {
  const now = Date.now();
  if (exclusionCache && now - exclusionCache.ts < EXCLUSION_CACHE_TTL_MS) {
    return { facts: exclusionCache.facts, byId: exclusionCache.byId };
  }
  // Collapse concurrent misses onto a single scan.
  if (exclusionCacheInflight) return exclusionCacheInflight;

  exclusionCacheInflight = (async () => {
    try {
      const snapshot = await collection().select('creator', 'isHidden', 'isPrivate').get();
      const facts: ExcludedUniverseFact[] = [];
      const byId: string[] = [];
      for (const doc of snapshot.docs) {
        const data = doc.data();
        facts.push({
          creator: (data.creator as string | undefined)?.toLowerCase() ?? null,
          hidden: Boolean(data.isHidden),
          isPrivate: Boolean(data.isPrivate),
        });
        byId.push(doc.id);
      }
      exclusionCache = { facts, byId, ts: Date.now() };
      return { facts, byId };
    } finally {
      exclusionCacheInflight = null;
    }
  })();

  return exclusionCacheInflight;
}

/**
 * Returns the set of universe IDs (lowercase addresses) whose content must
 * NOT surface on public listing endpoints — union of admin-hidden and
 * owner-private universes. Callers can pass a `viewerAddress` to exempt
 * universes the viewer owns, so creators always see their own content.
 *
 * This is the single chokepoint every public content endpoint calls before
 * returning a list. The underlying O(N) scan is cached for a short TTL
 * (see `loadExcludedUniverseFacts`) so repeated public reads don't each
 * trigger a full-collection read. The viewer exemption is applied per-call,
 * so cached facts stay viewer-agnostic.
 */
export async function getExcludedUniverseIds(options?: {
  viewerAddress?: string;
}): Promise<Set<string>> {
  const { facts, byId } = await loadExcludedUniverseFacts();
  const viewer = options?.viewerAddress?.toLowerCase();
  // Nothing is private from a platform admin. Admin-hidden (soft-deleted)
  // universes stay out of feeds; admins still open them by id via
  // universes.get / assertUniverseReadable.
  const { isAdminAddress } = await import('../../lib/trpc');
  const viewerIsAdmin = isAdminAddress(viewer);
  const excluded = new Set<string>();
  for (let i = 0; i < facts.length; i++) {
    const { creator, hidden, isPrivate } = facts[i];
    if (!hidden && !isPrivate) continue;
    if (isPrivate && !hidden && viewer && (viewerIsAdmin || creator === viewer)) {
      continue; // owner sees their own private universe content
    }
    excluded.add(byId[i]);
  }
  return excluded;
}

/**
 * Admin-only: soft-delete a universe by flipping the `isHidden` flag.
 * The doc is preserved; published content keeps its `universeId` reference
 * and stays visible in the global gallery.
 *
 * PRD-10: Writes an immutable `contentAuditLog` entry recording the actor,
 * universe, and prior/new state so hide/unhide operations are never silent.
 */
export async function setUniverseHidden(
  universeId: string,
  isHidden: boolean,
  actor?: { uid?: string; address?: string }
) {
  // EVM ids are stored lowercased; Solana base58 PDAs are case-sensitive.
  const id = normalizeUniverseId(universeId);
  const doc = await collection().doc(id).get();
  if (!doc.exists) throw new TRPCError({ code: 'NOT_FOUND', message: 'Universe not found' });

  const previousHidden = Boolean(doc.data()?.isHidden);
  const now = new Date();

  const batch = db.batch();
  batch.update(collection().doc(id), { isHidden, updated_at: now });
  batch.set(db.collection('contentAuditLog').doc(), {
    action: isHidden ? 'universe_hidden' : 'universe_unhidden',
    universeId: id,
    previousHidden,
    newHidden: isHidden,
    actorUid: actor?.uid ?? null,
    actorAddress: actor?.address ?? null,
    createdAt: now.toISOString(),
  });
  await batch.commit();
  invalidateExcludedUniverseCache();

  return { id, isHidden };
}

/**
 * Owner-controlled: toggle a universe's `isPrivate` flag. When true, the
 * universe and every piece of content linked to it (gallery items, entities,
 * etc.) disappear from all public listing endpoints — but the owner still
 * sees their own stuff. Writes a `contentAuditLog` entry mirroring
 * `setUniverseHidden` so every visibility change is recoverable.
 *
 * Caller authorization (creator-or-multisig-owner) is enforced in the route.
 */
export async function setUniversePrivate(
  universeId: string,
  isPrivate: boolean,
  actor?: { uid?: string; address?: string }
) {
  // EVM ids are stored lowercased; Solana base58 PDAs are case-sensitive.
  const id = normalizeUniverseId(universeId);
  const doc = await collection().doc(id).get();
  if (!doc.exists) throw new TRPCError({ code: 'NOT_FOUND', message: 'Universe not found' });

  const previousPrivate = Boolean(doc.data()?.isPrivate);
  const now = new Date();

  const batch = db.batch();
  batch.update(collection().doc(id), { isPrivate, updated_at: now });
  batch.set(db.collection('contentAuditLog').doc(), {
    action: isPrivate ? 'universe_made_private' : 'universe_made_public',
    universeId: id,
    previousPrivate,
    newPrivate: isPrivate,
    actorUid: actor?.uid ?? null,
    actorAddress: actor?.address ?? null,
    createdAt: now.toISOString(),
  });
  await batch.commit();
  invalidateExcludedUniverseCache();

  return { id, isPrivate };
}

/**
 * Admin-only: permanently delete a universe doc. Related collections (gallery content, credits,
 * privateSectionConfig) are intentionally preserved — deleting the universe
 * only removes its metadata row so it disappears from every listing path.
 *
 * Writes an immutable `contentAuditLog` entry capturing the snapshot of the
 * deleted doc so the action is recoverable (manually) and never silent.
 */
export async function deleteUniverse(
  universeId: string,
  actor?: { uid?: string; address?: string },
  reason?: string
) {
  // EVM ids are stored lowercased; Solana base58 PDAs are case-sensitive.
  const id = normalizeUniverseId(universeId);
  const ref = collection().doc(id);
  const doc = await ref.get();
  if (!doc.exists) throw new TRPCError({ code: 'NOT_FOUND', message: 'Universe not found' });

  const snapshot = doc.data() ?? {};
  const now = new Date();

  const batch = db.batch();
  batch.delete(ref);
  batch.set(db.collection('contentAuditLog').doc(), {
    action: 'universe_deleted',
    universeId: id,
    actorUid: actor?.uid ?? null,
    actorAddress: actor?.address ?? null,
    reason: reason ?? null,
    deletedSnapshot: JSON.parse(JSON.stringify(snapshot)),
    createdAt: now.toISOString(),
  });
  await batch.commit();
  invalidateExcludedUniverseCache();

  return { id, deleted: true };
}

export async function getUniversesByCreator(
  creator: string,
  options?: {
    includeHidden?: boolean;
    /** When the viewer is the creator themselves, private universes are kept. */
    viewerAddress?: string;
  }
) {
  try {
    const snapshot = await collection().where('creator', '==', creator).get();
    let data = snapshot.docs
      .map((doc) => ({ id: doc.id, ...doc.data() }))
      .sort((a: any, b: any) => {
        const aTime = a.created_at?.toMillis?.() ?? a.created_at ?? 0;
        const bTime = b.created_at?.toMillis?.() ?? b.created_at ?? 0;
        return aTime - bTime;
      }) as any[];

    if (!options?.includeHidden) {
      data = data.filter((u) => !u.isHidden);
    }

    const viewerIsCreator = options?.viewerAddress?.toLowerCase() === creator.toLowerCase();
    if (!viewerIsCreator) {
      data = data.filter((u) => !u.isPrivate);
    }

    return {
      success: true,
      data,
      total: data.length,
    };
  } catch (error) {
    if (error instanceof Error && !error.message.startsWith('Failed to')) throw error;
    console.error('Error fetching universes by creator:', error);
    throw new Error('Failed to fetch universes by creator', { cause: error });
  }
}

/**
 * Every universe the caller can author into: ones they created and ones where
 * they are an active team member. Universes hidden by moderation are left
 * out; private ones stay, because the caller works on them.
 */
export async function getEditableUniversesForUser(uid: string) {
  const u = uid.toLowerCase();
  const col = collection();

  // Platform-level admin override — addresses listed in ADMIN_ADDRESSES /
  // ADMIN_WALLET get edit access to every universe so they can use the
  // Create hub's universe picker on any project. The role label is
  // "creator" so existing role-based UI doesn't get a special case.
  const { isAdminAddress } = await import('../../lib/trpc');
  if (isAdminAddress(u)) {
    const allSnap = await col.get();
    const docs = allSnap.docs
      .filter((d) => !d.data().isHidden)
      .map((d) => ({ id: d.id, ...d.data(), roles: ['creator' as const] }));
    const sorted = docs.sort((a: any, b: any) => {
      const at = a.created_at?.toMillis?.() ?? a.created_at ?? 0;
      const bt = b.created_at?.toMillis?.() ?? b.created_at ?? 0;
      return Number(bt) - Number(at);
    });
    return { success: true, data: sorted, total: sorted.length };
  }

  const [creatorSnap, multiSigSnap, teamSnap] = await Promise.all([
    col.where('creator', '==', u).get(),
    // Once handed to a Safe; see isUniverseAdmin.
    col.where('previousCreatorEoa', '==', u).get(),
    db
      .collection('universeTeamMembers')
      .where('memberUid', '==', u)
      .where('status', '==', 'active')
      .get(),
  ]);

  const result = new Map<string, any>();
  const mark = (id: string, data: any, role: 'creator' | 'team_member') => {
    if (data?.isHidden) return;
    const existing = result.get(id);
    if (existing) {
      if (!existing.roles.includes(role)) existing.roles.push(role);
      return;
    }
    result.set(id, { id, ...data, roles: [role] });
  };

  for (const d of creatorSnap.docs) mark(d.id, d.data(), 'creator');
  for (const d of multiSigSnap.docs) if (d.data().isMultiSig) mark(d.id, d.data(), 'creator');

  // Team membership → fetch universe metadata for each
  if (!teamSnap.empty) {
    const universeIds = Array.from(
      new Set(
        teamSnap.docs
          .map((d) => (d.data() as any).universeId as string | undefined)
          .filter((id): id is string => !!id)
      )
    );
    const universeDocs = await Promise.all(universeIds.map((id) => col.doc(id).get()));
    for (const d of universeDocs) {
      if (!d.exists) continue;
      mark(d.id, d.data(), 'team_member');
    }
  }

  const data = Array.from(result.values()).sort((a, b) => {
    const aT = a.created_at?.toMillis?.() ?? a.created_at ?? 0;
    const bT = b.created_at?.toMillis?.() ?? b.created_at ?? 0;
    return bT - aT;
  });

  return { success: true, data, total: data.length };
}

// ── Internal: seed private section config for Creator's Room ─────────────

async function seedPrivateSectionConfig(universeId: string) {
  const configRef = db.collection('privateSectionConfig').doc(universeId);
  const existing = await configRef.get();
  if (existing.exists) return;

  const now = new Date();
  await configRef.set({
    universeId,
    vaultEnabled: true,
    notesEnabled: true,
    createdAt: now,
    updatedAt: now,
  });
}
