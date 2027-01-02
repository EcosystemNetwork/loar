/**
 * Off-chain studio writes for the headless pipeline.
 *
 * A studio universe is a private `cinematicUniverses` document with
 * `chainNamespace: 'offchain'`. It is not minted, has no token, and does not
 * show up on the public homepage (`isPrivate: true`). Canon entities, style
 * packs, timeline scenes, and registered assets all go through the same
 * Firestore collections the web app already reads.
 */
import { createHash, randomUUID } from 'crypto';
import { FieldValue } from 'firebase-admin/firestore';
import { hashText } from '../../lib/account-id';
import { db } from '../../lib/firebase';
import { assertCanCreateUniverse } from '../universe-quota';
import { isEvmAddress, normalizeUniverseId } from '../../lib/universe-id';
import { isUniverseAdmin } from '../../lib/universe-admin';
import { assertSafeExternalUrl } from '../../lib/safe-fetch-url';
import { assertUploadSafe, UploadBlockedError } from '../../lib/upload-gate';
import {
  createEntity,
  createRelation,
  updateEntity,
} from '../../routers/entities/entities.handlers';
import { setReferenceBundle } from '../../routers/entities/entities.reference-bundle';
import {
  getVisualDescriptor,
  writeVisualDescriptor,
} from '../../routers/entities/entities.visual-descriptor';
import {
  IDENTITY_LOCKS,
  MAX_REFS_PER_SLOT,
  REFERENCE_SLOTS,
  type DescriptorReferenceRole,
  type EntityKind,
  type EntityRelationType,
  type IdentityLock,
  type ReferenceSlot,
} from '../../routers/entities/entities.types';
import type { StylePresetId, ShotPresetId } from '../scene-controls/types';
import { PipelineError } from './errors';
import {
  findOffChainNode,
  highestOffChainNodeId,
  offChainNodeDocId,
  reserveNodeIdRange,
} from '../../lib/offchain-nodes';
import { getStorageManager } from '../storage';

/** Owner id used on pipeline records: wallet addresses are lowercased, other uids kept as-is. */
export function pipelineOwnerId(uid: string): string {
  return isEvmAddress(uid) ? uid.toLowerCase() : uid;
}

/** Firestore handle, or a PipelineError if Firebase isn't configured. */
function requireDb() {
  if (!db) throw new PipelineError('INTERNAL_SERVER_ERROR', 'Firebase is not configured');
  return db;
}

/**
 * Validate a caller-supplied URL: must pass the SSRF guard (no private/internal
 * hosts) and use https. Returns the normalized URL; `label` names the field in
 * the error message.
 */
export function assertHttpsUrl(value: string, label = 'url'): string {
  let parsed: URL;
  try {
    parsed = assertSafeExternalUrl(value);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Invalid URL';
    throw new PipelineError('BAD_REQUEST', `${label}: ${message}`);
  }
  if (parsed.protocol !== 'https:') {
    throw new PipelineError('BAD_REQUEST', `${label} must be https`);
  }
  return parsed.toString();
}

/**
 * Load a universe and confirm `uid` can administer it (creator or Safe signer).
 * Throws NOT_FOUND / FORBIDDEN; returns the universe document data.
 */
export async function assertUniverseOwner(
  universeId: string,
  uid: string
): Promise<Record<string, unknown>> {
  const id = normalizeUniverseId(universeId);
  const doc = await requireDb().collection('cinematicUniverses').doc(id).get();
  if (!doc.exists) throw new PipelineError('NOT_FOUND', 'Universe not found');
  const allowed = await isUniverseAdmin(id, uid);
  if (!allowed) throw new PipelineError('FORBIDDEN', 'You do not own this universe');
  return { id: doc.id, ...(doc.data() as Record<string, unknown>) };
}

/**
 * Run `fn` at most once per (owner, op, token). The first result is stored in
 * `pipelineIdempotency` and returned unchanged on retries, so a client that
 * resends after a timeout doesn't create duplicates. No token = no dedupe.
 */
export async function withIdempotency<T>(
  ownerUid: string,
  op: string,
  token: string | undefined,
  fn: () => Promise<T>
): Promise<T> {
  if (!token) return fn();
  // Hash the key so the doc id is fixed-length and doesn't leak the token.
  const id = createHash('sha256').update(`${ownerUid}\n${op}\n${token}`).digest('hex');
  const ref = requireDb().collection('pipelineIdempotency').doc(id);
  const existing = await ref.get();
  if (existing.exists) {
    const data = existing.data() ?? {};
    if (data.ownerUid !== ownerUid) {
      throw new PipelineError('FORBIDDEN', 'Idempotency token belongs to another owner');
    }
    return data.result as T;
  }
  const result = await fn();
  await ref.set({
    ownerUid,
    op,
    createdAt: new Date().toISOString(),
    result,
  });
  return result;
}

export interface CreateStudioUniverseInput {
  name: string;
  description: string;
  channel?: string;
  generationSeed?: number;
  imageUrl?: string;
  clientToken?: string;
}

