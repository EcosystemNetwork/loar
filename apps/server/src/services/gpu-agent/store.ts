/**
 * Own-GPU agents: connecting, presence, and job leasing.
 *
 * A user connects a machine by running `loar gpu start` and allowing it in the browser. The agent only ever dials
 * out: it claims jobs over HTTPS, so the machine opens no ports and never sees
 * Redis or Firestore. A job is leased only to its owner's agents, unless the
 * owner paid for a shared GPU, or let a storyboard use one: then it goes to approved hosts who opted in, and
 * the payment is settled or refunded in the transaction that ends the job.
 *
 * Collections (server-only, see firestore.rules):
 *   gpuConnects      machines waiting to be allowed, doc id = sha256(userCode)
 *   gpuAgents        connected machines, looked up by sha256(token)
 *   gpuJobs          doc id = generationId
 *
 * `activeOwner`, `pool` and `deadlineAt` exist only on live jobs and are nulled
 * when a job settles, so every query here is single-field (no composite indexes).
 */
import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto';
import {
  FieldValue,
  type DocumentReference,
  type Firestore,
  type Transaction,
} from 'firebase-admin/firestore';
import { communityEnabled } from './community';
import { GpuAgentError } from './errors';
import {
  fitsSize,
  idleReason,
  limitsOf,
  MAX_FAILURES_IN_A_ROW,
  shareDay,
  type ShareLimits,
} from './hosting';
import { createGpuMoney, type CommunityTerms } from './money';
import {
  kindOfWorkflow,
  type ImageJobParams,
  type MusicJobParams,
  type StoryboardJobParams,
  type TextJobParams,
  type VoiceJobParams,
} from './models';

export { GpuAgentError };

export const CONNECT_TTL_MS = 10 * 60_000;
export const LEASE_MS = 90_000;
/** Scanning, signing and storing a clip can outlast a normal lease. */
export const UPLOAD_LEASE_MS = 10 * 60_000;
export const ONLINE_WINDOW_MS = 2 * 60_000;
/** A job nobody finishes inside this window is failed by the sweeper. */
export const JOB_DEADLINE_MS = 2 * 60 * 60_000;
export const MAX_ATTEMPTS = 3;
export const MAX_ACTIVE_JOBS = 20;
export const MAX_AGENTS = 10;

/** Shared clips use the 3-step model: about 6x faster, so hosts earn more per hour. */
export const SHARED_WORKFLOW = 'wan22-5b-fast-t2v';

/** Cards under this much video memory get Wan 2.2 for their owner's clips only. */
export const FULL_VIDEO_VRAM_MB = 15 * 1024;
const WAN22 = new Set<string>(['wan22-5b-t2v', 'wan22-5b-i2v', SHARED_WORKFLOW]);

/** Shared Wan 2.2 clips go only to 16 GB cards; smaller ones offload and run slowly. */
export const mayShareOn = (vramMb: number | null | undefined, workflow: string) =>
  !WAN22.has(workflow) || vramMb == null || vramMb >= FULL_VIDEO_VRAM_MB;

/** Workflows an agent may run. The agent holds the graphs; we send only a name. */
export const GPU_WORKFLOWS = [
  'wan22-5b-t2v',
  'wan22-5b-i2v',
  'wan22-5b-fast-t2v',
  // Shared-GPU catalog (services/gpu-agent/models.ts).
  'flux2-klein-4b',
  'z-image-turbo',
  'wan21-1.3b-t2v',
  'ace-step-1.5',
  // Not in the studio (LOCAL_MODELS in models.ts): engines outside ComfyUI.
  'kokoro-82m',
  'chatterbox',
  'blender-storyboard',
  'qwen3.5-4b-q4',
] as const;
export type GpuWorkflow = (typeof GPU_WORKFLOWS)[number];

export interface GpuJobParams {
  prompt: string;
  negativePrompt: string;
  width: number;
  height: number;
  length: number;
  seed: number;
}

