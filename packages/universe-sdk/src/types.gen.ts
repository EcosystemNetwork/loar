// Generated from the LOAR Universe API OpenAPI document. Do not edit.
// Regenerate: pnpm -F server exec tsx scripts/gen-universe-sdk-types.ts
/* eslint-disable */

export type UsageTerms = {
  /** May be used in a work that is sold or monetized */
  commercial: boolean;
  /** May be modified: remeshed, restyled, re-rigged, adapted */
  derivatives: boolean;
  /** Owed on revenue from the work, in basis points */
  royaltyBps: number;
  attribution: 'required' | 'none';
  attributionText: string | null;
  covers: Array<'lore' | 'images' | 'models' | 'animations' | 'audio'>;
  notes: string | null;
};

export type UniverseAccess = {
  level: 'owner' | 'team' | 'grant' | 'license' | 'public' | 'none';
  canRead: boolean;
  canReadAssets: boolean;
  canSubmit: boolean;
  canManage: boolean;
  expiresAt: string | null;
};

export type LicenseBlock = {
  basis: 'owner' | 'team' | 'grant' | 'license' | 'public' | 'none';
  termsId: string | null;
  terms: UsageTerms | null;
  summary: string;
  acceptRequired: boolean;
  accepted: boolean;
  acceptedAt: string | null;
  /** True until the current termsId is accepted. Assets are null meanwhile. */
  assetsWithheld: boolean;
};

export type AccessSummary = {
  universeId: string;
  name: string;
  level: 'owner' | 'team' | 'grant' | 'license' | 'public' | 'none';
  canRead: boolean;
  canReadAssets: boolean;
  canSubmit: boolean;
  canManage: boolean;
  expiresAt: string | null;
  license: LicenseBlock;
  /** Owners only */
  settings?: {
    publicRead: boolean;
    publicAssets: boolean;
    openSubmissions: boolean;
    publicTerms: UsageTerms;
    customPublicTerms: boolean;
  };
  howToGetAccess: {
    requestGrant: string;
    licenseOffers: string;
  } | null;
};

export type ManifestModel = {
  /** Best body to load: rigged if there is one, else static */
  glbUrl: string;
  /** Compressed copy for WebGL and mobile */
  webGlbUrl: string | null;
  rigged: boolean;
  rigType: string | null;
  riggedGlbUrl: string | null;
  staticGlbUrl: string | null;
  thumbnailUrl: string | null;
  turntableUrl: string | null;
  usdzUrl: string | null;
  provider: string | null;
  animations: Array<{
    name: string;
    preset: string;
    url: string;
    webUrl: string | null;
  }>;
  alternates: Array<{
    glbUrl: string;
    label: string | null;
    contributor: string | null;
  }>;
};

export type GearMount = {
  bone: string;
  /** Metres, bone space */
  position: Array<unknown>;
  /** Quaternion [x, y, z, w] */
  rotation: Array<unknown>;
  scale: number;
  /** false: a slot default, not yet checked on a body */
  calibrated: boolean;
};

export type ManifestGear = {
  slot: 'head' | 'torso' | 'arms' | 'hands' | 'legs' | 'feet' | 'back' | 'quiver' | 'main_hand' | 'off_hand' | 'ranged';
  fit: 'rigid' | 'skinned';
  /** Inventory grid cells [w, h] */
  size: Array<unknown>;
  iconUrl: string | null;
  /** ["any"] or body types like brawler-m */
  bodyTypes: Array<string>;
  skeleton: string | null;
  /** Rigid gear only */
  mounts: {
    stowed: GearMount | null;
    held: GearMount | null;
    byBodyType: Record<string, {
      stowed: GearMount | null;
      held: GearMount | null;
    }>;
  } | null;
  grip: Array<unknown> | null;
  fits: Record<string, {
    status: 'pass' | 'fail';
    fittedModelUrl: string | null;
    checkedAt: string | null;
    reportUrl: string | null;
  }>;
};

