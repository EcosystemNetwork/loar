/**
 * The universe manifest: one JSON document a game engine or art tool can pull
 * to mirror a universe's canon. Characters, places, items, factions, lore,
 * relations, house style, and every asset URL the caller is allowed to have.
 *
 * `version` is a hash of the content (not of the access block or timestamp),
 * so a client can cache by it and the REST route can answer 304.
 */
import { createHash } from 'crypto';
import { db } from '../../lib/firebase';
import { LIKENESS_KINDS, REFERENCE_SLOTS } from '../../routers/entities/entities.types';
import type { UniverseAccess } from './access';
import { toDate } from './access';
import { UniverseApiError } from './errors';
import type { LicenseBlock } from './terms';
import { groupPending, productionOf } from './production';
import { parseGear } from './gear';
import type { ManifestGear } from './gear';
import type { ManifestProduction, PendingWork } from './production';

export const MANIFEST_SCHEMA_VERSION = 1;
export const MANIFEST_ENTITY_LIMIT = 1000;

/** Metadata keys that hold assets or internal bookkeeping, not display text. */
const NON_FIELD_KEYS = new Set([
  'characterVariants',
  'modelUrl',
  'model3d',
  'model3dPrevious',
  'alternateModels',
  'puppet',
  'environment',
  'usdzUrl',
  'voiceSampleUrl',
  'gameAudio',
  'contributors',
  'pipelineClientKey',
]);

const HIDDEN_ENTITY_STATUSES = new Set(['hidden', 'removed', 'flagged', 'taken_down']);

export interface ManifestAnimation {
  name: string;
  preset: string;
  url: string;
  webUrl: string | null;
}

export interface ManifestModel {
  /** Best source GLB: rigged body if there is one, else the static model. */
  glbUrl: string;
  /** Draco/meshopt-compressed copy for web delivery, when one was made. */
  webGlbUrl: string | null;
  rigged: boolean;
  rigType: string | null;
  riggedGlbUrl: string | null;
  staticGlbUrl: string | null;
  thumbnailUrl: string | null;
  turntableUrl: string | null;
  usdzUrl: string | null;
  provider: string | null;
  animations: ManifestAnimation[];
  alternates: Array<{ glbUrl: string; label: string | null; contributor: string | null }>;
}

export interface ManifestAudio {
  url: string;
  role: string;
  title: string | null;
}

export interface ManifestEntityAssets {
  references: Partial<Record<(typeof REFERENCE_SLOTS)[number], string[]>>;
  locks: Record<string, boolean>;
  visualReferenceUrls: string[];
  model: ManifestModel | null;
  voiceSampleUrl: string | null;
  audio: ManifestAudio[];
  /** Equippable items: slot, fit, inventory size, mount points, fits per body type. */
  gear: ManifestGear | null;
}

export interface ManifestEntity {
  id: string;
  name: string;
  kind: string;
  description: string;
  parentId: string | null;
  portraitUrl: string | null;
  /** Visual canon paragraph, when the entity has one. */
  appearance: string | null;
  /** Lore and profile fields (text, numbers, tags). URLs are never here. */
  fields: Record<string, string | number | boolean | string[]>;
  /** null when the caller's access does not include assets. */
  assets: ManifestEntityAssets | null;
  contributors: Array<{ uid: string; credit: string | null }>;
  /** Where this entity stands in the asset pipeline. Always present. */
  production: ManifestProduction;
  updatedAt: string | null;
}

export interface ManifestRelation {
  sourceId: string;
  targetId: string;
  type: string;
}

export interface UniverseManifest {
  schemaVersion: number;
  version: string;
  generatedAt: string;
  universe: {
    id: string;
    name: string;
    description: string;
    imageUrl: string | null;
    creator: string | null;
    chain: string | null;
    isPrivate: boolean;
  };
  access: UniverseAccess;
  /** What you may do with this IP, and whether you have accepted it. */
  license: LicenseBlock | null;
  style: {
    styleGuide: string;
    loreRules: Array<{ rule: string; type: string }>;
    negativePrompts: string[];
    referenceImageUrls: string[];
    canonStylePackEntityId: string | null;
  };
  entities: ManifestEntity[];
  relations: ManifestRelation[];
  truncated: boolean;
}

const str = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 ? v : null);
const isUrl = (v: unknown) => typeof v === 'string' && /^(https?|ipfs|ar):\/\//i.test(v);

