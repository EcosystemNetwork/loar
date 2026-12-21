/**
 * Offchain ENS subname registry for LOAR AI agents.
 *
 * Each LOAR agent can claim a gasless subname under a parent the platform
 * controls (e.g. `<label>.agents.loar.eth`). The names live in Firestore and
 * are served to ENS clients via the CCIP-Read gateway (see routes/ens.ts +
 * LoarAgentResolver.sol) — so a whole agent fleet gets verifiable ENS
 * identities with ENSIP-26 agent endpoints, without an on-chain tx per name.
 *
 * Firestore collection: `ensAgentSubnames`, doc id = lowercased label.
 */
import { db, firebaseAvailable } from './firebase';

/** Parent name the subnames live under. Override per deployment. */
export function agentParentName(): string {
  return (process.env.ENS_AGENT_PARENT || 'agents.loar.eth').toLowerCase();
}

export interface AgentSubname {
  /** Leftmost label, e.g. "showrunner" in showrunner.agents.loar.eth. */
  label: string;
  /** Full name for display. */
  name: string;
  /** Address the name resolves to (the agent owner's Circle wallet). */
  address: string;
  /** ENSIP-26 + display text records served for this name. */
  texts: Record<string, string>;
  /** LOAR agent this name belongs to. */
  aiAgentId: string;
  ownerUid: string;
  createdAt: Date;
  updatedAt: Date;
}

const LABEL_RE = /^[a-z0-9-]{1,63}$/;

/** Labels that must never be issued as agent subnames. */
export const RESERVED_AGENT_LABELS = new Set([
  'www',
  'admin',
  'api',
  'app',
  'mcp',
  'agents',
  'agent',
  'loar',
  'eth',
  'ens',
  'resolver',
  'gateway',
  'mail',
  'email',
  'ftp',
  'ssh',
  'blog',
  'docs',
  'status',
  'support',
  'help',
  'owner',
  'root',
  'null',
  'localhost',
  'claim',
  'register',
  'cdn',
  'static',
  'assets',
]);

/** Maximum distinct subnames a single owner may hold. */
export const MAX_AGENT_SUBNAMES_PER_OWNER = 10;

/** Sliding window for new claims (updates of an owned label are exempt). */
export const AGENT_SUBNAME_CLAIM_WINDOW_MS = 60 * 60 * 1000;
export const MAX_AGENT_SUBNAME_CLAIMS_PER_WINDOW = 5;

export function normalizeLabel(label: string): string {
  return label.trim().toLowerCase();
}

export function normalizeOwnerUid(ownerUid: string): string {
  return ownerUid.trim().toLowerCase();
}

export function isReservedLabel(label: string): boolean {
  return RESERVED_AGENT_LABELS.has(normalizeLabel(label));
}

export function isValidLabel(label: string): boolean {
  return (
    LABEL_RE.test(label) &&
    !label.startsWith('-') &&
    !label.endsWith('-') &&
    !isReservedLabel(label)
  );
}

const col = () => (firebaseAvailable ? db.collection('ensAgentSubnames') : null);
const mem = new Map<string, AgentSubname>();
const claimWindows = new Map<string, number[]>();

function pruneWindow(ownerUid: string, now: number): number[] {
  const next = (claimWindows.get(ownerUid) ?? []).filter(
    (ts) => now - ts < AGENT_SUBNAME_CLAIM_WINDOW_MS
  );
  claimWindows.set(ownerUid, next);
  return next;
}

function recordClaim(ownerUid: string, now: number): void {
  const window = pruneWindow(ownerUid, now);
  window.push(now);
  claimWindows.set(ownerUid, window);
}

/** Test helper — clears the in-memory registry and claim windows. */
export function resetAgentSubnameRegistryForTests(): void {
  mem.clear();
  claimWindows.clear();
}

/** Test helper — clears claim-rate windows without dropping registered names. */
export function resetAgentSubnameClaimWindowsForTests(): void {
  claimWindows.clear();
}

/**
 * Claim/update an agent subname. Idempotent per (label): re-registering the
 * same label by the same owner updates its records; a different owner is
 * rejected so labels can't be hijacked.
 */
