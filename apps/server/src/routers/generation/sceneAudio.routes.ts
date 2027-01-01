/**
 * Scene Audio Pipeline Router
 *
 * Reusable audio pipeline for any universe timeline — adds voices, SFX,
 * background music, and lip-sync to video scenes.
 *
 * Capabilities:
 *   sceneAudio.designVoice     — Create a voice profile for a cast member
 *   sceneAudio.generateDialogue — TTS dialogue for a scene
 *   sceneAudio.generateSFX      — Sound effects for a scene
 *   sceneAudio.generateMusic    — Background music for a scene or segment
 *   sceneAudio.lipSync          — Lip-sync video to dialogue audio
 *   sceneAudio.compositeScene   — Mix all audio layers onto a video
 *   sceneAudio.processTimeline  — Full pipeline: dialogue + SFX + music + lipsync + composite for a sequence of scenes
 *   sceneAudio.getVoiceProfiles — List voice profiles for a universe
 *   sceneAudio.getHistory       — Audio pipeline history for a universe
 *
 * Pricing:
 *   Voice design:    8 credits
 *   Dialogue TTS:    variable (per character count)
 *   SFX:             8 credits
 *   Music:           6 credits
 *   Lip-sync:        5 credits
 *   Composite:       2 credits
 *   Full pipeline:   sum of above per scene
 */
import { router, protectedProcedure, expensiveProcedure, requirePermission } from '../../lib/trpc';
import { PLATFORM_MARKUP, creditsAtMarkup } from '../../services/credits/pricing';
import { z } from 'zod';
import { randomUUID } from 'crypto';
import { db } from '../../lib/firebase';
import { elevenLabsService } from '../../services/elevenlabs';
import {
  quoteVoiceTtsCredits,
  resolveVoiceRoute,
  synthesizeWithRoute,
  type VoiceTier,
} from '../../services/voice-provider';
import { cartesiaDeliverySchema, cartesiaVoiceIdSchema } from '../../lib/cartesia-schemas';
import type { CartesiaDelivery } from '../../services/cartesia';
import { assertCartesiaFeature, getCartesiaFeatures } from '../../services/cartesia-features';
import { applyPronunciations, getPronunciations } from '../../services/pronunciations';
import { getByokProviderSet, NoKeyAvailableError } from '../../services/provider-keys';
import { transcribeWithDeepgram } from '../../services/voice-transcribe';
import { falService } from '../../services/fal';
import { lipSyncService } from '../../services/lipsync';
import { getStorageManager } from '../../services/storage';
import { trackQuests } from '../../services/quest-tracker';
import { sanitizePrompt } from '../../lib/prompt-sanitize';
import { assertSafeExternalUrl } from '../../lib/safe-fetch-url';
import { TRPCError } from '@trpc/server';
import { getPaidScope, withReservation } from '../../services/credits';
import { assertUniverseReadable } from '../../lib/universe-access';
import { isUniverseCollaborator } from '../../lib/universe-admin';
import { normalizeUniverseId } from '../../lib/universe-id';

// ── Pricing ─────────────────────────────────────────────────────────────

import { getPlatformConfig } from '../../services/platformConfig';

const SFX_COST_USD = 0.08;
const MUSIC_COST_USD = 0.04;
const VOICE_DESIGN_COST_USD = 0.08;
const LIPSYNC_COST_USD = 0.05;
const COMPOSITE_COST_USD = 0.02;
const TTS_COST_PER_CHAR_USD = 0.00004; // eleven_v3 rate
const DEEPGRAM_TTS_COST_PER_CHAR_USD = 0.00003; // Aura-2 rate
const CARTESIA_TTS_COST_PER_CHAR_USD = 0.00005; // Sonic rate

async function getMargins() {
  const cfg = await getPlatformConfig();
  return { fiatMargin: cfg.fiatMargin, loarMargin: cfg.loarMargin };
}
function withFiat(usd: number, fiatMargin = PLATFORM_MARKUP) {
  return Math.round(usd * fiatMargin * 100) / 100;
}
function toCredits(usd: number, fiatMargin = PLATFORM_MARKUP) {
  // Rounds up from the exact price: rounding to cents first could drop the margin.
  return creditsAtMarkup(usd, fiatMargin);
}

// ── Collections ─────────────────────────────────────────────────────────

const voiceProfilesCol = () => {
  if (!db) throw new Error('Firebase is not configured');
  return db.collection('voiceProfiles');
};

const sceneAudioCol = () => {
  if (!db) throw new Error('Firebase is not configured');
  return db.collection('sceneAudioJobs');
};

const soundNodesCol = () => {
  if (!db) throw new Error('Firebase is not configured');
  return db.collection('soundNodes');
};

type SceneAudioUser = { uid: string; address?: string | null };

async function assertSceneAudioReadable(universeId: string, user: SceneAudioUser): Promise<void> {
  // Voice profiles, job history, and timeline nodes are collaborator data,
  // so a signed-in stranger must not list them even on a public universe.
  await assertSceneAudioWritable(universeId, user);
  await assertUniverseReadable(universeId, user);
}

async function assertSceneAudioWritable(universeId: string, user: SceneAudioUser): Promise<void> {
  const caller = user.address ?? user.uid;
  if (!(await isUniverseCollaborator(universeId, caller))) {
    throw new TRPCError({
      code: 'FORBIDDEN',
      message: 'Not authorized to modify audio for this universe',
    });
  }
}

async function assertOwnsSoundNode(
  nodeId: string,
  user: SceneAudioUser
): Promise<Record<string, unknown>> {
  const doc = await soundNodesCol().doc(nodeId).get();
  if (!doc.exists) throw new Error('Sound node not found');
  const data = doc.data()!;
  if (data.createdBy === user.uid) return data;
  if (typeof data.universeId === 'string' && data.universeId.length > 0) {
    await assertSceneAudioWritable(data.universeId, user);
    return data;
  }
  throw new Error('Not authorized to update this sound node');
}

// ── Credit helpers ──────────────────────────────────────────────────────

async function deductCredits(userId: string, _credits: number): Promise<void> {
  // Credits/points retired — generation is BYOK. Kill switch only.
  const { assertGenerationAllowed } = await import('../../lib/generation-guards');
  await assertGenerationAllowed(userId, 0);
}

async function refundCredits(_userId: string, _credits: number, _jobId?: string): Promise<void> {
  // Credits/points retired — nothing to refund.
}

// ── Upload helper ───────────────────────────────────────────────────────

async function uploadAudioBuffer(buffer: Buffer, filename: string): Promise<string> {
  const manifest = await getStorageManager().upload(buffer, `scene-audio-${filename}`);
  return manifest.uploads[0]?.url ?? '';
}

/**
 * Which voice service a scene uses when the caller doesn't say. Cartesia only when
 * every speaker has a Cartesia voice (the clips are joined, so they must share one
 * audio format) and the user has their own key; otherwise the usual default.
 */
async function sceneTier(
  userId: string,
  profiles: Array<Record<string, any> | null | undefined>
): Promise<VoiceTier> {
  if (profiles.length === 0 || !profiles.every((p) => p?.cartesiaVoiceId)) return 'standard';
  if (!(await getCartesiaFeatures()).sceneVoices) return 'standard';
  return (await getByokProviderSet(userId)).has('cartesia') ? 'cartesia' : 'standard';
}

/** The voice profiles a scene's lines use, and the tier that fits all of them. */
async function loadDialogueVoices(
  userId: string,
  dialogue: Array<{ voiceProfileId: string }>
): Promise<{ profiles: Record<string, any>; voiceTier: VoiceTier }> {
  const ids = [...new Set(dialogue.map((d) => d.voiceProfileId))];
  const docs = await Promise.all(ids.map((id) => voiceProfilesCol().doc(id).get()));
  const profiles: Record<string, any> = {};
  for (const doc of docs) {
    if (doc.exists) profiles[doc.id] = doc.data();
  }
  return {
    profiles,
    voiceTier: await sceneTier(
      userId,
      ids.map((id) => profiles[id])
    ),
  };
}

/**
 * Who made a voice profile, if it belongs to this universe. Profiles are looked
 * up by an id from the request, so one from another universe shares nothing.
 */