/**
 * Create a private, off-chain "studio" universe (id `studio_<uuid>`). Every
 * on-chain field is null; `pipeline` holds the channel, seed and presets.
 */
export async function createStudioUniverse(uid: string, input: CreateStudioUniverseInput) {
  const owner = pipelineOwnerId(uid);
  return withIdempotency(owner, 'createUniverse', input.clientToken, async () => {
    // Inside the callback so a replayed clientToken still returns its result.
    await assertCanCreateUniverse(uid);
    const id = `studio_${randomUUID()}`;
    const now = new Date().toISOString();
    const imageUrl = input.imageUrl ? assertHttpsUrl(input.imageUrl, 'imageUrl') : '';
    const data = {
      address: id,
      creator: owner,
      name: input.name,
      description: input.description,
      image_url: imageUrl,
      portrait_image_url: null,
      tokenAddress: null,
      governanceAddress: null,
      onChainUniverseId: null,
      mintTxHash: null,
      chainId: null,
      chainNamespace: 'offchain',
      solanaCluster: null,
      universeType: 'fun',
      isPrivate: true,
      isHidden: false,
      hasPrivateSection: false,
      isMultiSig: false,
      accessModel: 'open',
      canonStylePackEntityId: null,
      pipeline: {
        channel: input.channel ?? null,
        generationSeed: input.generationSeed ?? null,
        stylePreset: null,
        shotPreset: null,
      },
      created_at: now,
      updated_at: now,
    };
    await requireDb().collection('cinematicUniverses').doc(id).set(data);
    return {
      id,
      name: data.name,
      description: data.description,
      channel: data.pipeline.channel,
      creator: owner,
      chainNamespace: 'offchain' as const,
      universeType: 'fun' as const,
      isPrivate: true,
      generationSeed: data.pipeline.generationSeed,
      canonStylePackEntityId: null,
      createdAt: now,
    };
  });
}

/** Shape a raw universe document into the API response, tolerating missing/odd fields. */
export function summarizeUniverse(id: string, data: Record<string, unknown>) {
  const pipeline = (data.pipeline ?? {}) as Record<string, unknown>;
  return {
    id,
    name: typeof data.name === 'string' ? data.name : '',
    description: typeof data.description === 'string' ? data.description : '',
    channel: typeof pipeline.channel === 'string' ? pipeline.channel : null,
    creator: typeof data.creator === 'string' ? data.creator : '',
    chainNamespace: typeof data.chainNamespace === 'string' ? data.chainNamespace : null,
    universeType: typeof data.universeType === 'string' ? data.universeType : null,
    isPrivate: data.isPrivate === true,
    generationSeed: typeof pipeline.generationSeed === 'number' ? pipeline.generationSeed : null,
    stylePreset: typeof pipeline.stylePreset === 'string' ? pipeline.stylePreset : null,
    shotPreset: typeof pipeline.shotPreset === 'string' ? pipeline.shotPreset : null,
    canonStylePackEntityId:
      typeof data.canonStylePackEntityId === 'string' ? data.canonStylePackEntityId : null,
    imageUrl: typeof data.image_url === 'string' ? data.image_url : '',
  };
}

/** Universes created by `uid` (max 100). */
export async function listOwnedUniverses(uid: string) {
  const owner = pipelineOwnerId(uid);
  const snap = await requireDb()
    .collection('cinematicUniverses')
    .where('creator', '==', owner)
    .limit(100)
    .get();
  return snap.docs.map((doc) => summarizeUniverse(doc.id, doc.data() as Record<string, unknown>));
}

/**
 * One entity in an upsertCanon request. `clientKey` is the caller's own id for
 * it, used to link parents and relations within the same request before real
 * Firestore ids exist.
 */
export interface CanonEntityInput {
  clientKey: string;
  name: string;
  description: string;
  kind: EntityKind;
  metadata?: Record<string, unknown>;
  imageUrl?: string;
  parentClientKey?: string;
  references?: Array<{ url: string; slot?: ReferenceSlot }>;
  locks?: Partial<Record<IdentityLock, boolean>>;
  identityStrength?: number;
}

/** Art direction for a universe; saved as a `style_pack` entity plus gen config. */
export interface CanonStyleInput {
  name?: string;
  basePreset?: string;
  stylePrompt?: string;
  negativePrompt?: string;
  styleKeywords?: string[];
  referenceImageUrls?: string[];
  defaultStrength?: number;
  presetId?: StylePresetId;
  shotPresetId?: ShotPresetId;
  promptPrefix?: string;
  promptSuffix?: string;
}

export interface UpsertCanonInput {
  universeId: string;
  entities?: CanonEntityInput[];
  relations?: Array<{
    sourceClientKey: string;
    targetClientKey: string;
    type: EntityRelationType;
    description?: string;
  }>;
  style?: CanonStyleInput;
  loreRules?: Array<{ type: 'DO' | 'DONT'; rule: string }>;
  generationSeed?: number;
  clientToken?: string;
}

