/**
 * Artist and studio contributions to a universe. Nothing here writes canon
 * directly: a submission sits in `universeApiSubmissions` as `pending` until
 * the owner approves it, and only then is it applied.
 *
 * What approval does, by kind:
 *   image   pinned into the target entity's reference bundle (and portrait if asked)
 *   model   becomes the entity's primary 3D model, or an alternate
 *   audio   voice take → voiceSampleUrl; sfx / music / ambience → metadata.gameAudio
 *   entity  a proposed new character, place, item, … is created (with the file, if any)
 *
 * Every approved submission credits the submitter in `metadata.contributors`.
 */
import { randomUUID } from 'crypto';
import { db } from '../../lib/firebase';
import { normalizeUniverseId } from '../../lib/universe-id';
import { createEntity, updateEntity } from '../../routers/entities/entities.handlers';
import type { EntityKind, ReferenceSlot } from '../../routers/entities/entities.types';
import { assertHttpsUrl, registerAsset, uploadPipelineBytes } from '../pipeline/studio';
import { PipelineError } from '../pipeline/errors';
import { callerId, toDate, type Caller } from './access';
import { UniverseApiError } from './errors';

export const SUBMISSION_KINDS = ['image', 'model', 'audio', 'entity'] as const;
export type SubmissionKind = (typeof SUBMISSION_KINDS)[number];
export const AUDIO_ROLES = ['voice', 'sfx', 'music', 'ambience'] as const;
export type AudioRole = (typeof AUDIO_ROLES)[number];
export type SubmissionStatus = 'pending' | 'reviewing' | 'approved' | 'rejected' | 'withdrawn';

export const MAX_PENDING_PER_SUBMITTER = 25;

export interface SubmitInput {
  kind: SubmissionKind;
  url?: string;
  dataBase64?: string;
  filename?: string;
  mimeType?: string;
  entityId?: string;
  proposedEntity?: { name: string; kind: EntityKind; description: string };
  referenceSlot?: ReferenceSlot;
  audioRole?: AudioRole;
  title: string;
  notes?: string;
  /** How the submitter wants to be credited. Defaults to their wallet. */
  credit?: string;
  /** The submitter's statement about the work's origin. */
  rights: 'original' | 'licensed';
}

export interface SubmissionView {
  id: string;
  universeId: string;
  submitter: string;
  submitterAccess: string;
  kind: SubmissionKind;
  url: string | null;
  mimeType: string | null;
  entityId: string | null;
  proposedEntity: NonNullable<SubmitInput['proposedEntity']> | null;
  referenceSlot: string | null;
  audioRole: string | null;
  title: string;
  notes: string | null;
  credit: string | null;
  rights: string;
  status: SubmissionStatus;
  review: { by: string; at: string | null; note: string | null; appliedTo: string | null } | null;
  createdAt: string | null;
  updatedAt: string | null;
}

function requireDb() {
  if (!db) throw new UniverseApiError('INTERNAL_SERVER_ERROR', 'Firebase is not configured');
  return db;
}

const col = () => requireDb().collection('universeApiSubmissions');

function view(id: string, d: Record<string, any>): SubmissionView {
  return {
    id,
    universeId: String(d.universeId ?? ''),
    submitter: String(d.submitter ?? ''),
    submitterAccess: String(d.submitterAccess ?? ''),
    kind: d.kind,
    url: d.url ?? null,
    mimeType: d.mimeType ?? null,
    entityId: d.entityId ?? null,
    proposedEntity: d.proposedEntity ?? null,
    referenceSlot: d.referenceSlot ?? null,
    audioRole: d.audioRole ?? null,
    title: String(d.title ?? ''),
    notes: d.notes ?? null,
    credit: d.credit ?? null,
    rights: String(d.rights ?? ''),
    status: d.status,
    review: d.review
      ? {
          by: String(d.review.by ?? ''),
          at: toDate(d.review.at)?.toISOString() ?? null,
          note: d.review.note ?? null,
          appliedTo: d.review.appliedTo ?? null,
        }
      : null,
    createdAt: toDate(d.createdAt)?.toISOString() ?? null,
    updatedAt: toDate(d.updatedAt)?.toISOString() ?? null,
  };
}

