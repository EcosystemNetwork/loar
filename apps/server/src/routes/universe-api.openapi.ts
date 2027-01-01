/**
 * OpenAPI 3.1 description of the Universe API REST surface (/v1/universes),
 * served at GET /v1/openapi.json.
 *
 * Nothing here is written twice by hand:
 *   - request bodies come from the tRPC procedures' own zod input schemas;
 *   - response schemas are zod, and the type checks at the bottom of this
 *     file fail the build if one stops matching what its procedure returns;
 *   - universe-api.openapi.test.ts fails if a REST route has no entry here.
 */
import type { inferRouterOutputs } from '@trpc/server';
import { z } from 'zod';
import { universeApiRouter } from '../routers/universeApi/universeApi.routes';
import { ENTITY_KINDS } from '../routers/entities/entities.types';
import { COVERED_KINDS } from '../services/universe-api/terms';
import { WEBHOOK_EVENTS } from '../services/universe-api/webhooks';
import { GEAR_SLOTS } from '../services/universe-api/gear';
import { PIPELINES, PRODUCTION_STAGES, STAGE_STATUSES } from '../services/universe-api/production';
import { OBJECTIVE_TYPES } from '../services/showrunner/questlog';
import { MOODS } from '../services/showrunner/moods';
import { ERROR_REASONS } from '../services/universe-api/errors';
import {
  DAILY_UPLOAD_BYTES,
  MAX_UPLOAD_BYTES,
  UPLOAD_TYPES,
} from '../services/universe-api/uploads';

// ── Response schemas ──────────────────────────────────────────────────

const nullableString = z.string().nullable();

export const UsageTerms = z
  .object({
    commercial: z.boolean().describe('May be used in a work that is sold or monetized'),
    derivatives: z.boolean().describe('May be modified: remeshed, restyled, re-rigged, adapted'),
    royaltyBps: z.number().int().describe('Owed on revenue from the work, in basis points'),
    attribution: z.enum(['required', 'none']),
    attributionText: nullableString,
    covers: z.array(z.enum(COVERED_KINDS)),
    notes: nullableString,
  })
  .meta({ id: 'UsageTerms' });

const AccessLevel = z.enum(['owner', 'team', 'grant', 'license', 'public', 'none']);

export const UniverseAccess = z
  .object({
    level: AccessLevel,
    canRead: z.boolean(),
    canReadAssets: z.boolean(),
    canSubmit: z.boolean(),
    canManage: z.boolean(),
    expiresAt: nullableString,
  })
  .meta({ id: 'UniverseAccess' });

export const LicenseBlock = z
  .object({
    basis: AccessLevel,
    termsId: nullableString,
    terms: UsageTerms.nullable(),
    summary: z.string(),
    acceptRequired: z.boolean(),
    accepted: z.boolean(),
    acceptedAt: nullableString,
    assetsWithheld: z
      .boolean()
      .describe('True until the current termsId is accepted. Assets are null meanwhile.'),
  })
  .meta({ id: 'LicenseBlock' });

export const AccessSummary = z
  .object({
    universeId: z.string(),
    name: z.string(),
    ...UniverseAccess.shape,
    license: LicenseBlock,
    settings: z
      .object({
        publicRead: z.boolean(),
        publicAssets: z.boolean(),
        openSubmissions: z.boolean(),
        publicTerms: UsageTerms,
        customPublicTerms: z.boolean(),
      })
      .optional()
      .describe('Owners only'),
    howToGetAccess: z.object({ requestGrant: z.string(), licenseOffers: z.string() }).nullable(),
  })
  .meta({ id: 'AccessSummary' });

const ManifestModel = z
  .object({
    glbUrl: z.string().describe('Best body to load: rigged if there is one, else static'),
    webGlbUrl: nullableString.describe('Compressed copy for WebGL and mobile'),
    rigged: z.boolean(),
    rigType: nullableString,
    riggedGlbUrl: nullableString,
    staticGlbUrl: nullableString,
    thumbnailUrl: nullableString,
    turntableUrl: nullableString,
    usdzUrl: nullableString,
    provider: nullableString,
    animations: z.array(
      z.object({
        name: z.string(),
        preset: z.string(),
        url: z.string(),
        webUrl: nullableString,
      })
    ),
    alternates: z.array(
      z.object({ glbUrl: z.string(), label: nullableString, contributor: nullableString })
    ),
  })
  .meta({ id: 'ManifestModel' });

const GearMount = z
  .object({
    bone: z.string(),
    position: z.tuple([z.number(), z.number(), z.number()]).describe('Metres, bone space'),
    rotation: z
      .tuple([z.number(), z.number(), z.number(), z.number()])
      .describe('Quaternion [x, y, z, w]'),
    scale: z.number(),
    calibrated: z.boolean().describe('false: a slot default, not yet checked on a body'),
  })
  .meta({ id: 'GearMount' });

export const ManifestGear = z
  .object({
    slot: z.enum(GEAR_SLOTS),
    fit: z.enum(['rigid', 'skinned']),
    size: z.tuple([z.number(), z.number()]).describe('Inventory grid cells [w, h]'),
    iconUrl: nullableString,
    bodyTypes: z.array(z.string()).describe('["any"] or body types like brawler-m'),
    skeleton: nullableString,
    mounts: z
      .object({
        stowed: GearMount.nullable(),
        held: GearMount.nullable(),
        byBodyType: z.record(
          z.string(),
          z.object({ stowed: GearMount.nullable(), held: GearMount.nullable() })
        ),
      })
      .nullable()
      .describe('Rigid gear only'),
    grip: z.tuple([z.number(), z.number(), z.number()]).nullable(),
    fits: z.record(
      z.string(),
      z.object({
        status: z.enum(['pass', 'fail']),
        fittedModelUrl: nullableString,
        checkedAt: nullableString,
        reportUrl: nullableString,
      })
    ),
  })
  .meta({ id: 'ManifestGear' });