/** Check image and reference URLs, then group them into bundle slots. */
export function prepareEntityMedia(entity: {
  clientKey: string;
  kind: string;
  imageUrl?: string;
  references?: Array<{ url: string; slot?: ReferenceSlot }>;
  locks?: Partial<Record<IdentityLock, boolean>>;
  identityStrength?: number;
}): {
  imageUrl: string | null;
  slots: Partial<Record<ReferenceSlot, string[]>>;
  locks: Partial<Record<IdentityLock, boolean>>;
  identityStrength: number;
} {
  const slots: Partial<Record<ReferenceSlot, string[]>> = {};
  for (const ref of entity.references ?? []) {
    const url = assertHttpsUrl(ref.url, `${entity.clientKey}.references`);
    const slot = ref.slot ?? inferSlot(entity.kind);
    const list = slots[slot] ?? [];
    if (!list.includes(url) && list.length < MAX_REFS_PER_SLOT) list.push(url);
    slots[slot] = list;
  }
  const imageUrl = entity.imageUrl
    ? assertHttpsUrl(entity.imageUrl, `${entity.clientKey}.imageUrl`)
    : (Object.values(slots).flat()[0] ?? null);
  const locks: Partial<Record<IdentityLock, boolean>> = {};
  for (const lock of IDENTITY_LOCKS) {
    if (entity.locks?.[lock] === true) locks[lock] = true;
  }
  return {
    imageUrl,
    slots,
    locks,
    identityStrength: entity.identityStrength ?? 0.85,
  };
}

/** Default reference slot for an entity kind (places → environment, items → prop, ...). */
function inferSlot(kind: string): ReferenceSlot {
  if (kind === 'place') return 'environment';
  if (kind === 'thing' || kind === 'vehicle' || kind === 'technology') return 'prop';
  if (kind === 'style_pack' || kind === 'moodboard') return 'style';
  return 'character';
}

/**
 * Write a universe's canon in one call: entities (with reference images and
 * identity locks), parent links, relations, the style pack, lore rules and the
 * generation seed. Partial failures don't abort the batch: each entity and
 * relation row carries its own `error` so the caller can see what to retry.
 */