function fieldsOf(metadata: Record<string, unknown>) {
  const out: ManifestEntity['fields'] = {};
  for (const [key, value] of Object.entries(metadata)) {
    if (NON_FIELD_KEYS.has(key) || key.startsWith('pipeline')) continue;
    if (typeof value === 'string') {
      if (value.length === 0 || isUrl(value)) continue;
      out[key] = value.slice(0, 4000);
    } else if (typeof value === 'number' && Number.isFinite(value)) {
      out[key] = value;
    } else if (typeof value === 'boolean') {
      out[key] = value;
    } else if (Array.isArray(value) && value.every((x) => typeof x === 'string')) {
      const list = (value as string[]).filter((x) => !isUrl(x)).slice(0, 50);
      if (list.length) out[key] = list;
    }
  }
  return out;
}

function modelOf(m: Record<string, any>): ManifestModel | null {
  const puppet = (m.puppet ?? null) as Record<string, any> | null;
  const model3d = (m.model3d ?? null) as Record<string, any> | null;
  const riggedGlbUrl = str(puppet?.riggedModelUrl);
  const staticGlbUrl = str(puppet?.modelUrl) ?? str(model3d?.glbUrl) ?? str(m.modelUrl);
  const glbUrl = riggedGlbUrl ?? staticGlbUrl;
  const alternates = Array.isArray(m.alternateModels)
    ? (m.alternateModels as Array<Record<string, unknown>>)
        .filter((a) => str(a?.glbUrl))
        .map((a) => ({
          glbUrl: String(a.glbUrl),
          label: str(a.label),
          contributor: str(a.contributor),
        }))
    : [];
  if (!glbUrl) {
    return alternates.length
      ? {
          glbUrl: alternates[0].glbUrl,
          webGlbUrl: null,
          rigged: false,
          rigType: null,
          riggedGlbUrl: null,
          staticGlbUrl: alternates[0].glbUrl,
          thumbnailUrl: null,
          turntableUrl: null,
          usdzUrl: str(m.usdzUrl),
          provider: 'community',
          animations: [],
          alternates: alternates.slice(1),
        }
      : null;
  }
  const webGlbUrl = riggedGlbUrl
    ? str(puppet?.webRiggedModelUrl)
    : (str(puppet?.webModelUrl) ?? str(model3d?.webGlbUrl));
  const animations: ManifestAnimation[] = Array.isArray(puppet?.animations)
    ? (puppet!.animations as Array<Record<string, unknown>>)
        .filter((a) => str(a?.url))
        .map((a) => ({
          name: str(a.name) ?? String(a.preset ?? 'clip'),
          preset: String(a.preset ?? ''),
          url: String(a.url),
          webUrl: str(a.webUrl),
        }))
    : [];
  return {
    glbUrl,
    webGlbUrl,
    rigged: !!riggedGlbUrl,
    rigType: str(puppet?.rigType),
    riggedGlbUrl,
    staticGlbUrl,
    thumbnailUrl: str(puppet?.thumbnailUrl) ?? str(model3d?.thumbnailUrl),
    turntableUrl: str(model3d?.videoUrl),
    usdzUrl: str(m.usdzUrl),
    provider: str(puppet?.provider) ?? str(model3d?.provider),
    animations,
    alternates,
  };
}

function assetsOf(data: Record<string, any>): ManifestEntityAssets {
  const m = (data.metadata ?? {}) as Record<string, any>;
  const bundle = (data.referenceBundle ?? {}) as Record<string, any>;
  const references: ManifestEntityAssets['references'] = {};
  for (const slot of REFERENCE_SLOTS) {
    const urls = bundle.slots?.[slot];
    if (Array.isArray(urls) && urls.length) {
      references[slot] = urls.filter((u: unknown) => typeof u === 'string');
    }
  }
  const locks: Record<string, boolean> = {};
  for (const [k, v] of Object.entries(bundle.locks ?? {})) {
    if (typeof v === 'boolean') locks[k] = v;
  }
  const visual = (data.visualDescriptor ?? {}) as Record<string, any>;
  const visualReferenceUrls = Array.isArray(visual.referenceAssets)
    ? visual.referenceAssets
        .map((a: Record<string, unknown>) => a?.mediaUrl)
        .filter((u: unknown): u is string => typeof u === 'string')
    : [];
  const audio: ManifestAudio[] = Array.isArray(m.gameAudio)
    ? (m.gameAudio as Array<Record<string, unknown>>)
        .filter((a) => str(a?.url))
        .map((a) => ({ url: String(a.url), role: str(a.role) ?? 'sfx', title: str(a.title) }))
    : [];
  return {
    references,
    locks,
    visualReferenceUrls,
    model: modelOf(m),
    voiceSampleUrl: str(m.voiceSampleUrl),
    audio,
    gear: parseGear(m),
  };
}

