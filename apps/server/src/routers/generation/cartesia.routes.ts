/**
 * Cartesia voice features. Each one has its own switch in /admin/ops
 * (lib/cartesia-flags.ts), all off by default.
 *
 *   cartesia.accents / addAccent   — move a voice into another accent
 *   cartesia.cloneVoice            — instant clone from one recording
 *   cartesia.repair                — re-record part of a clip in the same voice
 *   cartesia.pronunciations / setPronunciation — how a universe's names are said
 *   cartesia.talk                  — talk to a character and hear it answer
 *
 * Speech tiers live in voice.routes, scene dialogue in sceneAudio.routes, dubs in
 * multilingualDub.routes. Clones and accents are saved to a Cartesia account, so
 * those always need the user's own key, never LOAR's.
 */
import { randomUUID } from 'crypto';
import { TRPCError } from '@trpc/server';
import { z } from 'zod';
import { resolveProviderKey } from '../../lib/byok';
import { cartesiaVoiceIdSchema } from '../../lib/cartesia-schemas';
import { db } from '../../lib/firebase';
import { sanitizePrompt } from '../../lib/prompt-sanitize';
import { isUniverseCollaborator } from '../../lib/universe-admin';
import { protectedProcedure, expensiveProcedure, requirePermission, router } from '../../lib/trpc';
import {
  CARTESIA_CLONE_MAX_BYTES,
  CARTESIA_LANGUAGES,
  CartesiaError,
  cartesiaService,
} from '../../services/cartesia';
import { assertCartesiaFeature, getCartesiaFeatures } from '../../services/cartesia-features';
import { replyInCharacter } from '../../services/character-chat';
import { withReservation } from '../../services/credits';
import { creditsForProviderCost } from '../../services/credits/pricing';
import {
  applyPronunciations,
  getPronunciations,
  SAY_AS_PATTERN,
  setPronunciation,
} from '../../services/pronunciations';
import { getByokProviderSet, NoKeyAvailableError } from '../../services/provider-keys';
import {
  CARTESIA_TTS_MODEL_ID,
  quoteVoiceTtsCredits,
  resolveVoiceRoute,
  synthesizeWithRoute,
} from '../../services/voice-provider';
import { assertEntityVisible } from '../entities/entity-visibility';

/** Infill costs a flat 300 Cartesia credits plus one per character. */
const INFILL_BASE_CHARS = 300;
const USD_PER_CHAR = 0.00005;

/** Used when a character has no Cartesia voice of its own. */
const DEFAULT_CHAT_VOICES = {
  male: '47c38ca4-5f35-497b-b1a3-415245fb35e1',
  other: 'db6b0ed5-d5d3-463d-ae85-518a07d3c2b4',
};
const CHAT_KINDS = ['person', 'species'];

function keyError(message?: string): TRPCError {
  const cause = new NoKeyAvailableError('cartesia', message);
  return new TRPCError({ code: 'FORBIDDEN', message: cause.message, cause });
}

async function requireOwnKey(uid: string): Promise<string> {
  const key = await resolveProviderKey(uid, 'cartesia');
  if (!key) {
    throw keyError(
      'This saves a voice to your Cartesia account, so it needs your own Cartesia key. Add one at /settings/api-keys.'
    );
  }
  return key;
}

/** Provider failures become readable client errors; everything else passes through. */
async function callCartesia<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (!(err instanceof CartesiaError)) throw err;
    throw new TRPCError({ code: 'BAD_GATEWAY', message: err.message, cause: err });
  }
}

function decodeBase64(data: string, what: string): Buffer {
  const buffer = Buffer.from(data, 'base64');
  if (buffer.length === 0) {
    throw new TRPCError({ code: 'BAD_REQUEST', message: `${what} is empty` });
  }
  return buffer;
}