export async function upsertCanon(uid: string, input: UpsertCanonInput) {
  const owner = pipelineOwnerId(uid);
  const universeId = normalizeUniverseId(input.universeId);
  await assertUniverseOwner(universeId, uid);

  return withIdempotency(owner, `upsertCanon:${universeId}`, input.clientToken, async () => {
    const entities: Array<{
      clientKey: string;
      id?: string;
      name: string;
      kind: string;
      error?: string;
    }> = [];
    const idByKey = new Map<string, string>();

    // Pass 1: create every entity and remember clientKey → Firestore id.
    for (const entity of input.entities ?? []) {
      let createdId: string | undefined;
      try {
        // Validate every URL before the Firestore write. A later bad URL
        // used to leave an entity behind with no id in the error row, so a
        // retry created a duplicate.
        const media = prepareEntityMedia(entity);
        const created = await createEntity(
          {
            name: entity.name,
            description: entity.description,
            kind: entity.kind,
            universeAddress: universeId,
            imageUrl: media.imageUrl,
            metadata: { ...(entity.metadata ?? {}), pipelineClientKey: entity.clientKey },
            monetized: false,
          },
          uid
        );
        createdId = created.id;
        idByKey.set(entity.clientKey, created.id);

        if (entity.references?.length || entity.locks) {
          await setReferenceBundle(created.id, {
            slots: media.slots,
            locks: media.locks,
            identityStrength: media.identityStrength,
          });
        }

        entities.push({
          clientKey: entity.clientKey,
          id: created.id,
          name: entity.name,
          kind: entity.kind,
        });
      } catch (err) {
        entities.push({
          clientKey: entity.clientKey,
          id: createdId,
          name: entity.name,
          kind: entity.kind,
          error: err instanceof Error ? err.message : 'Failed to create entity',
        });
      }
    }

    // Pass 2: now that all ids exist, link children to their parents.
    for (const entity of input.entities ?? []) {
      if (!entity.parentClientKey) continue;
      const id = idByKey.get(entity.clientKey);
      const parentId = idByKey.get(entity.parentClientKey);
      const row = entities.find((item) => item.clientKey === entity.clientKey);
      if (!id || !parentId) {
        if (row && !row.error) row.error = `Unknown parentClientKey ${entity.parentClientKey}`;
        continue;
      }
      try {
        await updateEntity(id, { parentId });
      } catch (err) {
        if (row) row.error = err instanceof Error ? err.message : 'Failed to set parent';
      }
    }

    // Pass 3: relations, which may only reference entities from this request.
    const relations: Array<{ sourceId?: string; targetId?: string; type: string; error?: string }> =
      [];
    for (const relation of input.relations ?? []) {
      const sourceId = idByKey.get(relation.sourceClientKey);
      const targetId = idByKey.get(relation.targetClientKey);
      if (!sourceId || !targetId) {
        relations.push({
          type: relation.type,
          error: 'sourceClientKey and targetClientKey must match entities in this request',
        });
        continue;
      }
      try {
        const created = await createRelation(
          sourceId,
          targetId,
          relation.type,
          relation.description ?? '',
          uid
        );
        relations.push({
          sourceId: created.sourceId,
          targetId: created.targetId,
          type: created.type,
        });
      } catch (err) {
        relations.push({
          sourceId,
          targetId,
          type: relation.type,
          error: err instanceof Error ? err.message : 'Failed to create relation',
        });
      }
    }

    // Style: create the style_pack entity, point the universe at it, and copy
    // the prompt settings into universeGenConfigs, which generation reads.
    let stylePackEntityId: string | null = null;
    let styleError: string | undefined;
    if (input.style) {
      try {
        const referenceImages = (input.style.referenceImageUrls ?? []).map((url) => ({
          url: assertHttpsUrl(url, 'style.referenceImageUrls'),
        }));
        const created = await createEntity(
          {
            name: input.style.name || `${input.style.basePreset || 'House'} style`,
            description:
              input.style.stylePrompt || input.style.basePreset || 'Channel art direction',
            kind: 'style_pack',
            universeAddress: universeId,
            metadata: {
              basePreset: input.style.basePreset,
              stylePrompt: input.style.stylePrompt,
              negativePrompt: input.style.negativePrompt,
              styleKeywords: input.style.styleKeywords,
              referenceImages,
              defaultStrength: input.style.defaultStrength ?? 0.7,
            },
            monetized: false,
          },
          uid
        );
        stylePackEntityId = created.id;
        const patch: Record<string, unknown> = {
          canonStylePackEntityId: created.id,
          canonStylePackUpdatedAt: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        };
        const pipelinePatch: Record<string, unknown> = {};
        if (input.style.presetId) pipelinePatch.stylePreset = input.style.presetId;
        if (input.style.shotPresetId) pipelinePatch.shotPreset = input.style.shotPresetId;
        if (Object.keys(pipelinePatch).length > 0) {
          const current = await requireDb().collection('cinematicUniverses').doc(universeId).get();
          const prev = ((current.data()?.pipeline ?? {}) as Record<string, unknown>) || {};
          patch.pipeline = { ...prev, ...pipelinePatch };
        }
        await requireDb().collection('cinematicUniverses').doc(universeId).update(patch);

        const config: Record<string, unknown> = {
          universeAddress: universeId,
          updatedAt: new Date().toISOString(),
        };
        if (input.style.stylePrompt) config.styleGuide = input.style.stylePrompt;
        if (input.style.negativePrompt) config.negativePrompts = [input.style.negativePrompt];
        if (input.style.promptPrefix) config.defaultPromptPrefix = input.style.promptPrefix;
        if (input.style.promptSuffix) config.defaultPromptSuffix = input.style.promptSuffix;
        if (referenceImages.length > 0)
          config.referenceImageUrls = referenceImages.map((image) => image.url);
        if (input.loreRules) config.loreRules = input.loreRules;
        await requireDb()
          .collection('universeGenConfigs')
          .doc(universeId)
          .set(config, { merge: true });
      } catch (err) {
        styleError = err instanceof Error ? err.message : 'Failed to save style';
      }
    } else if (input.loreRules) {
      // No style given, but lore rules still need to reach the gen config.
      await requireDb().collection('universeGenConfigs').doc(universeId).set(
        {
          universeAddress: universeId,
          loreRules: input.loreRules,
          updatedAt: new Date().toISOString(),
        },
        { merge: true }
      );
    }

    if (input.generationSeed !== undefined) {
      const current = await requireDb().collection('cinematicUniverses').doc(universeId).get();
      const prev = ((current.data()?.pipeline ?? {}) as Record<string, unknown>) || {};
      await requireDb()
        .collection('cinematicUniverses')
        .doc(universeId)
        .update({
          pipeline: { ...prev, generationSeed: input.generationSeed },
          updated_at: new Date().toISOString(),
        });
    }

    return { universeId, entities, relations, stylePackEntityId, styleError: styleError ?? null };
  });
}

/**
 * A universe's canon entities (max 200) with reference bundles and visual
 * descriptors flattened for API callers.
 */
export async function listCanon(universeId: string) {
  const id = normalizeUniverseId(universeId);
  const snap = await requireDb()
    .collection('entities')
    .where('universeAddress', '==', id)
    .limit(200)
    .get();
  return snap.docs.map((doc) => {
    const data = doc.data();
    const bundle = data.referenceBundle as {
      slots?: unknown;
      locks?: unknown;
      identityStrength?: number;
    } | null;
    const visual = data.visualDescriptor as {
      canonicalDescription?: string;
      referenceAssets?: Array<{ mediaUrl?: string; role?: string }>;
    } | null;
    return {
      id: doc.id,
      clientKey:
        typeof (data.metadata as { pipelineClientKey?: unknown } | undefined)?.pipelineClientKey ===
        'string'
          ? (data.metadata as { pipelineClientKey: string }).pipelineClientKey
          : null,
      name: data.name as string,
      kind: data.kind as string,
      description: (data.description as string) ?? '',
      imageUrl: (data.imageUrl as string | null) ?? null,
      metadata: (data.metadata as Record<string, unknown>) ?? {},
      parentId: (data.parentId as string | null) ?? null,
      referenceBundle: bundle
        ? {
            slots: bundle.slots ?? {},
            locks: bundle.locks ?? {},
            identityStrength: bundle.identityStrength ?? 0.7,
          }
        : null,
      visualDescription: visual?.canonicalDescription ?? null,
      visualReferenceUrls: (visual?.referenceAssets ?? [])
        .map((asset) => asset.mediaUrl)
        .filter((url): url is string => typeof url === 'string'),
    };
  });
}