export function isEntityVisible(data: Record<string, unknown>): boolean {
  if (LIKENESS_KINDS.includes(data.kind as never)) return false;
  if (data.isHidden === true || data.hidden === true) return false;
  const status = typeof data.moderationStatus === 'string' ? data.moderationStatus : '';
  return !HIDDEN_ENTITY_STATUSES.has(status);
}

export function toManifestEntity(
  id: string,
  data: Record<string, any>,
  includeAssets: boolean,
  pending?: PendingWork
): ManifestEntity {
  const metadata = (data.metadata ?? {}) as Record<string, unknown>;
  const contributors = Array.isArray(metadata.contributors)
    ? (metadata.contributors as Array<Record<string, unknown>>)
        .filter((c) => str(c?.uid))
        .map((c) => ({ uid: String(c.uid), credit: str(c.credit) }))
    : [];
  return {
    id,
    name: String(data.name ?? ''),
    kind: String(data.kind ?? ''),
    description: String(data.description ?? ''),
    parentId: str(data.parentId),
    portraitUrl: str(data.imageUrl),
    appearance: str(data.visualDescriptor?.canonicalDescription),
    fields: fieldsOf(metadata),
    assets: includeAssets ? assetsOf(data) : null,
    contributors,
    production: productionOf(data, pending),
    updatedAt: toDate(data.updatedAt)?.toISOString() ?? null,
  };
}

export interface BuildManifestInput {
  universeId: string;
  universe: Record<string, unknown>;
  access: UniverseAccess;
  entities: Array<{ id: string; data: Record<string, any> }>;
  relations: Array<Record<string, unknown>>;
  genConfig: Record<string, unknown> | null;
  kinds?: string[];
  includeAssets?: boolean;
  truncated?: boolean;
  license?: LicenseBlock | null;
  /** Pending submissions the caller may see, by entity id. */
  pending?: Map<string, PendingWork>;
  now?: Date;
}

export function buildManifest(input: BuildManifestInput): UniverseManifest {
  const withAssets =
    input.access.canReadAssets &&
    input.includeAssets !== false &&
    input.license?.assetsWithheld !== true;
  const kindFilter = input.kinds?.length ? new Set(input.kinds) : null;
  const entities = input.entities
    .filter((e) => isEntityVisible(e.data))
    .filter((e) => !kindFilter || kindFilter.has(String(e.data.kind)))
    .map((e) => toManifestEntity(e.id, e.data, withAssets, input.pending?.get(e.id)))
    .sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name));
  const ids = new Set(entities.map((e) => e.id));
  const relations = input.relations
    .map((r) => ({
      sourceId: String(r.sourceId ?? ''),
      targetId: String(r.targetId ?? ''),
      type: String(r.type ?? ''),
    }))
    .filter((r) => ids.has(r.sourceId) && ids.has(r.targetId))
    .sort(
      (a, b) =>
        a.sourceId.localeCompare(b.sourceId) ||
        a.targetId.localeCompare(b.targetId) ||
        a.type.localeCompare(b.type)
    );

  const u = input.universe;
  const g = input.genConfig ?? {};
  const style = {
    styleGuide: typeof g.styleGuide === 'string' ? g.styleGuide : '',
    loreRules: Array.isArray(g.loreRules)
      ? (g.loreRules as Array<Record<string, unknown>>)
          .filter((r) => typeof r?.rule === 'string')
          .map((r) => ({ rule: String(r.rule), type: String(r.type ?? 'DO') }))
      : [],
    negativePrompts: Array.isArray(g.negativePrompts)
      ? (g.negativePrompts as unknown[]).filter((x): x is string => typeof x === 'string')
      : [],
    referenceImageUrls:
      withAssets && Array.isArray(g.referenceImageUrls)
        ? (g.referenceImageUrls as unknown[]).filter((x): x is string => typeof x === 'string')
        : [],
    canonStylePackEntityId: str(u.canonStylePackEntityId),
  };
  const universe = {
    id: input.universeId,
    name: String(u.name ?? ''),
    description: String(u.description ?? ''),
    imageUrl: str(u.image_url) ?? str(u.imageUrl),
    creator: str(u.creator),
    chain: str(u.chainNamespace),
    isPrivate: u.isPrivate === true,
  };
  const truncated = input.truncated === true;
  const version = createHash('sha256')
    .update(
      JSON.stringify({
        s: MANIFEST_SCHEMA_VERSION,
        universe,
        style,
        entities,
        relations,
        truncated,
        withAssets,
        termsId: input.license?.termsId ?? null,
      })
    )
    .digest('hex')
    .slice(0, 16);

  return {
    schemaVersion: MANIFEST_SCHEMA_VERSION,
    version,
    generatedAt: (input.now ?? new Date()).toISOString(),
    universe,
    access: input.access,
    license: input.license ?? null,
    style,
    entities,
    relations,
    truncated,
  };
}