const Stage = z.enum(PRODUCTION_STAGES);
const StageStatus = z.enum(STAGE_STATUSES);

export const Production = z
  .object({
    pipeline: z
      .enum(PIPELINES)
      .describe(
        'character (person): reference, model, rig. item (thing, vehicle): model, plus gear if it has a slot. place: reference, model optional. none: no assets expected'
      ),
    stages: z.partialRecord(
      Stage,
      z.object({
        status: StageStatus.describe(
          'done; missing (work on it); blocked (an earlier stage first); in_review (a submission is waiting for the owner); needs_check (exists but cannot be verified)'
        ),
        required: z.boolean().describe('false: optional, does not hold back complete'),
        detail: nullableString,
        blockedBy: Stage.nullable(),
      })
    ),
    missing: z.array(Stage).describe('Required stages not done, in pipeline order'),
    next: Stage.nullable().describe('The first stage that can be worked on now'),
    complete: z.boolean(),
    skeleton: nullableString.describe('Bone-name standard, e.g. tripo-biped-41'),
    skeletonSource: z.enum(['declared', 'inferred']).nullable(),
    gear: z
      .object({
        slot: z.string(),
        fit: z.enum(['rigid', 'skinned']).nullable(),
        size: z.tuple([z.number(), z.number()]).nullable().describe('Inventory grid cells [w, h]'),
        source: z.enum(['gear', 'catalog']),
        mountsCalibrated: z
          .boolean()
          .nullable()
          .describe('Rigid only: every mount was checked on a body'),
        fitsPassed: z.number(),
        fitsNeeded: z.number(),
      })
      .nullable(),
    factory: z
      .object({
        stage: nullableString,
        status: nullableString,
        submissionId: nullableString,
        reportUrl: nullableString,
        updatedAt: nullableString,
      })
      .nullable(),
  })
  .meta({ id: 'Production' });

export const ManifestEntity = z
  .object({
    id: z.string(),
    name: z.string(),
    kind: z.string(),
    description: z.string(),
    parentId: nullableString,
    portraitUrl: nullableString,
    appearance: nullableString,
    fields: z.record(
      z.string(),
      z.union([z.string(), z.number(), z.boolean(), z.array(z.string())])
    ),
    assets: z
      .object({
        references: z.partialRecord(
          z.enum(['character', 'outfit', 'prop', 'environment', 'style']),
          z.array(z.string())
        ),
        locks: z.record(z.string(), z.boolean()),
        visualReferenceUrls: z.array(z.string()),
        model: ManifestModel.nullable(),
        voiceSampleUrl: nullableString,
        audio: z.array(z.object({ url: z.string(), role: z.string(), title: nullableString })),
        gear: ManifestGear.nullable(),
      })
      .nullable()
      .describe('null when your access does not include assets, or terms are not accepted'),
    contributors: z.array(z.object({ uid: z.string(), credit: nullableString })),
    production: Production,
    updatedAt: nullableString,
  })
  .meta({ id: 'ManifestEntity' });

export const ProductionReport = z
  .object({
    universeId: z.string(),
    version: z.string().describe('The manifest version this was computed from'),
    generatedAt: z.string(),
    summary: z.object({
      entities: z.number(),
      complete: z.number(),
      stages: z.record(Stage, z.record(StageStatus, z.number())),
      next: z.record(Stage, z.number()),
    }),
    entities: z.array(
      z.object({
        id: z.string(),
        name: z.string(),
        kind: z.string(),
        updatedAt: nullableString,
        production: Production,
      })
    ),
    truncated: z.boolean(),
  })
  .meta({ id: 'ProductionReport' });

export const Manifest = z
  .object({
    schemaVersion: z.number(),
    version: z.string().describe('Content hash. Same value as the ETag.'),
    generatedAt: z.string(),
    universe: z.object({
      id: z.string(),
      name: z.string(),
      description: z.string(),
      imageUrl: nullableString,
      creator: nullableString,
      chain: nullableString,
      isPrivate: z.boolean(),
    }),
    access: UniverseAccess,
    license: LicenseBlock.nullable(),
    style: z.object({
      styleGuide: z.string(),
      loreRules: z.array(z.object({ rule: z.string(), type: z.string() })),
      negativePrompts: z.array(z.string()),
      referenceImageUrls: z.array(z.string()),
      canonStylePackEntityId: nullableString,
    }),
    entities: z.array(ManifestEntity),
    relations: z.array(z.object({ sourceId: z.string(), targetId: z.string(), type: z.string() })),
    truncated: z.boolean().describe('More than 1,000 entities; filter with kinds'),
  })
  .meta({ id: 'Manifest' });

const SubmissionKind = z.enum(['image', 'model', 'audio', 'entity']);

export const Submission = z
  .object({
    id: z.string(),
    universeId: z.string(),
    submitter: z.string(),
    submitterAccess: z.string(),
    kind: SubmissionKind,
    url: nullableString,
    mimeType: nullableString,
    entityId: nullableString,
    proposedEntity: z
      .object({ name: z.string(), kind: z.enum(ENTITY_KINDS), description: z.string() })
      .nullable(),
    referenceSlot: nullableString,
    audioRole: nullableString,
    title: z.string(),
    notes: nullableString,
    credit: nullableString,
    rights: z.string(),
    metadata: z
      .record(z.string(), z.unknown())
      .nullable()
      .describe('What the submitter sent as metadata, e.g. { fitCheck }'),
    status: z.enum(['pending', 'reviewing', 'approved', 'rejected', 'withdrawn']),
    review: z
      .object({
        by: z.string(),
        at: nullableString,
        note: nullableString,
        appliedTo: nullableString.describe('The entity the work was applied to'),
      })
      .nullable(),
    createdAt: nullableString,
    updatedAt: nullableString,
  })
  .meta({ id: 'Submission' });