/** One scan of existing nodes, then one counter write for the whole episode. */
async function reserveNodeIds(universeId: string, count: number): Promise<number> {
  const firestore = requireDb();
  const highest = await highestOffChainNodeId(universeId);
  const ref = firestore.collection('offChainNodeCounters').doc(universeId);
  return firestore.runTransaction(async (tx) => {
    const doc = await tx.get(ref);
    const counter = doc.exists ? (doc.data()?.latest as number) || 0 : 0;
    const { first, latest } = reserveNodeIdRange(counter, highest, count);
    tx.set(ref, { latest, updatedAt: new Date().toISOString() }, { merge: true });
    return first;
  });
}

/** An episode as an ordered list of scenes; each scene becomes one story node. */
export interface CreateEpisodeInput {
  universeId: string;
  title: string;
  description?: string;
  scenes: Array<{ clientKey?: string; title: string; description: string; entityIds?: string[] }>;
  clientToken?: string;
}

/**
 * Create an episode: reserve a block of node ids, write each scene as an
 * off-chain story node linked to the previous one (a straight chain), then
 * write the episode doc. Media is attached later with registerAsset.
 */
export async function createEpisode(uid: string, input: CreateEpisodeInput) {
  const owner = pipelineOwnerId(uid);
  const universeId = normalizeUniverseId(input.universeId);
  await assertUniverseOwner(universeId, uid);

  return withIdempotency(owner, `createEpisode:${universeId}`, input.clientToken, async () => {
    const episodeId = randomUUID();
    const now = new Date().toISOString();
    const scenes: Array<{
      clientKey: string | null;
      nodeId: number;
      title: string;
      entityIds: string[];
    }> = [];
    const firstNodeId = await reserveNodeIds(universeId, input.scenes.length);
    let previousNodeId = 0;

    for (let index = 0; index < input.scenes.length; index++) {
      const scene = input.scenes[index];
      const nodeId = firstNodeId + index;
      // Deterministic id so later reads are a point get, not a composite query.
      const docId = offChainNodeDocId(universeId, nodeId);
      const entityIds = scene.entityIds ?? [];
      await requireDb()
        .collection('offChainNodes')
        .doc(docId)
        .set({
          id: docId,
          universeId,
          nodeId,
          creator: owner,
          // Placeholder hash until a clip is registered for this scene.
          contentHash: hashText(''),
          plotHash: hashText(scene.description),
          videoUrl: '',
          audioUrl: null,
          stillUrls: [],
          plot: scene.description,
          title: scene.title,
          entityIds,
          pipelineEpisodeId: episodeId,
          previousNodeId,
          children: [],
          canon: true,
          createdAt: now,
          updatedAt: now,
        });
      if (previousNodeId > 0) {
        // The parent was written earlier in this same episode, at a known id.
        await requireDb()
          .collection('offChainNodes')
          .doc(offChainNodeDocId(universeId, previousNodeId))
          .update({
            children: FieldValue.arrayUnion(nodeId),
            updatedAt: now,
          });
      }
      scenes.push({ clientKey: scene.clientKey ?? null, nodeId, title: scene.title, entityIds });
      previousNodeId = nodeId;
    }

    await requireDb()
      .collection('episodes')
      .doc(episodeId)
      .set({
        id: episodeId,
        universeId,
        title: input.title,
        description: input.description ?? '',
        clips: [],
        clipCount: 0,
        creatorId: owner,
        createdAt: now,
        updatedAt: now,
        exportUrl: null,
        isCanon: false,
        canonTipNodeId: null,
        source: 'pipeline',
        scenes,
      });

    return { episodeId, universeId, title: input.title, scenes };
  });
}

/** Fetch an episode, checking that `uid` owns its universe. */
export async function getEpisodeForOwner(uid: string, episodeId: string) {
  const doc = await requireDb().collection('episodes').doc(episodeId).get();
  if (!doc.exists) throw new PipelineError('NOT_FOUND', 'Episode not found');
  const data = doc.data() ?? {};
  const universeId = typeof data.universeId === 'string' ? data.universeId : '';
  await assertUniverseOwner(universeId, uid);
  return { id: doc.id, ...data, creatorId: data.creatorId, universeId };
}

