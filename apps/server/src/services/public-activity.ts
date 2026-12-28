/**
 * Public activity history for /activity, the dashboard widget and the wiki tab.
 *
 * Built from the public records themselves (universes, videos, episodes,
 * wiki entries, listings, polls, comments, follows), so everything that
 * happened before a given feature logged events is still in the history.
 *
 * Only facts already readable signed-out belong here: no drafts, purchases,
 * votes or private work. Universe privacy is applied on every read, not when the
 * snapshot is built, so hiding a universe takes its history with it.
 */
import { db } from '../lib/firebase';
import { isUniverseExcluded, normalizeUniverseId } from '../lib/universe-id';
import { LIKENESS_KINDS } from '../routers/entities/entities.types';
import { getExcludedUniverseIds } from '../routers/universes/universes.handlers';
import {
  HIDDEN_STATUSES,
  approvedUniverses,
  cached,
  createdAtMs,
  isApprovedItem,
} from './showcase';

export type PublicActivityType =
  | 'created_universe'
  | 'created_content'
  | 'published_episode'
  | 'created_character'
  | 'created_entity'
  | 'listed_item'
  | 'created_proposal'
  | 'commented'
  | 'followed_user';

interface RawEvent {
  id: string;
  eventType: PublicActivityType;
  /** Account id of whoever did it; null on seeded records. */
  actor: string | null;
  at: number;
  targetType: 'universe' | 'content' | 'episode' | 'entity' | 'listing' | 'poll' | 'user';
  targetId: string;
  targetTitle: string | null;
  universeId: string | null;
}

export interface PublicActivityEvent {
  id: string;
  eventType: PublicActivityType;
  actorDisplayName: string | null;
  actorUsername: string | null;
  targetType: RawEvent['targetType'];
  targetId: string;
  targetTitle: string | null;
  universeId: string | null;
  universeName: string | null;
  createdAt: string;
}

/** Newest records read per source. Raise it if a source outgrows this. */
const MAX_PER_SOURCE = 5000;
const CACHE_TTL_MS = Number(process.env.ACTIVITY_CACHE_TTL_MS ?? '300000');

const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);

const snapshot = cached(async () => {
  const read = async (query: FirebaseFirestore.Query, order: string, fields: string[]) =>
    (
      await query
        .orderBy(order, 'desc')
        .limit(MAX_PER_SOURCE)
        .select(order, ...fields)
        .get()
    ).docs.map((doc) => ({ id: doc.id, d: doc.data() }));
  const col = (name: string) => db.collection(name);

  const [universes, content, episodes, entities, listings, polls, comments, follows] =
    await Promise.all([
      read(col('cinematicUniverses'), 'created_at', ['name', 'creator']),
      read(col('content').where('visibility', '==', 'public'), 'createdAt', [
        'title',
        'creatorUid',
        'universeId',
        'contentStatus',
      ]),
      read(col('episodes').where('isCanon', '==', true), 'createdAt', [
        'title',
        'creatorId',
        'canonizedBy',
        'canonizedAt',
        'universeId',
      ]),
      read(col('entities'), 'createdAt', ['name', 'kind', 'creator', 'universeAddress']),
      read(col('listings').where('status', '==', 'ACTIVE'), 'createdAt', [
        'title',
        'sellerUid',
        'universeId',
      ]),
      read(col('polls'), 'createdAt', ['title', 'creatorUid', 'universeAddress']),
      read(col('comments'), 'createdAt', ['authorUid', 'targetType', 'targetId']),
      read(col('follows'), 'createdAt', ['followerUid', 'followedUid']),
    ]);

  const universeNames = new Map(universes.map(({ id, d }) => [id, str(d.name)]));
  const events: RawEvent[] = [];
  /** Public things a comment can point at, keyed `type:id`. */
  const targets = new Map<string, RawEvent>();
  const add = (event: Omit<RawEvent, 'id'> & { sourceId: string }) => {
    const { sourceId, ...rest } = event;
    if (!Number.isFinite(rest.at)) return;
    const full = { ...rest, id: `${rest.eventType}:${sourceId}` };
    events.push(full);
    if (rest.eventType !== 'commented') targets.set(`${rest.targetType}:${rest.targetId}`, full);
  };

  for (const { id, d } of universes) {
    add({
      sourceId: id,
      eventType: 'created_universe',
      actor: str(d.creator),
      at: createdAtMs(d.created_at),
      targetType: 'universe',
      targetId: id,
      targetTitle: str(d.name),
      universeId: id,
    });
  }
  for (const { id, d } of content) {
    if (HIDDEN_STATUSES.includes(d.contentStatus)) continue;
    add({
      sourceId: id,
      eventType: 'created_content',
      actor: str(d.creatorUid),
      at: createdAtMs(d.createdAt),
      targetType: 'content',
      targetId: id,
      targetTitle: str(d.title),
      universeId: str(d.universeId),
    });
  }
  for (const { id, d } of episodes) {
    add({
      sourceId: id,
      eventType: 'published_episode',
      actor: str(d.canonizedBy) ?? str(d.creatorId),
      // Drafts are private, so the public moment is when it was published.
      at: createdAtMs(d.canonizedAt ?? d.createdAt),
      targetType: 'episode',
      targetId: id,
      targetTitle: str(d.title),
      universeId: str(d.universeId),
    });
  }
  for (const { id, d } of entities) {
    // A real person’s voice or likeness only surfaces in its own marketplace.
    if (LIKENESS_KINDS.includes(d.kind)) continue;
    add({
      sourceId: id,
      eventType: d.kind === 'person' ? 'created_character' : 'created_entity',
      actor: str(d.creator),
      at: createdAtMs(d.createdAt),
      targetType: 'entity',
      targetId: id,
      targetTitle: str(d.name),
      universeId: str(d.universeAddress),
    });
  }
  for (const { id, d } of listings) {
    add({
      sourceId: id,
      eventType: 'listed_item',
      actor: str(d.sellerUid),
      at: createdAtMs(d.createdAt),
      targetType: 'listing',
      targetId: id,
      targetTitle: str(d.title),
      universeId: str(d.universeId),
    });
  }
  for (const { id, d } of polls) {
    add({
      sourceId: id,
      eventType: 'created_proposal',
      actor: str(d.creatorUid),
      at: createdAtMs(d.createdAt),
      targetType: 'poll',
      targetId: id,
      targetTitle: str(d.title),
      universeId: str(d.universeAddress),
    });
  }
  for (const { id, d } of comments) {
    const targetId = d.targetType === 'universe' ? normalizeUniverseId(d.targetId) : d.targetId;
    // Not in the map means the target is private, a draft, flagged or gone.
    const target = targets.get(`${d.targetType}:${targetId}`);
    if (!target) continue;
    add({
      sourceId: id,
      eventType: 'commented',
      actor: str(d.authorUid),
      at: createdAtMs(d.createdAt),
      targetType: target.targetType,
      targetId: target.targetId,
      targetTitle: target.targetTitle,
      universeId: target.universeId,
    });
  }
  for (const { id, d } of follows) {
    if (!str(d.followedUid)) continue;
    add({
      sourceId: id,
      eventType: 'followed_user',
      actor: str(d.followerUid),
      at: createdAtMs(d.createdAt),
      targetType: 'user',
      targetId: d.followedUid,
      targetTitle: null,
      universeId: null,
    });
  }

  events.sort(newestFirst);
  return { events, universeNames };
}, CACHE_TTL_MS);