/** Params of any job: a video clip, an image, a song, a voice line, a storyboard or text. */
export type AnyJobParams =
  | GpuJobParams
  | ImageJobParams
  | MusicJobParams
  | VoiceJobParams
  | StoryboardJobParams
  | TextJobParams;

/** The host's size limit is about video; images and songs are always small enough. */
const withinLimits = (limits: ShareLimits, workflow: string, params: any) =>
  kindOfWorkflow(workflow) !== 'video' || fitsSize(limits, params);

export interface GpuAgentInfo {
  gpuName: string | null;
  vramMb: number | null;
  workflows: GpuWorkflow[];
  version: string | null;
  /** The host's own ComfyUI work is running, so only their own clips may queue. */
  busy?: boolean;
}

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const millis = (v: any): number =>
  v == null ? 0 : typeof v.toMillis === 'function' ? v.toMillis() : new Date(v).getTime();

// No 0/O/1/I/L, so a code is easy to compare or retype.
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const normalizeCode = (code: string) => code.toUpperCase().replace(/[^A-Z0-9]/g, '');

export function createGpuStore(db: Firestore) {
  const connects = db.collection('gpuConnects');
  const agents = db.collection('gpuAgents');
  const jobs = db.collection('gpuJobs');
  const generations = db.collection('videoGenerations');
  const money = createGpuMoney(db);

  /**
   * Step 1, from a machine nobody has vouched for yet. `deviceCode` stays on
   * that machine and collects the token; `userCode` goes to the browser.
   */
  async function requestConnect(name: string) {
    const deviceCode = randomBytes(32).toString('hex');
    const raw = Array.from({ length: 10 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]);
    const userCode = `${raw.slice(0, 5).join('')}-${raw.slice(5).join('')}`;
    const expiresAt = new Date(Date.now() + CONNECT_TTL_MS);
    await connects.doc(sha256(normalizeCode(userCode))).set({
      deviceHash: sha256(deviceCode),
      // Shown on the approval page, so no control or text-direction characters.
      name: name.replace(/\p{C}/gu, '').trim().slice(0, 60) || 'My GPU',
      status: 'pending',
      ownerUid: null,
      expiresAt,
    });
    return { deviceCode, userCode, expiresAt };
  }

  const isPending = (d: FirebaseFirestore.DocumentData | undefined) =>
    d?.status === 'pending' && millis(d.expiresAt) > Date.now();
  const LINK_DEAD = 'This link has expired or was already used. Start again on your computer.';

  /** What the approval page shows before the owner decides. */
  async function getConnect(userCode: string) {
    const d = (await connects.doc(sha256(normalizeCode(userCode))).get()).data();
    if (!d || !isPending(d)) throw new GpuAgentError(404, LINK_DEAD);
    return { name: d.name as string };
  }

  /** Step 2, from the browser: the signed-in user allows or refuses the machine. */
  async function decideConnect(ownerUid: string, userCode: string, allow: boolean) {
    const ref = connects.doc(sha256(normalizeCode(userCode)));
    await db.runTransaction(async (tx) => {
      const d = (await tx.get(ref)).data();
      if (!isPending(d)) throw new GpuAgentError(404, LINK_DEAD);
      if (allow) {
        const owned = await tx.get(agents.where('ownerUid', '==', ownerUid));
        if (owned.size >= MAX_AGENTS) {
          throw new GpuAgentError(
            429,
            `You can connect up to ${MAX_AGENTS} machines. Remove one first.`
          );
        }
      }
      tx.update(ref, allow ? { status: 'approved', ownerUid } : { status: 'denied' });
    });
  }

  /** Step 3, from the machine: collect the token. It is returned once. */
  async function pollConnect(
    deviceCode: string
  ): Promise<
    | { status: 'pending' | 'denied' | 'expired' }
    | { status: 'approved'; agentId: string; token: string }
  > {
    const token = `loargpu_${randomBytes(32).toString('hex')}`;
    const agentId = randomUUID();
    return db.runTransaction(async (tx) => {
      const found = await tx.get(connects.where('deviceHash', '==', sha256(deviceCode)).limit(1));
      const doc = found.docs[0];
      const d = doc?.data();
      if (!doc || !d || millis(d.expiresAt) < Date.now()) return { status: 'expired' };
      if (d.status === 'pending') return { status: 'pending' };
      tx.delete(doc.ref);
      if (d.status !== 'approved' || !d.ownerUid) return { status: 'denied' };
      tx.set(agents.doc(agentId), {
        ownerUid: d.ownerUid,
        tokenHash: sha256(token),
        name: d.name,
        shared: false,
        gpuName: null,
        vramMb: null,
        workflows: [],
        version: null,
        lastSeenAt: null,
        completedJobs: 0,
        lastRender: null,
        createdAt: new Date(),
      });
      return { status: 'approved', agentId, token };
    });
  }

  async function authenticate(token: string | null | undefined) {
    if (!token?.startsWith('loargpu_')) return null;
    const snap = await agents.where('tokenHash', '==', sha256(token)).limit(1).get();
    const doc = snap.docs[0];
    if (!doc) return null;
    const d = doc.data();
    return {
      id: doc.id,
      ownerUid: d.ownerUid as string,
      gpuName: (d.gpuName ?? null) as string | null,
      shared: d.shared === true,
      limits: limitsOf(d),
      // `busy` is from the last poll; the claim being made now says it afresh.
      idle: idleReason({ ...d, busy: false }),
    };
  }

  async function listAgents(ownerUid: string) {
    const snap = await agents.where('ownerUid', '==', ownerUid).get();
    return snap.docs.map((doc) => {
      const d = doc.data();
      const seen = millis(d.lastSeenAt);
      return {
        id: doc.id,
        name: d.name as string,
        gpuName: (d.gpuName ?? null) as string | null,
        vramMb: (d.vramMb ?? null) as number | null,
        /** "desktop-0.1.2" from the app; a bare number from the CLI or apps before 0.1.2. */
        version: (d.version ?? null) as string | null,
        workflows: (d.workflows ?? []) as GpuWorkflow[],
        online: seen > Date.now() - ONLINE_WINDOW_MS,
        shared: d.shared === true,
        limits: limitsOf(d),
        /** Why it is not taking shared clips right now, if it is shared. */
        idle: d.shared === true ? idleReason(d) : null,
        sharedDone: (d.sharedDone ?? 0) as number,
        sharedFailed: (d.sharedFailed ?? 0) as number,
        lastFailure: (d.lastFailure ?? null) as string | null,
        lastSeenAt: seen ? new Date(seen).toISOString() : null,
        completedJobs: (d.completedJobs ?? 0) as number,
        lastRender: (d.lastRender ?? null) as null | {
          renderMs: number;
          workflow: string;
          width: number;
          height: number;
          length: number;
        },
      };
    });
  }

  async function removeAgent(ownerUid: string, agentId: string) {
    const ref = agents.doc(agentId);
    const snap = await ref.get();
    if (!snap.exists || snap.data()?.ownerUid !== ownerUid) {
      throw new GpuAgentError(404, 'GPU not found');
    }
    await ref.delete();
  }

  /** True when one of the owner's machines is online (and can run `workflow`). */
  async function hasOnlineAgent(ownerUid: string, workflow?: GpuWorkflow) {
    return (await listAgents(ownerUid)).some(
      (a) => a.online && (!workflow || a.workflows.includes(workflow))
    );
  }

  /** Let approved hosts take other people's clips on this machine, or stop. */
  async function setShared(ownerUid: string, agentId: string, shared: boolean) {
    const ref = agents.doc(agentId);
    if ((await ref.get()).data()?.ownerUid !== ownerUid) {
      throw new GpuAgentError(404, 'GPU not found');
    }
    if (shared && (await money.hostStatus(ownerUid)) !== 'approved') {
      throw new GpuAgentError(403, 'Your account is not approved to share GPUs yet.');
    }
    // Turning sharing on again is also how a host restarts a GPU paused for failing.
    await ref.update({ shared, ...(shared && { failuresInARow: 0 }) });
  }

  async function setLimits(ownerUid: string, agentId: string, limits: ShareLimits) {
    const ref = agents.doc(agentId);
    if ((await ref.get()).data()?.ownerUid !== ownerUid) {
      throw new GpuAgentError(404, 'GPU not found');
    }
    await ref.update({ limits });
  }

  /** Shared clips waiting for a GPU. */
  async function waitingClips() {
    const snap = await jobs.where('pool', '==', 'community').limit(200).get();
    return snap.docs.filter((d) => d.data().status === 'queued').length;
  }

  /** Somebody else's shared GPUs that are online and taking work now, by approved owner. */
  async function onlineHosts(creatorUid: string) {
    const snap = await agents.where('shared', '==', true).get();
    const live = snap.docs
      .map((doc) => doc.data())
      .filter(
        (d) =>
          d.ownerUid !== creatorUid &&
          !idleReason(d) &&
          millis(d.lastSeenAt) > Date.now() - ONLINE_WINDOW_MS
      );
    const approved = new Map<string, boolean>();
    for (const uid of new Set(live.map((d) => d.ownerUid as string))) {
      approved.set(uid, (await money.hostStatus(uid)) === 'approved');
    }
    return live.filter((d) => approved.get(d.ownerUid));
  }

  /** True when somebody else's shared GPU is online and would take this job now. */
  async function hasOnlineHost(
    creatorUid: string,
    size: { width: number; height: number } = { width: 0, height: 0 },
    workflow: GpuWorkflow = SHARED_WORKFLOW
  ) {
    return (await onlineHosts(creatorUid)).some(
      (d) =>
        d.workflows?.includes(workflow) &&
        mayShareOn(d.vramMb, workflow) &&
        withinLimits(limitsOf(d), workflow, size)
    );
  }

  /** Models some online shared GPU can run for this creator now. */
  async function onlineWorkflows(creatorUid: string): Promise<Set<string>> {
    const hosts = await onlineHosts(creatorUid);
    return new Set(
      hosts.flatMap((d) => ((d.workflows ?? []) as string[]).filter((w) => mayShareOn(d.vramMb, w)))
    );
  }

  async function createJob(job: {
    generationId: string;
    ownerUid: string;
    workflow: GpuWorkflow;
    params: AnyJobParams;
    imageUrl?: string;
    /** GenerationJobData handed to the worker once the clip is uploaded. */
    completionData?: unknown;
    /** Set to run on someone else's shared GPU, paid from the owner's balance. */
    community?: CommunityTerms;
  }) {
    const active = await jobs.where('activeOwner', '==', job.ownerUid).get();
    if (active.size >= MAX_ACTIVE_JOBS) {
      throw new GpuAgentError(429, `You already have ${MAX_ACTIVE_JOBS} GPU clips waiting.`);
    }
    const now = Date.now();
    const record = {
      ownerUid: job.ownerUid,
      activeOwner: job.ownerUid,
      status: 'queued',
      workflow: job.workflow,
      params: job.params,
      imageUrl: job.imageUrl ?? null,
      completionData: job.completionData ? JSON.stringify(job.completionData) : null,
      attempts: 0,
      leaseId: null,
      leaseExpiresAt: null,
      agentId: null,
      community: job.community ?? null,
      pool: job.community ? 'community' : null,
      hostUid: null,
      failedHosts: [],
      createdAt: new Date(now),
      deadlineAt: new Date(now + JOB_DEADLINE_MS),
    };
    const { generationId, ownerUid, community } = job;
    await db.runTransaction(async (tx) => {
      if (community) {
        await money.assertCanAfford(tx, ownerUid, community.priceMicros);
        money.hold(tx, generationId, ownerUid, community.priceMicros);
      }
      tx.create(jobs.doc(generationId), record);
    });
  }

  /**
   * The only way a job ends. Writes only, so call it after a transaction's
   * reads. A shared clip is paid for here if it completed, and refunded if not.
   */
  function closeJob(
    tx: Transaction,
    ref: DocumentReference,
    d: FirebaseFirestore.DocumentData,
    status: 'completed' | 'failed' | 'cancelled',
    extra: Record<string, unknown> = {}
  ) {
    tx.update(ref, {
      status,
      activeOwner: null,
      pool: null,
      deadlineAt: null,
      leaseId: null,
      leaseExpiresAt: null,
      settledAt: new Date(),
      ...extra,
    });
    if (!d.community) return;
    if (status === 'completed') {
      // Songs have no size; earnings history shows a dash for them.
      const { width = null, height = null } = d.params;
      const clip = { agentId: d.agentId, renderMs: Number(extra.renderMs) || 0, width, height };
      money.settle(tx, ref.id, d.ownerUid, d.hostUid, d.community, clip);
    } else money.refundHold(tx, ref.id, d.ownerUid, d.community.priceMicros);
  }

  type ClaimingAgent = {
    ownerUid: string;
    shared: boolean;
    limits: ShareLimits;
    idle: ReturnType<typeof idleReason>;
  };

  /** Own jobs always; other people's only while sharing is on, approved and opted into. */
  async function claimable(agent: ClaimingAgent, busy: boolean, vramMb: number | null = null) {
    const byAge = (docs: FirebaseFirestore.QueryDocumentSnapshot[]) =>
      docs.sort((a, b) => millis(a.data().createdAt) - millis(b.data().createdAt));
    const own = await jobs.where('activeOwner', '==', agent.ownerUid).get();
    const mine = byAge(own.docs.filter((d) => !d.data().community));
    if (!agent.shared || agent.idle || busy || !communityEnabled()) return mine;
    if ((await money.hostStatus(agent.ownerUid)) !== 'approved') return mine;
    const pool = await jobs.where('pool', '==', 'community').limit(200).get();
    const fits = (d: FirebaseFirestore.QueryDocumentSnapshot) =>
      mayShareOn(vramMb, d.data().workflow) &&
      withinLimits(agent.limits, d.data().workflow, d.data().params);
    return [...mine, ...byAge(pool.docs.filter(fits))];
  }

  const mayRun = (agent: { ownerUid: string }, d: FirebaseFirestore.DocumentData) =>
    d.community
      ? d.pool === 'community' &&
        d.ownerUid !== agent.ownerUid &&
        !d.failedHosts.includes(agent.ownerUid)
      : d.ownerUid === agent.ownerUid;

  /** Record presence and lease the oldest runnable job, if any. */
  async function claimJob(agent: ClaimingAgent & { id: string }, info: GpuAgentInfo) {
    await agents.doc(agent.id).update({ ...info, lastSeenAt: new Date() });
    const candidates = (await claimable(agent, info.busy === true, info.vramMb)).filter(
      (d) => info.workflows.includes(d.data().workflow) && mayRun(agent, d.data())
    );

    for (const candidate of candidates) {
      const claimed = await db.runTransaction(async (tx) => {
        const jobSnap = await tx.get(candidate.ref);
        const genSnap = await tx.get(generations.doc(candidate.id));
        const d = jobSnap.data();
        if (!d || !mayRun(agent, d)) return null;
        const leaseLapsed = d.status === 'leased' && millis(d.leaseExpiresAt) < Date.now();
        if (d.status !== 'queued' && !leaseLapsed) return null;
        if (genSnap.data()?.status === 'cancelled') {
          closeJob(tx, candidate.ref, d, 'cancelled');
          return null;
        }
        // Left for the sweeper, which also fails the generation record.
        if (d.attempts >= MAX_ATTEMPTS) return null;
        const leaseId = randomUUID();
        tx.update(candidate.ref, {
          status: 'leased',
          leaseId,
          leaseExpiresAt: new Date(Date.now() + LEASE_MS),
          agentId: agent.id,
          hostUid: agent.ownerUid,
          attempts: d.attempts + 1,
          // A new GPU starts over: no panel may survive from the one before it.
          ...(d.panels && { panels: {} }),
        });
        if (genSnap.exists) tx.update(genSnap.ref, { status: 'running', progress: 0 });
        return {
          id: candidate.id,
          leaseId,
          workflow: d.workflow as GpuWorkflow,
          params: d.params as AnyJobParams,
          hasImage: Boolean(d.imageUrl),
          shared: Boolean(d.community),
        };
      });
      if (claimed) return claimed;
    }
    return null;
  }

  /** Load a job the agent currently holds. A stale lease is a 409, not a write. */
  async function getLeased(agentId: string, jobId: string, leaseId: string) {
    const snap = await jobs.doc(jobId).get();
    const d = snap.data();
    if (!d || d.status !== 'leased' || d.agentId !== agentId || d.leaseId !== leaseId) {
      throw new GpuAgentError(409, 'This job is no longer leased to this GPU.');
    }
    return d;
  }

  /** Extend a lease (never shorten it). False means stop: cancelled or lost. */
  async function heartbeat(
    agentId: string,
    jobId: string,
    leaseId: string,
    { extendMs = LEASE_MS, progress }: { extendMs?: number; progress?: number } = {}
  ) {
    const stillLeased = await db.runTransaction(async (tx) => {
      const ref = jobs.doc(jobId);
      const snap = await tx.get(ref);
      const gen = await tx.get(generations.doc(jobId));
      const d = snap.data();
      if (!d || d.status !== 'leased' || d.agentId !== agentId || d.leaseId !== leaseId) {
        return false;
      }
      if (gen.data()?.status === 'cancelled') {
        closeJob(tx, ref, d, 'cancelled');
        return false;
      }
      const until = Math.max(millis(d.leaseExpiresAt), Date.now() + extendMs);
      tx.update(ref, {
        leaseExpiresAt: new Date(until),
        // An upload that has started may finish past the deadline; otherwise the
        // sweeper could refund a clip that is about to be delivered.
        ...(extendMs > LEASE_MS && {
          deadlineAt: new Date(Math.max(millis(d.deadlineAt), until)),
        }),
        // Images and songs have no generation record, so their page reads it here.
        ...(progress !== undefined && { progress }),
      });
      if (progress !== undefined && gen.exists && gen.data()?.progress !== progress) {
        tx.update(gen.ref, { progress });
      }
      return true;
    });
    await agents.doc(agentId).update({ lastSeenAt: new Date() });
    return stillLeased;
  }

  /** Hand a job back when the owner stops the agent; it costs no attempt. */
  async function releaseJob(agentId: string, jobId: string, leaseId: string) {
    await db.runTransaction(async (tx) => {
      const ref = jobs.doc(jobId);
      const snap = await tx.get(ref);
      const gen = await tx.get(generations.doc(jobId));
      const d = snap.data();
      if (!d || d.status !== 'leased' || d.agentId !== agentId || d.leaseId !== leaseId) {
        throw new GpuAgentError(409, 'This job is no longer leased to this GPU.');
      }
      if (gen.data()?.status === 'cancelled') {
        closeJob(tx, ref, d, 'cancelled');
        return;
      }
      tx.update(ref, {
        status: 'queued',
        leaseId: null,
        leaseExpiresAt: null,
        agentId: null,
        hostUid: null,
        attempts: Math.max(0, d.attempts - 1),
      });
      if (gen.exists) tx.update(gen.ref, { status: 'queued', progress: 0 });
    });
  }

  const LOST = 'This job is no longer leased to this GPU.';

  /** Settle a leased job exactly once. Returns the job data, or throws 409. */
  async function settleLeased(
    agentId: string,
    jobId: string,
    leaseId: string,
    status: 'completed' | 'failed',
    extra: Record<string, unknown>
  ) {
    const job = await db.runTransaction(async (tx) => {
      const ref = jobs.doc(jobId);
      const d = (await tx.get(ref)).data();
      const gen = await tx.get(generations.doc(jobId));
      if (!d || d.status !== 'leased' || d.agentId !== agentId || d.leaseId !== leaseId) {
        return null;
      }
      if (gen.data()?.status === 'cancelled') {
        closeJob(tx, ref, d, 'cancelled');
        return null;
      }
      closeJob(tx, ref, d, status, extra);
      return d;
    });
    if (!job) throw new GpuAgentError(409, LOST);
    return job;
  }

  /**
   * A GPU gave up on a job. A shared clip goes back to the pool for a different
   * host while it has attempts left (`failed` is null); anything else fails.
   * `paused` is true when this failure is the one that pauses the GPU.
   */
  async function failLeased(agentId: string, jobId: string, leaseId: string, error: string) {
    const { requeued, paused } = await db.runTransaction(async (tx) => {
      const ref = jobs.doc(jobId);
      const d = (await tx.get(ref)).data();
      const gen = await tx.get(generations.doc(jobId));
      const agent = await tx.get(agents.doc(agentId));
      if (!d || d.status !== 'leased' || d.agentId !== agentId || d.leaseId !== leaseId) {
        throw new GpuAgentError(409, LOST);
      }
      const cancelled = gen.data()?.status === 'cancelled';
      if (!d.community || cancelled) return { requeued: false, paused: false };
      const inARow = (agent.data()?.failuresInARow ?? 0) + 1;
      if (agent.exists) {
        tx.update(agent.ref, {
          failuresInARow: inARow,
          sharedFailed: FieldValue.increment(1),
          lastFailure: error.slice(0, 500),
        });
      }
      const paused = agent.exists && inARow === MAX_FAILURES_IN_A_ROW;
      if (d.attempts >= MAX_ATTEMPTS) return { requeued: false, paused };
      tx.update(ref, {
        status: 'queued',
        leaseId: null,
        leaseExpiresAt: null,
        agentId: null,
        hostUid: null,
        failedHosts: [...d.failedHosts, d.hostUid],
        lastError: error,
      });
      if (gen.exists) tx.update(gen.ref, { status: 'queued', progress: 0 });
      return { requeued: true, paused };
    });
    const failed = requeued
      ? null
      : await settleLeased(agentId, jobId, leaseId, 'failed', { error });
    return { failed, paused };
  }

  /** The creator cancelled: end the job now, refunding a shared clip. */
  async function cancelJob(jobId: string) {
    await db.runTransaction(async (tx) => {
      const ref = jobs.doc(jobId);
      const d = (await tx.get(ref)).data();
      if (d?.activeOwner) closeJob(tx, ref, d, 'cancelled');
    });
  }

  /** Record one storyboard panel's URL on a job the agent holds. */
  async function addPanel(
    agentId: string,
    jobId: string,
    leaseId: string,
    panel: number,
    url: string
  ) {
    await db.runTransaction(async (tx) => {
      const ref = jobs.doc(jobId);
      const d = (await tx.get(ref)).data();
      if (!d || d.status !== 'leased' || d.agentId !== agentId || d.leaseId !== leaseId) {
        throw new GpuAgentError(409, LOST);
      }
      tx.update(ref, { panels: { ...(d.panels ?? {}), [panel]: url } });
    });
  }

  async function recordRender(agentId: string, job: any, renderMs: number) {
    const { width = null, height = null, length = null, seconds = null } = job.params;
    await db.runTransaction(async (tx) => {
      const ref = agents.doc(agentId);
      const d = (await tx.get(ref)).data();
      if (!d) return; // removed while it was rendering
      const day = shareDay(limitsOf(d));
      tx.update(ref, {
        completedJobs: FieldValue.increment(1),
        lastRender: { renderMs, workflow: job.workflow, width, height, length, seconds },
        ...(job.community && {
          sharedDone: FieldValue.increment(1),
          failuresInARow: 0,
          sharedToday: { day, clips: (d.sharedToday?.day === day ? d.sharedToday.clips : 0) + 1 },
        }),
      });
    });
  }

  async function getJob(jobId: string) {
    return (await jobs.doc(jobId).get()).data() ?? null;
  }

  /** A creator's recent jobs whose id starts with `prefix`, newest first. */
  async function listOwnJobs(ownerUid: string, prefix: string, limit = 30) {
    const snap = await jobs.where('ownerUid', '==', ownerUid).get();
    return snap.docs
      .filter((d) => d.id.startsWith(prefix))
      .sort((a, b) => millis(b.data().createdAt) - millis(a.data().createdAt))
      .slice(0, limit)
      .map((d) => d.id);
  }

  /** Give up on a job that was never finished. Returns false if it already settled. */
  async function abandonJob(jobId: string, error: string) {
    return db.runTransaction(async (tx) => {
      const ref = jobs.doc(jobId);
      const d = (await tx.get(ref)).data();
      if (!d || !d.activeOwner) return false;
      closeJob(tx, ref, d, 'failed', { error });
      return true;
    });
  }

  /**
   * Fail jobs past their deadline or out of attempts, and return them so the
   * caller can fail the matching generations. Safe on several replicas: only
   * the one whose transaction settles the job gets it back.
   */
  async function sweep() {
    const now = Date.now();
    const [late, lapsed, stale] = await Promise.all([
      jobs.where('deadlineAt', '<', new Date(now)).limit(100).get(),
      jobs.where('leaseExpiresAt', '<', new Date(now)).limit(100).get(),
      connects.where('expiresAt', '<', new Date(now)).limit(100).get(),
    ]);
    await Promise.all(stale.docs.map((doc) => doc.ref.delete()));
    const message = (d: any, what: string) =>
      d.community ? `The shared GPU ${what}. You were not charged.` : `Your GPU ${what}.`;
    const dead = new Map<string, { ownerUid: string; createdAt: number; error: string }>();
    const add = (id: string, d: any, error: string) =>
      dead.set(id, { ownerUid: d.ownerUid, createdAt: millis(d.createdAt), error });
    for (const doc of late.docs) {
      const d = doc.data();
      if (d.deadlineAt) add(doc.id, d, message(d, 'did not finish this in time'));
    }
    for (const doc of lapsed.docs) {
      const d = doc.data();
      if (d.status === 'leased' && d.leaseExpiresAt && d.attempts >= MAX_ATTEMPTS) {
        add(doc.id, d, message(d, `disconnected ${MAX_ATTEMPTS} times while rendering this`));
      }
    }
    const out: Array<{ id: string; ownerUid: string; createdAt: number; error: string }> = [];
    for (const [id, job] of dead) {
      if (await abandonJob(id, job.error)) out.push({ id, ...job });
    }
    return out;
  }

  return {
    money,
    setShared,
    setLimits,
    waitingClips,
    hasOnlineHost,
    onlineWorkflows,
    failLeased,
    cancelJob,
    requestConnect,
    getConnect,
    decideConnect,
    pollConnect,
    authenticate,
    listAgents,
    removeAgent,
    hasOnlineAgent,
    createJob,
    claimJob,
    getLeased,
    heartbeat,
    releaseJob,
    settleLeased,
    addPanel,
    recordRender,
    getJob,
    listOwnJobs,
    abandonJob,
    sweep,
  };
}

export type GpuStore = ReturnType<typeof createGpuStore>;