/** Who is asking, for which pending submissions they may see. */
export interface PendingViewer {
  id: string;
  /** Owners see everything waiting in review; others only their own. */
  seesAll: boolean;
}

/**
 * Pending submissions, so production can say `in_review` instead of `missing`.
 * Best effort: a failed read leaves everything as it is stored.
 */
async function loadPending(
  universeId: string,
  viewer: PendingViewer | undefined,
  entityId?: string
): Promise<Map<string, PendingWork>> {
  if (!viewer) return new Map();
  try {
    let q = requireDb()
      .collection('universeApiSubmissions')
      .where('universeId', '==', universeId)
      .where('status', '==', 'pending');
    if (entityId) q = q.where('entityId', '==', entityId);
    if (!viewer.seesAll) q = q.where('submitter', '==', viewer.id);
    const snap = await q.limit(2000).get();
    return groupPending(snap.docs.map((d) => d.data()));
  } catch {
    return new Map();
  }
}

function requireDb() {
  if (!db) throw new UniverseApiError('INTERNAL_SERVER_ERROR', 'Firebase is not configured');
  return db;
}

export async function loadManifest(args: {
  universeId: string;
  universe: Record<string, unknown>;
  access: UniverseAccess;
  kinds?: string[];
  includeAssets?: boolean;
  license?: LicenseBlock | null;
  viewer?: PendingViewer;
}): Promise<UniverseManifest> {
  const firestore = requireDb();
  const [entitySnap, relationSnap, genDoc, pending] = await Promise.all([
    firestore
      .collection('entities')
      .where('universeAddress', '==', args.universeId)
      .limit(MANIFEST_ENTITY_LIMIT + 1)
      .get(),
    firestore
      .collection('entityRelations')
      .where('universeAddress', '==', args.universeId)
      .limit(5000)
      .get(),
    firestore.collection('universeGenConfigs').doc(args.universeId).get(),
    loadPending(args.universeId, args.viewer),
  ]);
  const docs = entitySnap.docs.slice(0, MANIFEST_ENTITY_LIMIT);
  return buildManifest({
    universeId: args.universeId,
    universe: args.universe,
    access: args.access,
    entities: docs.map((d) => ({ id: d.id, data: d.data() as Record<string, any> })),
    relations: relationSnap.docs.map((d) => d.data() as Record<string, unknown>),
    genConfig: genDoc.exists ? ((genDoc.data() ?? null) as Record<string, unknown> | null) : null,
    kinds: args.kinds,
    includeAssets: args.includeAssets,
    license: args.license,
    pending,
    truncated: entitySnap.docs.length > MANIFEST_ENTITY_LIMIT,
  });
}

export async function loadManifestEntity(args: {
  universeId: string;
  entityId: string;
  access: UniverseAccess;
  license?: LicenseBlock | null;
  viewer?: PendingViewer;
}): Promise<ManifestEntity> {
  const [doc, pending] = await Promise.all([
    requireDb().collection('entities').doc(args.entityId).get(),
    loadPending(args.universeId, args.viewer, args.entityId),
  ]);
  const data = (doc.data() ?? {}) as Record<string, any>;
  if (!doc.exists || data.universeAddress !== args.universeId || !isEntityVisible(data)) {
    throw new UniverseApiError('NOT_FOUND', 'Entity not found in this universe');
  }
  return toManifestEntity(
    doc.id,
    data,
    args.access.canReadAssets && args.license?.assetsWithheld !== true,
    pending.get(doc.id)
  );
}