type Position = Pick<RawEvent, 'at' | 'id'>;

function newestFirst(a: Position, b: Position): number {
  return b.at - a.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/** The cursor is a position in time, so it survives its own event vanishing. */
function parseCursor(cursor: string): Position | null {
  const split = cursor.indexOf('_');
  const at = Number(cursor.slice(0, split));
  return split > 0 && Number.isFinite(at) ? { at, id: cursor.slice(split + 1) } : null;
}

const shortId = (uid: string) => (uid.length > 12 ? `${uid.slice(0, 6)}…${uid.slice(-4)}` : uid);

export async function getPublicActivity(options: {
  limit: number;
  cursor?: string | null;
  /** Only events by these accounts. */
  actors?: string[];
  /** Approved work only, for pages covered by services/showcase.ts. */
  approvedOnly?: boolean;
}): Promise<{ events: PublicActivityEvent[]; nextCursor: string | undefined }> {
  const [{ events, universeNames }, excluded, approved] = await Promise.all([
    snapshot(),
    // Signed-out view for everyone: this is the public history, even for admins.
    getExcludedUniverseIds(),
    options.approvedOnly ? approvedUniverses() : null,
  ]);
  const actors = options.actors && new Set(options.actors.map((a) => a.toLowerCase()));
  const after = options.cursor ? parseCursor(options.cursor) : null;

  const matches = events.filter((e) => {
    if (after && newestFirst(after, e) >= 0) return false;
    if (e.universeId && isUniverseExcluded(excluded, e.universeId)) return false;
    if (actors && !(e.actor && actors.has(e.actor.toLowerCase()))) return false;
    return (
      !approved ||
      isApprovedItem(approved, { universeId: e.universeId, author: e.actor, createdAt: e.at })
    );
  });
  const page = matches.slice(0, options.limit);

  const uids = new Set<string>();
  for (const e of page) {
    for (const uid of [e.actor, e.targetType === 'user' ? e.targetId : null]) {
      if (uid && !uid.includes('/')) uids.add(uid).add(uid.toLowerCase());
    }
  }
  const profiles = new Map<string, { name: string | null; username: string | null }>();
  if (uids.size > 0) {
    const docs = await db.getAll(...[...uids].map((uid) => db.collection('profiles').doc(uid)));
    for (const doc of docs) {
      const d = doc.data();
      if (d) profiles.set(doc.id, { name: str(d.displayName), username: str(d.username) });
    }
  }
  const profileOf = (uid: string) => profiles.get(uid) ?? profiles.get(uid.toLowerCase());
  const nameOf = (uid: string) => profileOf(uid)?.name ?? shortId(uid);

  const last = page[page.length - 1];
  return {
    events: page.map((e) => ({
      id: e.id,
      eventType: e.eventType,
      actorDisplayName: e.actor && nameOf(e.actor),
      actorUsername: (e.actor && profileOf(e.actor)?.username) || null,
      targetType: e.targetType,
      // People link by username, never by account id.
      targetId: e.targetType === 'user' ? (profileOf(e.targetId)?.username ?? '') : e.targetId,
      targetTitle: e.targetType === 'user' ? nameOf(e.targetId) : e.targetTitle,
      universeId: e.universeId,
      universeName: e.universeId
        ? (universeNames.get(normalizeUniverseId(e.universeId)) ?? null)
        : null,
      createdAt: new Date(e.at).toISOString(),
    })),
    nextCursor: matches.length > page.length && last ? `${last.at}_${last.id}` : undefined,
  };
}

export function clearPublicActivityCache(): void {
  snapshot.clear();
}