export const Grant = z
  .object({
    universeId: z.string(),
    grantee: z.string(),
    status: z.enum(['pending', 'active', 'revoked']),
    permissions: z.array(z.string()),
    expiresAt: nullableString,
    label: nullableString,
    message: nullableString,
    terms: UsageTerms,
    termsSummary: z.string(),
    createdBy: nullableString,
    createdAt: nullableString,
    updatedAt: nullableString,
  })
  .meta({ id: 'Grant' });

export const Offer = z
  .object({
    id: z.string(),
    universeId: z.string(),
    title: z.string(),
    description: z.string(),
    dealType: z.enum(['LICENSE', 'BUY']),
    priceWei: z.string().describe('Always 0: offers are free'),
    durationDays: z.number().nullable().describe('null = perpetual'),
    terms: UsageTerms,
    termsSummary: z.string(),
    payoutAddress: z.string().describe("The universe owner's account id"),
    active: z.boolean(),
    totalSales: z.number(),
    createdAt: nullableString,
    updatedAt: nullableString,
  })
  .meta({ id: 'Offer' });

export const License = z
  .object({
    id: z.string(),
    offerId: z.string(),
    universeId: z.string(),
    buyer: z.string(),
    dealType: z.string(),
    pricePaid: z.string(),
    txHash: nullableString,
    terms: UsageTerms,
    startTime: nullableString,
    endTime: nullableString,
    status: z.string(),
  })
  .meta({ id: 'License' });

export const RoyaltyReport = z
  .object({
    id: z.string(),
    universeId: z.string(),
    licensee: z.string(),
    basis: z.string(),
    royaltyBps: z.number(),
    periodStart: z.string(),
    periodEnd: z.string(),
    grossRevenue: z.string(),
    currency: z.string(),
    amountWei: z.string(),
    txHash: z.string(),
    notes: nullableString,
    createdAt: nullableString,
  })
  .meta({ id: 'RoyaltyReport' });

export const Webhook = z
  .object({
    id: z.string(),
    universeId: z.string(),
    subscriber: z.string(),
    audience: z.enum(['owner', 'self']),
    url: z.string(),
    events: z.array(z.enum(WEBHOOK_EVENTS)),
    active: z.boolean(),
    disabledReason: nullableString,
    consecutiveFailures: z.number(),
    lastDelivery: z
      .object({
        at: nullableString,
        ok: z.boolean(),
        statusCode: z.number().nullable(),
        error: nullableString,
      })
      .nullable(),
    createdAt: nullableString,
  })
  .meta({ id: 'Webhook' });

export const WebhookWithSecret = z
  .object({
    ...Webhook.shape,
    secret: z.string().describe('whsec_… Shown once. Verifies X-Loar-Signature.'),
  })
  .meta({ id: 'WebhookWithSecret' });

export const WebhookUpdated = z
  .object({ ...Webhook.shape, secret: z.string().optional().describe('Only when rotated') })
  .meta({ id: 'WebhookUpdated' });

export const Upload = z
  .object({
    url: z.string().describe('Pass as `url` in POST …/submissions'),
    bytes: z.number(),
    contentHash: z.string(),
    mimeType: z.string(),
  })
  .meta({ id: 'Upload' });

export const ApiError = z
  .object({
    error: z.object({
      code: z.string().describe('tRPC error code, e.g. FORBIDDEN, NOT_FOUND, CONFLICT'),
      reason: z
        .enum(ERROR_REASONS)
        .optional()
        .describe(
          'Which rule failed, when there is a specific one. Branch on this, not on message.'
        ),
      message: z.string(),
      issues: z.array(z.unknown()).optional().describe('Validation problems, if any'),
    }),
  })
  .meta({ id: 'Error' });

// ── Routes ────────────────────────────────────────────────────────────

export const StoryPoint = z
  .object({
    id: z.string().describe('`start`, or the id of the episode that has just happened'),
    title: z.string(),
  })
  .meta({ id: 'StoryPoint' });

const EntityRef = z.object({ id: z.string(), name: z.string() }).meta({ id: 'EntityRef' });

export const NpcStatus = z
  .object({
    character: EntityRef,
    ready: z.boolean().describe('Dialogue and quests will work for you now'),
    blockers: z.array(
      z.object({
        reason: z.enum([
          'NPC_UNAVAILABLE',
          'NPC_NOT_OFFERED',
          'NO_ASSET_ACCESS',
          'TERMS_NOT_ACCEPTED',
        ]),
        message: z.string(),
      })
    ),
    voice: z
      .object({ modelId: z.string(), voiceId: z.string() })
      .nullable()
      .describe("The voice the universe's team picked, used by `speak`"),
    greeting: z.string().nullable().describe('What they say first, if the team wrote something'),
    storyPoints: z.array(StoryPoint),
  })
  .meta({ id: 'NpcStatus' });

const PlayerQuest = z
  .object({
    id: z.string().describe('Your id for the quest'),
    title: z.string(),
    summary: z.string(),
    completeLine: z.string().describe('For the giver to say when it is finished. May be empty.'),
    reward: z.string(),
    status: z.enum(['active', 'done', 'failed']),
    objectives: z.array(
      z.object({
        type: z.enum(OBJECTIVE_TYPES),
        description: z.string(),
        target: EntityRef.nullable(),
        count: z.number(),
        done: z.number().describe('How many of `count` so far'),
      })
    ),
    startedAt: z.string(),
    endedAt: z.string().nullable(),
  })
  .meta({ id: 'PlayerQuest' });

export const QuestReport = z
  .object({
    quest: PlayerQuest,
    justEnded: z.boolean().describe('True only on the call that finished or failed the quest'),
    trust: z.number().describe('0 hostile, 50 neutral, 100 devoted'),
  })
  .meta({ id: 'QuestReport' });