export type Production = {
  /** character (person): reference, model, rig. item (thing, vehicle): model, plus gear if it has a slot. place: reference, model optional. none: no assets expected */
  pipeline: 'character' | 'item' | 'place' | 'none';
  stages: Partial<Record<'reference' | 'model' | 'rig' | 'gear', {
    /** done; missing (work on it); blocked (an earlier stage first); in_review (a submission is waiting for the owner); needs_check (exists but cannot be verified) */
    status: 'done' | 'missing' | 'blocked' | 'in_review' | 'needs_check';
    /** false: optional, does not hold back complete */
    required: boolean;
    detail: string | null;
    blockedBy: 'reference' | 'model' | 'rig' | 'gear' | null;
  }>>;
  /** Required stages not done, in pipeline order */
  missing: Array<'reference' | 'model' | 'rig' | 'gear'>;
  /** The first stage that can be worked on now */
  next: 'reference' | 'model' | 'rig' | 'gear' | null;
  complete: boolean;
  /** Bone-name standard, e.g. tripo-biped-41 */
  skeleton: string | null;
  skeletonSource: 'declared' | 'inferred' | null;
  gear: {
    slot: string;
    fit: 'rigid' | 'skinned' | null;
    /** Inventory grid cells [w, h] */
    size: Array<unknown> | null;
    source: 'gear' | 'catalog';
    /** Rigid only: every mount was checked on a body */
    mountsCalibrated: boolean | null;
    fitsPassed: number;
    fitsNeeded: number;
  } | null;
  factory: {
    stage: string | null;
    status: string | null;
    submissionId: string | null;
    reportUrl: string | null;
    updatedAt: string | null;
  } | null;
};

export type ManifestEntity = {
  id: string;
  name: string;
  kind: string;
  description: string;
  parentId: string | null;
  portraitUrl: string | null;
  appearance: string | null;
  fields: Record<string, string | number | boolean | Array<string>>;
  /** null when your access does not include assets, or terms are not accepted */
  assets: {
    references: Partial<Record<'character' | 'outfit' | 'prop' | 'environment' | 'style', Array<string>>>;
    locks: Record<string, boolean>;
    visualReferenceUrls: Array<string>;
    model: ManifestModel | null;
    voiceSampleUrl: string | null;
    audio: Array<{
      url: string;
      role: string;
      title: string | null;
    }>;
    gear: ManifestGear | null;
  } | null;
  contributors: Array<{
    uid: string;
    credit: string | null;
  }>;
  production: Production;
  updatedAt: string | null;
};

export type ProductionReport = {
  universeId: string;
  /** The manifest version this was computed from */
  version: string;
  generatedAt: string;
  summary: {
    entities: number;
    complete: number;
    stages: Partial<Record<'reference' | 'model' | 'rig' | 'gear', Partial<Record<'done' | 'missing' | 'blocked' | 'in_review' | 'needs_check', number>>>>;
    next: Partial<Record<'reference' | 'model' | 'rig' | 'gear', number>>;
  };
  entities: Array<{
    id: string;
    name: string;
    kind: string;
    updatedAt: string | null;
    production: Production;
  }>;
  truncated: boolean;
};

export type Manifest = {
  schemaVersion: number;
  /** Content hash. Same value as the ETag. */
  version: string;
  generatedAt: string;
  universe: {
    id: string;
    name: string;
    description: string;
    imageUrl: string | null;
    creator: string | null;
    chain: string | null;
    isPrivate: boolean;
  };
  access: UniverseAccess;
  license: LicenseBlock | null;
  style: {
    styleGuide: string;
    loreRules: Array<{
      rule: string;
      type: string;
    }>;
    negativePrompts: Array<string>;
    referenceImageUrls: Array<string>;
    canonStylePackEntityId: string | null;
  };
  entities: Array<ManifestEntity>;
  relations: Array<{
    sourceId: string;
    targetId: string;
    type: string;
  }>;
  /** More than 1,000 entities; filter with kinds */
  truncated: boolean;
};

