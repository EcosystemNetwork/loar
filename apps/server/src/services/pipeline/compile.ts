/**
 * Load a universe's canon and compile one scene into the prompt, negative
 * prompt, seed, and reference images a generator should use.
 *
 * Reuses the same helpers the image and video routers use:
 *   - buildGenerationContext (wiki-context.ts)
 *   - composeStyle / the style-pack half of applyStyleToPrompt
 *   - resolveReferenceBundle / buildLockPromptSuffix
 *   - shot + style presets (scene-controls)
 *   - universeGenConfigs prefix, suffix, negatives, lore rules, ref images
 */
import { db } from '../../lib/firebase';
import { findOffChainNode } from '../../lib/offchain-nodes';
import { isEvmAddress, normalizeUniverseId } from '../../lib/universe-id';
import { sanitizePrompt } from '../../lib/prompt-sanitize';
import { buildGenerationContext } from '../wiki-context';
import { composeStyle, type StyleComposition } from '../style-pack';
import {
  buildLockPromptSuffix,
  resolveReferenceBundle,
} from '../../routers/entities/entities.reference-bundle';
import {
  REFERENCE_SLOTS,
  type Entity,
  type EntityVisualDescriptor,
  type ReferenceBundle,
  type ReferenceSlot,
} from '../../routers/entities/entities.types';
import {
  SHOT_PRESETS,
  STYLE_PRESETS,
  type ShotPresetId,
  type StylePresetId,
} from '../scene-controls/types';
import { PipelineError } from './errors';
import { assembleScenePrompt, type ReferenceSource, type SceneReference } from './assemble';

/** Mirrors USEFUL_METADATA in wiki-context.ts — the fields worth injecting. */
const USEFUL_METADATA: Record<string, string[]> = {
  person: ['role', 'appearance', 'abilities'],
  place: ['placeType', 'atmosphere'],
  thing: ['thingType', 'origin', 'powersAndUse'],
  faction: ['goals', 'structure'],
  species: ['physiology', 'abilities'],
  vehicle: ['vehicleType', 'capabilities'],
  technology: ['techType', 'function'],
  organization: ['goals', 'structure'],
};

const DESCRIPTOR_ROLE_TO_SLOT: Record<string, ReferenceSlot> = {
  identity: 'character',
  outfit: 'outfit',
  location: 'environment',
  prop: 'prop',
  emblem: 'style',
};

export interface CompileSceneInput {
  universeId: string;
  /** Free-text action of this shot. Required unless `nodeId` names a scene that already has a plot. */
  sceneDescription?: string;
  entityIds?: string[];
  /** offChainNodes.nodeId. Supplies plot + entity ids when the caller omits them. */
  nodeId?: number;
  stylePackEntityId?: string | null;
  moodboardEntityId?: string | null;
  styleStrength?: number;
  /** When false, skip the universe's canon style pack. Default true. */
  useCanonStyle?: boolean;
  stylePresetId?: StylePresetId | null;
  shotId?: ShotPresetId | null;
  /** Overrides the universe's stored generation seed. */
  seed?: number | null;
  /** Wallet or uid of the caller. Used to allow a style pack they created outside this universe. */
  callerUid?: string;
}

export interface CompiledLock {
  entityId: string;
  entityName: string;
  locks: string[];
  identityStrength: number;
  text: string;
}

export interface CompiledScene {
  universeId: string;
  universeName: string;
  nodeId: number | null;
  sceneDescription: string;
  prompt: string;
  negativePrompt: string | null;
  seed: number | null;
  referenceImages: SceneReference[];
  locks: CompiledLock[];
  entities: Array<{ id: string; name: string; kind: string }>;
  style: {
    stylePackEntityId: string | null;
    moodboardEntityId: string | null;
    strength: number;
    stylePrefix: string;
    presetId: string | null;
    shotId: string | null;
  };
}