export const NpcReply = z
  .object({
    reply: z.string(),
    mood: z.enum(MOODS),
    character: EntityRef,
    storyPoint: StoryPoint,
    action: z
      .object({
        name: z.string(),
        args: z.array(z.object({ name: z.string(), value: z.string() })),
      })
      .nullable()
      .describe('One of the actions you offered, which your game should now carry out'),
    suggestions: z.array(z.string()).describe('What the player could say next, if you asked'),
    trust: z
      .number()
      .nullable()
      .describe('How much they trust this player, 0 to 100. Null without `playerId`.'),
    quest: PlayerQuest.nullable().describe('The quest the player has just taken, from `quests`'),
    audio: z
      .object({
        contentType: z.string(),
        base64: z.string(),
        timings: z
          .array(z.object({ word: z.string(), start: z.number(), end: z.number() }))
          .nullable()
          .optional()
          .describe(
            'With `timings`: when each word is said, in seconds from the start of the audio. Null when the voice gives none (Deepgram).'
          ),
      })
      .nullable()
      .describe('The spoken reply, when you asked for it with `speak`'),
    audioError: z.string().nullable().describe('Why there is no audio. The reply is still good.'),
    source: z
      .enum(['ai', 'own_gpu', 'written'])
      .describe(
        'Where the reply came from. `ai` is the normal one. When your credits have run out: `own_gpu` is the small model on your own computer, `written` is a line written ahead that answers nothing.'
      ),
  })
  .meta({ id: 'NpcReply' });

export const Heard = z
  .object({ text: z.string().describe('Empty when no words were heard') })
  .meta({ id: 'Heard' });

const Quest = z
  .object({
    title: z.string(),
    summary: z.string(),
    offerLine: z.string().describe('Spoken by the giver'),
    completeLine: z.string().describe('Spoken by the giver'),
    reward: z.string(),
    objectives: z.array(
      z.object({
        type: z.enum(OBJECTIVE_TYPES),
        description: z.string(),
        target: EntityRef.nullable().describe('An entity in the manifest'),
        count: z.number().int(),
      })
    ),
    canonBasis: z.array(z.string()).describe('Canon passages the quest grows out of, verbatim'),
  })
  .meta({ id: 'Quest' });

export const QuestList = z
  .object({
    giver: EntityRef,
    storyPoint: StoryPoint,
    quests: z.array(Quest).describe('May be fewer than asked for, or empty'),
    rejected: z
      .number()
      .int()
      .describe('Drafts dropped because they did not hold up against canon'),
  })
  .meta({ id: 'QuestList' });

const NpcLine = z.object({ text: z.string(), mood: z.enum(MOODS) }).meta({ id: 'NpcLine' });

export const BarkList = z
  .object({
    character: EntityRef,
    storyPoint: StoryPoint,
    lines: z.array(NpcLine).describe('May be fewer than asked for'),
  })
  .meta({ id: 'BarkList' });

export const NpcScene = z
  .object({
    storyPoint: StoryPoint,
    lines: z.array(z.object({ character: EntityRef, text: z.string(), mood: z.enum(MOODS) })),
  })
  .meta({ id: 'NpcScene' });

export const NpcPlayer = z
  .object({
    playerId: z.string(),
    trust: z.number().describe('0 hostile, 50 neutral, 100 devoted'),
    facts: z.array(z.string()).describe('What they remember, oldest first (last 30)'),
    lines: z.number().int().describe('How many times they have spoken to this player'),
    quests: z.array(PlayerQuest).describe('Quests taken from this character, oldest first'),
    updatedAt: z.string().nullable(),
  })
  .meta({ id: 'NpcPlayer' });

type Procedure = keyof typeof universeApiRouter._def.procedures;

export interface RouteSpec {
  method: 'get' | 'post' | 'patch' | 'delete';
  /** Hono path under /v1/universes, e.g. /:id/webhooks/:webhookId */
  path: string;
  operationId: string;
  summary: string;
  description?: string;
  scope: string;
  tag: string;
  /** Procedure whose zod input becomes the JSON body (minus path params). */
  bodyFrom?: Procedure;
  /** Raw file body instead of JSON. */
  binaryBody?: boolean;
  query?: Array<{ name: string; description: string; schema: Record<string, unknown> }>;
  headers?: Array<{ name: string; description: string; schema: Record<string, unknown> }>;
  status: number;
  response: z.ZodType | null;
  array?: boolean;
  /** Extra non-2xx responses worth naming. */
  extra?: Record<string, string>;
}

/** Path params and the procedure input fields they fill. */
const PATH_PARAMS: Record<string, { field: string; description: string }> = {
  id: { field: 'universeId', description: 'Universe ID or contract address' },
  entityId: { field: 'entityId', description: 'Entity ID' },
  characterId: { field: 'characterId', description: 'Entity ID of a `person`' },
  playerId: { field: 'playerId', description: 'Your own id for a player' },
  questId: { field: 'questId', description: 'Your own id for a quest' },
  submissionId: { field: 'submissionId', description: 'Submission ID' },
  webhookId: { field: 'webhookId', description: 'Webhook ID (whk_…)' },
};

