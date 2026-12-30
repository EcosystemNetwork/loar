/**
 * Read-access gate for universe-scoped content.
 *
 * Privacy (`isPrivate`) and admin soft-delete (`isHidden`) are enforced per
 * read surface through `getExcludedUniverseIds`. Surfaces that serve a single
 * universe's content by id must call this before reading — two missed it
 * (offChainNodes.list/get, director.getContext; audit R4-3), leaking a private
 * universe's whole story graph to anyone holding its (on-chain, enumerable) id.
 *
 * Collaborators keep access to a private universe — the editor reads its nodes
 * through these same endpoints — so an excluded universe falls back to an
 * `isUniverseCollaborator` check before answering NOT_FOUND.
 */

import { TRPCError } from '@trpc/server';
import { getExcludedUniverseIds } from '../routers/universes/universes.handlers';
import { isUniverseCollaborator } from './universe-admin';
import { isUniverseExcluded, normalizeUniverseId } from './universe-id';
import { db } from './firebase';
import { isAdminAddress, t } from './trpc';

type Viewer = { uid?: string | null; address?: string | null } | null | undefined;

export async function canReadUniverse(universeId: string, viewer: Viewer): Promise<boolean> {
  const id = normalizeUniverseId(universeId);
  const viewerAddress = viewer?.address ?? undefined;
  const excluded = await getExcludedUniverseIds({ viewerAddress });
  if (!isUniverseExcluded(excluded, id)) return true;
  const caller = viewer?.address ?? viewer?.uid ?? undefined;
  return isUniverseCollaborator(id, caller);
}

/** Throws NOT_FOUND (not FORBIDDEN, so private ids aren't confirmed) when unreadable. */
export async function assertUniverseReadable(universeId: string, viewer: Viewer): Promise<void> {
  if (!(await canReadUniverse(universeId, viewer))) {
    throw new TRPCError({ code: 'NOT_FOUND', message: 'Universe not found' });
  }
}

/**
 * Read gate for a procedure whose input names one universe. Put it after
 * `.input(...)`; `key` is the input field that holds the universe id. An
 * optional field that was left out is not checked, so the handler must decide
 * what an unscoped read may return.
 */
export function readableUniverse(key: string) {
  return t.middleware(async ({ ctx, input, next }) => {
    const id = (input as Record<string, unknown> | undefined)?.[key];
    if (typeof id === 'string' && id) await assertUniverseReadable(id, ctx.user);
    return next();
  });
}

/** Keep the records whose universe the viewer may read. Records without one are kept. */
export async function onlyReadable<T>(
  items: T[],
  universeIdOf: (item: T) => string | null | undefined,
  viewer: Viewer
): Promise<T[]> {
  const verdicts = new Map<string, Promise<boolean>>();
  const keep = await Promise.all(
    items.map((item) => {
      const id = universeIdOf(item);
      if (!id) return true;
      if (!verdicts.has(id)) verdicts.set(id, canReadUniverse(id, viewer));
      return verdicts.get(id)!;
    })
  );
  return items.filter((_, i) => keep[i]);
}

/**
 * Who may open a content item by id. Private and unlisted items are for their
 * creator and platform admins; everyone else is also held to the universe's
 * own privacy. Items without a `visibility` predate the field and are public.
 */
export async function canViewContent(
  data: FirebaseFirestore.DocumentData,
  viewer: Viewer
): Promise<boolean> {
  if (viewer && (data.creatorUid === viewer.uid || isAdminAddress(viewer.address))) return true;
  if ((data.visibility ?? 'public') !== 'public') return false;
  return !data.universeId || canReadUniverse(data.universeId, viewer);
}

/** `canViewContent` by id, also refusing items that are missing or moderated away. */
export async function canViewContentId(contentId: string, viewer: Viewer): Promise<boolean> {
  const data = (await db.collection('content').doc(contentId).get()).data();
  if (!data) return false;
  const status = data.contentStatus || 'active';
  return (status === 'active' || status === 'reinstated') && canViewContent(data, viewer);
}

/**
 * Who may open an episode. Drafts (not canon) are for their creator and the
 * universe's team; everyone is held to the universe's own privacy.
 */
export async function canViewEpisode(
  data: FirebaseFirestore.DocumentData,
  viewer: Viewer
): Promise<boolean> {
  const universeId = data.universeId ? String(data.universeId) : null;
  if (universeId && !(await canReadUniverse(universeId, viewer))) return false;
  if (data.isCanon) return true;
  const uid = viewer?.uid?.toLowerCase();
  if (uid && data.creatorId?.toLowerCase?.() === uid) return true;
  return !!universeId && isUniverseCollaborator(universeId, viewer?.address ?? uid);
}

/** Whether the viewer may read the universe an entity belongs to. */
export async function canReadEntityId(entityId: string, viewer: Viewer): Promise<boolean> {
  const data = (await db.collection('entities').doc(entityId).get()).data();
  if (!data) return false;
  const universeId = data.universeAddress ?? data.universeId;
  return !universeId || canReadUniverse(String(universeId), viewer);
}
