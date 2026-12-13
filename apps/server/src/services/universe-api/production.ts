/**
 * Production status: where each entity stands in the asset pipeline, so an
 * external factory (3D Factoryline and others) knows what to make next without
 * guessing from empty fields. Computed from stored data on every read; nothing
 * here is written to the entity. See docs/factory-equipment.md.
 */

export const PRODUCTION_STAGES = ['reference', 'model', 'rig', 'gear'] as const;
export type ProductionStage = (typeof PRODUCTION_STAGES)[number];

export const STAGE_STATUSES = ['done', 'missing', 'blocked', 'in_review', 'needs_check'] as const;
export type StageStatus = (typeof STAGE_STATUSES)[number];

export const PIPELINES = ['character', 'item', 'place', 'none'] as const;
export type Pipeline = (typeof PIPELINES)[number];

/** Gear slots from the Greenwood bible (§5.5) plus `ranged`. `prop` is not a slot. */
export const GEAR_SLOTS = [
  'head',
  'torso',
  'arms',
  'hands',
  'legs',
  'feet',
  'back',
  'quiver',
  'main_hand',
  'off_hand',
  'ranged',
] as const;

/** The Tripo biped rig: 41 joints, no fingers. Every Greenwood body uses it. */
export const TRIPO_BIPED_41 = 'tripo-biped-41';

export interface StageState {
  status: StageStatus;
  /** false: nice to have, does not hold back `complete`. */
  required: boolean;
  /** Plain-English reason, e.g. "needs model first" or "rigged by tripo". */
  detail: string | null;
  /** For `blocked`: the stage that has to be done first. */
  blockedBy: ProductionStage | null;
}

export interface ProductionGear {
  slot: string;
  fit: 'rigid' | 'skinned' | null;
  /** Grid footprint [width, height] in inventory cells. */
  size: [number, number] | null;
  /** `gear`: a full gear block is stored. `catalog`: only the slot is known. */
  source: 'gear' | 'catalog';
}

export interface ProductionFactory {
  stage: string | null;
  status: string | null;
  submissionId: string | null;
  reportUrl: string | null;
  updatedAt: string | null;
}

export interface ManifestProduction {
  pipeline: Pipeline;
  stages: Partial<Record<ProductionStage, StageState>>;
  /** Required stages not done yet, in pipeline order. */
  missing: ProductionStage[];
  /** The first stage a factory can work on now (missing and not blocked), or null. */
  next: ProductionStage | null;
  /** Every required stage is done. */
  complete: boolean;
  /** Bone-name standard of the rig, when known. */
  skeleton: string | null;
  skeletonSource: 'declared' | 'inferred' | null;
  /** Equippable items only. */
  gear: ProductionGear | null;
  /** What a factory last reported, when a submission from one was approved. */
  factory: ProductionFactory | null;
}

/** What is waiting in review for one entity: submission kinds and image slots. */
export interface PendingWork {
  kinds: Set<string>;
  imageSlots: Set<string>;
}

const str = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 ? v : null);

export function pipelineFor(kind: string): Pipeline {
  if (kind === 'person') return 'character';
  if (kind === 'thing' || kind === 'vehicle') return 'item';
  if (kind === 'place') return 'place';
  return 'none';
}

function hasGlb(m: Record<string, any>): string | null {
  const alt = Array.isArray(m.alternateModels)
    ? m.alternateModels.find((a: Record<string, unknown>) => str(a?.glbUrl))
    : null;
  return (
    str(m.puppet?.riggedModelUrl) ??
    str(m.puppet?.modelUrl) ??
    str(m.model3d?.glbUrl) ??
    str(m.modelUrl) ??
    (alt ? String(alt.glbUrl) : null)
  );
}

function skeletonOf(
  m: Record<string, any>
): Pick<ManifestProduction, 'skeleton' | 'skeletonSource'> {
  const declared = str(m.puppet?.skeleton);
  if (declared) return { skeleton: declared, skeletonSource: 'declared' };
  const rigType = str(m.puppet?.rigType);
  const rigSpec = str(m.puppet?.rigSpec);
  if (str(m.puppet?.riggedModelUrl) && rigType === 'biped' && (!rigSpec || rigSpec === 'tripo')) {
    return { skeleton: TRIPO_BIPED_41, skeletonSource: 'inferred' };
  }
  return { skeleton: null, skeletonSource: null };
}