/** Shape rules that do not need the database. Exported for tests. */
export function validateSubmitShape(input: SubmitInput): void {
  const hasFile = !!input.url || !!input.dataBase64;
  if (input.kind === 'entity') {
    if (!input.proposedEntity) {
      throw new UniverseApiError('BAD_REQUEST', 'kind "entity" needs proposedEntity');
    }
    return;
  }
  if (!hasFile)
    throw new UniverseApiError('BAD_REQUEST', `kind "${input.kind}" needs url or dataBase64`);
  if (!input.entityId && !input.proposedEntity) {
    throw new UniverseApiError(
      'BAD_REQUEST',
      'Say which entity this is for (entityId) or propose a new one (proposedEntity)'
    );
  }
  if (input.kind === 'audio' && input.proposedEntity && !input.entityId) {
    throw new UniverseApiError('BAD_REQUEST', 'Audio must target an existing entity');
  }
}

async function assertEntityInUniverse(entityId: string, universeId: string) {
  const doc = await requireDb().collection('entities').doc(entityId).get();
  const data = (doc.data() ?? {}) as Record<string, any>;
  if (!doc.exists || data.universeAddress !== universeId) {
    throw new UniverseApiError('NOT_FOUND', `Entity ${entityId} is not in this universe`);
  }
  return data;
}

export async function submit(
  universeId: string,
  user: Caller,
  accessLevel: string,
  input: SubmitInput
): Promise<SubmissionView> {
  validateSubmitShape(input);
  const id = normalizeUniverseId(universeId);
  const submitter = callerId(user);
  if (input.entityId) await assertEntityInUniverse(input.entityId, id);

  const mine = await col()
    .where('universeId', '==', id)
    .where('submitter', '==', submitter)
    .limit(200)
    .get();
  const pending = mine.docs.filter((d) => d.data().status === 'pending').length;
  if (pending >= MAX_PENDING_PER_SUBMITTER) {
    throw new UniverseApiError(
      'TOO_MANY_REQUESTS',
      `You have ${pending} submissions waiting for review in this universe. Wait for the owner to review some.`
    );
  }

  let url: string | null = null;
  try {
    if (input.dataBase64) {
      url = (
        await uploadPipelineBytes(user.uid, {
          dataBase64: input.dataBase64,
          filename: input.filename || `${input.kind}.bin`,
          mimeType: input.mimeType || 'application/octet-stream',
        })
      ).url;
    } else if (input.url) {
      url = assertHttpsUrl(input.url, 'url');
    }
  } catch (err) {
    if (err instanceof PipelineError) throw new UniverseApiError(err.code, err.message);
    throw err;
  }

  const now = new Date();
  const docId = randomUUID();
  const doc = {
    universeId: id,
    submitter,
    submitterAccess: accessLevel,
    kind: input.kind,
    url,
    mimeType: input.mimeType ?? null,
    entityId: input.entityId ?? null,
    proposedEntity: input.proposedEntity ?? null,
    referenceSlot: input.referenceSlot ?? null,
    audioRole: input.kind === 'audio' ? (input.audioRole ?? 'sfx') : null,
    title: input.title,
    notes: input.notes ?? null,
    credit: input.credit ?? null,
    rights: input.rights,
    status: 'pending' as const,
    review: null,
    createdAt: now,
    updatedAt: now,
  };
  await col().doc(docId).set(doc);
  return view(docId, doc);
}

export async function listSubmissions(
  universeId: string,
  user: Caller,
  opts: { asReviewer: boolean; status?: SubmissionStatus; limit?: number }
) {
  const id = normalizeUniverseId(universeId);
  let query = col().where('universeId', '==', id);
  if (!opts.asReviewer) query = query.where('submitter', '==', callerId(user));
  const snap = await query.limit(500).get();
  return snap.docs
    .map((d) => view(d.id, d.data()))
    .filter((s) => !opts.status || s.status === opts.status)
    .sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? ''))
    .slice(0, opts.limit ?? 100);
}