/** Episodes in a universe (max 50), owner only. */
export async function listEpisodes(uid: string, universeId: string) {
  const id = normalizeUniverseId(universeId);
  await assertUniverseOwner(id, uid);
  const snap = await requireDb()
    .collection('episodes')
    .where('universeId', '==', id)
    .limit(50)
    .get();
  return snap.docs.map((doc) => {
    const data = doc.data();
    return {
      id: doc.id,
      title: (data.title as string) ?? '',
      description: (data.description as string) ?? '',
      clipCount: (data.clipCount as number) ?? 0,
      isCanon: data.isCanon === true,
      scenes: data.scenes ?? [],
      createdAt: data.createdAt ?? null,
    };
  });
}

/** Maps a reference-bundle slot to the matching visual-descriptor role. */
const SLOT_TO_DESCRIPTOR: Record<ReferenceSlot, DescriptorReferenceRole> = {
  character: 'identity',
  outfit: 'outfit',
  prop: 'prop',
  environment: 'location',
  style: 'emblem',
};

/**
 * A generated or external file to attach: a still, clip or voice sample. Give
 * either an https `url` or the bytes in `dataBase64` (max 12MB).
 */
export interface RegisterAssetInput {
  universeId: string;
  kind: 'still' | 'clip' | 'voice';
  url?: string;
  /** Base64 file bytes. Stored via the LOAR storage stack; `url` is then ignored. */
  dataBase64?: string;
  filename?: string;
  mimeType?: string;
  title?: string;
  prompt?: string;
  model?: string;
  entityIds?: string[];
  /** Which reference slot a still is pinned into. Defaults from the entity kind. */
  referenceSlot?: ReferenceSlot;
  episodeId?: string;
  nodeId?: number;
  /** Replace the entity portrait. Default false — extra stills accumulate as references. */
  setAsPortrait?: boolean;
  clientToken?: string;
}

const MAX_PIPELINE_UPLOAD_BYTES = 12 * 1024 * 1024;

/**
 * Safety-scan bytes, store them on LOAR's storage stack and return a public
 * https URL. `operatorOwned` is for a site admin's own file (isOperatorUpload).
 */
export async function uploadPipelineBytes(
  uid: string,
  input: { dataBase64: string; filename: string; mimeType: string },
  opts: { operatorOwned?: boolean } = {}
): Promise<{ url: string; contentHash: string; bytes: number }> {
  const buffer = Buffer.from(input.dataBase64, 'base64');
  if (buffer.length === 0) throw new PipelineError('BAD_REQUEST', 'Upload is empty');
  if (buffer.length > MAX_PIPELINE_UPLOAD_BYTES) {
    throw new PipelineError(
      'BAD_REQUEST',
      'Upload exceeds 12MB. Host larger files yourself and pass an https url to registerAsset.'
    );
  }
  try {
    await assertUploadSafe({
      bytes: buffer,
      declaredMime: input.mimeType,
      filename: input.filename,
      uploaderUid: uid,
      source: 'pipeline-upload',
      operatorOwned: opts.operatorOwned,
    });
  } catch (err) {
    if (err instanceof UploadBlockedError) {
      throw new PipelineError(
        err.code === 'CSAM_BLOCKED' ? 'UNPROCESSABLE_CONTENT' : 'SERVICE_UNAVAILABLE',
        err.message
      );
    }
    throw err;
  }
  const manifest = await getStorageManager().upload(
    buffer,
    input.filename,
    input.mimeType,
    pipelineOwnerId(uid)
  );
  const url = manifest.uploads?.find(
    (item) => typeof item?.url === 'string' && item.url.startsWith('https://')
  )?.url;
  if (!url) {
    throw new PipelineError('INTERNAL_SERVER_ERROR', 'Storage did not return a public https URL');
  }
  return { url, contentHash: manifest.contentHash, bytes: buffer.length };
}

/**
 * Attach a finished asset to the universe. What happens depends on `kind`:
 * - still: added to each entity's reference bundle and visual descriptor
 *   (and becomes the portrait if asked, or if the entity has none);
 * - voice: saved as each entity's voice sample;
 * - clip/voice with a nodeId: written onto that scene node and the episode's
 *   clip list.
 * Every asset is also logged in `pipelineAssets` and added to the gallery
 * as unlisted content.
 */