export const ROUTES: RouteSpec[] = [
  {
    method: 'get',
    path: '/:id',
    operationId: 'getAccess',
    summary: 'Your access, usage terms, and how to get more',
    scope: 'universes.read',
    tag: 'Read',
    status: 200,
    response: AccessSummary,
  },
  {
    method: 'get',
    path: '/:id/manifest',
    operationId: 'getManifest',
    summary: 'The whole universe as one JSON document',
    description:
      'Canon, relations, house style, and every asset you may have. Send the ETag back as If-None-Match to get 304 until canon changes.',
    scope: 'universes.read',
    tag: 'Read',
    query: [
      {
        name: 'kinds',
        description: 'Comma-separated entity kinds to include, e.g. person,place,thing',
        schema: { type: 'string' },
      },
      {
        name: 'assets',
        description: '0 to leave assets out even if you may have them',
        schema: { type: 'string', enum: ['0', '1'] },
      },
    ],
    status: 200,
    response: Manifest,
    extra: { '304': 'Not modified since the ETag you sent' },
  },
  {
    method: 'get',
    path: '/:id/production',
    operationId: 'getProduction',
    summary: 'Production status of every entity: what is done, missing, blocked, or in review',
    description:
      'For asset factories. No canon text or asset URLs, so it is cheap to poll. The summary counts every entity; the list is filtered.',
    scope: 'universes.read',
    tag: 'Read',
    query: [
      {
        name: 'kinds',
        description: 'Comma-separated entity kinds, e.g. person,thing',
        schema: { type: 'string' },
      },
      {
        name: 'missing',
        description: 'Comma-separated stages; only entities missing one of them',
        schema: { type: 'string' },
      },
      {
        name: 'incomplete',
        description: '1 to list only entities with work left',
        schema: { type: 'string', enum: ['0', '1'] },
      },
    ],
    status: 200,
    response: ProductionReport,
  },
  {
    method: 'get',
    path: '/:id/entities/:entityId',
    operationId: 'getEntity',
    summary: 'One entity, as it appears in the manifest',
    scope: 'universes.read',
    tag: 'Read',
    status: 200,
    response: ManifestEntity,
  },
  {
    method: 'get',
    path: '/:id/story-points',
    operationId: 'listStoryPoints',
    summary: 'Moments an NPC can be placed at, in story order',
    scope: 'universes.read',
    tag: 'NPCs',
    status: 200,
    response: StoryPoint,
    array: true,
  },
  {
    method: 'get',
    path: '/:id/npcs',
    operationId: 'listNpcs',
    summary: 'Characters the universe offers to games',
    scope: 'universes.read',
    tag: 'NPCs',
    status: 200,
    response: EntityRef,
    array: true,
  },
  {
    method: 'get',
    path: '/:id/characters/:characterId/npc',
    operationId: 'getNpcStatus',
    summary: 'Whether you can use a character as an NPC, and what is missing',
    scope: 'universes.read',
    tag: 'NPCs',
    status: 200,
    response: NpcStatus,
  },
  {
    method: 'post',
    path: '/:id/characters/:characterId/dialogue',
    operationId: 'npcDialogue',
    summary: 'What a character says back',
    description:
      'The character knows only what they would know at `storyPoint`. Nothing is stored: send `history` with each call. AI generated, so expect a few seconds, more the first time for each character and story point.',
    scope: 'universes.read',
    tag: 'NPCs',
    bodyFrom: 'npcDialogue',
    status: 200,
    response: NpcReply,
    extra: {
      '403': 'Not offered to games, no asset access, or the usage terms are not accepted',
      '412': 'NPCs are not enabled on this server',
    },
  },
  {
    method: 'post',
    path: '/:id/characters/:characterId/quests',
    operationId: 'npcQuests',
    summary: 'Quests a character would give',
    description:
      'Every named target is an entity in the manifest, and every quest quotes the canon it grows out of. Slow (it is checked against canon): generate ahead of play and review before shipping.',
    scope: 'universes.read',
    tag: 'NPCs',
    bodyFrom: 'npcQuests',
    status: 200,
    response: QuestList,
    extra: {
      '403': 'Not offered to games, no asset access, or the usage terms are not accepted',
      '412': 'NPCs are not enabled on this server',
    },
  },
  {
    method: 'post',
    path: '/:id/characters/:characterId/barks',
    operationId: 'npcBarks',
    summary: 'Short lines a character says as players pass by',
    description:
      'Generate them ahead of play and ship them with your game: they cost nothing to use again.',
    scope: 'universes.read',
    tag: 'NPCs',
    bodyFrom: 'npcBarks',
    status: 200,
    response: BarkList,
    extra: {
      '403': 'Not offered to games, no asset access, or the usage terms are not accepted',
      '412': 'NPCs are not enabled on this server',
    },
  },
  {
    method: 'post',
    path: '/:id/scenes',
    operationId: 'npcScene',
    summary: 'Characters talking to each other',
    description:
      'Each line is written from what its speaker knows, so nobody gives away what only another character knows. Slow (one AI call a line): generate ahead of play.',
    scope: 'universes.read',
    tag: 'NPCs',
    bodyFrom: 'npcScene',
    status: 200,
    response: NpcScene,
    extra: {
      '403': 'Not offered to games, no asset access, or the usage terms are not accepted',
      '412': 'NPCs are not enabled on this server',
    },
  },
  {
    method: 'post',
    path: '/:id/hear',
    operationId: 'npcHear',
    summary: 'What a player said into their microphone',
    description:
      'Speech to text for browsers and engines without their own. Also needs the `generation.audio` scope. Uses your own speech provider key or your credits. The recording is not stored.',
    scope: 'universes.read',
    tag: 'NPCs',
    bodyFrom: 'npcHear',
    status: 200,
    response: Heard,
  },
  {
    method: 'get',
    path: '/:id/characters/:characterId/players/:playerId',
    operationId: 'getNpcPlayer',
    summary: 'What a character remembers about one of your players',
    scope: 'universes.read',
    tag: 'NPCs',
    status: 200,
    response: NpcPlayer,
  },
  {
    method: 'patch',
    path: '/:id/characters/:characterId/players/:playerId',
    operationId: 'npcRemember',
    summary: 'Tell a character what a player did in your game',
    scope: 'universes.read',
    tag: 'NPCs',
    bodyFrom: 'npcRemember',
    status: 200,
    response: NpcPlayer,
    extra: {
      '403': 'Not offered to games, no asset access, or the usage terms are not accepted',
      '412': 'NPCs are not enabled on this server',
    },
  },
  {
    method: 'delete',
    path: '/:id/characters/:characterId/players/:playerId',
    operationId: 'npcForget',
    summary: 'Delete what a character remembers about a player',
    scope: 'universes.read',
    tag: 'NPCs',
    status: 200,
    response: z.object({ playerId: z.string(), deleted: z.boolean() }),
  },
  {
    method: 'post',
    path: '/:id/characters/:characterId/players/:playerId/quests',
    operationId: 'npcStartQuest',
    summary: 'Give a player a quest from a character',
    description:
      'For quests handed out by your own UI. In conversation, send `quests` with the dialogue instead. Giving the same id again changes nothing.',
    scope: 'universes.read',
    tag: 'NPCs',
    bodyFrom: 'npcStartQuest',
    status: 200,
    response: NpcPlayer,
    extra: {
      '403': 'Not offered to games, no asset access, or the usage terms are not accepted',
      '404': 'No such character',
      '409': 'Too many unfinished quests from this character',
      '412': 'NPCs are not enabled on this server',
    },
  },
  {
    method: 'patch',
    path: '/:id/characters/:characterId/players/:playerId/quests/:questId',
    operationId: 'npcReportQuest',
    summary: 'Report how far a player is with a quest',
    description:
      'Send totals, not steps, so a repeated call does no harm. The quest is finished once every objective is. A quest that has ended does not change again.',
    scope: 'universes.read',
    tag: 'NPCs',
    bodyFrom: 'npcReportQuest',
    status: 200,
    response: QuestReport,
    extra: {
      '403': 'Not offered to games, no asset access, or the usage terms are not accepted',
      '404': 'No such character, or the player has no such quest',
      '412': 'NPCs are not enabled on this server',
    },
  },
  {
    method: 'post',
    path: '/:id/terms/accept',
    operationId: 'acceptTerms',
    summary: 'Accept the current usage terms',
    description:
      'Assets are withheld until you accept. Binding on your account. 409 if the terms changed since you read them.',
    scope: 'universes.submit',
    tag: 'Terms & licenses',
    bodyFrom: 'acceptTerms',
    status: 200,
    response: LicenseBlock,
  },
  {
    method: 'post',
    path: '/:id/access-requests',
    operationId: 'requestAccess',
    summary: 'Ask the owner for a grant',
    scope: 'universes.submit',
    tag: 'Access',
    bodyFrom: 'requestAccess',
    status: 201,
    response: Grant,
  },
  {
    method: 'get',
    path: '/:id/submissions',
    operationId: 'listSubmissions',
    summary: 'Your submissions (every submission, for the owner)',
    scope: 'universes.submit',
    tag: 'Submissions',
    query: [
      {
        name: 'status',
        description: 'Filter by status',
        schema: { type: 'string', enum: ['pending', 'approved', 'rejected', 'withdrawn'] },
      },
    ],
    status: 200,
    response: Submission,
    array: true,
  },
  {
    method: 'post',
    path: '/:id/submissions',
    operationId: 'submit',
    summary: 'Submit an image, model, audio, or a new entity for review',
    description:
      'Nothing reaches canon until the owner approves it. Send `url` or `dataBase64` (≤12MB); for bigger files use POST /uploads first. A `url` is checked: it must answer 2xx without a redirect and be at most 100MB. Send an Idempotency-Key header to make retries safe: the same key returns the first submission with 200 and `Idempotent-Replayed: true`.',
    scope: 'universes.submit',
    tag: 'Submissions',
    bodyFrom: 'submit',
    headers: [
      {
        name: 'Idempotency-Key',
        description:
          'Up to 200 printable ASCII characters, e.g. the file content hash. Scoped to you and this universe. Reusing a key for a different body is 409 IDEMPOTENCY_KEY_REUSED.',
        schema: { type: 'string', maxLength: 200 },
      },
    ],
    status: 201,
    response: Submission,
    extra: { '200': 'Replay: this Idempotency-Key already made the submission in the body' },
  },
  {
    method: 'get',
    path: '/:id/submissions/:submissionId',
    operationId: 'getSubmission',
    summary: 'One submission, with its review once the owner decides',
    description:
      'Poll this, or subscribe to the `submission.reviewed` webhook. Submissions you cannot see are 404.',
    scope: 'universes.submit',
    tag: 'Submissions',
    status: 200,
    response: Submission,
  },
  {
    method: 'delete',
    path: '/:id/submissions/:submissionId',
    operationId: 'withdrawSubmission',
    summary: 'Withdraw a pending submission',
    scope: 'universes.submit',
    tag: 'Submissions',
    status: 200,
    response: Submission,
  },
  {
    method: 'post',
    path: '/:id/uploads',
    operationId: 'upload',
    summary: 'Upload a file too big for dataBase64',
    description: `The body is the file itself. Up to ${MAX_UPLOAD_BYTES / 1024 / 1024}MB a file and ${DAILY_UPLOAD_BYTES / 1024 / 1024 / 1024}GB an account a day. Allowed: ${Object.keys(UPLOAD_TYPES).join(', ')}. An upload is not a submission.`,
    scope: 'universes.submit',
    tag: 'Submissions',
    binaryBody: true,
    query: [
      {
        name: 'filename',
        description: 'File name with extension; picks the stored type',
        schema: { type: 'string' },
      },
    ],
    status: 201,
    response: Upload,
    extra: { '413': 'File too large', '415': 'File type not allowed' },
  },
  {
    method: 'get',
    path: '/:id/offers',
    operationId: 'listOffers',
    summary: 'License offers you can take up',
    scope: 'universes.read',
    tag: 'Terms & licenses',
    status: 200,
    response: Offer,
    array: true,
  },
  {
    method: 'post',
    path: '/:id/licenses',
    operationId: 'buyLicense',
    summary: 'Take up a license offer',
    scope: 'universes.license',
    tag: 'Terms & licenses',
    bodyFrom: 'buyLicense',
    status: 201,
    response: License,
  },
  {
    method: 'get',
    path: '/:id/licenses',
    operationId: 'listLicenses',
    summary: 'Your licenses (every license, for the owner)',
    scope: 'universes.read',
    tag: 'Terms & licenses',
    status: 200,
    response: License,
    array: true,
  },
  {
    method: 'get',
    path: '/:id/royalties',
    operationId: 'listRoyaltyReports',
    summary: 'Your royalty reports (every report, for the owner)',
    scope: 'universes.read',
    tag: 'Terms & licenses',
    status: 200,
    response: RoyaltyReport,
    array: true,
  },
  {
    method: 'get',
    path: '/:id/webhooks',
    operationId: 'listWebhooks',
    summary: 'Your webhooks on this universe',
    scope: 'universes.read',
    tag: 'Webhooks',
    status: 200,
    response: Webhook,
    array: true,
  },
  {
    method: 'post',
    path: '/:id/webhooks',
    operationId: 'createWebhook',
    summary: 'Register a webhook endpoint',
    description:
      'Owners (with universes.manage) may take owner events; everyone may take events about themselves. The secret is in this response only.',
    scope: 'universes.submit',
    tag: 'Webhooks',
    bodyFrom: 'createWebhook',
    status: 201,
    response: WebhookWithSecret,
    extra: { '412': 'Webhooks are not enabled on this server' },
  },
  {
    method: 'patch',
    path: '/:id/webhooks/:webhookId',
    operationId: 'updateWebhook',
    summary: 'Change a webhook, switch it on or off, or rotate its secret',
    scope: 'universes.submit',
    tag: 'Webhooks',
    bodyFrom: 'updateWebhook',
    status: 200,
    response: WebhookUpdated,
  },
  {
    method: 'delete',
    path: '/:id/webhooks/:webhookId',
    operationId: 'deleteWebhook',
    summary: 'Delete a webhook',
    scope: 'universes.submit',
    tag: 'Webhooks',
    status: 200,
    response: z.object({ id: z.string(), deleted: z.boolean() }),
  },
  {
    method: 'post',
    path: '/:id/webhooks/:webhookId/test',
    operationId: 'testWebhook',
    summary: 'Queue a signed ping to the webhook',
    scope: 'universes.submit',
    tag: 'Webhooks',
    status: 202,
    response: z.object({ queued: z.boolean(), eventId: z.string() }),
  },
];

