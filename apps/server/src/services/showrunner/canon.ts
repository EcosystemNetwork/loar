/**
 * What the showrunner knows about a universe: its description, canon episodes
 * in story order, and wiki, as numbered sources the model has to quote from.
 */
import { db } from '../../lib/firebase';
import { normalizeUniverseId } from '../../lib/universe-id';
import { universeIdQueryKeys } from '../../lib/universe-id-keys';
import { CREATOR_KINDS, type Entity } from '../../routers/entities/entities.types';
import { toDate } from '../universe-api/access';
import { isEntityVisible } from '../universe-api/manifest';
import { toParts } from './parts';

export interface CanonSource {
  /** Label used in prompts, e.g. `W3`. */
  id: string;
  kind: 'universe' | 'episode' | 'wiki';
  /** Firestore id of the universe, episode, story node or entity. */
  refId: string;
  title: string;
  text: string;
  /** Wiki entries: the entity kind, e.g. `person`. */
  entityKind?: string;
}

export interface Canon {
  universeName: string;
  /** Episodes are in story order. */
  sources: CanonSource[];
  /** Sources that didn't fit. Shown to the user: a partial read isn't an all-clear. */
  omitted: number;
}

const MAX_ENTITIES = 300;
const MAX_EPISODES = 30;
const MAX_NODES = 100;
const MAX_SOURCE_CHARS = 3_000;
const MAX_CANON_CHARS = 160_000;
const VISUAL_KINDS = new Set(['moodboard', 'style_pack']);

type Doc = FirebaseFirestore.DocumentData;

function entityText(entity: Entity): string {
  const details = Object.entries(entity.metadata ?? {})
    .filter(([, value]) => typeof value === 'string' && value.trim())
    .map(([key, value]) => `${key}: ${value}`);
  return [entity.description, ...details].filter(Boolean).join('\n');
}

/** Clip labels are cut to 80 characters, so prefer the script the episode came from. */
async function episodeText(episode: Doc): Promise<string> {
  let scenes: string[] = (Array.isArray(episode.clips) ? episode.clips : [])
    .map((clip: { label?: string }) => clip.label)
    .filter((label): label is string => Boolean(label));
  if (typeof episode.batchJobId === 'string') {
    const job = (await db.collection('scriptToEpisodeJobs').doc(episode.batchJobId).get()).data();
    const shot = ((job?.scenes ?? []) as Array<{ index: number; prompt: string }>).filter(
      (scene) => job?.clipResults?.[scene.index]?.status === 'completed'
    );
    if (shot.length > 0) scenes = shot.map((scene) => scene.prompt);
  }
  return [episode.description, ...scenes].filter(Boolean).join('\n');
}

async function loadEpisodes(universeId: string): Promise<Omit<CanonSource, 'id'>[]> {
  const snaps = await Promise.all(
    universeIdQueryKeys(universeId).map((id) =>
      db
        .collection('episodes')
        .where('universeId', '==', id)
        .where('isCanon', '==', true)
        .orderBy('createdAt', 'desc')
        .limit(MAX_EPISODES)
        .get()
    )
  );
  const docs = new Map(snaps.flatMap((snap) => snap.docs.map((d) => [d.id, d.data()] as const)));
  const time = (episode: Doc) => toDate(episode.createdAt)?.getTime() ?? 0;
  const inOrder = [...docs].sort(([, a], [, b]) => time(a) - time(b)).slice(-MAX_EPISODES);
  if (inOrder.length > 0) {
    return Promise.all(
      inOrder.map(async ([refId, episode]) => ({
        kind: 'episode' as const,
        refId,
        title: `Episode: ${episode.title ?? 'Untitled'}`,
        text: await episodeText(episode),
      }))
    );
  }
  // A universe told as timeline nodes rather than episodes.
  const nodes = await db
    .collection('offChainNodes')
    .where('universeId', '==', normalizeUniverseId(universeId))
    .get();
  return nodes.docs
    .map((d) => ({ ...d.data(), refId: d.id }) as Doc)
    .filter((n) => n.canon === true)
    .sort((a, b) => a.nodeId - b.nodeId)
    .slice(0, MAX_NODES)
    .map((n) => ({
      kind: 'episode' as const,
      refId: n.refId,
      title: n.title || `Scene ${n.nodeId}`,
      text: n.plot ?? '',
    }));
}

