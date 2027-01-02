/**
 * Universe API webhooks: push instead of poll.
 *
 * Anyone with access to a universe can register an https endpoint. What it
 * receives depends on who registered it:
 *
 *   owner events   go to endpoints the universe owner registered
 *     submission.created     someone sent work for review
 *     submission.withdrawn   a submitter pulled a pending submission
 *     access.requested       someone asked for a grant
 *     terms.accepted         someone accepted usage terms
 *     license.purchased      someone bought a license offer
 *     royalty.reported       a licensee reported a royalty period
 *
 *   own events     go to endpoints the subject of the event registered
 *     submission.reviewed    your submission was approved or rejected
 *     grant.updated          the owner approved, changed, or revoked your grant
 *
 * Delivery goes through the shared BullMQ webhook queue (5 attempts with
 * backoff). Each endpoint is signed with its own secret, derived from the
 * platform key and a per-endpoint nonce, so nothing secret is stored here.
 */
import { randomBytes, randomUUID } from 'crypto';
import { db } from '../../lib/firebase';
import { normalizeUniverseId } from '../../lib/universe-id';
import {
  deriveWebhookSecret,
  enqueueWebhook,
  validateWebhookUrl,
  webhooksEnabled,
} from '../../lib/webhooks';
import { isUniverseAdmin } from '../../lib/universe-admin';
import { callerId, normalizeWallet, toDate, type Caller } from './access';
import { UniverseApiError } from './errors';
import { isSandbox } from './sandbox-id';

export const OWNER_EVENTS = [
  'submission.created',
  'submission.withdrawn',
  'access.requested',
  'terms.accepted',
  'license.purchased',
  'royalty.reported',
] as const;
export const OWN_EVENTS = ['submission.reviewed', 'grant.updated'] as const;
export const WEBHOOK_EVENTS = [...OWNER_EVENTS, ...OWN_EVENTS] as const;
export type UniverseEventType = (typeof WEBHOOK_EVENTS)[number];
export type OwnerEventType = (typeof OWNER_EVENTS)[number];
export type OwnEventType = (typeof OWN_EVENTS)[number];

export const MAX_WEBHOOKS_PER_SUBSCRIBER = 5;

export interface WebhookView {
  id: string;
  universeId: string;
  subscriber: string;
  audience: 'owner' | 'self';
  url: string;
  events: UniverseEventType[];
  active: boolean;
  disabledReason: string | null;
  consecutiveFailures: number;
  lastDelivery: {
    at: string | null;
    ok: boolean;
    statusCode: number | null;
    error: string | null;
  } | null;
  createdAt: string | null;
}

function requireDb() {
  if (!db) throw new UniverseApiError('INTERNAL_SERVER_ERROR', 'Firebase is not configured');
  return db;
}

const COLLECTION = 'universeApiWebhooks';
const col = () => requireDb().collection(COLLECTION);

function keyContext(webhookId: string, nonce: string) {
  return `universe-api:${webhookId}:${nonce}`;
}

function view(id: string, d: Record<string, any>): WebhookView {
  const last = d.lastDelivery;
  return {
    id,
    universeId: String(d.universeId ?? ''),
    subscriber: String(d.subscriber ?? ''),
    audience: d.audience === 'owner' ? 'owner' : 'self',
    url: String(d.url ?? ''),
    events: Array.isArray(d.events) ? d.events : [],
    active: d.active === true,
    disabledReason: d.disabledReason ?? null,
    consecutiveFailures: Number(d.consecutiveFailures ?? 0),
    lastDelivery: last
      ? {
          at: toDate(last.at)?.toISOString() ?? null,
          ok: last.ok === true,
          statusCode: last.statusCode ?? null,
          error: last.error ?? null,
        }
      : null,
    createdAt: toDate(d.createdAt)?.toISOString() ?? null,
  };
}

/**
 * Which events a subscriber may ask for. Owner events need the caller to be
 * the owner with the manage scope; everyone may ask for their own events.
 * Exported for tests.
 */
export function allowedEvents(isOwner: boolean): UniverseEventType[] {
  return isOwner ? [...WEBHOOK_EVENTS] : [...OWN_EVENTS];
}