function sizeOf(v: unknown): [number, number] | null {
  if (!Array.isArray(v) || v.length !== 2) return null;
  const [w, h] = v.map(Number);
  return Number.isInteger(w) && Number.isInteger(h) && w > 0 && h > 0 && w <= 10 && h <= 10
    ? [w, h]
    : null;
}

function gearOf(m: Record<string, any>): ProductionGear | null {
  const g = m.gear as Record<string, unknown> | undefined;
  const gearSlot = str(g?.slot);
  if (gearSlot && (GEAR_SLOTS as readonly string[]).includes(gearSlot)) {
    const fit = g?.fit === 'rigid' || g?.fit === 'skinned' ? g.fit : null;
    return { slot: gearSlot, fit, size: sizeOf(g?.size), source: 'gear' };
  }
  const catalogSlot = str(m.greenwood?.slot);
  if (catalogSlot && (GEAR_SLOTS as readonly string[]).includes(catalogSlot)) {
    return { slot: catalogSlot, fit: null, size: null, source: 'catalog' };
  }
  return null;
}

function factoryOf(m: Record<string, any>): ProductionFactory | null {
  const f = m.factory;
  if (!f || typeof f !== 'object') return null;
  return {
    stage: str(f.stage),
    status: str(f.status),
    submissionId: str(f.submissionId),
    reportUrl: str(f.reportUrl),
    updatedAt: str(f.updatedAt),
  };
}

const done = (detail: string | null, required = true): StageState => ({
  status: 'done',
  required,
  detail,
  blockedBy: null,
});

function open(
  stage: ProductionStage,
  pending: PendingWork | undefined,
  required: boolean,
  detail: string | null,
  blockedBy: ProductionStage | null = null
): StageState {
  const inReview =
    (stage === 'reference' && !!pending?.imageSlots.size) ||
    (stage === 'model' && !!pending?.kinds.has('model'));
  if (inReview) {
    return {
      status: 'in_review',
      required,
      detail: 'a submission is waiting for the owner',
      blockedBy: null,
    };
  }
  if (blockedBy)
    return { status: 'blocked', required, detail: `needs ${blockedBy} first`, blockedBy };
  return { status: 'missing', required, detail, blockedBy: null };
}

/**
 * Production status for one entity. `pending` is what the caller may see
 * waiting in review for it (owners: everything; others: their own).
 */
export function productionOf(data: Record<string, any>, pending?: PendingWork): ManifestProduction {
  const m = (data.metadata ?? {}) as Record<string, any>;
  const pipeline = pipelineFor(String(data.kind ?? ''));
  const stages: ManifestProduction['stages'] = {};
  const sk = skeletonOf(m);
  const gear = pipeline === 'item' ? gearOf(m) : null;

  if (pipeline === 'character' || pipeline === 'place') {
    const sheet = data.referenceBundle?.slots?.[pipeline === 'place' ? 'environment' : 'character'];
    const hasSheet = Array.isArray(sheet) && sheet.some((u: unknown) => str(u));
    const portrait = str(data.imageUrl);
    stages.reference =
      hasSheet || portrait
        ? done(hasSheet ? 'reference sheet' : 'portrait only')
        : open('reference', pending, true, 'no portrait or reference sheet');
  }

  if (pipeline !== 'none') {
    const glb = hasGlb(m);
    const required = pipeline !== 'place';
    const provider = str(m.puppet?.provider) ?? str(m.model3d?.provider);
    stages.model = glb
      ? done(provider ? `by ${provider}` : null, required)
      : open('model', pending, required, 'no 3D model');
  }

  if (pipeline === 'character') {
    const rigged = str(m.puppet?.riggedModelUrl);
    if (rigged) {
      stages.rig = sk.skeleton
        ? done(`${str(m.puppet?.rigType) ?? 'rig'}, skeleton ${sk.skeleton}`)
        : {
            status: 'needs_check',
            required: true,
            detail: 'rigged, but the skeleton is unknown, so bone names cannot be checked',
            blockedBy: null,
          };
    } else {
      stages.rig = open(
        'rig',
        pending,
        true,
        'not rigged',
        stages.model?.status === 'done' ? null : 'model'
      );
    }
  }

  if (gear) {
    stages.gear =
      gear.source === 'gear' && gear.fit && gear.size
        ? done(`${gear.slot}, ${gear.fit}, ${gear.size[0]}x${gear.size[1]}`)
        : open(
            'gear',
            pending,
            true,
            `slot ${gear.slot} is known; fit, mounts and grid size are not`,
            stages.model?.status === 'done' ? null : 'model'
          );
  }

  const missing = PRODUCTION_STAGES.filter((s) => {
    const st = stages[s];
    return st && st.required && st.status !== 'done';
  });
  const next =
    PRODUCTION_STAGES.find((s) => {
      const st = stages[s];
      return st && (st.status === 'missing' || st.status === 'needs_check');
    }) ?? null;

  return {
    pipeline,
    stages,
    missing,
    next,
    complete: missing.length === 0,
    ...sk,
    gear,
    factory: factoryOf(m),
  };
}