/** Solana ids are case-sensitive, but the wiki has stored them both ways. */
export function wikiKeys(universeId: string): string[] {
  const key = normalizeUniverseId(universeId);
  return [...new Set([key, key.toLowerCase()])];
}

/** A person with something written about them, so there is someone to talk to. */
export const isCharacter = (e: Entity) =>
  e.kind === 'person' &&
  isEntityVisible(e as unknown as Record<string, unknown>) &&
  entityText(e).trim() !== '';

export async function loadCanon(universeId: string): Promise<Canon> {
  const key = normalizeUniverseId(universeId);
  const [universeDoc, entitySnap, episodes] = await Promise.all([
    db.collection('cinematicUniverses').doc(key).get(),
    db
      .collection('entities')
      .where('universeAddress', 'in', wikiKeys(universeId))
      .limit(MAX_ENTITIES)
      .get(),
    loadEpisodes(universeId),
  ]);
  const universe = universeDoc.data() ?? {};
  const universeName = (universe.name as string | undefined) ?? 'this universe';
  const entities = entitySnap.docs
    .map((doc) => ({ ...doc.data(), id: doc.id }) as Entity)
    .filter(
      (e) =>
        CREATOR_KINDS.includes(e.kind) &&
        !VISUAL_KINDS.has(e.kind) &&
        isEntityVisible(e as unknown as Record<string, unknown>)
    );

  const all: CanonSource[] = [
    {
      id: 'U1',
      kind: 'universe' as const,
      refId: key,
      title: universeName,
      text: (universe.description as string | undefined) ?? '',
    },
    ...episodes.map((e, i) => ({ ...e, id: `E${i + 1}` })),
    ...entities.map((e, i) => ({
      id: `W${i + 1}`,
      kind: 'wiki' as const,
      refId: e.id,
      title: e.name,
      text: entityText(e),
      entityKind: e.kind,
    })),
  ].filter((source) => source.text.trim() || source.kind === 'episode');

  const sources: CanonSource[] = [];
  let used = 0;
  for (const source of all) {
    const text = source.text.trim().slice(0, MAX_SOURCE_CHARS);
    if (used + text.length > MAX_CANON_CHARS) break;
    used += text.length;
    sources.push({ ...source, text });
  }
  return { universeName, sources, omitted: all.length - sources.length };
}

export function canonParts(canon: Canon): string[] {
  return toParts(
    `CANON of "${canon.universeName.slice(0, 200)}"`,
    canon.sources.map(({ id, title, text }) => `[${id}] ${title.slice(0, 200)}\n${text}`)
  );
}

export const normalizeText = (s: string) =>
  s
    .normalize('NFKC')
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();

/** The source a quote really comes from, or null if the model made it up. */
export function verifyQuote(canon: Canon, sourceId: string, quote: string): CanonSource | null {
  const source = canon.sources.find((s) => s.id === sourceId.replace(/[[\]\s]/g, ''));
  const wanted = normalizeText(quote);
  if (!source || wanted.length < 4) return null;
  return normalizeText(`${source.title} ${source.text}`).includes(wanted) ? source : null;
}

// ── Points in the story ────────────────────────────────────────────────

export const STORY_START = 'start';

export interface StoryPoint {
  /** `start`, or the id of the canon episode that has just happened. */
  id: string;
  title: string;
}

export function storyPoints(canon: Canon): StoryPoint[] {
  return [
    { id: STORY_START, title: 'Before the first episode' },
    ...canon.sources
      .filter((s) => s.kind === 'episode')
      .map((s) => ({ id: s.refId, title: s.title.replace(/^Episode: /, '') })),
  ];
}

/**
 * Canon as it stands at a point, with everything later set apart. Undefined
 * means the latest point; an unknown point is null.
 */
export function canonAt(
  canon: Canon,
  pointId?: string
): { point: StoryPoint; past: Canon; future: CanonSource[] } | null {
  const points = storyPoints(canon);
  const index = pointId ? points.findIndex((p) => p.id === pointId) : points.length - 1;
  if (index < 0) return null;
  const later = new Set(points.slice(index + 1).map((p) => p.id));
  const isLater = (s: CanonSource) => s.kind === 'episode' && later.has(s.refId);
  return {
    point: points[index],
    past: { ...canon, sources: canon.sources.filter((s) => !isLater(s)) },
    future: canon.sources.filter(isLater),
  };
}
