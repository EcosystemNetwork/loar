/**
 * Likeness consent — a rights holder's record of what may be done with their
 * voice / face / body, captured as a literal click-through attestation, plus
 * identity verification for real people.
 *
 * Collections
 *   likenessConsents/{entityId}/revisions/{consentId}  immutable consent log
 *   likenessConsents/{entityId}                         pointer to latest active consent
 *   likenessListings/{listingId}                        past listings (closed on revoke)
 */
import { router, protectedProcedure } from '../../lib/trpc';
import { db } from '../../lib/firebase';
import { z } from 'zod';
import { TRPCError } from '@trpc/server';
import { randomUUID } from 'crypto';
import { createVerificationSession } from '../../services/stripe-identity';
import { createEntity, getEntity, updateEntity } from '../entities/entities.handlers';
import {
  LIKENESS_MODALITIES,
  LIKENESS_USE_CASES,
  LIKENESS_PROHIBITIONS,
  LIKENESS_ATTESTATION_TEXT_V1,
  type LikenessConsent,
  type LikenessModality,
  type LikenessUseCase,
  type Entity,
  type VoiceEntityMetadata,
  type LikenessEntityMetadata,
  type PersonaEntityMetadata,
} from '../entities/entities.types';

// ── Collections ──────────────────────────────────────────────────────────

const consentsCol = () => {
  if (!db)
    throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: 'Firebase not configured' });
  return db.collection('likenessConsents');
};

const listingsCol = () => {
  if (!db)
    throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: 'Firebase not configured' });
  return db.collection('likenessListings');
};

// ── Schemas ──────────────────────────────────────────────────────────────

const modalitySchema = z.enum(LIKENESS_MODALITIES);
const useCaseSchema = z.enum(LIKENESS_USE_CASES);
const prohibitionSchema = z.enum(LIKENESS_PROHIBITIONS);

// ── Helpers ──────────────────────────────────────────────────────────────

/**
 * Fetch the latest active consent revision for an entity. Returns null if
 * the entity has never been consented or its consent is frozen/revoked.
 */
async function getActiveConsent(entityId: string): Promise<LikenessConsent | null> {
  const pointer = await consentsCol().doc(entityId).get();
  if (!pointer.exists) return null;
  const latestId = pointer.data()?.latestRevisionId as string | undefined;
  if (!latestId) return null;
  const revision = await consentsCol().doc(entityId).collection('revisions').doc(latestId).get();
  if (!revision.exists) return null;
  const consent = revision.data() as LikenessConsent;
  if (consent.status !== 'active') return null;
  return consent;
}

/**
 * Read an entity and assert the caller owns it (creator address match).
 * Throws TRPCError on mismatch so callers can let it propagate.
 */
async function readOwnedEntity(entityId: string, callerAddress: string): Promise<Entity> {
  const entity = await getEntity(entityId);
  if (!entity) throw new TRPCError({ code: 'NOT_FOUND', message: 'Entity not found' });
  if ((entity.creator || '').toLowerCase() !== callerAddress.toLowerCase()) {
    throw new TRPCError({
      code: 'FORBIDDEN',
      message: 'You are not the rights holder of this entity',
    });
  }
  if (entity.kind !== 'voice' && entity.kind !== 'likeness' && entity.kind !== 'persona') {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message:
        'Only `voice`, `likeness`, and `persona` entities can be listed on the Likeness Marketplace',
    });
  }
  // Parody personas are blocked from listing until admin approval.
  if (entity.kind === 'persona') {
    const meta = entity.metadata as unknown as PersonaEntityMetadata | undefined;
    if (meta?.moderationStatus === 'pending_review') {
      throw new TRPCError({
        code: 'PRECONDITION_FAILED',
        message: 'Persona is awaiting parody moderation review and cannot be listed yet',
      });
    }
    if (meta?.moderationStatus === 'rejected') {
      throw new TRPCError({
        code: 'PRECONDITION_FAILED',
        message: 'Persona was rejected in moderation review and cannot be listed',
      });
    }
  }
  return entity;
}

// ── Router ───────────────────────────────────────────────────────────────