/** Pending submissions grouped by entity, for productionOf. */
export function groupPending(
  submissions: Array<{ entityId?: unknown; kind?: unknown; referenceSlot?: unknown }>
): Map<string, PendingWork> {
  const out = new Map<string, PendingWork>();
  for (const s of submissions) {
    const id = str(s.entityId);
    if (!id) continue;
    const w = out.get(id) ?? { kinds: new Set<string>(), imageSlots: new Set<string>() };
    const kind = str(s.kind);
    if (kind) w.kinds.add(kind);
    if (kind === 'image') w.imageSlots.add(str(s.referenceSlot) ?? 'character');
    out.set(id, w);
  }
  return out;
}

export interface ProductionReportEntity {
  id: string;
  name: string;
  kind: string;
  updatedAt: string | null;
  production: ManifestProduction;
}

export interface ProductionReport {
  universeId: string;
  /** The manifest version this was computed from. */
  version: string;
  generatedAt: string;
  summary: {
    entities: number;
    complete: number;
    /** Per stage, how many entities are in each status. */
    stages: Record<ProductionStage, Record<StageStatus, number>>;
    /** How many entities each stage would be the next job for. */
    next: Record<ProductionStage, number>;
  };
  entities: ProductionReportEntity[];
  truncated: boolean;
}

/** The production block of every entity, with counts. Summary covers all entities; the list is filtered. */
export function productionReport(
  manifest: {
    version: string;
    generatedAt: string;
    universe: { id: string };
    truncated: boolean;
    entities: Array<{
      id: string;
      name: string;
      kind: string;
      updatedAt: string | null;
      production: ManifestProduction;
    }>;
  },
  opts: { missing?: ProductionStage[]; incompleteOnly?: boolean } = {}
): ProductionReport {
  const zero = () =>
    Object.fromEntries(STAGE_STATUSES.map((s) => [s, 0])) as Record<StageStatus, number>;
  const stages = Object.fromEntries(PRODUCTION_STAGES.map((s) => [s, zero()])) as Record<
    ProductionStage,
    Record<StageStatus, number>
  >;
  const next = Object.fromEntries(PRODUCTION_STAGES.map((s) => [s, 0])) as Record<
    ProductionStage,
    number
  >;
  let complete = 0;
  for (const e of manifest.entities) {
    const p = e.production;
    if (p.pipeline !== 'none' && p.complete) complete++;
    if (p.next) next[p.next]++;
    for (const s of PRODUCTION_STAGES) {
      const st = p.stages[s];
      if (st) stages[s][st.status]++;
    }
  }
  const want = opts.missing?.length ? new Set(opts.missing) : null;
  const entities = manifest.entities
    .filter((e) => e.production.pipeline !== 'none')
    .filter((e) => !opts.incompleteOnly || !e.production.complete)
    .filter((e) => !want || e.production.missing.some((s) => want.has(s)))
    .map((e) => ({
      id: e.id,
      name: e.name,
      kind: e.kind,
      updatedAt: e.updatedAt,
      production: e.production,
    }));
  return {
    universeId: manifest.universe.id,
    version: manifest.version,
    generatedAt: manifest.generatedAt,
    summary: {
      entities: manifest.entities.filter((e) => e.production.pipeline !== 'none').length,
      complete,
      stages,
      next,
    },
    entities,
    truncated: manifest.truncated,
  };
}
