/**
 * Who may read or contribute to a universe through the universe API.
 *
 * Four ways in, checked strongest first:
 *   owner    creator, Safe signer, or platform admin (isUniverseAdmin)
 *   team     active universeTeamMembers row
 *   grant    owner-issued universeApiGrants row (per wallet, optional expiry)
 *   license  ACTIVE contentDeals row (LICENSE or BUY) for this universe
 *   public   universe is not private and the owner left publicRead on
 *
 * `decideAccess` is the pure rule table; `resolveUniverseAccess` loads the
 * facts. A private universe answers NOT_FOUND to callers with no access, the
 * same as `universes.get`, so the API cannot be used to probe for it.
 */
import { db } from '../../lib/firebase';
import { isUniverseAdmin } from '../../lib/universe-admin';
import { isEvmAddress, normalizeUniverseId } from '../../lib/universe-id';
import { UniverseApiError } from './errors';

export type AccessLevel = 'owner' | 'team' | 'grant' | 'license' | 'public' | 'none';

export const GRANT_PERMISSIONS = ['read', 'submit'] as const;
export type GrantPermission = (typeof GRANT_PERMISSIONS)[number];

/** Owner-controlled switches, stored on the universe doc as `gameApi`. */
export interface UniverseApiSettings {
  /** Public universes are readable (text + portraits) by any API key. Default true. */
  publicRead: boolean;
  /** Public readers also get 3D models, reference sheets, and audio. Default false. */
  publicAssets: boolean;
  /** Anyone who can read may submit for review, not just team and granted wallets. Default false. */
  openSubmissions: boolean;
}

export const DEFAULT_SETTINGS: UniverseApiSettings = {
  publicRead: true,
  publicAssets: false,
  openSubmissions: false,
};

export function readSettings(universe: Record<string, unknown> | null | undefined) {
  const raw = (universe?.gameApi ?? {}) as Partial<Record<keyof UniverseApiSettings, unknown>>;
  return {
    publicRead: typeof raw.publicRead === 'boolean' ? raw.publicRead : DEFAULT_SETTINGS.publicRead,
    publicAssets:
      typeof raw.publicAssets === 'boolean' ? raw.publicAssets : DEFAULT_SETTINGS.publicAssets,
    openSubmissions:
      typeof raw.openSubmissions === 'boolean'
        ? raw.openSubmissions
        : DEFAULT_SETTINGS.openSubmissions,
  } satisfies UniverseApiSettings;
}

export interface GrantFact {
  status: string;
  permissions: string[];
  expiresAt: Date | null;
  /** Owner-set usage terms, as stored. Parsed by terms.ts. */
  terms?: unknown;
}

export interface LicenseFact {
  dealType: string;
  endTime: Date | null;
  dealId?: string | null;
  offerId?: string | null;
  /** Usage terms frozen on the deal at purchase. Parsed by terms.ts. */
  terms?: unknown;
}

export interface AccessFacts {
  exists: boolean;
  isHidden: boolean;
  isPrivate: boolean;
  isAdmin: boolean;
  isTeam: boolean;
  grant: GrantFact | null;
  license: LicenseFact | null;
  settings: UniverseApiSettings;
  now: Date;
}

export interface UniverseAccess {
  level: AccessLevel;
  canRead: boolean;
  /** 3D models, rigs, animation clips, reference sheets, audio. */
  canReadAssets: boolean;
  canSubmit: boolean;
  /** Approve submissions, manage grants and settings. Owner only. */
  canManage: boolean;
  /** When the grant or license that gives this access runs out, if it does. */
  expiresAt: string | null;
}

const NONE: UniverseAccess = {
  level: 'none',
  canRead: false,
  canReadAssets: false,
  canSubmit: false,
  canManage: false,
  expiresAt: null,
};

function live(expiresAt: Date | null, now: Date): boolean {
  return expiresAt === null || expiresAt.getTime() > now.getTime();
}