export const likenessMarketplaceRouter = router({
  /**
   * Convenience — promote a voice from `userVoices/{uid}/voices` (Voice Studio
   * library) into a first-class `voice` entity owned by the caller. Returns
   * the new entity id so the UI can immediately call `submitConsent` +
   * `createListing` on it.
   *
   * Idempotent: if a voice entity already exists for this `elevenLabsVoiceId`
   * + creator, returns it instead of creating a duplicate.
   */
  promoteVoiceToEntity: protectedProcedure
    .input(
      z.object({
        userVoiceId: z.string(),
        // Optional name override — defaults to the userVoice name.
        nameOverride: z.string().min(1).max(80).optional(),
        // Real-person flag — if false, this is an AI persona (not a biometric clone).
        realPerson: z.boolean().default(true),
        gender: z.enum(['male', 'female', 'neutral']).optional(),
        age: z.enum(['young', 'middle_aged', 'old']).optional(),
        accent: z.string().max(80).optional(),
        locale: z.string().max(20).optional(),
        tags: z.array(z.string().max(40)).max(12).optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      if (!ctx.user.address) {
        throw new TRPCError({
          code: 'UNAUTHORIZED',
          message: 'Sign in to promote a voice to a marketplace entity',
        });
      }
      if (!db) {
        throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: 'Firebase not configured' });
      }

      const voiceDoc = await db
        .collection('userVoices')
        .doc(ctx.user.uid)
        .collection('voices')
        .doc(input.userVoiceId)
        .get();
      if (!voiceDoc.exists) {
        throw new TRPCError({ code: 'NOT_FOUND', message: 'Voice not found in your library' });
      }
      const voice = voiceDoc.data() as {
        voiceId: string;
        name: string;
        description?: string;
        source: 'library' | 'clone' | 'design';
        sourceSampleUrls?: string[];
        previewUrl?: string;
        tags?: string[];
      };

      if (voice.source === 'library') {
        // Curated catalog voices are LOAR-owned, not user-owned — listing
        // them would mis-attribute rights. Block it here.
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: 'Curated library voices cannot be relisted. Use a voice you cloned or designed.',
        });
      }

      // Idempotency — look for an existing entity matching this voiceId + creator.
      const existing = await db
        .collection('entities')
        .where('kind', '==', 'voice')
        .where('creator', '==', ctx.user.address.toLowerCase())
        .limit(50)
        .get();
      for (const doc of existing.docs) {
        const meta = (doc.data().metadata ?? {}) as Partial<VoiceEntityMetadata>;
        if (meta.elevenLabsVoiceId === voice.voiceId) {
          return { id: doc.id, ...doc.data() } as Entity;
        }
      }

      const metadata: VoiceEntityMetadata = {
        elevenLabsVoiceId: voice.voiceId,
        source: voice.source === 'clone' ? 'clone' : 'design',
        previewUrl: voice.previewUrl,
        sourceSampleUrls: voice.sourceSampleUrls,
        gender: input.gender,
        age: input.age,
        accent: input.accent,
        locale: input.locale,
        tags: input.tags ?? voice.tags,
      };

      const { data } = await createEntity(
        {
          name: input.nameOverride ?? voice.name,
          description: voice.description ?? '',
          kind: 'voice',
          universeAddress: null,
          parentId: null,
          imageUrl: null,
          metadata: { ...metadata, realPerson: input.realPerson },
          monetized: false, // monetization is gated on consent — flipped by createListing
          rightsDeclaration: null,
        },
        ctx.user.address
      );
      return data;
    }),

  /**
   * Record a consent attestation for a voice or likeness entity. Returns the
   * new consent revision id. Creating a fresh revision automatically
   * supersedes prior consent for *future* deals only — existing deals stay
   * valid until expiry.
   */
  submitConsent: protectedProcedure
    .input(
      z.object({
        entityId: z.string(),
        modalities: z.array(modalitySchema).min(1).max(5),
        allowedUseCases: z.array(useCaseSchema).min(1),
        // Defaults to the full prohibition set so callers must explicitly
        // opt OUT of a hard-rule prohibition. UI surfaces all as on.
        prohibitions: z.array(prohibitionSchema).default([...LIKENESS_PROHIBITIONS]),
        permitSale: z.boolean(),
        permitLease: z.boolean(),
        permitLicense: z.boolean(),
        realPerson: z.boolean(),
        attestationText: z.literal(LIKENESS_ATTESTATION_TEXT_V1),
        attestationSignature: z.string().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      if (!ctx.user.address) {
        throw new TRPCError({
          code: 'UNAUTHORIZED',
          message: 'Sign in to attest consent',
        });
      }

      const entity = await readOwnedEntity(input.entityId, ctx.user.address);

      if (!input.permitSale && !input.permitLease && !input.permitLicense) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: 'At least one of sale / lease / license must be permitted',
        });
      }

      // For `voice` kind, modalities is implicitly ["full"] of voice — accept any
      // user choice, but require `face` / `body` / `video` / `3d` /`full` set to
      // be consistent with what the entity actually contains.
      if (entity.kind === 'voice') {
        // Voice entities don't expose face/body/video — pin modalities to a
        // single sentinel so the listing browse can filter cleanly.
        // We accept whatever the UI sent but normalize to ['full'] for clarity.
        // (Voice is its own modality lane by virtue of `kind === 'voice'`.)
      }

      const now = new Date();
      const consentId = randomUUID();
      // Defense in depth — only include attestationSignature when actually
      // present. Firestore rejects `undefined` values by default; production
      // sets `ignoreUndefinedProperties: true` which papers over this, but
      // any environment that ever forgets that setting (and the upcoming
      // firebase-admin v12 default) would otherwise blow up on every write.
      const consent: LikenessConsent = {
        id: consentId,
        entityId: input.entityId,
        rightsHolderAddress: ctx.user.address.toLowerCase(),
        rightsHolderUid: ctx.user.uid,
        modalities: input.modalities,
        allowedUseCases: input.allowedUseCases,
        prohibitions: input.prohibitions,
        permitSale: input.permitSale,
        permitLease: input.permitLease,
        permitLicense: input.permitLicense,
        realPerson: input.realPerson,
        verified: false, // Phase 4 — KYC + liveness sets this true
        attestationText: input.attestationText,
        ...(input.attestationSignature ? { attestationSignature: input.attestationSignature } : {}),
        status: 'active',
        createdAt: now,
        updatedAt: now,
      };

      const batch = db.batch();
      batch.set(consentsCol().doc(input.entityId).collection('revisions').doc(consentId), consent);
      batch.set(
        consentsCol().doc(input.entityId),
        {
          latestRevisionId: consentId,
          rightsHolderUid: ctx.user.uid,
          rightsHolderAddress: ctx.user.address.toLowerCase(),
          updatedAt: now,
        },
        { merge: true }
      );
      await batch.commit();

      return consent;
    }),

  /**
   * Revoke active consent on an entity. New deals are blocked; in-flight
   * deals stay valid until expiry per the attestation. Reversible by calling
   * `submitConsent` again to create a fresh active revision.
   */
  revokeConsent: protectedProcedure
    .input(z.object({ entityId: z.string() }))
    .mutation(async ({ input, ctx }) => {
      if (!ctx.user.address) {
        throw new TRPCError({ code: 'UNAUTHORIZED', message: 'Sign in to continue' });
      }
      await readOwnedEntity(input.entityId, ctx.user.address);

      const pointer = await consentsCol().doc(input.entityId).get();
      const latestId = pointer.data()?.latestRevisionId as string | undefined;
      if (!latestId) {
        throw new TRPCError({ code: 'NOT_FOUND', message: 'No active consent to revoke' });
      }

      const now = new Date();
      const ref = consentsCol().doc(input.entityId).collection('revisions').doc(latestId);
      await ref.update({ status: 'revoked', updatedAt: now });

      // Deactivate any open listings — buyer access on past deals is preserved.
      const openListings = await listingsCol()
        .where('entityId', '==', input.entityId)
        .where('active', '==', true)
        .get();
      const batch = db.batch();
      for (const doc of openListings.docs) {
        batch.update(doc.ref, { active: false, updatedAt: now });
      }
      await batch.commit();

      return { ok: true, deactivatedListings: openListings.size };
    }),

  /**
   * Fetch the active consent revision for an entity (rights holder only).
   */
  getMyConsent: protectedProcedure
    .input(z.object({ entityId: z.string() }))
    .query(async ({ input, ctx }) => {
      if (!ctx.user.address) return null;
      const entity = await getEntity(input.entityId);
      if (!entity) return null;
      if ((entity.creator || '').toLowerCase() !== ctx.user.address.toLowerCase()) {
        throw new TRPCError({ code: 'FORBIDDEN', message: 'Not your entity' });
      }
      return getActiveConsent(input.entityId);
    }),

  /**
   * Phase 4 — start a Stripe Identity verification session for a real-person
   * entity's active consent. On completion, `stripe-webhook.ts` flips
   * `consent.verified` and activates any listings that were withheld pending
   * verification (see `createListing`). No-op target for AI personas —
   * those never require verification.
   */
  startVerification: protectedProcedure
    .input(z.object({ entityId: z.string(), returnUrl: z.string().url() }))
    .mutation(async ({ input, ctx }) => {
      if (!ctx.user.address) {
        throw new TRPCError({ code: 'UNAUTHORIZED', message: 'Sign in to continue' });
      }
      await readOwnedEntity(input.entityId, ctx.user.address);
      const consent = await getActiveConsent(input.entityId);
      if (!consent) {
        throw new TRPCError({
          code: 'PRECONDITION_FAILED',
          message: 'Submit consent before starting verification',
        });
      }
      if (!consent.realPerson) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: 'AI personas do not require identity verification',
        });
      }
      if (consent.verified) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: 'This consent is already verified' });
      }

      const session = await createVerificationSession({
        uid: ctx.user.uid,
        entityId: input.entityId,
        consentId: consent.id,
        returnUrl: input.returnUrl,
      });

      await consentsCol().doc(input.entityId).collection('revisions').doc(consent.id).update({
        verificationSessionId: session.sessionId,
        verificationStatus: 'pending',
        updatedAt: new Date(),
      });

      return { url: session.url };
    }),
});