export interface CompileDeps {
  loadUniverse: (id: string) => Promise<Record<string, unknown> | null>;
  loadGenConfig: (id: string) => Promise<Record<string, unknown> | null>;
  loadEntity: (id: string) => Promise<Entity | null>;
  loadNode: (
    universeId: string,
    nodeId: number
  ) => Promise<{ plot?: string; title?: string; entityIds?: string[] } | null>;
  wikiContext: (opts: {
    universeId?: string;
    entityId?: string;
    query?: string;
  }) => Promise<string | null>;
  composeStyle: (input: {
    stylePackEntityId?: string | null;
    moodboardEntityId?: string | null;
    styleStrength?: number;
    universeId?: string | null;
  }) => Promise<StyleComposition>;
  resolveBundle: (
    entityId: string
  ) => Promise<(ReferenceBundle & { locks: ReferenceBundle['locks'] }) | null>;
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function sameOwner(creator: string, callerUid: string): boolean {
  const left = isEvmAddress(creator) ? creator.toLowerCase() : creator;
  const right = isEvmAddress(callerUid) ? callerUid.toLowerCase() : callerUid;
  return left.length > 0 && left === right;
}

/**
 * A caller-supplied style pack or moodboard must belong to this universe, or
 * have been created by the caller. Otherwise compile would copy another
 * universe's prompt text and reference URLs into the response.
 */
async function assertStyleAccessible(
  deps: CompileDeps,
  entityId: string | null | undefined,
  universeId: string,
  expectedKind: 'style_pack' | 'moodboard',
  callerUid?: string
): Promise<void> {
  if (!entityId) return;
  const entity = await deps.loadEntity(entityId);
  if (!entity) throw new PipelineError('NOT_FOUND', `${expectedKind} ${entityId} not found`);
  if (entity.kind !== expectedKind) {
    throw new PipelineError('BAD_REQUEST', `Entity ${entityId} is not a ${expectedKind}`);
  }
  const home = entity.universeAddress ? normalizeUniverseId(entity.universeAddress) : '';
  if (home === universeId) return;
  if (callerUid && sameOwner(entity.creator ?? '', callerUid)) return;
  throw new PipelineError(
    'FORBIDDEN',
    `You cannot use ${expectedKind} ${entityId} from another universe`
  );
}

function asNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function knownStyle(id: unknown): StylePresetId | null {
  return typeof id === 'string' && id in STYLE_PRESETS ? (id as StylePresetId) : null;
}

function knownShot(id: unknown): ShotPresetId | null {
  return typeof id === 'string' && id in SHOT_PRESETS ? (id as ShotPresetId) : null;
}

function clip(text: string, max: number): string {
  const trimmed = text.trim();
  if (trimmed.length <= max) return trimmed;
  return `${trimmed.slice(0, max - 1)}…`;
}

function formatCast(entities: Entity[]): string {
  const lines = entities.map((entity) => {
    const parts = [`- ${entity.name} (${entity.kind})`];
    if (entity.description) parts.push(clip(entity.description, 500));
    const fields = USEFUL_METADATA[entity.kind] ?? [];
    const meta: string[] = [];
    for (const field of fields) {
      const value = entity.metadata?.[field];
      if (typeof value === 'string' && value.trim()) meta.push(`${field}: ${clip(value, 160)}`);
    }
    const visual = entity.visualDescriptor?.canonicalDescription;
    if (typeof visual === 'string' && visual.trim()) meta.push(`visual: ${clip(visual, 400)}`);
    const detail = meta.length > 0 ? ` [${meta.join('; ')}]` : '';
    return `${parts.join(': ')}${detail}`;
  });
  return `[SCENE CAST]\n${lines.join('\n')}`;
}

function bundleReferences(entity: Entity, bundle: ReferenceBundle): SceneReference[] {
  const refs: SceneReference[] = [];
  for (const slot of REFERENCE_SLOTS) {
    for (const url of bundle.slots?.[slot] ?? []) {
      if (typeof url !== 'string' || !url) continue;
      refs.push({
        url,
        role: slot,
        entityId: entity.id,
        entityName: entity.name,
        source: 'reference_bundle',
      });
    }
  }
  return refs;
}

function descriptorReferences(
  entity: Entity,
  descriptor: EntityVisualDescriptor | null
): SceneReference[] {
  if (!descriptor) return [];
  const refs: SceneReference[] = [];
  for (const asset of descriptor.referenceAssets ?? []) {
    if (!asset?.mediaUrl) continue;
    refs.push({
      url: asset.mediaUrl,
      role: DESCRIPTOR_ROLE_TO_SLOT[asset.role] ?? 'character',
      entityId: entity.id,
      entityName: entity.name,
      source: 'visual_descriptor',
    });
  }
  return refs;
}

function portraitReference(entity: Entity): SceneReference | null {
  if (!entity.imageUrl) return null;
  const role: ReferenceSlot =
    entity.kind === 'place'
      ? 'environment'
      : entity.kind === 'thing' || entity.kind === 'vehicle' || entity.kind === 'technology'
        ? 'prop'
        : entity.kind === 'style_pack' || entity.kind === 'moodboard'
          ? 'style'
          : 'character';
  return {
    url: entity.imageUrl,
    role,
    entityId: entity.id,
    entityName: entity.name,
    source: 'entity_image',
  };
}

function tagged(urls: unknown, source: ReferenceSource, role: ReferenceSlot): SceneReference[] {
  if (!Array.isArray(urls)) return [];
  return urls
    .filter((url): url is string => typeof url === 'string' && url.length > 0)
    .map((url) => ({ url, role, entityId: null, entityName: null, source }));
}

async function defaultLoadUniverse(id: string): Promise<Record<string, unknown> | null> {
  if (!db) return null;
  const doc = await db.collection('cinematicUniverses').doc(id).get();
  if (!doc.exists) return null;
  return (doc.data() ?? {}) as Record<string, unknown>;
}

async function defaultLoadGenConfig(id: string): Promise<Record<string, unknown> | null> {
  if (!db) return null;
  const doc = await db.collection('universeGenConfigs').doc(id).get();
  if (!doc.exists) return null;
  return (doc.data() ?? {}) as Record<string, unknown>;
}

async function defaultLoadEntity(id: string): Promise<Entity | null> {
  if (!db) return null;
  const doc = await db.collection('entities').doc(id).get();
  if (!doc.exists) return null;
  return { id: doc.id, ...(doc.data() as Omit<Entity, 'id'>) };
}

async function defaultLoadNode(universeId: string, nodeId: number) {
  if (!db) return null;
  const snap = await findOffChainNode(universeId, nodeId);
  if (!snap?.exists) return null;
  const data = snap.data() ?? {};
  return {
    plot: asString(data.plot),
    title: asString(data.title),
    entityIds: Array.isArray(data.entityIds)
      ? (data.entityIds.filter((id) => typeof id === 'string') as string[])
      : [],
  };
}

const defaultDeps: CompileDeps = {
  loadUniverse: defaultLoadUniverse,
  loadGenConfig: defaultLoadGenConfig,
  loadEntity: defaultLoadEntity,
  loadNode: defaultLoadNode,
  wikiContext: (opts) => buildGenerationContext(opts),
  composeStyle: (input) => composeStyle(input),
  resolveBundle: (entityId) => resolveReferenceBundle(entityId),
};

export async function compileScene(
  input: CompileSceneInput,
  deps: CompileDeps = defaultDeps
): Promise<CompiledScene> {
  const universeId = normalizeUniverseId(input.universeId);
  const universe = await deps.loadUniverse(universeId);
  if (!universe) throw new PipelineError('NOT_FOUND', 'Universe not found');

  let sceneDescription = input.sceneDescription?.trim() ?? '';
  let entityIds = input.entityIds ?? [];
  if (input.nodeId !== undefined) {
    const node = await deps.loadNode(universeId, input.nodeId);
    if (!node) throw new PipelineError('NOT_FOUND', `Scene node ${input.nodeId} not found`);
    if (!sceneDescription) sceneDescription = (node.plot || node.title || '').trim();
    if (entityIds.length === 0 && node.entityIds) entityIds = node.entityIds;
  }
  if (!sceneDescription) {
    throw new PipelineError(
      'BAD_REQUEST',
      'sceneDescription is required when the scene node has no plot'
    );
  }
  sceneDescription = sanitizePrompt(sceneDescription);
  if (!sceneDescription)
    throw new PipelineError('BAD_REQUEST', 'sceneDescription is empty after sanitization');

  if (entityIds.length > 12) {
    throw new PipelineError('BAD_REQUEST', 'At most 12 entities can be compiled into one scene');
  }

  const entities: Entity[] = [];
  for (const entityId of entityIds) {
    const entity = await deps.loadEntity(entityId);
    if (!entity) throw new PipelineError('NOT_FOUND', `Entity ${entityId} not found`);
    const owner = entity.universeAddress ? normalizeUniverseId(entity.universeAddress) : '';
    if (owner !== universeId) {
      throw new PipelineError('BAD_REQUEST', `Entity ${entityId} is not in this universe`);
    }
    entities.push(entity);
  }

  const pipeline = (universe.pipeline ?? {}) as Record<string, unknown>;
  const universeName = asString(universe.name) || 'Untitled universe';
  const description = asString(universe.description);
  const header = description
    ? `[UNIVERSE: ${universeName}]\n${clip(description, 1500)}`
    : `[UNIVERSE: ${universeName}]`;

  let wiki: string | null = null;
  if (entities.length === 1) {
    wiki = await deps.wikiContext({ entityId: entities[0].id });
  } else {
    wiki = await deps.wikiContext({ universeId, query: sceneDescription });
  }
  const cast = entities.length > 1 ? formatCast(entities) : '';
  const context = [header, wiki, cast].filter((part) => part && part.trim()).join('\n\n');

  await assertStyleAccessible(
    deps,
    input.stylePackEntityId,
    universeId,
    'style_pack',
    input.callerUid
  );
  await assertStyleAccessible(
    deps,
    input.moodboardEntityId,
    universeId,
    'moodboard',
    input.callerUid
  );

  const style = await deps.composeStyle({
    stylePackEntityId: input.stylePackEntityId ?? null,
    moodboardEntityId: input.moodboardEntityId ?? null,
    styleStrength: input.styleStrength,
    universeId: input.useCanonStyle === false ? null : universeId,
  });

  const genConfig = (await deps.loadGenConfig(universeId)) ?? {};
  const loreRules = Array.isArray(genConfig.loreRules)
    ? (genConfig.loreRules as Array<{ type?: string; rule?: string }>)
        .filter((rule) => rule && typeof rule.rule === 'string' && rule.rule.trim())
        .map((rule) => ({ type: rule.type === 'DONT' ? 'DONT' : 'DO', rule: rule.rule!.trim() }))
    : [];

  const references: SceneReference[] = [];
  const locks: CompiledLock[] = [];
  for (const entity of entities) {
    const bundle = await deps.resolveBundle(entity.id);
    if (bundle) {
      references.push(...bundleReferences(entity, bundle));
      const text = buildLockPromptSuffix(bundle);
      if (text) {
        const active = Object.entries(bundle.locks ?? {})
          .filter(([, on]) => on === true)
          .map(([name]) => name);
        locks.push({
          entityId: entity.id,
          entityName: entity.name,
          locks: active,
          identityStrength: bundle.identityStrength ?? 0.7,
          text,
        });
      }
    }
    references.push(...descriptorReferences(entity, entity.visualDescriptor ?? null));
    const portrait = portraitReference(entity);
    if (portrait) references.push(portrait);
  }
  references.push(...tagged(style.referenceImages, 'style_pack', 'style'));
  references.push(...tagged(genConfig.referenceImageUrls, 'gen_config', 'style'));

  const presetId = input.stylePresetId ?? knownStyle(pipeline.stylePreset);
  const shotId = input.shotId ?? knownShot(pipeline.shotPreset);
  const seed =
    input.seed !== undefined && input.seed !== null
      ? input.seed
      : asNumber(pipeline.generationSeed);

  const assembled = assembleScenePrompt({
    sceneDescription,
    context,
    promptPrefix: asString(genConfig.defaultPromptPrefix),
    promptSuffix: asString(genConfig.defaultPromptSuffix),
    loreRules,
    stylePrefix: style.stylePrefix,
    styleStrength: style.strength,
    negativeAddendum: style.negativeAddendum,
    negativePrompts: Array.isArray(genConfig.negativePrompts)
      ? (genConfig.negativePrompts.filter((item) => typeof item === 'string') as string[])
      : [],
    lockText: locks.map((lock) => `${lock.entityName}: ${lock.text}`).join(' '),
    stylePresetId: presetId,
    shotId,
    references,
    seed,
  });

  return {
    universeId,
    universeName,
    nodeId: input.nodeId ?? null,
    sceneDescription,
    prompt: assembled.prompt,
    negativePrompt: assembled.negativePrompt,
    seed: assembled.seed,
    referenceImages: assembled.referenceImages,
    locks,
    entities: entities.map((entity) => ({ id: entity.id, name: entity.name, kind: entity.kind })),
    style: {
      stylePackEntityId: style.appliedStylePackEntityId,
      moodboardEntityId: style.appliedMoodboardEntityId,
      strength: style.strength,
      stylePrefix: style.stylePrefix,
      presetId,
      shotId,
    },
  };
}
