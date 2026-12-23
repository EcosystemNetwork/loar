/**
 * Unified Jobs Router — polymorphic status + cancel across all async
 * generation backends (video, image, voice, 3D, studio packs).
 *
 * Exists so the MCP server can poll ONE endpoint for any tool's progress
 * and translate the normalized shape into `notifications/progress` back to
 * the agent. See docs/prd-mcp-integration.md §5 and B-2 in the Week 1 audit.
 *
 * Kind resolution: we probe the five collections in priority order. The
 * first match wins. Callers pass an optional `kind` hint to skip probes.
 */
import { z } from 'zod';
import { TRPCError } from '@trpc/server';
import { protectedProcedure, requirePermission, router } from '../../lib/trpc';
import { db, firebaseAvailable } from '../../lib/firebase';
import { enqueueWebhook } from '../../lib/webhooks';
import { cancelJobWithRefund, JOB_CANCEL_TERMINAL } from '../../lib/jobs-cancel-refund';

export const JOB_KINDS = ['video', 'image', 'voice', '3d', 'studio'] as const;
export type JobKind = (typeof JOB_KINDS)[number];

const JOB_COLLECTIONS: Record<JobKind, string> = {
  video: 'videoGenerations',
  image: 'imageGenerations',
  voice: 'voiceGenerations',
  '3d': 'threeDGenerations',
  studio: 'studioJobs',
};

const TERMINAL_STATUSES = JOB_CANCEL_TERMINAL;

type NormalizedStatus = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';

export interface NormalizedJob {
  jobId: string;
  kind: JobKind;
  status: NormalizedStatus;
  progress: number | null; // 0..100 when known
  message: string | null;
  resultUrl: string | null;
  resultUrls: string[] | null;
  errorCode: string | null;
  userId: string;
  createdAt: unknown;
  completedAt: unknown;
}

function ensureFirestore() {
  if (!firebaseAvailable || !db) {
    throw new TRPCError({
      code: 'INTERNAL_SERVER_ERROR',
      message: 'Firebase not configured',
    });
  }
}

function coerceStatus(raw: unknown): NormalizedStatus {
  if (raw === 'completed' || raw === 'failed' || raw === 'cancelled' || raw === 'running') {
    return raw;
  }
  return 'queued';
}

function normalize(kind: JobKind, jobId: string, data: Record<string, any>): NormalizedJob {
  const status = coerceStatus(data.status);

  // Extract a result URL per kind — different shapes in each collection.
  let resultUrl: string | null = null;
  let resultUrls: string[] | null = null;
  switch (kind) {
    case 'video':
      resultUrl = data.permanentVideoUrl ?? data.videoUrl ?? null;
      break;
    case 'image':
      resultUrls =
        Array.isArray(data.imageUrls) && data.imageUrls.length > 0 ? data.imageUrls : null;
      resultUrl = resultUrls?.[0] ?? null;
      break;
    case 'voice':
      resultUrl = data.audioUrl ?? null;
      break;
    case '3d':
      // Meshy model URL field varies — check a few likely shapes
      resultUrl = data.modelUrl ?? data.glbUrl ?? null;
      break;
    case 'studio':
      // Studio packs don't produce a single URL — the frontend renders tasks[]
      resultUrl = null;
      break;
  }

  const progress =
    status === 'completed' || status === 'failed' || status === 'cancelled'
      ? 100
      : typeof data.progress === 'number'
        ? data.progress
        : null;

  const message =
    status === 'failed'
      ? (data.failureReason ?? null)
      : status === 'cancelled'
        ? (data.cancelReason ?? 'cancelled')
        : null;

  const errorCode = status === 'failed' ? 'UPSTREAM_TIMEOUT' : null;

  return {
    jobId,
    kind,
    status,
    progress,
    message,
    resultUrl,
    resultUrls,
    errorCode,
    userId: data.userId ?? '',
    createdAt: data.createdAt ?? null,
    completedAt: data.completedAt ?? null,
  };
}

async function findJob(jobId: string, kindHint?: JobKind): Promise<NormalizedJob | null> {
  ensureFirestore();
  const probeOrder: JobKind[] = kindHint
    ? [kindHint, ...JOB_KINDS.filter((k) => k !== kindHint)]
    : [...JOB_KINDS];

  for (const kind of probeOrder) {
    const doc = await db!.collection(JOB_COLLECTIONS[kind]).doc(jobId).get();
    if (doc.exists) {
      return normalize(kind, doc.id, doc.data() ?? {});
    }
  }
  return null;
}