/** Shape rules that do not need the database. Exported for tests. */
export function validateWebhookInput(
  input: { url: string; events?: UniverseEventType[] },
  isOwner: boolean
): { url: string; events: UniverseEventType[] } {
  const checked = validateWebhookUrl(input.url);
  if (!checked.ok) throw new UniverseApiError('BAD_REQUEST', checked.reason);
  if (!checked.url.startsWith('https://') && process.env.NODE_ENV === 'production') {
    throw new UniverseApiError('BAD_REQUEST', 'Webhook url must use https');
  }
  const allowed = allowedEvents(isOwner);
  const events = input.events?.length ? [...new Set(input.events)] : allowed;
  const notAllowed = events.filter((e) => !allowed.includes(e));
  if (notAllowed.length) {
    throw new UniverseApiError(
      'FORBIDDEN',
      `Only the universe owner can subscribe to: ${notAllowed.join(', ')}`
    );
  }
  return { url: checked.url, events };
}

function assertEnabled() {
  if (!webhooksEnabled()) {
    throw new UniverseApiError(
      'PRECONDITION_FAILED',
      'Webhooks are not enabled on this server. Poll the manifest with If-None-Match instead.'
    );
  }
}

export async function createWebhook(
  universeId: string,
  user: Caller,
  input: { url: string; events?: UniverseEventType[]; isOwner: boolean }
): Promise<WebhookView & { secret: string }> {
  assertEnabled();
  const id = normalizeUniverseId(universeId);
  const subscriber = callerId(user);
  // In the sandbox anyone may take every event, but only about themselves
  // (see routeEvent), so receivers can be tested without owning a universe.
  const sandbox = isSandbox(id);
  const clean = validateWebhookInput(input, input.isOwner || sandbox);

  const mine = await col()
    .where('universeId', '==', id)
    .where('subscriber', '==', subscriber)
    .get();
  const live = mine.docs.filter((d) => d.data().active === true);
  if (live.length >= MAX_WEBHOOKS_PER_SUBSCRIBER) {
    throw new UniverseApiError(
      'TOO_MANY_REQUESTS',
      `You already have ${live.length} webhooks on this universe. Delete one first.`
    );
  }

  const webhookId = `whk_${randomUUID().replace(/-/g, '').slice(0, 20)}`;
  const nonce = randomBytes(16).toString('hex');
  const now = new Date();
  const doc = {
    universeId: id,
    subscriber,
    audience: input.isOwner && !sandbox ? ('owner' as const) : ('self' as const),
    url: clean.url,
    events: clean.events,
    nonce,
    active: true,
    disabledReason: null,
    consecutiveFailures: 0,
    lastDelivery: null,
    createdAt: now,
    updatedAt: now,
  };
  await col().doc(webhookId).set(doc);
  return { ...view(webhookId, doc), secret: deriveWebhookSecret(keyContext(webhookId, nonce)) };
}

export async function listWebhooks(universeId: string, user: Caller): Promise<WebhookView[]> {
  const id = normalizeUniverseId(universeId);
  const snap = await col()
    .where('universeId', '==', id)
    .where('subscriber', '==', callerId(user))
    .get();
  return snap.docs
    .map((d) => view(d.id, d.data()))
    .sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? ''));
}

async function ownWebhook(universeId: string, user: Caller, webhookId: string) {
  const ref = col().doc(webhookId);
  const doc = await ref.get();
  const data = doc.data() ?? {};
  if (
    !doc.exists ||
    data.universeId !== normalizeUniverseId(universeId) ||
    data.subscriber !== callerId(user)
  ) {
    throw new UniverseApiError('NOT_FOUND', 'Webhook not found');
  }
  return { ref, data };
}

export async function deleteWebhook(universeId: string, user: Caller, webhookId: string) {
  const { ref } = await ownWebhook(universeId, user, webhookId);
  await ref.delete();
  return { id: webhookId, deleted: true };
}

/**
 * Turn a webhook back on (after it was disabled for failing) and/or rotate
 * its secret. Rotating returns the new secret once; the old one stops working
 * immediately, including for deliveries still being retried.
 */