function profileCreatorIn(
  universeId: string,
  profile: Record<string, any> | null | undefined
): string | null {
  if (typeof profile?.universeId !== 'string' || typeof profile.createdBy !== 'string') return null;
  return normalizeUniverseId(profile.universeId) === normalizeUniverseId(universeId)
    ? profile.createdBy
    : null;
}

/**
 * Speak one line. Callers must have checked that the user is on the universe's
 * team: that is what lets them use a teammate's voice profile. Some callers already hold a credit reservation for the whole
 * job; the scene, timeline and batch ones don't, so the line is charged here.
 */
async function synthesizeSceneLine(opts: {
  userId: string;
  universeId: string;
  text: string;
  profile?: Record<string, any> | null;
  voiceTier: VoiceTier;
  delivery?: CartesiaDelivery;
}): Promise<{ audioBuffer: Buffer; provider: string; tier: VoiceTier; creditsHint: number }> {
  const route = await resolveVoiceRoute(opts.userId, opts.voiceTier);
  let text = sanitizePrompt(opts.text);
  let voiceId = route.provider === 'elevenlabs' ? opts.profile?.voiceId : undefined;
  let delivery: CartesiaDelivery | undefined;
  if (route.provider === 'cartesia') {
    voiceId = opts.profile?.cartesiaVoiceId;
    if (!voiceId) {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: `${opts.profile?.characterName ?? 'This character'} has no Cartesia voice yet`,
      });
    }
    const features = await getCartesiaFeatures();
    if (features.pronunciation) {
      text = applyPronunciations(text, await getPronunciations(opts.universeId));
    }
    if (features.delivery) delivery = opts.delivery;
  }
  const speak = () =>
    synthesizeWithRoute({
      route,
      userId: opts.userId,
      profileCreatorUid: profileCreatorIn(opts.universeId, opts.profile),
      text,
      voiceId,
      gender: opts.profile?.gender,
      elevenModelId: 'eleven_v3',
      stability: opts.profile?.stability ?? 0.5,
      similarityBoost: 0.75,
      style: opts.profile?.style ?? 0.3,
      delivery,
    });
  const result = getPaidScope()
    ? await speak()
    : await withReservation(
        {
          userId: opts.userId,
          modelId: route.modelId,
          provider: route.provider,
          estimatedCredits: quoteVoiceTtsCredits(route.tier, opts.text.length),
          creditsPayable: true,
          byok: route.byok,
          meta: { feature: 'scene-dialogue' },
        },
        async () => ({ result: await speak() })
      );
  return {
    audioBuffer: result.audioBuffer,
    provider: route.provider,
    tier: route.tier,
    creditsHint: quoteVoiceTtsCredits(route.tier, opts.text.length),
  };
}

const DIALOGUE_COST_PER_CHAR_USD: Record<VoiceTier, number> = {
  standard: DEEPGRAM_TTS_COST_PER_CHAR_USD,
  pro: TTS_COST_PER_CHAR_USD,
  cartesia: CARTESIA_TTS_COST_PER_CHAR_USD,
};

function dialogueCostUsd(totalChars: number, tier: VoiceTier): number {
  return totalChars * DIALOGUE_COST_PER_CHAR_USD[tier];
}

async function resolvedDialogueTier(
  userId: string,
  requested: VoiceTier = 'standard'
): Promise<VoiceTier> {
  return (await resolveVoiceRoute(userId, requested)).tier;
}

// ── Schemas ─────────────────────────────────────────────────────────────

const dialogueLineSchema = z.object({
  speaker: z.string().min(1),
  text: z.string().min(1).max(5000),
  voiceProfileId: z.string().min(1),
  /** Cartesia voices only; ignored by the others. */
  delivery: cartesiaDeliverySchema.optional(),
});

const sceneInputSchema = z.object({
  sceneId: z.string().min(1),
  title: z.string().min(1).max(200),
  videoUrl: z.string().url(),
  dialogue: z.array(dialogueLineSchema).default([]),
  sfxDescription: z.string().max(500).optional(),
  musicPrompt: z.string().max(500).optional(),
  musicDurationSec: z.number().min(5).max(47).default(10),
  hasFaces: z.boolean().default(true),
  skipLipsync: z.boolean().default(false),
});

// ── Router ──────────────────────────────────────────────────────────────