/**
 * One submission. Submitters see their own; the owner (asReviewer) sees any in
 * the universe. Anything else is NOT_FOUND, so ids can't be probed.
 */
export async function getSubmission(
  universeId: string,
  user: Caller,
  submissionId: string,
  opts: { asReviewer: boolean }
) {
  const doc = await col().doc(submissionId).get();
  const data = doc.data() ?? {};
  if (
    !doc.exists ||
    data.universeId !== normalizeUniverseId(universeId) ||
    (!opts.asReviewer && data.submitter !== callerId(user))
  ) {
    throw new UniverseApiError('NOT_FOUND', 'Submission not found');
  }
  return view(doc.id, data);
}

export async function withdrawSubmission(universeId: string, user: Caller, submissionId: string) {
  const ref = col().doc(submissionId);
  const doc = await ref.get();
  const data = doc.data() ?? {};
  if (!doc.exists || data.universeId !== normalizeUniverseId(universeId)) {
    throw new UniverseApiError('NOT_FOUND', 'Submission not found');
  }
  if (data.submitter !== callerId(user)) {
    throw new UniverseApiError('FORBIDDEN', 'Only the submitter can withdraw a submission');
  }
  if (data.status !== 'pending') {
    throw new UniverseApiError('CONFLICT', `Submission is already ${data.status}`);
  }
  const now = new Date();
  await ref.update({ status: 'withdrawn', updatedAt: now });
  return view(doc.id, { ...data, status: 'withdrawn', updatedAt: now });
}

function withContributor(
  metadata: Record<string, unknown>,
  entry: { uid: string; credit: string | null; submissionId: string; kind: string }
) {
  const list = Array.isArray(metadata.contributors)
    ? (metadata.contributors as Array<Record<string, unknown>>)
    : [];
  if (list.some((c) => c?.submissionId === entry.submissionId)) return list;
  return [...list, { ...entry, at: new Date().toISOString() }].slice(-200);
}

export interface ReviewInput {
  submissionId: string;
  decision: 'approve' | 'reject';
  note?: string;
  /** image: also make it the entity portrait. */
  setAsPortrait?: boolean;
  /** model: make it the primary model. Default: only if the entity has none. */
  setAsPrimaryModel?: boolean;
  /** image: override the slot the submitter chose. */
  referenceSlot?: ReferenceSlot;
}