export function grantIsLive(grant: GrantFact | null, now: Date): grant is GrantFact {
  return !!grant && grant.status === 'active' && live(grant.expiresAt, now);
}

export function licenseIsLive(license: LicenseFact | null, now: Date): license is LicenseFact {
  if (!license) return false;
  if (license.dealType === 'BUY') return true;
  return license.dealType === 'LICENSE' && live(license.endTime, now);
}

export function decideAccess(f: AccessFacts): UniverseAccess {
  if (!f.exists) return NONE;
  if (f.isAdmin) {
    return {
      level: 'owner',
      canRead: true,
      canReadAssets: true,
      canSubmit: true,
      canManage: true,
      expiresAt: null,
    };
  }
  // Moderation takedown beats every grant and license.
  if (f.isHidden) return NONE;

  if (f.isTeam) {
    return { ...NONE, level: 'team', canRead: true, canReadAssets: true, canSubmit: true };
  }
  if (grantIsLive(f.grant, f.now)) {
    return {
      ...NONE,
      level: 'grant',
      canRead: true,
      canReadAssets: true,
      canSubmit: f.grant.permissions.includes('submit'),
      expiresAt: f.grant.expiresAt?.toISOString() ?? null,
    };
  }
  if (licenseIsLive(f.license, f.now)) {
    return {
      ...NONE,
      level: 'license',
      canRead: true,
      canReadAssets: true,
      canSubmit: f.settings.openSubmissions && !f.isPrivate,
      expiresAt: f.license.dealType === 'BUY' ? null : (f.license.endTime?.toISOString() ?? null),
    };
  }
  if (f.isPrivate || !f.settings.publicRead) return NONE;
  return {
    ...NONE,
    level: 'public',
    canRead: true,
    canReadAssets: f.settings.publicAssets,
    canSubmit: f.settings.openSubmissions,
  };
}

// ── Loading ────────────────────────────────────────────────────────────

export interface Caller {
  uid: string;
  address?: string | null;
}

/** The identity used for ownership, team, grant, and license lookups. */
export function callerId(user: Caller): string {
  const raw = user.address || user.uid;
  return isEvmAddress(raw) ? raw.toLowerCase() : raw;
}

export function normalizeWallet(addr: string): string {
  const trimmed = addr.trim();
  return isEvmAddress(trimmed) ? trimmed.toLowerCase() : trimmed;
}

export function grantDocId(universeId: string, wallet: string): string {
  return `${normalizeUniverseId(universeId)}__${normalizeWallet(wallet)}`;
}