export async function registerAgentSubname(input: {
  label: string;
  address: string;
  aiAgentId: string;
  ownerUid: string;
  texts?: Record<string, string>;
}): Promise<AgentSubname> {
  const label = normalizeLabel(input.label);
  if (!LABEL_RE.test(label) || label.startsWith('-') || label.endsWith('-')) {
    throw new Error('Label must be 1–63 chars of a–z, 0–9, hyphen (not leading/trailing).');
  }
  if (isReservedLabel(label)) {
    throw new Error(`Label "${label}" is reserved.`);
  }

  const ownerUid = normalizeOwnerUid(input.ownerUid);

  const assertNotTaken = (existing: AgentSubname | null) => {
    if (existing && normalizeOwnerUid(existing.ownerUid) !== ownerUid) {
      throw new Error(`Subname "${label}" is already claimed.`);
    }
  };
  const assertCanClaim = (ownedCount: number) => {
    if (ownedCount >= MAX_AGENT_SUBNAMES_PER_OWNER) {
      throw new Error(
        `Owner already holds the maximum of ${MAX_AGENT_SUBNAMES_PER_OWNER} agent subnames.`
      );
    }
    if (pruneWindow(ownerUid, Date.now()).length >= MAX_AGENT_SUBNAME_CLAIMS_PER_WINDOW) {
      throw new Error('Agent subname claim rate limit exceeded. Try again later.');
    }
  };
  const buildRecord = (existing: AgentSubname | null): AgentSubname => {
    const now = new Date();
    return {
      label,
      name: `${label}.${agentParentName()}`,
      address: input.address,
      aiAgentId: input.aiAgentId,
      ownerUid,
      texts: {
        ...(input.texts ?? {}),
      },
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
  };

  const c = col();
  if (!c) {
    // No awaits between the checks and the write, so this is atomic too.
    const existing = mem.get(label) ?? null;
    assertNotTaken(existing);
    if (!existing) {
      assertCanClaim(
        [...mem.values()].filter((s) => normalizeOwnerUid(s.ownerUid) === ownerUid).length
      );
    }
    const record = buildRecord(existing);
    mem.set(label, record);
    if (!existing) recordClaim(ownerUid, Date.now());
    return record;
  }

  // Check and write in one transaction: Firestore locks the documents and the
  // owner query, so concurrent claims can neither exceed the per-owner cap nor
  // overwrite a label someone else has just taken.
  const { record, isNewClaim } = await db.runTransaction(async (tx) => {
    const ref = c.doc(label);
    const doc = await tx.get(ref);
    const existing = doc.exists ? (doc.data() as AgentSubname) : null;
    assertNotTaken(existing);
    if (!existing) {
      const owned = await tx.get(
        c.where('ownerUid', '==', ownerUid).limit(MAX_AGENT_SUBNAMES_PER_OWNER)
      );
      assertCanClaim(owned.size);
    }
    const next = buildRecord(existing);
    tx.set(ref, next, { merge: true });
    return { record: next, isNewClaim: !existing };
  });
  if (isNewClaim) recordClaim(ownerUid, Date.now());
  return record;
}

async function getAgentSubname(label: string): Promise<AgentSubname | null> {
  const l = normalizeLabel(label);
  const c = col();
  if (c) {
    const doc = await c.doc(l).get();
    return doc.exists ? (doc.data() as AgentSubname) : null;
  }
  return mem.get(l) ?? null;
}

export async function listAgentSubnamesByOwner(ownerUid: string): Promise<AgentSubname[]> {
  const normalized = normalizeOwnerUid(ownerUid);
  const c = col();
  if (c) {
    const snap = await c.where('ownerUid', '==', normalized).limit(100).get();
    return snap.docs.map((d) => d.data() as AgentSubname);
  }
  return [...mem.values()].filter((s) => normalizeOwnerUid(s.ownerUid) === normalized);
}

/**
 * Resolve a full ENS name to its subname record, if it lives under our parent.
 * Returns null for names we don't manage.
 */
export async function resolveManagedName(name: string): Promise<AgentSubname | null> {
  const lower = name.toLowerCase().replace(/\.$/, '');
  const suffix = `.${agentParentName()}`;
  if (!lower.endsWith(suffix)) return null;
  const label = lower.slice(0, -suffix.length);
  if (label.includes('.')) return null; // only direct children
  return getAgentSubname(label);
}