export type Submission = {
  id: string;
  universeId: string;
  submitter: string;
  submitterAccess: string;
  kind: 'image' | 'model' | 'audio' | 'entity';
  url: string | null;
  mimeType: string | null;
  entityId: string | null;
  proposedEntity: {
    name: string;
    kind: 'person' | 'place' | 'thing' | 'faction' | 'event' | 'lore' | 'species' | 'vehicle' | 'technology' | 'organization' | 'moodboard' | 'style_pack' | 'voice' | 'likeness' | 'persona' | 'timeline' | 'reality' | 'dimension' | 'plane' | 'realm' | 'domain';
    description: string;
  } | null;
  referenceSlot: string | null;
  audioRole: string | null;
  title: string;
  notes: string | null;
  credit: string | null;
  rights: string;
  /** What the submitter sent as metadata, e.g. { fitCheck } */
  metadata: Record<string, unknown> | null;
  status: 'pending' | 'reviewing' | 'approved' | 'rejected' | 'withdrawn';
  review: {
    by: string;
    at: string | null;
    note: string | null;
    /** The entity the work was applied to */
    appliedTo: string | null;
  } | null;
  createdAt: string | null;
  updatedAt: string | null;
};

export type Grant = {
  universeId: string;
  grantee: string;
  status: 'pending' | 'active' | 'revoked';
  permissions: Array<string>;
  expiresAt: string | null;
  label: string | null;
  message: string | null;
  terms: UsageTerms;
  termsSummary: string;
  createdBy: string | null;
  createdAt: string | null;
  updatedAt: string | null;
};

export type Offer = {
  id: string;
  universeId: string;
  title: string;
  description: string;
  dealType: 'LICENSE' | 'BUY';
  /** Always 0: offers are free */
  priceWei: string;
  /** null = perpetual */
  durationDays: number | null;
  terms: UsageTerms;
  termsSummary: string;
  /** The universe owner's account id */
  payoutAddress: string;
  active: boolean;
  totalSales: number;
  createdAt: string | null;
  updatedAt: string | null;
};

export type License = {
  id: string;
  offerId: string;
  universeId: string;
  buyer: string;
  dealType: string;
  pricePaid: string;
  txHash: string | null;
  terms: UsageTerms;
  startTime: string | null;
  endTime: string | null;
  status: string;
};

export type RoyaltyReport = {
  id: string;
  universeId: string;
  licensee: string;
  basis: string;
  royaltyBps: number;
  periodStart: string;
  periodEnd: string;
  grossRevenue: string;
  currency: string;
  amountWei: string;
  txHash: string;
  notes: string | null;
  createdAt: string | null;
};

export type Webhook = {
  id: string;
  universeId: string;
  subscriber: string;
  audience: 'owner' | 'self';
  url: string;
  events: Array<'submission.created' | 'submission.withdrawn' | 'access.requested' | 'terms.accepted' | 'license.purchased' | 'royalty.reported' | 'submission.reviewed' | 'grant.updated'>;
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
};

export type WebhookWithSecret = {
  id: string;
  universeId: string;
  subscriber: string;
  audience: 'owner' | 'self';
  url: string;
  events: Array<'submission.created' | 'submission.withdrawn' | 'access.requested' | 'terms.accepted' | 'license.purchased' | 'royalty.reported' | 'submission.reviewed' | 'grant.updated'>;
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
  /** whsec_… Shown once. Verifies X-Loar-Signature. */
  secret: string;
};

export type WebhookUpdated = {
  id: string;
  universeId: string;
  subscriber: string;
  audience: 'owner' | 'self';
  url: string;
  events: Array<'submission.created' | 'submission.withdrawn' | 'access.requested' | 'terms.accepted' | 'license.purchased' | 'royalty.reported' | 'submission.reviewed' | 'grant.updated'>;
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
  /** Only when rotated */
  secret?: string;
};

export type Upload = {
  /** Pass as `url` in POST …/submissions */
  url: string;
  bytes: number;
  contentHash: string;
  mimeType: string;
};

export type StoryPoint = {
  /** `start`, or the id of the episode that has just happened */
  id: string;
  title: string;
};

export type EntityRef = {
  id: string;
  name: string;
};

export type NpcStatus = {
  character: EntityRef;
  /** Dialogue and quests will work for you now */
  ready: boolean;
  blockers: Array<{
    reason: 'NPC_UNAVAILABLE' | 'NPC_NOT_OFFERED' | 'NO_ASSET_ACCESS' | 'TERMS_NOT_ACCEPTED';
    message: string;
  }>;
  /** The voice the universe's team picked, used by `speak` */
  voice: {
    modelId: string;
    voiceId: string;
  } | null;
  /** What they say first, if the team wrote something */
  greeting: string | null;
  storyPoints: Array<StoryPoint>;
};