export function toDate(value: unknown): Date | null {
  if (!value) return null;
  if (value instanceof Date) return value;
  if (typeof value === 'object' && value && 'toDate' in value) {
    const fn = (value as { toDate?: () => Date }).toDate;
    if (typeof fn === 'function') return fn.call(value);
  }
  if (typeof value === 'string' || typeof value === 'number') {
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  return null;
}

function requireDb() {
  if (!db) throw new UniverseApiError('INTERNAL_SERVER_ERROR', 'Firebase is not configured');
  return db;
}

async function loadLicense(universeId: string, caller: string, now: Date) {
  const firestore = requireDb();
  const snap = await firestore
    .collection('contentDeals')
    .where('universeId', '==', universeId)
    .where('buyerUid', '==', caller)
    .where('offerKind', '==', 'universe_api')
    .where('status', '==', 'ACTIVE')
    .limit(50)
    .get();
  let best: LicenseFact | null = null;
  for (const doc of snap.docs) {
    const data = doc.data();
    // Only universe-wide licenses bought through universeApi.buyLicense count.
    // A deal for a single piece of content (contentLicensing) licenses that
    // piece, not the universe's models and characters.
    if (data.offerKind !== 'universe_api') continue;
    const fact: LicenseFact = {
      dealType: String(data.dealType ?? ''),
      endTime: toDate(data.endTime),
      dealId: doc.id,
      offerId: typeof data.offerId === 'string' ? data.offerId : null,
      terms: data.terms ?? null,
    };
    if (!licenseIsLive(fact, now)) continue;
    if (fact.dealType === 'BUY') {
      best = fact;
      break;
    }
    if (!best || (fact.endTime && best.endTime && fact.endTime > best.endTime)) best = fact;
  }
  return best;
}

export interface ResolvedUniverse {
  id: string;
  data: Record<string, unknown>;
  access: UniverseAccess;
  settings: UniverseApiSettings;
  /** The grant or license behind `access`, for working out usage terms. */
  grant: GrantFact | null;
  license: LicenseFact | null;
}

/**
 * Load the universe and decide what `user` may do with it. Throws NOT_FOUND
 * when the universe does not exist or the caller has no access at all.
 */
export async function resolveUniverseAccess(
  universeIdRaw: string,
  user: Caller,
  now: Date = new Date()
): Promise<ResolvedUniverse> {
  const firestore = requireDb();
  const id = normalizeUniverseId(universeIdRaw);
  const doc = await firestore.collection('cinematicUniverses').doc(id).get();
  if (!doc.exists) throw new UniverseApiError('NOT_FOUND', 'Universe not found');
  const data = (doc.data() ?? {}) as Record<string, unknown>;
  const settings = readSettings(data);
  const caller = callerId(user);

  const isAdmin = await isUniverseAdmin(id, caller);
  let isTeam = false;
  let grant: GrantFact | null = null;
  let license: LicenseFact | null = null;

  if (!isAdmin) {
    const [teamDoc, grantDoc] = await Promise.all([
      firestore.collection('universeTeamMembers').doc(`${id}-${caller}`).get(),
      firestore.collection('universeApiGrants').doc(grantDocId(id, caller)).get(),
    ]);
    isTeam = teamDoc.exists && teamDoc.data()?.status === 'active';
    if (grantDoc.exists) {
      const g = grantDoc.data() ?? {};
      grant = {
        status: String(g.status ?? ''),
        permissions: Array.isArray(g.permissions) ? g.permissions.map(String) : [],
        expiresAt: toDate(g.expiresAt),
        terms: g.terms ?? null,
      };
    }
    if (!isTeam && !grantIsLive(grant, now)) {
      license = await loadLicense(id, caller, now);
    }
  }

  const access = decideAccess({
    exists: true,
    isHidden: data.isHidden === true,
    isPrivate: data.isPrivate === true,
    isAdmin,
    isTeam,
    grant,
    license,
    settings,
    now,
  });
  if (!access.canRead) throw new UniverseApiError('NOT_FOUND', 'Universe not found');
  return {
    id,
    data,
    access,
    settings,
    grant: access.level === 'grant' ? grant : null,
    license: access.level === 'license' ? license : null,
  };
}

/**
 * Like `resolveUniverseAccess` but never throws for "no access": returns the
 * `none` level instead, so a would-be collaborator can see how to get in.
 * Still NOT_FOUND for a missing, hidden, or private universe.
 */
export async function peekUniverseAccess(universeIdRaw: string, user: Caller) {
  try {
    return await resolveUniverseAccess(universeIdRaw, user);
  } catch (err) {
    if (!(err instanceof UniverseApiError) || err.code !== 'NOT_FOUND') throw err;
    const firestore = requireDb();
    const id = normalizeUniverseId(universeIdRaw);
    const doc = await firestore.collection('cinematicUniverses').doc(id).get();
    const data = (doc.data() ?? {}) as Record<string, unknown>;
    if (!doc.exists || data.isHidden === true || data.isPrivate === true) throw err;
    return {
      id,
      data,
      access: NONE,
      settings: readSettings(data),
      grant: null,
      license: null,
    } satisfies ResolvedUniverse;
  }
}