export async function registerAsset(
  uid: string,
  input: RegisterAssetInput,
  opts: { operatorOwned?: boolean } = {}
) {
  const owner = pipelineOwnerId(uid);
  const universeId = normalizeUniverseId(input.universeId);
  await assertUniverseOwner(universeId, uid);
  const url = input.dataBase64
    ? (
        await uploadPipelineBytes(
          uid,
          {
            dataBase64: input.dataBase64,
            filename: input.filename || `${input.kind}.bin`,
            mimeType: input.mimeType || 'application/octet-stream',
          },
          opts
        )
      ).url
    : assertHttpsUrl(input.url ?? '', 'url');

  return withIdempotency(owner, `registerAsset:${universeId}`, input.clientToken, async () => {
    const firestore = requireDb();
    const assetId = randomUUID();
    const now = new Date().toISOString();
    const attached: string[] = [];

    if (input.kind === 'still') {
      for (const entityId of input.entityIds ?? []) {
        const ref = firestore.collection('entities').doc(entityId);
        const doc = await ref.get();
        if (!doc.exists) throw new PipelineError('NOT_FOUND', `Entity ${entityId} not found`);
        const data = doc.data() ?? {};
        const entityUniverse =
          typeof data.universeAddress === 'string' ? normalizeUniverseId(data.universeAddress) : '';
        if (entityUniverse !== universeId) {
          throw new PipelineError('BAD_REQUEST', `Entity ${entityId} is not in this universe`);
        }
        const slot = input.referenceSlot ?? inferSlot(String(data.kind ?? 'person'));
        if (!REFERENCE_SLOTS.includes(slot)) {
          throw new PipelineError('BAD_REQUEST', `Unknown reference slot ${slot}`);
        }
        const current = (data.referenceBundle ?? {}) as {
          slots?: Partial<Record<ReferenceSlot, string[]>>;
          locks?: Partial<Record<IdentityLock, boolean>>;
          identityStrength?: number;
        };
        const slots: Partial<Record<ReferenceSlot, string[]>> = { ...(current.slots ?? {}) };
        const list = [...(slots[slot] ?? [])];
        if (!list.includes(url)) list.push(url);
        // Keep only the newest references for the slot.
        slots[slot] = list.slice(-MAX_REFS_PER_SLOT);
        await setReferenceBundle(entityId, {
          slots,
          locks: current.locks ?? {},
          identityStrength: current.identityStrength ?? 0.85,
        });

        if (input.setAsPortrait || !data.imageUrl) {
          await updateEntity(entityId, { imageUrl: url });
        }

        // Pin the still into the visual descriptor too, so continuity checks
        // treat it as a creator-approved reference.
        const prior = await getVisualDescriptor(entityId);
        // Stable id derived from the URL.
        const cid = `pipe_${createHash('sha256').update(url).digest('hex').slice(0, 32)}`;
        const assets = [
          ...(prior?.referenceAssets ?? []),
          {
            cid,
            mediaUrl: url,
            role: SLOT_TO_DESCRIPTOR[slot],
            priority: 10,
            pinnedByCreator: true,
          },
        ];
        await writeVisualDescriptor(entityId, {
          canonicalDescription: prior?.canonicalDescription || String(data.description ?? ''),
          attributes: prior?.attributes ?? {},
          referenceAssets: assets,
          lastUpdatedBy: 'creator',
        });
        attached.push(entityId);
      }
    }

    if (input.kind === 'voice') {
      for (const entityId of input.entityIds ?? []) {
        const doc = await firestore.collection('entities').doc(entityId).get();
        if (!doc.exists) throw new PipelineError('NOT_FOUND', `Entity ${entityId} not found`);
        const data = doc.data() ?? {};
        const entityUniverse =
          typeof data.universeAddress === 'string' ? normalizeUniverseId(data.universeAddress) : '';
        if (entityUniverse !== universeId) {
          throw new PipelineError('BAD_REQUEST', `Entity ${entityId} is not in this universe`);
        }
        const metadata = {
          ...((data.metadata as Record<string, unknown>) ?? {}),
          voiceSampleUrl: url,
        };
        await updateEntity(entityId, { metadata });
        attached.push(entityId);
      }
    }

    // Attach to a scene node (and its episode's clip list) when nodeId is given.
    let episodePatched = false;
    if (input.nodeId !== undefined) {
      const nodeSnap = await findOffChainNode(universeId, input.nodeId);
      if (!nodeSnap?.exists) {
        throw new PipelineError('NOT_FOUND', `Scene node ${input.nodeId} not found`);
      }
      const nodeRef = nodeSnap.ref;
      const node = nodeSnap.data() ?? {};
      const nodePatch: Record<string, unknown> = { updatedAt: now };
      if (input.kind === 'clip') {
        nodePatch.videoUrl = url;
        nodePatch.contentHash = hashText(url);
      } else if (input.kind === 'voice') {
        nodePatch.audioUrl = url;
      } else {
        const stills = Array.isArray(node.stillUrls) ? [...(node.stillUrls as string[])] : [];
        if (!stills.includes(url)) stills.push(url);
        nodePatch.stillUrls = stills.slice(-12);
      }
      await nodeRef.update(nodePatch);

      // Stills stay on the node; clips and voice also update the episode timeline.
      const episodeId =
        input.episodeId ||
        (typeof node.pipelineEpisodeId === 'string' ? node.pipelineEpisodeId : '');
      if (episodeId && (input.kind === 'clip' || input.kind === 'voice')) {
        const episodeRef = firestore.collection('episodes').doc(episodeId);
        const episode = await episodeRef.get();
        if (!episode.exists) throw new PipelineError('NOT_FOUND', 'Episode not found');
        const episodeData = episode.data() ?? {};
        if (episodeData.universeId !== universeId) {
          throw new PipelineError('BAD_REQUEST', 'Episode is not in this universe');
        }
        const clips = Array.isArray(episodeData.clips) ? [...episodeData.clips] : [];
        const nodeKey = String(input.nodeId);
        const index = clips.findIndex((clip) => clip && clip.nodeId === nodeKey);
        if (input.kind === 'clip') {
          const audioUrl = typeof node.audioUrl === 'string' ? node.audioUrl : undefined;
          const next = {
            nodeId: nodeKey,
            label: input.title || (node.title as string) || '',
            videoUrl: url,
            ...(audioUrl ? { audioUrl } : {}),
            trimStart: 0,
            trimEnd: 0,
          };
          if (index >= 0) clips[index] = { ...clips[index], ...next };
          else clips.push(next);
        } else if (index >= 0) {
          clips[index] = { ...clips[index], audioUrl: url };
        }
        if (clips.length > 200) throw new PipelineError('BAD_REQUEST', 'Episode clip limit is 200');
        await episodeRef.update({ clips, clipCount: clips.length, updatedAt: now });
        episodePatched = true;
      }
    } else if (input.episodeId) {
      const episode = await firestore.collection('episodes').doc(input.episodeId).get();
      if (!episode.exists) throw new PipelineError('NOT_FOUND', 'Episode not found');
      if (episode.data()?.universeId !== universeId) {
        throw new PipelineError('BAD_REQUEST', 'Episode is not in this universe');
      }
    }

    await firestore
      .collection('pipelineAssets')
      .doc(assetId)
      .set({
        id: assetId,
        universeId,
        ownerUid: owner,
        kind: input.kind,
        url,
        title: input.title ?? '',
        prompt: input.prompt ?? '',
        model: input.model ?? 'external-pipeline',
        entityIds: attached,
        episodeId: input.episodeId ?? null,
        nodeId: input.nodeId ?? null,
        createdAt: now,
      });

    const mediaType =
      input.kind === 'still' ? 'ai-image' : input.kind === 'voice' ? 'audio' : 'ai-video';
    await firestore.collection('content').add({
      title: (input.title || input.kind).slice(0, 100),
      description: input.prompt ?? '',
      mediaUrl: url,
      thumbnailUrl: input.kind === 'still' ? url : null,
      mediaType,
      classification: 'original',
      contentStatus: 'active',
      visibility: 'unlisted',
      creatorUid: owner,
      universeId,
      entityId: attached[0] ?? null,
      generationId: assetId,
      generationModel: input.model ?? 'external-pipeline',
      tags: ['pipeline', input.kind],
      createdAt: now,
      updatedAt: now,
      views: 0,
      likes: 0,
    });

    return {
      assetId,
      universeId,
      kind: input.kind,
      url,
      entityIds: attached,
      episodeId: input.episodeId ?? null,
      nodeId: input.nodeId ?? null,
      episodeUpdated: episodePatched,
    };
  });
}