export type NpcReply = {
  reply: string;
  mood: 'neutral' | 'happy' | 'sad' | 'angry' | 'afraid' | 'surprised';
  character: EntityRef;
  storyPoint: StoryPoint;
  /** One of the actions you offered, which your game should now carry out */
  action: {
    name: string;
    args: Array<{
      name: string;
      value: string;
    }>;
  } | null;
  /** What the player could say next, if you asked */
  suggestions: Array<string>;
  /** How much they trust this player, 0 to 100. Null without `playerId`. */
  trust: number | null;
  /** The quest the player has just taken, from `quests` */
  quest: PlayerQuest | null;
  /** The spoken reply, when you asked for it with `speak` */
  audio: {
    contentType: string;
    base64: string;
    /** With `timings`: when each word is said, in seconds from the start of the audio. Null when the voice gives none (Deepgram). */
    timings?: Array<{
      word: string;
      start: number;
      end: number;
    }> | null;
  } | null;
  /** Why there is no audio. The reply is still good. */
  audioError: string | null;
  /** Where the reply came from. `ai` is the normal one. When your credits have run out: `own_gpu` is the small model on your own computer, `written` is a line written ahead that answers nothing. */
  source: 'ai' | 'own_gpu' | 'written';
};

export type Heard = {
  /** Empty when no words were heard */
  text: string;
};

export type Quest = {
  title: string;
  summary: string;
  /** Spoken by the giver */
  offerLine: string;
  /** Spoken by the giver */
  completeLine: string;
  reward: string;
  objectives: Array<{
    type: 'talk' | 'go' | 'find' | 'deliver' | 'defeat' | 'other';
    description: string;
    /** An entity in the manifest */
    target: EntityRef | null;
    count: number;
  }>;
  /** Canon passages the quest grows out of, verbatim */
  canonBasis: Array<string>;
};

export type QuestList = {
  giver: EntityRef;
  storyPoint: StoryPoint;
  /** May be fewer than asked for, or empty */
  quests: Array<Quest>;
  /** Drafts dropped because they did not hold up against canon */
  rejected: number;
};

export type NpcLine = {
  text: string;
  mood: 'neutral' | 'happy' | 'sad' | 'angry' | 'afraid' | 'surprised';
};

export type BarkList = {
  character: EntityRef;
  storyPoint: StoryPoint;
  /** May be fewer than asked for */
  lines: Array<NpcLine>;
};

export type NpcScene = {
  storyPoint: StoryPoint;
  lines: Array<{
    character: EntityRef;
    text: string;
    mood: 'neutral' | 'happy' | 'sad' | 'angry' | 'afraid' | 'surprised';
  }>;
};

export type NpcPlayer = {
  playerId: string;
  /** 0 hostile, 50 neutral, 100 devoted */
  trust: number;
  /** What they remember, oldest first (last 30) */
  facts: Array<string>;
  /** How many times they have spoken to this player */
  lines: number;
  /** Quests taken from this character, oldest first */
  quests: Array<PlayerQuest>;
  updatedAt: string | null;
};

export type PlayerQuest = {
  /** Your id for the quest */
  id: string;
  title: string;
  summary: string;
  /** For the giver to say when it is finished. May be empty. */
  completeLine: string;
  reward: string;
  status: 'active' | 'done' | 'failed';
  objectives: Array<{
    type: 'talk' | 'go' | 'find' | 'deliver' | 'defeat' | 'other';
    description: string;
    target: EntityRef | null;
    count: number;
    /** How many of `count` so far */
    done: number;
  }>;
  startedAt: string;
  endedAt: string | null;
};

export type QuestReport = {
  quest: PlayerQuest;
  /** True only on the call that finished or failed the quest */
  justEnded: boolean;
  /** 0 hostile, 50 neutral, 100 devoted */
  trust: number;
};

