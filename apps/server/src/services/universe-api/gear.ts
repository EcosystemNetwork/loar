/**
 * metadata.gear on equippable items: slot, fit, inventory size, mount points and
 * per-body-type fits. Read defensively: anything malformed is dropped, never
 * passed through. See docs/universe-api.md#gear.
 */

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
export type GearSlot = (typeof GEAR_SLOTS)[number];

/** The ten Greenwood base bodies. */
export const BODY_TYPES = [
  'archer-f',
  'archer-m',
  'brawler-f',
  'brawler-m',
  'rogue-f',
  'rogue-m',
  'friar-f',
  'friar-m',
  'ranger-f',
  'ranger-m',
] as const;

export interface GearMount {
  bone: string;
  /** Metres, in the bone's local space. */
  position: [number, number, number];
  /** Quaternion [x, y, z, w]. */
  rotation: [number, number, number, number];
  scale: number;
  /** false: a default from the slot table, not yet checked on a body. */
  calibrated: boolean;
}

export interface GearFit {
  status: 'pass' | 'fail';
  fittedModelUrl: string | null;
  checkedAt: string | null;
  reportUrl: string | null;
}

export interface ManifestGear {
  slot: GearSlot;
  fit: 'rigid' | 'skinned';
  /** Inventory grid footprint in cells: [width, height]. */
  size: [number, number];
  iconUrl: string | null;
  /** Body types it may be worn by; ["any"] for all. */
  bodyTypes: string[];
  skeleton: string | null;
  mounts: {
    stowed: GearMount | null;
    held: GearMount | null;
    byBodyType: Record<string, { stowed: GearMount | null; held: GearMount | null }>;
  } | null;
  /** Rigid only: the point in the model that sits in the hand, model space. */
  grip: [number, number, number] | null;
  /** Fit-check result per body type. */
  fits: Record<string, GearFit>;
}

const str = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 ? v : null);

function nums<N extends number>(v: unknown, n: N): number[] | null {
  if (!Array.isArray(v) || v.length !== n) return null;
  const out = v.map(Number);
  return out.every(Number.isFinite) ? out : null;
}

export function isGearSlot(v: unknown): v is GearSlot {
  return typeof v === 'string' && (GEAR_SLOTS as readonly string[]).includes(v);
}

function sizeOf(v: unknown): [number, number] | null {
  const s = nums(v, 2);
  if (!s) return null;
  const [w, h] = s;
  return Number.isInteger(w) && Number.isInteger(h) && w >= 1 && h >= 1 && w <= 10 && h <= 4
    ? [w, h]
    : null;
}

function mountOf(v: unknown): GearMount | null {
  const m = v as Record<string, unknown> | null;
  const bone = str(m?.bone);
  if (!bone) return null;
  const scale = Number(m?.scale ?? 1);
  return {
    bone,
    position: (nums(m?.position, 3) ?? [0, 0, 0]) as GearMount['position'],
    rotation: (nums(m?.rotation, 4) ?? [0, 0, 0, 1]) as GearMount['rotation'],
    scale: Number.isFinite(scale) && scale > 0 ? scale : 1,
    calibrated: m?.calibrated === true,
  };
}

function fitsOf(v: unknown, withUrls: boolean): Record<string, GearFit> {
  const out: Record<string, GearFit> = {};
  if (!v || typeof v !== 'object') return out;
  for (const [body, raw] of Object.entries(v as Record<string, any>)) {
    if (!(BODY_TYPES as readonly string[]).includes(body)) continue;
    if (raw?.status !== 'pass' && raw?.status !== 'fail') continue;
    out[body] = {
      status: raw.status,
      fittedModelUrl: withUrls ? str(raw.fittedModelUrl) : null,
      checkedAt: str(raw.checkedAt),
      reportUrl: withUrls ? str(raw.reportUrl) : null,
    };
  }
  return out;
}

/**
 * The stored gear block, or null when there is none or it lacks slot, fit or
 * size. `withUrls` false blanks fitted-model and report URLs.
 */
export function parseGear(metadata: Record<string, any>, withUrls = true): ManifestGear | null {
  const g = metadata?.gear as Record<string, any> | undefined;
  if (!g || typeof g !== 'object') return null;
  const slot = g.slot;
  const fit = g.fit === 'rigid' || g.fit === 'skinned' ? g.fit : null;
  const size = sizeOf(g.size);
  if (!isGearSlot(slot) || !fit || !size) return null;
  const byBodyType: NonNullable<ManifestGear['mounts']>['byBodyType'] = {};
  for (const [body, m] of Object.entries((g.mounts?.byBodyType ?? {}) as Record<string, any>)) {
    if (!(BODY_TYPES as readonly string[]).includes(body)) continue;
    byBodyType[body] = { stowed: mountOf(m?.stowed), held: mountOf(m?.held) };
  }
  const bodyTypes = Array.isArray(g.bodyTypes)
    ? g.bodyTypes.filter(
        (b: unknown): b is string =>
          b === 'any' || (BODY_TYPES as readonly string[]).includes(b as string)
      )
    : [];
  return {
    slot,
    fit,
    size,
    iconUrl: withUrls ? str(g.iconUrl) : null,
    bodyTypes: bodyTypes.length ? bodyTypes : ['any'],
    skeleton: str(g.skeleton),
    mounts:
      fit === 'rigid'
        ? { stowed: mountOf(g.mounts?.stowed), held: mountOf(g.mounts?.held), byBodyType }
        : null,
    grip: fit === 'rigid' ? ((nums(g.grip, 3) as ManifestGear['grip']) ?? null) : null,
    fits: fitsOf(g.fits, withUrls),
  };
}

/** Body types the item has to fit, expanding "any". */
export function requiredBodies(gear: ManifestGear): string[] {
  return gear.bodyTypes.includes('any') ? [...BODY_TYPES] : gear.bodyTypes;
}