// ── Router ─────────────────────────────────────────────────────────────

export const jobsRouter = router({
  /**
   * Poll for normalized job status. The MCP server calls this every 2s
   * while streaming `notifications/progress` to the agent. Probes all
   * 5 generation collections by default; pass `kind` to skip probes.
   */
  status: protectedProcedure
    .use(requirePermission('generation.create'))
    .input(
      z.object({
        jobId: z.string().min(1),
        kind: z.enum(JOB_KINDS).optional(),
      })
    )
    .query(async ({ input, ctx }) => {
      const job = await findJob(input.jobId, input.kind);
      if (!job) {
        throw new TRPCError({ code: 'NOT_FOUND', message: 'Job not found' });
      }
      if (job.userId && job.userId.toLowerCase() !== ctx.user.uid.toLowerCase()) {
        throw new TRPCError({ code: 'FORBIDDEN', message: 'Not the job owner' });
      }
      return job;
    }),

  /**
   * Cross-collection cancel. Marks the Firestore record as cancelled,
   * refunds unconsumed credits where possible, and returns an idempotent
   * no-op for terminal jobs. Background workers (studio, 3d) check the
   * `status` field at safe points and skip remaining work.
   */
  cancel: protectedProcedure
    .use(requirePermission('generation.create'))
    .input(
      z.object({
        jobId: z.string().min(1),
        kind: z.enum(JOB_KINDS).optional(),
        reason: z.string().max(500).optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      ensureFirestore();
      const job = await findJob(input.jobId, input.kind);
      if (!job) {
        throw new TRPCError({ code: 'NOT_FOUND', message: 'Job not found' });
      }
      if (job.userId && job.userId.toLowerCase() !== ctx.user.uid.toLowerCase()) {
        throw new TRPCError({ code: 'FORBIDDEN', message: 'Not the job owner' });
      }

      if (TERMINAL_STATUSES.has(job.status)) {
        return {
          ok: true,
          refunded: 0,
          alreadyTerminal: true as const,
          status: job.status,
          kind: job.kind,
        };
      }

      const ref = db!.collection(JOB_COLLECTIONS[job.kind]).doc(job.jobId);
      const cancelResult = await cancelJobWithRefund(db!, {
        collection: JOB_COLLECTIONS[job.kind],
        jobId: job.jobId,
        userId: ctx.user.uid,
        kind: job.kind,
        reason: input.reason ?? null,
        // Hybrid credits: refund through the credit reservation below.
        refundBalance: false,
      });
      if (cancelResult.alreadyTerminal) {
        return {
          ok: true,
          refunded: 0,
          alreadyTerminal: true as const,
          status: cancelResult.status,
          kind: job.kind,
        };
      }
      const snap = await ref.get();
      const d = (snap.data() ?? {}) as any;

      // Refund only what was really charged: a credit-paid reservation
      // (services/credits). BYOK jobs record a `creditsCharged` estimate but
      // were never charged, so refunding that would create free credits.
      // The status flip above is transactional, so only one cancel gets here;
      // `cancel` is itself idempotent per reservation.
      let refunded = 0;
      const reservationId = d.creditReservationId as string | undefined;
      if (d.creditsPaid === true && reservationId && !d.creditsRefunded) {
        const { cancel, isPaidReservationId } = await import('../../services/credits');
        if (isPaidReservationId(reservationId)) {
          await cancel(reservationId, input.reason ?? `jobs.cancel:${job.kind}`); // never throws
          refunded = (d.creditsCharged as number) ?? 0;
          if (refunded > 0) await ref.update({ creditsRefunded: true });
        }
      }
      if (job.kind === 'video') {
        const { cancelGpuJob } = await import('../../services/gpu-agent');
        await cancelGpuJob(job.jobId);
      }

      // Fire webhook if the job was registered with one.
      if (typeof d.webhookUrl === 'string' && d.webhookUrl.length > 0) {
        void enqueueWebhook({
          ownerUid: ctx.user.uid,
          url: d.webhookUrl,
          clientToken: typeof d.clientToken === 'string' ? d.clientToken : undefined,
          event: 'job.cancelled',
          payload: {
            jobId: job.jobId,
            kind: job.kind,
            status: 'cancelled',
            reason: input.reason ?? null,
            creditsRefunded: refunded,
          },
        });
      }

      return {
        ok: true,
        refunded,
        alreadyTerminal: false as const,
        status: 'cancelled' as const,
        kind: job.kind,
      };
    }),
});