export type Error = {
  error: {
    /** tRPC error code, e.g. FORBIDDEN, NOT_FOUND, CONFLICT */
    code: string;
    /** Which rule failed, when there is a specific one. Branch on this, not on message. */
    reason?: 'MISSING_SCOPE' | 'NO_SUBMIT_ACCESS' | 'ENTITY_NOT_FOUND' | 'URL_NOT_FETCHABLE' | 'FILE_TOO_LARGE' | 'UNSUPPORTED_FORMAT' | 'TOO_MANY_PENDING' | 'IDEMPOTENCY_KEY_REUSED' | 'METADATA_TOO_LARGE' | 'NPC_UNAVAILABLE' | 'NPC_NOT_OFFERED' | 'NO_ASSET_ACCESS' | 'TERMS_NOT_ACCEPTED' | 'QUEST_NOT_FOUND' | 'TOO_MANY_QUESTS' | 'INSUFFICIENT_CREDITS';
    message: string;
    /** Validation problems, if any */
    issues?: Array<unknown>;
  };
};

/** Body of POST /v1/universes/{id}/characters/{characterId}/dialogue. */
export type NpcDialogueInput = {
  /** From GET /story-points. The character knows nothing later. Default: the latest. */
  storyPoint?: string;
  /** What has happened in your game that this character knows about */
  situation?: string;
  /** Language to speak, such as `French` or `pt-BR`. Default: the language of the canon. */
  language?: string;
  /** What the player says. Leave it out to have the character speak first: the team's greeting, or one written on the spot. */
  message?: string;
  /** Earlier lines, oldest first. The player is `visitor`. */
  history?: Array<{
    who: 'visitor' | 'character';
    text: string;
  }>;
  /** Also return MP3 audio. Uses your own voice provider key or your credits. */
  speak?: boolean;
  /** With `speak`: also return when each word is said, to move the mouth. ElevenLabs and Cartesia voices; with Cartesia the audio is then WAV. */
  timings?: boolean;
  /** A stock voice to speak with. Default: the one the universe's team picked. */
  voice?: {
    modelId: string;
    voiceId: string;
  };
  /** Your own id for this player and save game, not a name or an email address. The character then remembers them and trusts them more or less over time. */
  playerId?: string;
  /** What the character can do in your game now. They may choose one. */
  actions?: Array<{
    name: string;
    /** What it does, and when it is right */
    description: string;
    args?: Array<{
      name: string;
      description?: string;
      /** The only values allowed, such as the items they carry */
      options?: Array<string>;
    }>;
  }>;
  /** Quests the character may hand out now. Needs `playerId`. When the player agrees to one, it is saved for them and returned as `quest`. Ones they already took are skipped. */
  quests?: Array<{
    /** Your own id for this quest. The same id is never given to a player twice. */
    id: string;
    title: string;
    summary: string;
    /** Returned when the quest is finished */
    completeLine?: string;
    reward?: string;
    objectives: Array<{
      type?: 'talk' | 'go' | 'find' | 'deliver' | 'defeat' | 'other';
      description: string;
      target?: {
        id: string;
        name: string;
      } | null;
      /** Default 1 */
      count?: number;
    }>;
  }>;
  /** Also suggest this many things the player could say next */
  suggestions?: number;
};

/** Body of POST /v1/universes/{id}/characters/{characterId}/quests. */
export type NpcQuestsInput = {
  /** From GET /story-points. The character knows nothing later. Default: the latest. */
  storyPoint?: string;
  /** What has happened in your game that this character knows about */
  situation?: string;
  /** Language to speak, such as `French` or `pt-BR`. Default: the language of the canon. */
  language?: string;
  count?: number;
};

/** Body of POST /v1/universes/{id}/characters/{characterId}/barks. */
export type NpcBarksInput = {
  /** From GET /story-points. The character knows nothing later. Default: the latest. */
  storyPoint?: string;
  /** What has happened in your game that this character knows about */
  situation?: string;
  /** Language to speak, such as `French` or `pt-BR`. Default: the language of the canon. */
  language?: string;
  count?: number;
};

/** Body of POST /v1/universes/{id}/scenes. */
export type NpcSceneInput = {
  /** From GET /story-points. The character knows nothing later. Default: the latest. */
  storyPoint?: string;
  /** What has happened in your game that this character knows about */
  situation?: string;
  /** Language to speak, such as `French` or `pt-BR`. Default: the language of the canon. */
  language?: string;
  /** Two to four characters, in the order they speak */
  characterIds: Array<string>;
  /** What they talk about */
  topic?: string;
  /** Lines in all. Default 6. */
  count?: number;
};