// ── Document ──────────────────────────────────────────────────────────

type Json = Record<string, any>;

const COMPONENT_PREFIX = '#/components/schemas/';

/** Point zod's $defs refs at OpenAPI components. */
function toComponentRefs(node: Json): Json {
  const text = JSON.stringify(node).replaceAll('"#/$defs/', `"${COMPONENT_PREFIX}`);
  const out = JSON.parse(text) as Json;
  delete out.$schema;
  delete out.$defs;
  delete out.id;
  return out;
}

function idOf(schema: z.ZodType): string | undefined {
  return z.globalRegistry.get(schema)?.id as string | undefined;
}

function jsonSchema(schema: z.ZodType, io: 'input' | 'output'): Json {
  const id = idOf(schema);
  if (id && io === 'output') return { $ref: `${COMPONENT_PREFIX}${id}` };
  return toComponentRefs(z.toJSONSchema(schema, { io, unrepresentable: 'any' }) as Json);
}

const COMPONENTS: z.ZodType[] = [
  UsageTerms,
  UniverseAccess,
  LicenseBlock,
  AccessSummary,
  ManifestModel,
  GearMount,
  ManifestGear,
  Production,
  ManifestEntity,
  ProductionReport,
  Manifest,
  Submission,
  Grant,
  Offer,
  License,
  RoyaltyReport,
  Webhook,
  WebhookWithSecret,
  WebhookUpdated,
  Upload,
  StoryPoint,
  EntityRef,
  NpcStatus,
  NpcReply,
  Heard,
  Quest,
  QuestList,
  NpcLine,
  BarkList,
  NpcScene,
  NpcPlayer,
  PlayerQuest,
  QuestReport,
  ApiError,
];