/** Owner approves or rejects. Caller must already be checked as owner. */
export async function reviewSubmission(
  universeId: string,
  reviewer: Caller,
  input: ReviewInput
): Promise<SubmissionView> {
  const id = normalizeUniverseId(universeId);
  const ref = col().doc(input.submissionId);
  const doc = await ref.get();
  const s = (doc.data() ?? {}) as Record<string, any>;
  if (!doc.exists || s.universeId !== id) {
    throw new UniverseApiError('NOT_FOUND', 'Submission not found');
  }
  if (s.status !== 'pending') {
    throw new UniverseApiError('CONFLICT', `Submission is already ${s.status}`);
  }
  const reviewerId = callerId(reviewer);
  const now = new Date();

  // Claim the submission so two reviewers (or a double-click) cannot both
  // apply it. Only the call that flips pending → reviewing goes on.
  await requireDb().runTransaction(async (tx) => {
    const fresh = await tx.get(ref);
    const status = fresh.data()?.status;
    if (status !== 'pending') {
      throw new UniverseApiError('CONFLICT', `Submission is already ${status ?? 'gone'}`);
    }
    tx.update(ref, { status: 'reviewing', updatedAt: now });
  });

  if (input.decision === 'reject') {
    const review = { by: reviewerId, at: now, note: input.note ?? null, appliedTo: null };
    await ref.update({ status: 'rejected', review, updatedAt: now });
    return view(doc.id, { ...s, status: 'rejected', review, updatedAt: now });
  }

  const credit = {
    uid: String(s.submitter),
    credit: s.credit ?? null,
    submissionId: doc.id,
    kind: s.kind,
  };
  let appliedTo: string;

  try {
    if (!s.entityId && s.proposedEntity) {
      const p = s.proposedEntity as { name: string; kind: EntityKind; description: string };
      const metadata: Record<string, unknown> = { contributors: withContributor({}, credit) };
      if (s.kind === 'model' && s.url) {
        metadata.modelUrl = s.url;
        metadata.model3d = {
          glbUrl: s.url,
          webGlbUrl: null,
          provider: 'community',
          contributor: s.submitter,
          submissionId: doc.id,
          generatedAt: now,
        };
      }
      const created = await createEntity(
        {
          name: p.name,
          kind: p.kind,
          description: p.description,
          universeAddress: id,
          imageUrl: s.kind === 'image' ? s.url : null,
          metadata,
        },
        reviewerId
      );
      appliedTo = created.id;
    } else {
      const entityId = String(s.entityId);
      await assertEntityInUniverse(entityId, id);

      if (s.kind === 'image') {
        await registerAsset(reviewerId, {
          universeId: id,
          kind: 'still',
          url: s.url,
          entityIds: [entityId],
          referenceSlot: (input.referenceSlot ?? s.referenceSlot ?? undefined) as
            | ReferenceSlot
            | undefined,
          setAsPortrait: input.setAsPortrait === true,
          title: s.title,
        });
      } else if (s.kind === 'audio' && s.audioRole === 'voice') {
        await registerAsset(reviewerId, {
          universeId: id,
          kind: 'voice',
          url: s.url,
          entityIds: [entityId],
          title: s.title,
        });
      }

      // Re-read: registerAsset may have changed metadata.
      const fresh = await assertEntityInUniverse(entityId, id);
      const metadata: Record<string, unknown> = { ...((fresh.metadata as object) ?? {}) };

      if (s.kind === 'model') {
        const hasModel = !!(
          (metadata.puppet as any)?.modelUrl ||
          (metadata.model3d as any)?.glbUrl ||
          metadata.modelUrl
        );
        const primary = input.setAsPrimaryModel ?? !hasModel;
        if (primary) {
          if (metadata.model3d) metadata.model3dPrevious = metadata.model3d;
          metadata.modelUrl = s.url;
          metadata.model3d = {
            glbUrl: s.url,
            webGlbUrl: null,
            provider: 'community',
            contributor: s.submitter,
            submissionId: doc.id,
            generatedAt: now,
          };
        } else {
          const alts = Array.isArray(metadata.alternateModels) ? metadata.alternateModels : [];
          metadata.alternateModels = [
            ...alts,
            { glbUrl: s.url, label: s.title, contributor: s.submitter, submissionId: doc.id },
          ].slice(-20);
        }
      }
      if (s.kind === 'audio' && s.audioRole !== 'voice') {
        const list = Array.isArray(metadata.gameAudio) ? metadata.gameAudio : [];
        metadata.gameAudio = [
          ...list,
          { url: s.url, role: s.audioRole ?? 'sfx', title: s.title, submissionId: doc.id },
        ].slice(-50);
      }
      metadata.contributors = withContributor(metadata, credit);
      await updateEntity(entityId, { metadata });
      appliedTo = entityId;
    }
  } catch (err) {
    // Put it back in the queue so the owner can retry or reject.
    await ref.update({ status: 'pending', updatedAt: new Date() }).catch(() => undefined);
    if (err instanceof UniverseApiError) throw err;
    if (err instanceof PipelineError) throw new UniverseApiError(err.code, err.message);
    throw new UniverseApiError(
      'BAD_REQUEST',
      err instanceof Error ? err.message : 'Could not apply submission'
    );
  }

  const review = { by: reviewerId, at: now, note: input.note ?? null, appliedTo };
  await ref.update({ status: 'approved', review, updatedAt: now });
  return view(doc.id, { ...s, status: 'approved', review, updatedAt: now });
}

/** Shape a stored submission for the API. Used by the sandbox. */
export const submissionView = view;
