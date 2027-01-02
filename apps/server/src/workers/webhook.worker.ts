/**
 * Webhook Worker — delivers signed POSTs from the `webhook` BullMQ queue.
 *
 * Each job:
 *   1. Serializes payload to JSON.
 *   2. Signs with HMAC-SHA256 (see lib/webhooks.ts).
 *   3. POSTs to the target URL with a 10s fetch timeout.
 *   4. Treats 2xx as success. Any other outcome throws → BullMQ retries
 *      per the queue's exponential backoff (1s, 4s, 16s, 64s, 256s, 5 attempts).
 *   5. On final failure, the job is marked failed and surfaces in
 *      `getQueueMetrics()`; admin ops can inspect via BullMQ dashboards.
 *
 * Usage (standalone):
 *   node --loader tsx apps/server/src/workers/webhook.worker.ts
 *
 * Or import and `startWebhookWorker()` from the main server process.
 */

import { Worker, type Job } from 'bullmq';
import { QUEUE_NAMES, type WebhookJobData, type WebhookJobResult } from '../lib/queue';
import { signWebhookBody } from '../lib/webhooks';

// ── Connection ─────────────────────────────────────────────────────────

function getConnectionOpts() {
  const redisUrl = process.env.REDIS_URL;
  if (!redisUrl) throw new Error('REDIS_URL is required for webhook worker');
  const url = new URL(redisUrl);
  return {
    host: url.hostname,
    port: parseInt(url.port || '6379', 10),
    password: url.password || undefined,
    username: url.username || undefined,
    ...(url.protocol === 'rediss:' ? { tls: {} } : {}),
  };
}

// ── Delivery ───────────────────────────────────────────────────────────

const DELIVERY_TIMEOUT_MS = 10_000;

async function deliver(job: Job<WebhookJobData, WebhookJobResult>): Promise<WebhookJobResult> {
  const { url, event, payload, clientToken, ownerUid, signingKeyContext } = job.data;

  // Owner-audience universe webhooks stop when the subscriber no longer owns
  // the universe, including deliveries that were queued before the revoke.
  if (job.data.subscriptionPath?.startsWith('universeApiWebhooks/')) {
    const { db } = await import('../lib/firebase');
    if (db) {
      const snap = await db.doc(job.data.subscriptionPath).get();
      const sub = snap.data() ?? {};
      if (!snap.exists || sub.active !== true) {
        return { status: 'delivered', statusCode: 0, attempts: job.attemptsMade + 1 };
      }
      if (sub.audience === 'owner') {
        const { isUniverseAdmin } = await import('../lib/universe-admin');
        if (!(await isUniverseAdmin(String(sub.universeId ?? ''), String(sub.subscriber ?? '')))) {
          await snap.ref.update({
            active: false,
            disabledReason: 'owner_access_revoked',
            updatedAt: new Date(),
          });
          return { status: 'delivered', statusCode: 0, attempts: job.attemptsMade + 1 };
        }
      }
    }
  }

  // Re-resolve the hostname at delivery time and reject if it now points at
  // a private IP or metadata endpoint. Registration-time validation alone is
  // not enough — an attacker can register a webhook at an attacker-controlled
  // domain, then flip the A record to 169.254.169.254 / 10.x / 127.0.0.1
  // before the worker fires, exfiltrating the signed payload to internal
  // services. safeFetch pins the resolved IP through the TCP connect so a
  // second rebinding between our resolve() and fetch's internal resolve()
  // also cannot redirect us. Redirects are refused so a 3xx cannot bypass.
  const { safeFetch } = await import('../lib/url-validator');

  // Stable payload shape — receivers should treat unknown fields as
  // additive; never rely on field order.
  const body = JSON.stringify({
    event,
    ownerUid,
    clientToken: clientToken ?? null,
    deliveredAt: new Date().toISOString(),
    ...payload,
  });

  const timestampSec = Math.floor(Date.now() / 1000);
  const signature = signWebhookBody(body, timestampSec, signingKeyContext);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DELIVERY_TIMEOUT_MS);

  try {
    const res = await safeFetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'loar-webhook/1.0',
        'X-Loar-Event': event,
        'X-Loar-Signature': signature,
        'X-Loar-Timestamp': String(timestampSec),
        // Same on every retry of one delivery, so receivers can dedupe.
        'X-Loar-Delivery': String(job.id ?? ''),
      },
      body,
      signal: controller.signal,
      redirect: 'error',
    });

    if (!res.ok) {
      throw new Error(`webhook delivery returned HTTP ${res.status}`);
    }

    return {
      status: 'delivered',
      statusCode: res.status,
      attempts: job.attemptsMade + 1,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    // Throw to signal BullMQ to retry per the queue's backoff policy.
    // The final `WebhookJobResult` is only returned when delivery succeeds.
    throw new Error(`[webhook ${event} → ${url}] ${message}`);
  } finally {
    clearTimeout(timer);
  }
}