function toOpenApiPath(path: string) {
  return '/v1/universes' + path.replace(/:([A-Za-z]+)/g, (_m, p) => `{${p}}`);
}

function inputSchema(procedure: Procedure): z.ZodType {
  const def = (universeApiRouter._def.procedures[procedure] as any)._def;
  return def.inputs[0] as z.ZodType;
}

function bodySchema(route: RouteSpec): Json | null {
  if (!route.bodyFrom) return null;
  const schema = jsonSchema(inputSchema(route.bodyFrom), 'input');
  const fromPath = new Set(
    [...route.path.matchAll(/:([A-Za-z]+)/g)].map((m) => PATH_PARAMS[m[1]]?.field)
  );
  for (const field of fromPath) {
    if (!field) continue;
    delete schema.properties?.[field];
  }
  if (Array.isArray(schema.required)) {
    schema.required = schema.required.filter((f: string) => !fromPath.has(f));
    if (schema.required.length === 0) delete schema.required;
  }
  return schema;
}

let cached: Json | null = null;

export function buildOpenApiDocument(): Json {
  if (cached) return cached;
  // One pass over the registry: shared schemas reference each other by id.
  const all = z.toJSONSchema(z.globalRegistry, {
    io: 'output',
    unrepresentable: 'any',
    uri: (id) => `${COMPONENT_PREFIX}${id}`,
  }).schemas as Record<string, Json>;
  const schemas: Json = {};
  for (const s of COMPONENTS) {
    const id = idOf(s);
    if (!id || !all[id]) throw new Error(`OpenAPI component ${id ?? '?'} is missing`);
    schemas[id] = toComponentRefs(all[id]);
  }

  const paths: Json = {};
  for (const route of ROUTES) {
    const params = [...route.path.matchAll(/:([A-Za-z]+)/g)].map((m) => ({
      name: m[1],
      in: 'path',
      required: true,
      description: PATH_PARAMS[m[1]]?.description,
      schema: { type: 'string' },
    }));
    for (const q of route.query ?? []) {
      params.push({
        name: q.name,
        in: 'query',
        required: !!route.binaryBody && q.name === 'filename',
        description: q.description,
        schema: q.schema as never,
      });
    }
    for (const h of route.headers ?? []) {
      params.push({
        name: h.name,
        in: 'header',
        required: false,
        description: h.description,
        schema: h.schema as never,
      });
    }
    const body = bodySchema(route);
    const ok = route.response ? jsonSchema(route.response, 'output') : null;
    const responses: Json = {
      [String(route.status)]: {
        description: route.summary,
        ...(ok
          ? {
              content: {
                'application/json': { schema: route.array ? { type: 'array', items: ok } : ok },
              },
            }
          : {}),
        ...(route.operationId === 'getManifest'
          ? { headers: { ETag: { schema: { type: 'string' }, description: 'W/"<version>"' } } }
          : {}),
      },
      default: {
        description: 'Error',
        content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
      },
    };
    for (const [code, description] of Object.entries(route.extra ?? {})) {
      // A second 2xx (e.g. an idempotent replay) has the same body.
      const sameBody = ok && code.startsWith('2') && code !== '204';
      responses[code] = sameBody
        ? { description, content: { 'application/json': { schema: ok } } }
        : { description };
    }
    const op: Json = {
      operationId: route.operationId,
      summary: route.summary,
      ...(route.description ? { description: route.description } : {}),
      tags: [route.tag],
      'x-required-scope': route.scope,
      ...(params.length ? { parameters: params } : {}),
      ...(body
        ? { requestBody: { required: true, content: { 'application/json': { schema: body } } } }
        : {}),
      ...(route.binaryBody
        ? {
            requestBody: {
              required: true,
              content: {
                'application/octet-stream': { schema: { type: 'string', format: 'binary' } },
              },
            },
          }
        : {}),
      responses,
    };
    const key = toOpenApiPath(route.path);
    paths[key] = { ...(paths[key] ?? {}), [route.method]: op };
  }

  cached = {
    openapi: '3.1.0',
    info: {
      title: 'LOAR Universe API',
      version: '1.0.0',
      description:
        "Pull a LOAR universe's canon and game-ready assets into an engine or art tool, accept its usage terms, take a license, and send work back for the owner to review. Try any call against the universe id `sandbox`, a built-in demo that works with any key. Guide: https://github.com/EcosystemNetwork/loar/blob/main/docs/universe-api.md",
    },
    servers: [{ url: 'https://api.loar.fun' }],
    security: [{ bearer: [] }, { apiKey: [] }],
    tags: [
      { name: 'Read' },
      { name: 'NPCs' },
      { name: 'Terms & licenses' },
      { name: 'Access' },
      { name: 'Submissions' },
      { name: 'Webhooks' },
    ],
    paths,
    components: {
      securitySchemes: {
        bearer: { type: 'http', scheme: 'bearer', description: 'Authorization: Bearer loar_…' },
        apiKey: { type: 'apiKey', in: 'header', name: 'X-API-Key' },
      },
      schemas,
    },
    'x-webhook-events': [...WEBHOOK_EVENTS],
  };
  return cached;
}