/** Delete every doc in `collection` where `field == value`, 200 at a time. */
async function deleteMatching(collection: string, field: string, value: string): Promise<number> {
  const firestore = requireDb();
  let removed = 0;
  for (;;) {
    const snap = await firestore.collection(collection).where(field, '==', value).limit(200).get();
    if (snap.empty) return removed;
    const batch = firestore.batch();
    snap.docs.forEach((doc) => batch.delete(doc.ref));
    await batch.commit();
    removed += snap.size;
    if (snap.size < 200) return removed;
  }
}

/**
 * Delete an off-chain studio universe and the canon, scenes, and assets
 * stored against it. On-chain universes are refused.
 */
export async function deleteStudioUniverse(uid: string, universeIdRaw: string) {
  const universeId = normalizeUniverseId(universeIdRaw);
  const data = await assertUniverseOwner(universeId, uid);
  if (data.chainNamespace !== 'offchain' || !universeId.startsWith('studio_')) {
    throw new PipelineError(
      'FORBIDDEN',
      'Only off-chain studio universes can be deleted through this API'
    );
  }
  const firestore = requireDb();
  const owner = pipelineOwnerId(uid);
  await deleteMatching('entities', 'universeAddress', universeId);
  await deleteMatching('entityRelations', 'universeAddress', universeId);
  await deleteMatching('offChainNodes', 'universeId', universeId);
  await deleteMatching('episodes', 'universeId', universeId);
  await deleteMatching('pipelineAssets', 'universeId', universeId);
  // Only remove gallery items this owner created; others' content is left alone.
  const content = await firestore.collection('content').where('universeId', '==', universeId).get();
  const owned = content.docs.filter((doc) => doc.data()?.creatorUid === owner);
  for (let i = 0; i < owned.length; i += 200) {
    const batch = firestore.batch();
    owned.slice(i, i + 200).forEach((doc) => batch.delete(doc.ref));
    await batch.commit();
  }
  await firestore
    .collection('offChainNodeCounters')
    .doc(universeId)
    .delete()
    .catch(() => undefined);
  await firestore
    .collection('universeGenConfigs')
    .doc(universeId)
    .delete()
    .catch(() => undefined);
  await firestore.collection('cinematicUniverses').doc(universeId).delete();
  return { id: universeId, deleted: true as const };
}