export const sceneAudioRouter = router({
  /**
   * Design a voice profile for a character in a universe.
   * Saves to Firestore for reuse across scenes and sessions.
   */
  // INF-6: ElevenLabs voice design (~$0.08 per call).
  designVoice: expensiveProcedure
    .input(
      z.object({
        universeId: z.string().min(1),
        characterName: z.string().min(1).max(100),
        description: z.string().min(10).max(500),
        gender: z.enum(['male', 'female', 'neutral']),
        age: z.enum(['young', 'middle_aged', 'old']),
        accent: z.string().default('american'),
        accentStrength: z.number().min(0.3).max(2.0).default(1.0),
        previewText: z.string().min(10).max(500),
        /** Voice personality tuning */
        stability: z.number().min(0).max(1).default(0.5),
        style: z.number().min(0).max(1).default(0.3),
        /** Optional: link to a cast member entity */
        castMemberId: z.string().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      await assertSceneAudioWritable(input.universeId, ctx.user);
      const { fiatMargin } = await getMargins();
      const credits = toCredits(VOICE_DESIGN_COST_USD, fiatMargin);
      const jobId = randomUUID();

      return withReservation(
        {
          userId: ctx.user.uid,
          modelId: 'elevenlabs-voice-design',
          provider: 'elevenlabs',
          estimatedCredits: credits,
          creditsPayable: true,
          byok: false,
          meta: { generationId: jobId, universeId: input.universeId },
        },
        async () => {
          const { resolveProviderKey: resolveElevenDesign } = await import('../../lib/byok');
          const elevenDesignKey = await resolveElevenDesign(ctx.user.uid, 'elevenlabs');
          const result = await elevenLabsService.designVoice({
            name: `${input.characterName} - ${input.universeId}`,
            description: input.description,
            gender: input.gender,
            age: input.age,
            accent: input.accent,
            accentStrength: input.accentStrength,
            text: input.previewText,
            apiKey: elevenDesignKey,
          });
          if (result.voiceId) {
            const { recordSharedVoice, isPlatformProviderKey } =
              await import('../../lib/shared-voice-access');
            if (!elevenDesignKey || isPlatformProviderKey(elevenDesignKey, 'ELEVENLABS_API_KEY')) {
              await recordSharedVoice({
                voiceId: result.voiceId,
                ownerUid: ctx.user.uid,
                provider: 'elevenlabs',
                source: 'design',
              });
            }
          }

          // Upload preview audio
          let previewUrl: string | undefined;
          if (result.audioBuffer.length > 0) {
            previewUrl = await uploadAudioBuffer(result.audioBuffer, `voice-preview/${jobId}.mp3`);
          }

          // Save voice profile to Firestore
          const profile = {
            id: jobId,
            universeId: input.universeId,
            characterName: input.characterName,
            voiceId: result.voiceId,
            description: input.description,
            gender: input.gender,
            age: input.age,
            accent: input.accent,
            stability: input.stability,
            style: input.style,
            previewUrl,
            castMemberId: input.castMemberId || null,
            createdBy: ctx.user.uid,
            createdAt: new Date(),
          };

          await voiceProfilesCol().doc(jobId).set(profile);

          return { result: { id: jobId, voiceId: result.voiceId, previewUrl, credits } };
        }
      );
    }),

  /**
   * List voice profiles for a universe.
   */
  getVoiceProfiles: protectedProcedure
    .input(z.object({ universeId: z.string().min(1) }))
    .query(async ({ input, ctx }) => {
      await assertSceneAudioReadable(input.universeId, ctx.user);
      const snap = await voiceProfilesCol()
        .where('universeId', '==', input.universeId)
        .orderBy('createdAt', 'desc')
        .get();
      return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    }),

  /**
   * Give a character a Cartesia voice. Updates the character's profile when it has
   * one, so its ElevenLabs voice (if any) stays available for the other tiers.
   */
  assignCartesiaVoice: protectedProcedure
    .input(
      z.object({
        universeId: z.string().min(1),
        characterName: z.string().min(1).max(100),
        voiceId: cartesiaVoiceIdSchema,
        voiceName: z.string().min(1).max(200),
        gender: z.enum(['male', 'female', 'neutral']).optional(),
        castMemberId: z.string().min(1).max(128).optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      await assertCartesiaFeature('sceneVoices');
      await assertSceneAudioWritable(input.universeId, ctx.user);
      const snap = await voiceProfilesCol()
        .where('universeId', '==', input.universeId)
        .orderBy('createdAt', 'desc')
        .get();
      const name = input.characterName.trim().toLowerCase();
      const existing =
        (input.castMemberId &&
          snap.docs.find((d) => d.data().castMemberId === input.castMemberId)) ||
        // By name only when that profile isn't tied to another character.
        snap.docs.find((d) => {
          const p = d.data();
          const linkedElsewhere = p.castMemberId && p.castMemberId !== input.castMemberId;
          return !linkedElsewhere && String(p.characterName).trim().toLowerCase() === name;
        });
      const voice = { cartesiaVoiceId: input.voiceId, cartesiaVoiceName: input.voiceName };

      if (existing) {
        await existing.ref.update({
          ...voice,
          ...(input.castMemberId ? { castMemberId: input.castMemberId } : {}),
          updatedAt: new Date(),
        });
        return { id: existing.id, ...voice };
      }
      const id = randomUUID();
      await voiceProfilesCol()
        .doc(id)
        .set({
          id,
          universeId: input.universeId,
          characterName: input.characterName.trim(),
          voiceId: null,
          ...voice,
          description: `Cartesia voice: ${input.voiceName}`,
          gender: input.gender ?? 'neutral',
          castMemberId: input.castMemberId ?? null,
          createdBy: ctx.user.uid,
          createdAt: new Date(),
        });
      return { id, ...voice };
    }),

  /**
   * Delete a voice profile.
   */
  deleteVoiceProfile: protectedProcedure
    .input(z.object({ profileId: z.string().min(1) }))
    .mutation(async ({ input, ctx }) => {
      const ref = voiceProfilesCol().doc(input.profileId);
      const doc = await ref.get();
      if (!doc.exists) throw new Error('Voice profile not found');
      const profile = doc.data()!;
      if (profile.createdBy !== ctx.user.uid) {
        if (typeof profile.universeId === 'string') {
          await assertSceneAudioWritable(profile.universeId, ctx.user);
        } else {
          throw new Error('Not authorized to delete this voice profile');
        }
      }
      await ref.delete();
      return { deleted: true };
    }),

  /**
   * Preview a voice profile with custom text (on-demand TTS sample).
   * No credits charged — uses short preview text.
   */
  previewVoice: protectedProcedure
    .input(
      z.object({
        profileId: z.string().min(1),
        text: z.string().min(1).max(200),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const doc = await voiceProfilesCol().doc(input.profileId).get();
      if (!doc.exists) throw new Error('Voice profile not found');
      const profile = doc.data()!;
      if (typeof profile.universeId === 'string') {
        await assertSceneAudioReadable(profile.universeId, ctx.user);
      } else if (profile.createdBy !== ctx.user.uid) {
        throw new Error('Not authorized to preview this voice profile');
      }

      // A profile made from a Cartesia voice has no ElevenLabs voice to play.
      if (!profile.voiceId && profile.cartesiaVoiceId) {
        await assertCartesiaFeature('sceneVoices');
        if (!(await getByokProviderSet(ctx.user.uid)).has('cartesia')) {
          const cause = new NoKeyAvailableError('cartesia');
          throw new TRPCError({ code: 'FORBIDDEN', message: cause.message, cause });
        }
        const line = await synthesizeSceneLine({
          userId: ctx.user.uid,
          universeId: profile.universeId,
          text: input.text,
          profile,
          voiceTier: 'cartesia',
        });
        const audioUrl = await uploadAudioBuffer(
          line.audioBuffer,
          `voice-preview/${input.profileId}-${Date.now()}.mp3`
        );
        return { audioUrl };
      }

      const { resolveProviderKey } = await import('../../lib/byok');
      const apiKey = await resolveProviderKey(ctx.user.uid, 'elevenlabs');
      const { assertSharedVoiceUsable } = await import('../../lib/shared-voice-access');
      await assertSharedVoiceUsable({
        voiceId: profile.voiceId,
        callerUid: ctx.user.uid,
        apiKey,
        provider: 'elevenlabs',
        // Team membership was checked above.
        profileCreatorUid: profile.createdBy,
      });
      const result = await elevenLabsService.textToSpeech({
        text: sanitizePrompt(input.text),
        voiceId: profile.voiceId,
        modelId: 'eleven_v3',
        stability: profile.stability ?? 0.5,
        similarityBoost: 0.75,
        style: profile.style ?? 0.3,
        apiKey,
      });

      const audioUrl = await uploadAudioBuffer(
        result.audioBuffer,
        `voice-preview/${input.profileId}-${Date.now()}.mp3`
      );

      return { audioUrl };
    }),

  /**
   * Generate dialogue TTS for a scene's dialogue lines.
   * Returns a single merged audio file URL.
   */
  // INF-6: ElevenLabs TTS for scene dialogue.
  generateDialogue: expensiveProcedure
    .input(
      z.object({
        universeId: z.string().min(1),
        sceneId: z.string().min(1),
        dialogue: z.array(dialogueLineSchema).min(1),
        /** Omitted: Cartesia when every speaker has a Cartesia voice, else Standard. */
        voiceTier: z.enum(['standard', 'pro', 'cartesia']).optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      await assertSceneAudioWritable(input.universeId, ctx.user);
      const { profiles, voiceTier: defaultTier } = await loadDialogueVoices(
        ctx.user.uid,
        input.dialogue
      );

      // Calculate cost based on total character count
      const totalChars = input.dialogue.reduce((sum, d) => sum + d.text.length, 0);
      if (input.voiceTier === 'cartesia') await assertCartesiaFeature('sceneVoices');
      const voiceTier = input.voiceTier ?? defaultTier;
      const routePreview = await resolveVoiceRoute(ctx.user.uid, voiceTier);
      const costUsd = dialogueCostUsd(totalChars, routePreview.tier);
      const { fiatMargin } = await getMargins();
      const credits = Math.max(2, toCredits(costUsd, fiatMargin));
      const jobId = randomUUID();

      return withReservation(
        {
          userId: ctx.user.uid,
          modelId:
            routePreview.provider === 'elevenlabs' ? 'elevenlabs-dialogue' : routePreview.modelId,
          provider: routePreview.provider,
          estimatedCredits: credits,
          creditsPayable: true,
          byok: routePreview.byok,
          meta: { generationId: jobId, universeId: input.universeId, sceneId: input.sceneId },
        },
        async () => {
          const audioBuffers: Buffer[] = [];

          for (const line of input.dialogue) {
            const profile = profiles[line.voiceProfileId];
            if (!profile) {
              throw new Error(`Voice profile ${line.voiceProfileId} not found`);
            }

            const result = await synthesizeSceneLine({
              userId: ctx.user.uid,
              text: line.text,
              profile,
              universeId: input.universeId,
              voiceTier,
              delivery: line.delivery,
            });

            audioBuffers.push(result.audioBuffer);
            // Small silence gap between lines
            audioBuffers.push(Buffer.alloc(8820));
          }

          const merged = Buffer.concat(audioBuffers);
          const audioUrl = await uploadAudioBuffer(
            merged,
            `dialogue/${input.universeId}/${input.sceneId}-${jobId}.mp3`
          );

          // Record job
          await sceneAudioCol().doc(jobId).set({
            id: jobId,
            type: 'dialogue',
            universeId: input.universeId,
            sceneId: input.sceneId,
            audioUrl,
            dialogueCount: input.dialogue.length,
            totalChars,
            credits,
            createdBy: ctx.user.uid,
            createdAt: new Date(),
          });

          return { result: { id: jobId, audioUrl, credits, totalChars } };
        }
      );
    }),

  /**
   * Generate sound effects for a scene.
   */
  // INF-6: ElevenLabs SFX (~$0.08 per call).
  generateSFX: expensiveProcedure
    .input(
      z.object({
        universeId: z.string().min(1),
        sceneId: z.string().min(1),
        description: z.string().min(5).max(500),
        durationSec: z.number().min(0.5).max(22).optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      await assertSceneAudioWritable(input.universeId, ctx.user);
      const { fiatMargin } = await getMargins();
      const credits = toCredits(SFX_COST_USD, fiatMargin);
      const jobId = randomUUID();

      return withReservation(
        {
          userId: ctx.user.uid,
          modelId: 'elevenlabs-sfx',
          provider: 'elevenlabs',
          estimatedCredits: credits,
          creditsPayable: true,
          byok: false,
          meta: { generationId: jobId, universeId: input.universeId, sceneId: input.sceneId },
        },
        async () => {
          const { resolveProviderKey: resolveSfxKey } = await import('../../lib/byok');
          const sfxKey = await resolveSfxKey(ctx.user.uid, 'elevenlabs');
          const result = await elevenLabsService.soundEffect({
            text: sanitizePrompt(input.description),
            durationSeconds: input.durationSec,
            promptInfluence: 0.4,
            apiKey: sfxKey,
          });

          const audioUrl = await uploadAudioBuffer(
            result.audioBuffer,
            `sfx/${input.universeId}/${input.sceneId}-${jobId}.mp3`
          );

          await sceneAudioCol().doc(jobId).set({
            id: jobId,
            type: 'sfx',
            universeId: input.universeId,
            sceneId: input.sceneId,
            audioUrl,
            description: input.description,
            credits,
            createdBy: ctx.user.uid,
            createdAt: new Date(),
          });

          return { result: { id: jobId, audioUrl, credits } };
        }
      );
    }),

  /**
   * Generate background music for a scene or segment.
   */
  // INF-6: FAL music generation (~$0.04 per call).
  generateMusic: expensiveProcedure
    .input(
      z.object({
        universeId: z.string().min(1),
        sceneId: z.string().min(1),
        prompt: z.string().min(5).max(500),
        durationSec: z.number().min(5).max(47).default(30),
        model: z
          .enum(['fal-ai/stable-audio', 'fal-ai/musicgen/large', 'fal-ai/musicgen/stereo-large'])
          .default('fal-ai/stable-audio'),
      })
    )
    .mutation(async ({ input, ctx }) => {
      await assertSceneAudioWritable(input.universeId, ctx.user);
      const { fiatMargin } = await getMargins();
      const credits = toCredits(MUSIC_COST_USD, fiatMargin);
      const jobId = randomUUID();

      return withReservation(
        {
          userId: ctx.user.uid,
          modelId: input.model,
          provider: 'fal',
          estimatedCredits: credits,
          creditsPayable: true,
          byok: false,
          meta: { generationId: jobId, universeId: input.universeId, sceneId: input.sceneId },
        },
        async () => {
          const { resolveProviderKey: resolveMusicKey } = await import('../../lib/byok');
          const musicKey = await resolveMusicKey(ctx.user.uid, 'fal');
          const result = await falService.generateAudio({
            prompt: sanitizePrompt(input.prompt),
            model: input.model,
            durationSec: input.durationSec,
            apiKey: musicKey,
          });

          if (result.status === 'failed' || !result.audioUrl) {
            throw new Error(result.error || 'Music generation failed');
          }

          await sceneAudioCol().doc(jobId).set({
            id: jobId,
            type: 'music',
            universeId: input.universeId,
            sceneId: input.sceneId,
            audioUrl: result.audioUrl,
            prompt: input.prompt,
            durationSec: input.durationSec,
            model: input.model,
            credits,
            createdBy: ctx.user.uid,
            createdAt: new Date(),
          });

          return { result: { id: jobId, audioUrl: result.audioUrl, credits } };
        }
      );
    }),

  /**
   * Lip-sync a video to dialogue audio using computer vision.
   * Uses FAL's lipsync model (with sadtalker fallback) to detect faces
   * and re-render mouth movements to match the audio.
   */
  // INF-6: FAL lip-sync (~$0.05 per call).
  lipSync: expensiveProcedure
    .input(
      z.object({
        universeId: z.string().min(1),
        sceneId: z.string().min(1),
        videoUrl: z.string().url(),
        audioUrl: z.string().url(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      await assertSceneAudioWritable(input.universeId, ctx.user);
      try {
        assertSafeExternalUrl(input.videoUrl);
        assertSafeExternalUrl(input.audioUrl);
      } catch (err) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: err instanceof Error ? err.message : 'URL rejected',
        });
      }
      const { fiatMargin } = await getMargins();
      const credits = toCredits(LIPSYNC_COST_USD, fiatMargin);
      const jobId = randomUUID();

      return withReservation(
        {
          userId: ctx.user.uid,
          modelId: 'fal-lipsync',
          provider: 'fal',
          estimatedCredits: credits,
          byok: false,
          meta: { generationId: jobId, universeId: input.universeId, sceneId: input.sceneId },
        },
        async () => {
          const result = await lipSyncService.sync({
            videoUrl: input.videoUrl,
            audioUrl: input.audioUrl,
          });

          if (result.status === 'failed' || !result.videoUrl) {
            throw new Error(result.error || 'Lip-sync failed');
          }

          await sceneAudioCol().doc(jobId).set({
            id: jobId,
            type: 'lipsync',
            universeId: input.universeId,
            sceneId: input.sceneId,
            videoUrl: result.videoUrl,
            sourceVideoUrl: input.videoUrl,
            sourceAudioUrl: input.audioUrl,
            credits,
            createdBy: ctx.user.uid,
            createdAt: new Date(),
          });

          return { result: { id: jobId, videoUrl: result.videoUrl, credits } };
        }
      );
    }),

  /**
   * Full pipeline: process an entire scene through dialogue + SFX + music + lipsync.
   * Returns URLs for all generated audio layers plus the final composited result info.
   *
   * This is the main entry point when editing a universe timeline — call it per scene.
   */
  // INF-6: full scene audio pipeline (dialogue + SFX + music + lipsync).
  processScene: expensiveProcedure
    .input(
      z.object({
        universeId: z.string().min(1),
        scene: sceneInputSchema,
      })
    )
    .mutation(async ({ input, ctx }) => {
      const { scene, universeId } = input;
      await assertSceneAudioWritable(universeId, ctx.user);
      try {
        assertSafeExternalUrl(scene.videoUrl);
      } catch (err) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: err instanceof Error ? err.message : 'videoUrl rejected',
        });
      }
      const jobId = randomUUID();

      const voices = await loadDialogueVoices(ctx.user.uid, scene.dialogue);

      // Estimate total credits upfront
      const { fiatMargin } = await getMargins();
      let totalCredits = 0;

      // SFX (if provided)
      if (scene.sfxDescription) {
        totalCredits += toCredits(SFX_COST_USD, fiatMargin);
      }

      // Music (if provided)
      if (scene.musicPrompt) {
        totalCredits += toCredits(MUSIC_COST_USD, fiatMargin);
      }

      // Dialogue TTS
      if (scene.dialogue.length > 0) {
        const totalChars = scene.dialogue.reduce((sum, d) => sum + d.text.length, 0);
        const dialogueTier = await resolvedDialogueTier(ctx.user.uid, voices.voiceTier);
        totalCredits += Math.max(
          2,
          toCredits(dialogueCostUsd(totalChars, dialogueTier), fiatMargin)
        );

        // Lip-sync (if dialogue + faces + not skipped)
        if (scene.hasFaces && !scene.skipLipsync) {
          totalCredits += toCredits(LIPSYNC_COST_USD, fiatMargin);
        }
      }

      // Deduct all credits upfront
      if (totalCredits > 0) {
        await deductCredits(ctx.user.uid, totalCredits);
      }

      const results: Record<string, any> = {
        id: jobId,
        sceneId: scene.sceneId,
        title: scene.title,
        creditsCharged: totalCredits,
      };

      let creditsUsed = 0;

      const { resolveProviderKey: resolveSceneKey } = await import('../../lib/byok');
      const [sceneElevenKey, sceneFalKey] = await Promise.all([
        resolveSceneKey(ctx.user.uid, 'elevenlabs'),
        resolveSceneKey(ctx.user.uid, 'fal'),
      ]);

      try {
        // ── 1. Generate dialogue TTS ──
        let dialogueUrl: string | undefined;
        if (scene.dialogue.length > 0) {
          const { profiles, voiceTier } = voices;
          const audioBuffers: Buffer[] = [];
          for (const line of scene.dialogue) {
            const profile = profiles[line.voiceProfileId];
            if (!profile) {
              throw new Error(
                `Voice profile ${line.voiceProfileId} not found for speaker "${line.speaker}"`
              );
            }

            const ttsResult = await synthesizeSceneLine({
              userId: ctx.user.uid,
              text: line.text,
              profile,
              universeId,
              voiceTier,
              delivery: line.delivery,
            });
            audioBuffers.push(ttsResult.audioBuffer);
            audioBuffers.push(Buffer.alloc(8820)); // gap
          }

          if (audioBuffers.length > 0) {
            const merged = Buffer.concat(audioBuffers);
            dialogueUrl = await uploadAudioBuffer(
              merged,
              `dialogue/${universeId}/${scene.sceneId}-${jobId}.mp3`
            );
            results.dialogueUrl = dialogueUrl;
            const totalChars = scene.dialogue.reduce((s, d) => s + d.text.length, 0);
            creditsUsed += Math.max(
              2,
              toCredits(
                dialogueCostUsd(totalChars, await resolvedDialogueTier(ctx.user.uid, voiceTier)),
                (await getMargins()).fiatMargin
              )
            );
          }
        }

        // ── 2. Generate SFX ──
        let sfxUrl: string | undefined;
        if (scene.sfxDescription) {
          const sfxResult = await elevenLabsService.soundEffect({
            text: sanitizePrompt(scene.sfxDescription),
            durationSeconds: 10,
            promptInfluence: 0.4,
            apiKey: sceneElevenKey,
          });
          sfxUrl = await uploadAudioBuffer(
            sfxResult.audioBuffer,
            `sfx/${universeId}/${scene.sceneId}-${jobId}.mp3`
          );
          results.sfxUrl = sfxUrl;
          creditsUsed += toCredits(SFX_COST_USD, (await getMargins()).fiatMargin);
        }

        // ── 3. Generate Music ──
        let musicUrl: string | undefined;
        if (scene.musicPrompt) {
          const musicResult = await falService.generateAudio({
            prompt: sanitizePrompt(scene.musicPrompt),
            model: 'fal-ai/stable-audio',
            durationSec: scene.musicDurationSec,
            apiKey: sceneFalKey,
          });
          if (musicResult.status === 'completed' && musicResult.audioUrl) {
            musicUrl = musicResult.audioUrl;
            results.musicUrl = musicUrl;
            creditsUsed += toCredits(MUSIC_COST_USD, (await getMargins()).fiatMargin);
          }
        }

        // ── 4. Lip-sync (if dialogue + faces) ──
        let lipsyncVideoUrl: string | undefined;
        if (dialogueUrl && scene.hasFaces && !scene.skipLipsync) {
          const lipsyncResult = await lipSyncService.sync({
            videoUrl: scene.videoUrl,
            audioUrl: dialogueUrl,
          });
          if (lipsyncResult.status === 'completed' && lipsyncResult.videoUrl) {
            lipsyncVideoUrl = lipsyncResult.videoUrl;
            results.lipsyncVideoUrl = lipsyncVideoUrl;
            creditsUsed += toCredits(LIPSYNC_COST_USD, (await getMargins()).fiatMargin);
          }
        }

        // ── Summary ──
        results.status = 'completed';
        results.finalVideoUrl = lipsyncVideoUrl || scene.videoUrl;
        results.layers = {
          dialogue: !!dialogueUrl,
          sfx: !!sfxUrl,
          music: !!musicUrl,
          lipsync: !!lipsyncVideoUrl,
        };

        // Record job
        await sceneAudioCol()
          .doc(jobId)
          .set({
            ...results,
            type: 'pipeline',
            universeId,
            createdBy: ctx.user.uid,
            createdAt: new Date(),
          });

        trackQuests(ctx.user.uid, [{ questId: 'scene_audio_complete' }]);

        return results;
      } catch (err) {
        // Refund unused credits
        const refundAmount = totalCredits - creditsUsed;
        if (refundAmount > 0) {
          await refundCredits(ctx.user.uid, refundAmount, jobId);
        }

        // Still save partial results
        results.status = 'failed';
        results.error = err instanceof Error ? err.message : 'Pipeline failed';
        await sceneAudioCol()
          .doc(jobId)
          .set({
            ...results,
            type: 'pipeline',
            universeId,
            createdBy: ctx.user.uid,
            createdAt: new Date(),
          });

        throw err;
      }
    }),

  /**
   * Process multiple scenes in a timeline sequence.
   * Shares music segments across grouped scenes for continuity.
   */
  // INF-6: timeline-wide audio generation (large parallel fanout to paid APIs).
  processTimeline: expensiveProcedure
    .input(
      z.object({
        universeId: z.string().min(1),
        scenes: z.array(sceneInputSchema).min(1).max(100),
        /** Optional shared music prompt for the whole timeline segment */
        sharedMusicPrompt: z.string().max(500).optional(),
        sharedMusicDurationSec: z.number().min(5).max(47).default(47),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const { universeId, scenes } = input;
      await assertSceneAudioWritable(universeId, ctx.user);
      for (const s of scenes) {
        try {
          assertSafeExternalUrl(s.videoUrl);
        } catch (err) {
          throw new TRPCError({
            code: 'BAD_REQUEST',
            message: err instanceof Error ? err.message : 'videoUrl rejected',
          });
        }
      }
      const timelineId = randomUUID();

      const { resolveProviderKey: resolveTimelineKey } = await import('../../lib/byok');
      const [timelineElevenKey, timelineFalKey] = await Promise.all([
        resolveTimelineKey(ctx.user.uid, 'elevenlabs'),
        resolveTimelineKey(ctx.user.uid, 'fal'),
      ]);

      // Generate shared music if provided
      let sharedMusicUrl: string | undefined;
      if (input.sharedMusicPrompt) {
        const { fiatMargin } = await getMargins();
        const musicCredits = toCredits(MUSIC_COST_USD, fiatMargin);
        await deductCredits(ctx.user.uid, musicCredits);

        try {
          const musicResult = await falService.generateAudio({
            prompt: sanitizePrompt(input.sharedMusicPrompt),
            model: 'fal-ai/stable-audio',
            durationSec: input.sharedMusicDurationSec,
            apiKey: timelineFalKey,
          });
          if (musicResult.status === 'completed' && musicResult.audioUrl) {
            sharedMusicUrl = musicResult.audioUrl;
          }
        } catch (err) {
          console.error('Shared music generation failed:', err);
          const { fiatMargin: fm } = await getMargins();
          await refundCredits(ctx.user.uid, toCredits(MUSIC_COST_USD, fm), timelineId);
        }
      }

      // Process each scene
      const results: Array<{ sceneId: string; status: string; [key: string]: any }> = [];

      for (const scene of scenes) {
        try {
          // For scenes without their own music, we'll skip music gen
          // and the frontend can layer the shared music
          const { fiatMargin } = await getMargins();
          let sceneCredits = 0;
          const voices = await loadDialogueVoices(ctx.user.uid, scene.dialogue);

          if (scene.sfxDescription) sceneCredits += toCredits(SFX_COST_USD, fiatMargin);
          if (scene.musicPrompt) sceneCredits += toCredits(MUSIC_COST_USD, fiatMargin);

          if (scene.dialogue.length > 0) {
            const chars = scene.dialogue.reduce((s, d) => s + d.text.length, 0);
            const dialogueTier = await resolvedDialogueTier(ctx.user.uid, voices.voiceTier);
            sceneCredits += Math.max(
              2,
              toCredits(dialogueCostUsd(chars, dialogueTier), fiatMargin)
            );
            if (scene.hasFaces && !scene.skipLipsync) {
              sceneCredits += toCredits(LIPSYNC_COST_USD, fiatMargin);
            }
          }

          if (sceneCredits > 0) {
            await deductCredits(ctx.user.uid, sceneCredits);
          }

          // Generate audio layers
          const sceneResult: Record<string, any> = { sceneId: scene.sceneId };

          // Dialogue
          let dialogueUrl: string | undefined;
          if (scene.dialogue.length > 0) {
            const { profiles, voiceTier } = voices;
            const buffers: Buffer[] = [];
            for (const line of scene.dialogue) {
              const profile = profiles[line.voiceProfileId];
              if (!profile) {
                throw new Error(`Voice profile ${line.voiceProfileId} not found`);
              }
              const tts = await synthesizeSceneLine({
                userId: ctx.user.uid,
                text: line.text,
                profile,
                universeId,
                voiceTier,
                delivery: line.delivery,
              });
              buffers.push(tts.audioBuffer);
              buffers.push(Buffer.alloc(8820));
            }

            if (buffers.length > 0) {
              dialogueUrl = await uploadAudioBuffer(
                Buffer.concat(buffers),
                `dialogue/${universeId}/${scene.sceneId}-${timelineId}.mp3`
              );
              sceneResult.dialogueUrl = dialogueUrl;
            }
          }

          // SFX
          if (scene.sfxDescription) {
            const sfx = await elevenLabsService.soundEffect({
              text: sanitizePrompt(scene.sfxDescription),
              durationSeconds: 10,
              promptInfluence: 0.4,
              apiKey: timelineElevenKey,
            });
            sceneResult.sfxUrl = await uploadAudioBuffer(
              sfx.audioBuffer,
              `sfx/${universeId}/${scene.sceneId}-${timelineId}.mp3`
            );
          }

          // Scene-specific music
          if (scene.musicPrompt) {
            const music = await falService.generateAudio({
              prompt: sanitizePrompt(scene.musicPrompt),
              model: 'fal-ai/stable-audio',
              durationSec: scene.musicDurationSec,
              apiKey: timelineFalKey,
            });
            if (music.status === 'completed' && music.audioUrl) {
              sceneResult.musicUrl = music.audioUrl;
            }
          } else if (sharedMusicUrl) {
            sceneResult.musicUrl = sharedMusicUrl;
          }

          // Lip-sync
          if (dialogueUrl && scene.hasFaces && !scene.skipLipsync) {
            const sync = await lipSyncService.sync({
              videoUrl: scene.videoUrl,
              audioUrl: dialogueUrl,
            });
            if (sync.status === 'completed' && sync.videoUrl) {
              sceneResult.lipsyncVideoUrl = sync.videoUrl;
            }
          }

          sceneResult.status = 'completed';
          sceneResult.credits = sceneCredits;
          results.push(sceneResult as any);
        } catch (err: any) {
          results.push({
            sceneId: scene.sceneId,
            status: 'failed',
            error: err.message?.slice(0, 200),
          });
        }
      }

      // Save timeline job
      await sceneAudioCol()
        .doc(timelineId)
        .set({
          id: timelineId,
          type: 'timeline',
          universeId,
          sceneCount: scenes.length,
          completedCount: results.filter((r) => r.status === 'completed').length,
          failedCount: results.filter((r) => r.status === 'failed').length,
          sharedMusicUrl,
          results,
          createdBy: ctx.user.uid,
          createdAt: new Date(),
        });

      return {
        id: timelineId,
        sharedMusicUrl,
        results,
        summary: {
          total: scenes.length,
          completed: results.filter((r) => r.status === 'completed').length,
          failed: results.filter((r) => r.status === 'failed').length,
        },
      };
    }),

  /**
   * Estimate credits for a scene or timeline before processing.
   */
  estimateCost: protectedProcedure
    .input(
      z.object({
        scenes: z.array(
          z.object({
            dialogueChars: z.number().default(0),
            hasSFX: z.boolean().default(false),
            hasMusic: z.boolean().default(false),
            hasDialogue: z.boolean().default(false),
            hasFaces: z.boolean().default(true),
            skipLipsync: z.boolean().default(false),
          })
        ),
        includeSharedMusic: z.boolean().default(false),
      })
    )
    .query(async ({ input, ctx }) => {
      const { fiatMargin } = await getMargins();
      const dialogueTier = await resolvedDialogueTier(ctx.user.uid);
      let totalCredits = 0;
      const breakdown: Array<{ scene: number; credits: number; layers: string[] }> = [];

      for (let i = 0; i < input.scenes.length; i++) {
        const s = input.scenes[i];
        let sceneCredits = 0;
        const layers: string[] = [];

        if (s.hasSFX) {
          sceneCredits += toCredits(SFX_COST_USD, fiatMargin);
          layers.push('sfx');
        }
        if (s.hasMusic) {
          sceneCredits += toCredits(MUSIC_COST_USD, fiatMargin);
          layers.push('music');
        }
        if (s.hasDialogue && s.dialogueChars > 0) {
          sceneCredits += Math.max(
            2,
            toCredits(dialogueCostUsd(s.dialogueChars, dialogueTier), fiatMargin)
          );
          layers.push('dialogue');
          if (s.hasFaces && !s.skipLipsync) {
            sceneCredits += toCredits(LIPSYNC_COST_USD, fiatMargin);
            layers.push('lipsync');
          }
        }

        totalCredits += sceneCredits;
        breakdown.push({ scene: i, credits: sceneCredits, layers });
      }

      if (input.includeSharedMusic) {
        totalCredits += toCredits(MUSIC_COST_USD, fiatMargin);
      }

      return { totalCredits, breakdown };
    }),

  /**
   * Get audio pipeline history for a universe.
   */
  getHistory: protectedProcedure
    .input(
      z.object({
        universeId: z.string().min(1),
        limit: z.number().min(1).max(100).default(20),
      })
    )
    .query(async ({ input, ctx }) => {
      await assertSceneAudioReadable(input.universeId, ctx.user);
      const snap = await sceneAudioCol()
        .where('universeId', '==', input.universeId)
        .orderBy('createdAt', 'desc')
        .limit(input.limit)
        .get();
      return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    }),

  // ══════════════════════════════════════════════════════════════════════
  // SOUND NODES — First-class audio timeline entities
  //
  // Sound nodes sit alongside video nodes on the timeline. They can be:
  //   - Short SFX (0.5s - 22s)
  //   - Long background music (5s - 47s)
  //   - Dialogue clips (any length)
  //   - Ambient loops
  //
  // Each has independent volume, can span multiple video nodes,
  // and can be repositioned/trimmed on the timeline.
  // ══════════════════════════════════════════════════════════════════════

  /**
   * Create a sound node on the timeline.
   * Generates the audio (SFX, music, or dialogue) and places it as a node.
   */
  createSoundNode: protectedProcedure
    .input(
      z.object({
        universeId: z.string().min(1),
        /** Which type of audio to generate */
        kind: z.enum(['sfx', 'music', 'dialogue', 'ambient']),
        /** Text prompt for generation (SFX description, music prompt, or dialogue text) */
        prompt: z.string().min(1).max(1000),
        /** Duration in seconds (SFX: 0.5-22, music: 5-47) */
        durationSec: z.number().min(0.5).max(47).optional(),
        /** Volume 0-1, default 1.0 */
        volume: z.number().min(0).max(1).default(1.0),
        /** Position on timeline — which video node this starts at */
        startAtNodeId: z.number().int().min(0).optional(),
        /** Offset in seconds from the start of the video node */
        offsetSec: z.number().min(0).default(0),
        /** How many video nodes this sound spans (0 = just this node) */
        spanNodes: z.number().int().min(0).max(100).default(0),
        /** Voice profile ID (required for dialogue kind) */
        voiceProfileId: z.string().optional(),
        /** Music model preference */
        musicModel: z
          .enum(['fal-ai/stable-audio', 'fal-ai/musicgen/large', 'fal-ai/musicgen/stereo-large'])
          .default('fal-ai/stable-audio'),
        /** Whether this is a looping ambient sound */
        loop: z.boolean().default(false),
        /** Optional label for the timeline UI */
        label: z.string().max(100).optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      await assertSceneAudioWritable(input.universeId, ctx.user);
      const { fiatMargin } = await getMargins();
      const nodeId = randomUUID();

      let dialogueProfile: Record<string, any> | undefined;
      let voiceTier: VoiceTier = 'standard';
      if (input.kind === 'dialogue' && input.voiceProfileId) {
        dialogueProfile = (await voiceProfilesCol().doc(input.voiceProfileId).get()).data();
        voiceTier = await sceneTier(ctx.user.uid, [dialogueProfile]);
      }

      // Determine cost based on kind
      let costUsd: number;
      switch (input.kind) {
        case 'sfx':
        case 'ambient':
          costUsd = SFX_COST_USD;
          break;
        case 'music':
          costUsd = MUSIC_COST_USD;
          break;
        case 'dialogue': {
          const chars = input.prompt.length;
          costUsd = Math.max(
            0.02,
            dialogueCostUsd(chars, await resolvedDialogueTier(ctx.user.uid, voiceTier))
          );
          break;
        }
      }

      const credits = toCredits(costUsd, fiatMargin);

      return withReservation(
        {
          userId: ctx.user.uid,
          modelId: input.kind === 'music' ? input.musicModel : `sound-node-${input.kind}`,
          provider:
            input.kind === 'music' ? 'fal' : voiceTier === 'cartesia' ? 'cartesia' : 'elevenlabs',
          estimatedCredits: credits,
          creditsPayable: true,
          // sceneTier only picks Cartesia when the user has their own key.
          byok: voiceTier === 'cartesia',
          meta: { generationId: nodeId, universeId: input.universeId, kind: input.kind },
        },
        async () => {
          const { resolveProviderKey: resolveNodeKey } = await import('../../lib/byok');
          const [nodeElevenKey, nodeFalKey] = await Promise.all([
            resolveNodeKey(ctx.user.uid, 'elevenlabs'),
            resolveNodeKey(ctx.user.uid, 'fal'),
          ]);

          let audioUrl: string;

          switch (input.kind) {
            case 'sfx':
            case 'ambient': {
              const sfxResult = await elevenLabsService.soundEffect({
                text: sanitizePrompt(input.prompt),
                durationSeconds: input.durationSec ? Math.min(input.durationSec, 22) : undefined,
                promptInfluence: 0.4,
                apiKey: nodeElevenKey,
              });
              audioUrl = await uploadAudioBuffer(
                sfxResult.audioBuffer,
                `sound-nodes/${input.universeId}/${nodeId}.mp3`
              );
              break;
            }
            case 'music': {
              const musicResult = await falService.generateAudio({
                prompt: sanitizePrompt(input.prompt),
                model: input.musicModel,
                durationSec: input.durationSec || 30,
                apiKey: nodeFalKey,
              });
              if (musicResult.status === 'failed' || !musicResult.audioUrl) {
                throw new Error(musicResult.error || 'Music generation failed');
              }
              audioUrl = musicResult.audioUrl;
              break;
            }
            case 'dialogue': {
              if (!input.voiceProfileId) {
                throw new Error('voiceProfileId is required for dialogue sound nodes');
              }
              if (!dialogueProfile) {
                throw new Error(`Voice profile ${input.voiceProfileId} not found`);
              }
              const ttsResult = await synthesizeSceneLine({
                userId: ctx.user.uid,
                universeId: input.universeId,
                text: input.prompt,
                profile: dialogueProfile,
                voiceTier,
              });
              audioUrl = await uploadAudioBuffer(
                ttsResult.audioBuffer,
                `sound-nodes/${input.universeId}/${nodeId}.mp3`
              );
              break;
            }
          }

          const soundNode = {
            id: nodeId,
            universeId: input.universeId,
            kind: input.kind,
            prompt: input.prompt,
            audioUrl,
            volume: input.volume,
            startAtNodeId: input.startAtNodeId ?? null,
            offsetSec: input.offsetSec,
            spanNodes: input.spanNodes,
            durationSec: input.durationSec ?? null,
            loop: input.loop,
            label: input.label || `${input.kind} — ${input.prompt.slice(0, 40)}`,
            voiceProfileId: input.voiceProfileId ?? null,
            musicModel: input.kind === 'music' ? input.musicModel : null,
            credits,
            createdBy: ctx.user.uid,
            createdAt: new Date(),
            updatedAt: new Date(),
          };

          await soundNodesCol().doc(nodeId).set(soundNode);

          return { result: soundNode };
        }
      );
    }),

  /**
   * Batch-create sound nodes for multiple selected clips.
   * User selects video clips → generates SFX + music for all at once.
   */
  batchCreateSoundNodes: protectedProcedure
    .input(
      z.object({
        universeId: z.string().min(1),
        /** Array of sound node specs to generate */
        nodes: z
          .array(
            z.object({
              kind: z.enum(['sfx', 'music', 'dialogue', 'ambient']),
              prompt: z.string().min(1).max(1000),
              durationSec: z.number().min(0.5).max(47).optional(),
              volume: z.number().min(0).max(1).default(1.0),
              startAtNodeId: z.number().int().min(0).optional(),
              offsetSec: z.number().min(0).default(0),
              spanNodes: z.number().int().min(0).max(100).default(0),
              voiceProfileId: z.string().optional(),
              label: z.string().max(100).optional(),
              loop: z.boolean().default(false),
            })
          )
          .min(1)
          .max(50),
      })
    )
    .mutation(async ({ input, ctx }) => {
      await assertSceneAudioWritable(input.universeId, ctx.user);
      const { fiatMargin } = await getMargins();
      const { resolveProviderKey: resolveBatchKey } = await import('../../lib/byok');
      const [batchElevenKey, batchFalKey] = await Promise.all([
        resolveBatchKey(ctx.user.uid, 'elevenlabs'),
        resolveBatchKey(ctx.user.uid, 'fal'),
      ]);
      const results: Array<{
        id: string;
        kind: string;
        status: string;
        audioUrl?: string;
        error?: string;
      }> = [];

      for (const spec of input.nodes) {
        const nodeId = randomUUID();
        const voices = await loadDialogueVoices(
          ctx.user.uid,
          spec.kind === 'dialogue' && spec.voiceProfileId
            ? [{ voiceProfileId: spec.voiceProfileId }]
            : []
        );
        let costUsd: number;
        switch (spec.kind) {
          case 'sfx':
          case 'ambient':
            costUsd = SFX_COST_USD;
            break;
          case 'music':
            costUsd = MUSIC_COST_USD;
            break;
          case 'dialogue':
            costUsd = Math.max(
              0.02,
              dialogueCostUsd(
                spec.prompt.length,
                await resolvedDialogueTier(ctx.user.uid, voices.voiceTier)
              )
            );
            break;
        }

        const credits = toCredits(costUsd, fiatMargin);

        try {
          await deductCredits(ctx.user.uid, credits);

          let audioUrl: string;
          switch (spec.kind) {
            case 'sfx':
            case 'ambient': {
              const sfx = await elevenLabsService.soundEffect({
                text: sanitizePrompt(spec.prompt),
                durationSeconds: spec.durationSec ? Math.min(spec.durationSec, 22) : undefined,
                promptInfluence: 0.4,
                apiKey: batchElevenKey,
              });
              audioUrl = await uploadAudioBuffer(
                sfx.audioBuffer,
                `sound-nodes/${input.universeId}/${nodeId}.mp3`
              );
              break;
            }
            case 'music': {
              const music = await falService.generateAudio({
                prompt: sanitizePrompt(spec.prompt),
                model: 'fal-ai/stable-audio',
                durationSec: spec.durationSec || 30,
                apiKey: batchFalKey,
              });
              if (music.status === 'failed' || !music.audioUrl) {
                throw new Error(music.error || 'Music generation failed');
              }
              audioUrl = music.audioUrl;
              break;
            }
            case 'dialogue': {
              if (!spec.voiceProfileId) throw new Error('voiceProfileId required for dialogue');
              const profile = voices.profiles[spec.voiceProfileId];
              if (!profile) throw new Error('Voice profile not found');
              const tts = await synthesizeSceneLine({
                userId: ctx.user.uid,
                universeId: input.universeId,
                text: spec.prompt,
                profile,
                voiceTier: voices.voiceTier,
              });
              audioUrl = await uploadAudioBuffer(
                tts.audioBuffer,
                `sound-nodes/${input.universeId}/${nodeId}.mp3`
              );
              break;
            }
          }

          await soundNodesCol()
            .doc(nodeId)
            .set({
              id: nodeId,
              universeId: input.universeId,
              kind: spec.kind,
              prompt: spec.prompt,
              audioUrl,
              volume: spec.volume,
              startAtNodeId: spec.startAtNodeId ?? null,
              offsetSec: spec.offsetSec,
              spanNodes: spec.spanNodes,
              durationSec: spec.durationSec ?? null,
              loop: spec.loop,
              label: spec.label || `${spec.kind} — ${spec.prompt.slice(0, 40)}`,
              voiceProfileId: spec.voiceProfileId ?? null,
              credits,
              createdBy: ctx.user.uid,
              createdAt: new Date(),
              updatedAt: new Date(),
            });

          results.push({ id: nodeId, kind: spec.kind, status: 'completed', audioUrl });
        } catch (err: any) {
          results.push({
            id: nodeId,
            kind: spec.kind,
            status: 'failed',
            error: err.message?.slice(0, 200),
          });
        }
      }

      return {
        results,
        summary: {
          total: input.nodes.length,
          completed: results.filter((r) => r.status === 'completed').length,
          failed: results.filter((r) => r.status === 'failed').length,
        },
      };
    }),

  /**
   * Update a sound node's volume, position, or label.
   * Does not regenerate audio — just updates timeline placement and mix settings.
   */
  updateSoundNode: protectedProcedure
    .input(
      z.object({
        nodeId: z.string().min(1),
        volume: z.number().min(0).max(1).optional(),
        startAtNodeId: z.number().int().min(0).optional(),
        offsetSec: z.number().min(0).optional(),
        spanNodes: z.number().int().min(0).max(100).optional(),
        loop: z.boolean().optional(),
        label: z.string().max(100).optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const docRef = soundNodesCol().doc(input.nodeId);
      await assertOwnsSoundNode(input.nodeId, ctx.user);

      const updates: Record<string, any> = { updatedAt: new Date() };
      if (input.volume !== undefined) updates.volume = input.volume;
      if (input.startAtNodeId !== undefined) updates.startAtNodeId = input.startAtNodeId;
      if (input.offsetSec !== undefined) updates.offsetSec = input.offsetSec;
      if (input.spanNodes !== undefined) updates.spanNodes = input.spanNodes;
      if (input.loop !== undefined) updates.loop = input.loop;
      if (input.label !== undefined) updates.label = input.label;

      await docRef.update(updates);
      return { id: input.nodeId, ...updates };
    }),

  /**
   * Delete a sound node.
   */
  deleteSoundNode: protectedProcedure
    .input(z.object({ nodeId: z.string().min(1) }))
    .mutation(async ({ input, ctx }) => {
      const docRef = soundNodesCol().doc(input.nodeId);
      await assertOwnsSoundNode(input.nodeId, ctx.user);

      await docRef.delete();
      return { deleted: true };
    }),

  /**
   * List all sound nodes for a universe timeline.
   * Returns them ordered by position so the frontend can render them on the timeline.
   */
  listSoundNodes: protectedProcedure
    .input(
      z.object({
        universeId: z.string().min(1),
        /** Optional: filter by kind */
        kind: z.enum(['sfx', 'music', 'dialogue', 'ambient']).optional(),
      })
    )
    .query(async ({ input, ctx }) => {
      await assertSceneAudioReadable(input.universeId, ctx.user);
      // Firestore index ceiling: no soundNodes composite exists. Bound on the
      // single universeId equality (no orderBy → no composite needed), then filter
      // the optional kind and sort by createdAt asc in memory (no limit on this
      // endpoint, so no slice — the full timeline is returned).
      const snap = await soundNodesCol().where('universeId', '==', input.universeId).get();

      const ts = (v: unknown): number => {
        const d = v as { toMillis?: () => number } | number | undefined;
        if (d && typeof (d as { toMillis?: () => number }).toMillis === 'function') {
          return (d as { toMillis: () => number }).toMillis();
        }
        return typeof d === 'number' ? d : 0;
      };

      const docs = snap.docs
        .filter((d) => !input.kind || (d.data() as Record<string, unknown>).kind === input.kind)
        .sort(
          (a, b) =>
            ts((a.data() as Record<string, unknown>).createdAt) -
            ts((b.data() as Record<string, unknown>).createdAt)
        );

      return docs.map((d) => ({ id: d.id, ...d.data() }));
    }),

  /**
   * Bulk update volume for multiple sound nodes at once.
   * Used when adjusting the mix across the timeline.
   */
  bulkUpdateVolume: protectedProcedure
    .input(
      z.object({
        updates: z.array(
          z.object({
            nodeId: z.string().min(1),
            volume: z.number().min(0).max(1),
          })
        ),
      })
    )
    .mutation(async ({ input, ctx }) => {
      if (!db) throw new Error('Firebase is not configured');

      for (const u of input.updates) {
        await assertOwnsSoundNode(u.nodeId, ctx.user);
      }
      const batch = db.batch();
      for (const u of input.updates) {
        const ref = soundNodesCol().doc(u.nodeId);
        batch.update(ref, { volume: u.volume, updatedAt: new Date() });
      }
      await batch.commit();
      return { updated: input.updates.length };
    }),

  /**
   * Transcribe scene audio into timed captions (Nova-3 / Nova-2).
   * Accepts a remote audio URL (SSRF-checked) or a base64 buffer from the
   * browser MediaRecorder. Universe-scoped calls require collaborator access.
   */
  transcribeAudio: expensiveProcedure
    .use(requirePermission('generation.voice'))
    .input(
      z
        .object({
          universeId: z.string().min(1).optional(),
          audioUrl: z.string().url().optional(),
          audioBase64: z.string().min(1).max(35_000_000).optional(),
          mimeType: z.string().max(80).optional(),
          language: z.string().max(10).optional(),
          model: z.enum(['nova-3', 'nova-2']).optional(),
          diarize: z.boolean().optional(),
        })
        .refine((v) => !!v.audioUrl || !!v.audioBase64, {
          message: 'Provide audioUrl or audioBase64',
        })
    )
    .mutation(async ({ input, ctx }) => {
      if (input.universeId) {
        await assertSceneAudioWritable(input.universeId, ctx.user);
      }
      if (input.audioUrl) {
        try {
          assertSafeExternalUrl(input.audioUrl);
        } catch (err) {
          throw new TRPCError({
            code: 'BAD_REQUEST',
            message: err instanceof Error ? err.message : 'audioUrl rejected',
          });
        }
      }

      const { measureTranscriptionMinutes } = await import('../../services/voice-transcribe');
      const { quoteVoiceSttCredits } = await import('../../services/voice-provider');
      const minutes = await measureTranscriptionMinutes(input);
      return withReservation(
        {
          userId: ctx.user.uid,
          modelId: input.model === 'nova-2' ? 'nova-2-deepgram' : 'nova-3-deepgram',
          provider: 'deepgram',
          estimatedCredits: quoteVoiceSttCredits(minutes, false),
          creditsPayable: true,
          byok: false,
          meta: { universeId: input.universeId ?? null },
        },
        async () => {
          const result = await transcribeWithDeepgram({
            userId: ctx.user.uid,
            audioUrl: input.audioUrl,
            audioBase64: input.audioBase64,
            mimeType: input.mimeType,
            language: input.language,
            model: input.model,
            diarize: input.diarize,
          });
          return {
            result: {
              text: result.text,
              words: result.words,
              utterances: result.utterances,
              segments: result.segments,
              language: result.language ?? null,
              durationSec: result.durationSec,
              vtt: result.vtt,
              srt: result.srt,
              model: result.model,
              credits: result.credits,
            },
            actualCredits: result.credits,
          };
        }
      );
    }),
});