export const cartesiaRouter = router({
  accents: protectedProcedure.query(async ({ ctx }) => {
    await assertCartesiaFeature('accents');
    const apiKey = await requireOwnKey(ctx.user.uid);
    return callCartesia(() => cartesiaService.listAccents(apiKey));
  }),

  addAccent: expensiveProcedure
    .use(requirePermission('generation.voice'))
    .input(
      z.object({
        voiceId: cartesiaVoiceIdSchema,
        accent: z.string().regex(/^[a-z0-9-]{2,60}$/),
        name: z.string().trim().min(1).max(100),
      })
    )
    .mutation(async ({ input, ctx }) => {
      await assertCartesiaFeature('accents');
      const apiKey = await requireOwnKey(ctx.user.uid);
      return callCartesia(() => cartesiaService.localizeVoice({ apiKey, ...input }));
    }),

  cloneVoice: expensiveProcedure
    .use(requirePermission('generation.voice'))
    .input(
      z.object({
        name: z.string().trim().min(1).max(100),
        description: z.string().max(500).optional(),
        /** Sent straight to Cartesia; LOAR never stores the recording. */
        audioBase64: z
          .string()
          .min(1)
          .max(Math.ceil((CARTESIA_CLONE_MAX_BYTES * 4) / 3) + 4),
        mimeType: z.string().max(80).default('audio/mpeg'),
        language: z.enum(CARTESIA_LANGUAGES).default('en'),
        /** The user confirms it is their voice, or that they have permission. */
        voiceConsent: z.literal(true),
      })
    )
    .mutation(async ({ input, ctx }) => {
      await assertCartesiaFeature('cloning');
      const apiKey = await requireOwnKey(ctx.user.uid);
      const voice = await callCartesia(() =>
        cartesiaService.cloneVoice({
          apiKey,
          clip: decodeBase64(input.audioBase64, 'Recording'),
          mimeType: input.mimeType,
          name: input.name,
          description: input.description,
          language: input.language,
        })
      );
      const id = randomUUID();
      await db.collection('voiceGenerations').doc(id).set({
        id,
        userId: ctx.user.uid,
        type: 'instant_clone',
        provider: 'cartesia',
        voiceId: voice.id,
        name: input.name,
        voiceConsent: true,
        creditsCharged: 0,
        status: 'completed',
        createdAt: new Date(),
        completedAt: new Date(),
      });
      return voice;
    }),

  /** New speech to go between two clips. The browser cuts and rejoins the audio. */
  repair: expensiveProcedure
    .use(requirePermission('generation.voice'))
    .input(
      z
        .object({
          voiceId: cartesiaVoiceIdSchema,
          text: z.string().trim().min(1).max(1000),
          language: z.enum(CARTESIA_LANGUAGES).default('en'),
          /** WAV, base64: what comes right before and after the new speech. */
          leftBase64: z.string().max(4_000_000).optional(),
          rightBase64: z.string().max(4_000_000).optional(),
        })
        .refine((v) => v.leftBase64 || v.rightBase64, {
          message: 'Keep some of the recording before or after the part you replace',
        })
    )
    .mutation(async ({ input, ctx }) => {
      await assertCartesiaFeature('repair');
      const route = await resolveVoiceRoute(ctx.user.uid, 'cartesia');
      const text = sanitizePrompt(input.text);
      const credits = creditsForProviderCost(USD_PER_CHAR * (INFILL_BASE_CHARS + text.length));
      return withReservation(
        {
          userId: ctx.user.uid,
          modelId: 'cartesia-infill',
          provider: 'cartesia',
          estimatedCredits: credits,
          creditsPayable: true,
          byok: route.byok,
        },
        async () => {
          const audio = await callCartesia(() =>
            cartesiaService.infill({
              apiKey: route.apiKey,
              voiceId: input.voiceId,
              language: input.language,
              text,
              left: input.leftBase64 ? decodeBase64(input.leftBase64, 'Left clip') : undefined,
              right: input.rightBase64 ? decodeBase64(input.rightBase64, 'Right clip') : undefined,
            })
          );
          return { result: { audioBase64: audio.toString('base64'), contentType: 'audio/wav' } };
        }
      );
    }),

  pronunciations: protectedProcedure
    .input(
      z.object({
        universeId: z
          .string()
          .min(1)
          .max(128)
          .regex(/^[^/]+$/),
      })
    )
    .query(async ({ input, ctx }) => {
      await assertCartesiaFeature('pronunciation');
      await assertCollaborator(input.universeId, ctx.user);
      return getPronunciations(input.universeId);
    }),

  setPronunciation: protectedProcedure
    .input(
      z.object({
        universeId: z
          .string()
          .min(1)
          .max(128)
          .regex(/^[^/]+$/),
        text: z.string().trim().min(1).max(80),
        /** Empty removes the entry. */
        sayAs: z
          .string()
          .trim()
          .max(160)
          .refine((v) => v === '' || SAY_AS_PATTERN.test(v), {
            message: 'Spell it with letters and hyphens, like "kay-LIN"',
          }),
      })
    )
    .mutation(async ({ input, ctx }) => {
      await assertCartesiaFeature('pronunciation');
      await assertCollaborator(input.universeId, ctx.user);
      return setPronunciation(
        input.universeId,
        { text: input.text, sayAs: input.sayAs },
        ctx.user.uid
      );
    }),

  talk: expensiveProcedure
    .use(requirePermission('generation.voice'))
    .input(
      z
        .object({
          entityId: z.string().min(1).max(128),
          message: z.string().trim().min(1).max(1000).optional(),
          audioBase64: z.string().min(1).max(6_000_000).optional(),
          mimeType: z.string().max(80).optional(),
          language: z.enum(CARTESIA_LANGUAGES).default('en'),
          history: z
            .array(
              z.object({
                role: z.enum(['user', 'assistant']),
                content: z.string().min(1).max(1000),
              })
            )
            .max(12)
            .default([]),
        })
        .refine((v) => v.message || v.audioBase64, { message: 'Say or type something first' })
    )
    .mutation(async ({ input, ctx }) => {
      await assertCartesiaFeature('characterChat');
      const entity = await assertEntityVisible(input.entityId, ctx.user.address);
      if (!CHAT_KINDS.includes(entity.kind)) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: 'You can only talk to characters' });
      }
      const route = await resolveVoiceRoute(ctx.user.uid, 'cartesia');
      const charge = { userId: ctx.user.uid, provider: 'cartesia', creditsPayable: true };

      let message = input.message;
      if (!message) {
        const audio = decodeBase64(input.audioBase64!, 'Recording');
        message = await withReservation(
          { ...charge, modelId: 'ink-whisper-cartesia', estimatedCredits: 1, byok: route.byok },
          async () => {
            const heard = await callCartesia(() =>
              cartesiaService.transcribe({
                apiKey: route.apiKey,
                audio,
                mimeType: input.mimeType ?? 'audio/webm',
                language: input.language,
              })
            );
            if (!heard.text) {
              throw new TRPCError({
                code: 'BAD_REQUEST',
                message: "Didn't catch that. Try again.",
              });
            }
            return { result: heard.text.slice(0, 1000) };
          }
        );
      }

      const reply = await replyInCharacter({
        userId: ctx.user.uid,
        character: {
          name: entity.name,
          kind: entity.kind,
          description: entity.description,
          metadata: entity.metadata as Record<string, unknown> | null,
        },
        history: input.history,
        message: sanitizePrompt(message),
        ownKeys: await getByokProviderSet(ctx.user.uid),
      }).catch((err) => {
        if (!(err instanceof NoKeyAvailableError)) throw err;
        throw new TRPCError({ code: 'FORBIDDEN', message: err.message, cause: err });
      });

      const [voiceId, features] = await Promise.all([
        characterVoice(entity.id, entity.metadata as Record<string, unknown> | null),
        getCartesiaFeatures(),
      ]);
      const entries =
        features.pronunciation && entity.universeAddress
          ? await getPronunciations(entity.universeAddress)
          : [];
      const spoken = applyPronunciations(reply, entries);
      const audio = await withReservation(
        {
          ...charge,
          modelId: CARTESIA_TTS_MODEL_ID,
          estimatedCredits: quoteVoiceTtsCredits('cartesia', spoken.length),
          byok: route.byok,
          meta: { feature: 'character_chat', entityId: entity.id },
        },
        async () => ({
          result: await callCartesia(() =>
            synthesizeWithRoute({
              route,
              userId: ctx.user.uid,
              text: spoken,
              voiceId,
              language: input.language,
            })
          ),
        })
      );
      return {
        heard: message,
        reply,
        audioBase64: audio.audioBuffer.toString('base64'),
        contentType: audio.contentType,
      };
    }),
});

async function assertCollaborator(
  universeId: string,
  user: { uid: string; address?: string | null }
): Promise<void> {
  if (await isUniverseCollaborator(universeId, user.address ?? user.uid)) return;
  throw new TRPCError({
    code: 'FORBIDDEN',
    message: 'Only people who work on this universe can do that',
  });
}

/** The voice its creators gave the character, else a stock one. */
async function characterVoice(
  entityId: string,
  metadata: Record<string, unknown> | null
): Promise<string> {
  const snap = await db
    .collection('voiceProfiles')
    .where('castMemberId', '==', entityId)
    .limit(20)
    .get();
  for (const doc of snap.docs) {
    const id = doc.data().cartesiaVoiceId;
    if (typeof id === 'string' && id) return id;
  }
  const gender = String(metadata?.gender ?? '').toLowerCase();
  return /^(m|male|man|boy)$/.test(gender) ? DEFAULT_CHAT_VOICES.male : DEFAULT_CHAT_VOICES.other;
}