/** Body of POST /v1/universes/{id}/hear. */
export type NpcHearInput = {
  /** One recording, up to 1 MB: about a minute */
  audioBase64: string;
  /** Its type, e.g. `audio/webm` or `audio/mp4` */
  mimeType: string;
  /** Speech-to-text model. Default: the fastest one your keys or credits cover. */
  modelId?: string;
};

/** Body of PATCH /v1/universes/{id}/characters/{characterId}/players/{playerId}. */
export type NpcRememberInput = {
  /** Short facts about the player, as the character would remember them */
  facts?: Array<string>;
  trustChange?: number;
};

/** Body of POST /v1/universes/{id}/characters/{characterId}/players/{playerId}/quests. */
export type NpcStartQuestInput = {
  quest: {
    /** Your own id for this quest. The same id is never given to a player twice. */
    id: string;
    title: string;
    summary: string;
    /** Returned when the quest is finished */
    completeLine?: string;
    reward?: string;
    objectives: Array<{
      type?: 'talk' | 'go' | 'find' | 'deliver' | 'defeat' | 'other';
      description: string;
      target?: {
        id: string;
        name: string;
      } | null;
      /** Default 1 */
      count?: number;
    }>;
  };
};

/** Body of PATCH /v1/universes/{id}/characters/{characterId}/players/{playerId}/quests/{questId}. */
export type NpcReportQuestInput = {
  /** How many of each objective are done in all, in order */
  progress?: Array<number>;
  /** The player failed or gave up */
  failed?: boolean;
};

/** Body of POST /v1/universes/{id}/terms/accept. */
export type AcceptTermsInput = {
  termsId: string;
};

/** Body of POST /v1/universes/{id}/access-requests. */
export type RequestAccessInput = {
  wantSubmit?: boolean;
  message?: string;
};

/** Body of POST /v1/universes/{id}/submissions. */
export type SubmitInput = {
  kind: 'image' | 'model' | 'audio' | 'entity';
  url?: string;
  dataBase64?: string;
  filename?: string;
  mimeType?: string;
  entityId?: string;
  proposedEntity?: {
    name: string;
    kind: 'person' | 'place' | 'thing' | 'faction' | 'event' | 'lore' | 'species' | 'vehicle' | 'technology' | 'organization' | 'moodboard' | 'style_pack';
    description: string;
  };
  referenceSlot?: 'character' | 'outfit' | 'prop' | 'environment' | 'style';
  audioRole?: 'voice' | 'sfx' | 'music' | 'ambience';
  title: string;
  notes?: string;
  credit?: string;
  rights: 'original' | 'licensed';
  /** Context for the reviewer, e.g. { fitCheck }. JSON, at most 16KB. Not applied to canon. */
  metadata?: {
    fitCheck?: {
      pass: boolean;
      overlapPairs?: number;
      tries?: number;
      gearBone?: string | null;
      gear?: string | null;
      renders?: Array<string>;
      tool?: string;
      reportUrl?: string;
    };
  };
  /** Same key, same submitter, same universe: returns the first submission instead of a second. Over REST, send the Idempotency-Key header. */
  idempotencyKey?: string;
};

/** Body of POST /v1/universes/{id}/licenses. */
export type BuyLicenseInput = {
  offerId: string;
};

/** Body of POST /v1/universes/{id}/webhooks. */
export type CreateWebhookInput = {
  url: string;
  events?: Array<'submission.created' | 'submission.withdrawn' | 'access.requested' | 'terms.accepted' | 'license.purchased' | 'royalty.reported' | 'submission.reviewed' | 'grant.updated'>;
};

/** Body of PATCH /v1/universes/{id}/webhooks/{webhookId}. */
export type UpdateWebhookInput = {
  url?: string;
  events?: Array<'submission.created' | 'submission.withdrawn' | 'access.requested' | 'terms.accepted' | 'license.purchased' | 'royalty.reported' | 'submission.reviewed' | 'grant.updated'>;
  active?: boolean;
  rotateSecret?: boolean;
};

export const WEBHOOK_EVENTS = ['submission.created','submission.withdrawn','access.requested','terms.accepted','license.purchased','royalty.reported','submission.reviewed','grant.updated'] as const;
export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];