// ── Subscription bookkeeping ───────────────────────────────────────────

/** Turn an endpoint off after this many deliveries in a row fail for good. */
const DISABLE_AFTER_FINAL_FAILURES = 25;

async function recordOutcome(
  data: WebhookJobData,
  outcome: { ok: true; statusCode?: number } | { ok: false; error: string }
): Promise<void> {
  if (!data.subscriptionPath) return;
  try {
    const { db } = await import('../lib/firebase');
    if (!db) return;
    const ref = db.doc(data.subscriptionPath);
    await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) return;
      const now = new Date();
      if (outcome.ok) {
        tx.update(ref, {
          consecutiveFailures: 0,
          lastDelivery: { at: now, ok: true, statusCode: outcome.statusCode ?? null, error: null },
        });
        return;
      }
      const failures = Number(snap.data()?.consecutiveFailures ?? 0) + 1;
      tx.update(ref, {
        consecutiveFailures: failures,
        lastDelivery: { at: now, ok: false, statusCode: null, error: outcome.error.slice(0, 300) },
        ...(failures >= DISABLE_AFTER_FINAL_FAILURES
          ? { active: false, disabledReason: 'too_many_failures', updatedAt: now }
          : {}),
      });
    });
  } catch (err) {
    console.error('[webhook] could not record delivery outcome:', err);
  }
}

// ── Worker Bootstrap ───────────────────────────────────────────────────

let worker: Worker<WebhookJobData, WebhookJobResult> | null = null;

export function startWebhookWorker(): Worker<WebhookJobData, WebhookJobResult> {
  if (worker) return worker;
  const connection = getConnectionOpts();
  const concurrency = parseInt(process.env.WEBHOOK_WORKER_CONCURRENCY || '10', 10);

  worker = new Worker<WebhookJobData, WebhookJobResult>(QUEUE_NAMES.WEBHOOK, deliver, {
    connection,
    concurrency,
  });

  worker.on('failed', (job, err) => {
    if (!job) return;
    const final = job.attemptsMade >= (job.opts.attempts ?? 5);
    const prefix = final ? '[webhook FINAL_FAIL]' : '[webhook retry]';
    console.error(
      `${prefix} ${job.data.event} → ${job.data.url} (attempt ${job.attemptsMade}): ${err.message}`
    );
    if (final) void recordOutcome(job.data, { ok: false, error: err.message });
  });

  worker.on('completed', (job, result) => {
    console.error(
      `[webhook delivered] ${job.data.event} → ${job.data.url} ` +
        `(HTTP ${result.statusCode}, attempts=${result.attempts})`
    );
    void recordOutcome(job.data, { ok: true, statusCode: result.statusCode });
  });

  console.error(`Webhook worker started (concurrency=${concurrency})`);
  return worker;
}

export async function stopWebhookWorker(): Promise<void> {
  if (!worker) return;
  await worker.close();
  worker = null;
}

// If this file is the entry point, start the worker standalone.
if (import.meta.url === `file://${process.argv[1]}`) {
  startWebhookWorker();
  const shutdown = async () => {
    await stopWebhookWorker();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