// ── Compile-time drift checks ─────────────────────────────────────────
// Each line fails `tsc` if a response schema stops matching its procedure.

type Out = inferRouterOutputs<typeof universeApiRouter>;
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
type Check<T extends true> = T;

export type _DriftChecks = [
  Check<Same<z.infer<typeof AccessSummary>, Out['access']>>,
  Check<Same<z.infer<typeof Manifest>, Out['manifest']>>,
  Check<Same<z.infer<typeof ManifestEntity>, Out['entity']>>,
  Check<Same<z.infer<typeof ProductionReport>, Out['production']>>,
  Check<Same<z.infer<typeof LicenseBlock>, Out['acceptTerms']>>,
  Check<Same<z.infer<typeof Grant>, Out['requestAccess']>>,
  Check<Same<z.infer<typeof Submission>, Out['submit']>>,
  Check<Same<z.infer<typeof Submission>[], Out['listSubmissions']>>,
  Check<Same<z.infer<typeof Submission>, Out['getSubmission']>>,
  Check<Same<z.infer<typeof Submission>, Out['withdrawSubmission']>>,
  Check<Same<z.infer<typeof Offer>[], Out['listOffers']>>,
  Check<Same<z.infer<typeof License>, Out['buyLicense']>>,
  Check<Same<z.infer<typeof License>[], Out['listLicenses']>>,
  Check<Same<z.infer<typeof RoyaltyReport>[], Out['listRoyaltyReports']>>,
  Check<Same<z.infer<typeof Webhook>[], Out['listWebhooks']>>,
  Check<Same<z.infer<typeof WebhookWithSecret>, Out['createWebhook']>>,
  Check<Same<z.infer<typeof WebhookUpdated>, Out['updateWebhook']>>,
  Check<Same<z.infer<typeof StoryPoint>[], Out['storyPoints']>>,
  Check<Same<z.infer<typeof EntityRef>[], Out['npcs']>>,
  Check<Same<z.infer<typeof NpcStatus>, Out['npcStatus']>>,
  Check<Same<z.infer<typeof NpcReply>, Out['npcDialogue']>>,
  Check<Same<z.infer<typeof Heard>, Out['npcHear']>>,
  Check<Same<z.infer<typeof QuestList>, Out['npcQuests']>>,
  Check<Same<z.infer<typeof BarkList>, Out['npcBarks']>>,
  Check<Same<z.infer<typeof NpcScene>, Out['npcScene']>>,
  Check<Same<z.infer<typeof NpcPlayer>, Out['npcPlayer']>>,
  Check<Same<z.infer<typeof NpcPlayer>, Out['npcRemember']>>,
  Check<Same<z.infer<typeof NpcPlayer>, Out['npcStartQuest']>>,
  Check<Same<z.infer<typeof QuestReport>, Out['npcReportQuest']>>,
  Check<Same<{ playerId: string; deleted: boolean }, Out['npcForget']>>,
  Check<Same<{ id: string; deleted: boolean }, Out['deleteWebhook']>>,
  Check<Same<{ queued: boolean; eventId: string }, Out['testWebhook']>>,
];