export async function updateWebhook(
  universeId: string,
  user: Caller,
  webhookId: string,
  patch: { active?: boolean; rotateSecret?: boolean; events?: UniverseEventType[]; url?: string },
  isOwner: boolean
): Promise<WebhookView & { secret?: string }> {
  const { ref, data } = await ownWebhook(universeId, user, webhookId);
  const update: Record<string, unknown> = { updatedAt: new Date() };
  const ownerAudience = data.audience === 'owner' && !isSandbox(String(data.universeId ?? ''));
  const keepingOwnerFeed =
    ownerAudience &&
    (patch.url !== undefined ||
      patch.events !== undefined ||
      patch.active === true ||
      patch.rotateSecret === true);
  if (keepingOwnerFeed && !isOwner) {
    throw new UniverseApiError(
      'FORBIDDEN',
      'Only the universe owner can subscribe to these events'
    );
  }
  if (patch.url !== undefined || patch.events !== undefined) {
    // An owner who lost the universe cannot keep owner events by editing.
    const clean = validateWebhookInput(
      { url: patch.url ?? data.url, events: patch.events ?? data.events },
      (isOwner && data.audience === 'owner') || isSandbox(String(data.universeId ?? ''))
    );
    update.url = clean.url;
    update.events = clean.events;
  }
  if (patch.active !== undefined) {
    update.active = patch.active;
    if (patch.active) {
      update.disabledReason = null;
      update.consecutiveFailures = 0;
    } else {
      update.disabledReason = 'by_subscriber';
    }
  }
  let secret: string | undefined;
  if (patch.rotateSecret) {
    assertEnabled();
    const nonce = randomBytes(16).toString('hex');
    update.nonce = nonce;
    secret = deriveWebhookSecret(keyContext(webhookId, nonce));
  }
  await ref.update(update);
  const next = view(webhookId, { ...data, ...update });
  return secret ? { ...next, secret } : next;
}

function envelope(type: string, universeId: string, data: unknown, test = false) {
  return {
    id: `evt_${randomUUID().replace(/-/g, '')}`,
    type,
    universeId,
    test,
    data,
  };
}

/** Send a `ping` to one of your webhooks, to check the receiver and its signature check. */
export async function testWebhook(universeId: string, user: Caller, webhookId: string) {
  assertEnabled();
  const { data } = await ownWebhook(universeId, user, webhookId);
  const payload = envelope(
    'ping',
    String(data.universeId),
    { message: 'Test delivery from LOAR' },
    true
  );
  const jobId = await enqueueWebhook({
    ownerUid: String(data.subscriber),
    url: String(data.url),
    event: 'universe.ping',
    payload,
    signingKeyContext: keyContext(webhookId, String(data.nonce)),
    subscriptionPath: `${COLLECTION}/${webhookId}`,
  });
  if (!jobId) {
    throw new UniverseApiError('INTERNAL_SERVER_ERROR', 'Could not queue the test delivery');
  }
  return { queued: true, eventId: payload.id };
}

/**
 * Which subscriptions an event goes to. Owner events go to owner-audience
 * endpoints; own events go only to the subject's endpoints. In the sandbox
 * every event goes only to the subject's endpoints. Exported for tests.
 */
export function routeEvent(
  type: UniverseEventType,
  subject: string | null,
  subs: Array<{ id: string; data: Record<string, any> }>,
  sandbox = false
) {
  const isOwnerEvent = !sandbox && (OWNER_EVENTS as readonly string[]).includes(type);
  const who = subject ? normalizeWallet(subject) : null;
  return subs.filter(({ data }) => {
    if (data.active !== true) return false;
    if (!Array.isArray(data.events) || !data.events.includes(type)) return false;
    if (isOwnerEvent) return data.audience === 'owner';
    return !!who && normalizeWallet(String(data.subscriber ?? '')) === who;
  });
}

/**
 * Queue an event for every matching endpoint. Fire-and-forget: never throws,
 * never blocks the request that caused it.
 *
 * `subject` is the wallet the event is about (the submitter, the grantee); it
 * picks who gets "own" events.
 */
export function emitUniverseEvent(
  universeId: string,
  type: UniverseEventType,
  data: unknown,
  subject: string | null = null
): void {
  if (!db || !webhooksEnabled()) return;
  void (async () => {
    try {
      const id = normalizeUniverseId(universeId);
      const snap = await col().where('universeId', '==', id).where('active', '==', true).get();
      const routed = routeEvent(
        type,
        subject,
        snap.docs.map((d) => ({ id: d.id, data: d.data() })),
        isSandbox(id)
      );
      const targets = [];
      for (const t of routed) {
        if (!isSandbox(id) && t.data.audience === 'owner') {
          const stillOwner = await isUniverseAdmin(id, String(t.data.subscriber ?? ''));
          if (!stillOwner) {
            await col().doc(t.id).update({
              active: false,
              disabledReason: 'owner_access_revoked',
              updatedAt: new Date(),
            });
            continue;
          }
        }
        targets.push(t);
      }
      await Promise.all(
        targets.map((t) =>
          enqueueWebhook({
            ownerUid: String(t.data.subscriber),
            url: String(t.data.url),
            event: `universe.${type}`,
            payload: envelope(type, id, data),
            signingKeyContext: keyContext(t.id, String(t.data.nonce)),
            subscriptionPath: `${COLLECTION}/${t.id}`,
          })
        )
      );
    } catch (err) {
      console.error(`[universe-api] could not emit ${type}:`, err);
    }
  })();
}
