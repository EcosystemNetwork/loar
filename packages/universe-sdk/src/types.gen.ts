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
  /** Price in wei, as a decimal string */
  priceWei: string;
  /** null = perpetual */
  durationDays: number | null;
  terms: UsageTerms;
  termsSummary: string;
  /** Send priceWei here from your own wallet */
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

export type Error = {
  error: {
    /** tRPC error code, e.g. FORBIDDEN, NOT_FOUND, CONFLICT */
    code: string;
    /** Which rule failed, when there is a specific one. Branch on this, not on message. */
    reason?: 'MISSING_SCOPE' | 'NO_SUBMIT_ACCESS' | 'ENTITY_NOT_FOUND' | 'URL_NOT_FETCHABLE' | 'FILE_TOO_LARGE' | 'UNSUPPORTED_FORMAT' | 'TOO_MANY_PENDING' | 'IDEMPOTENCY_KEY_REUSED' | 'METADATA_TOO_LARGE';
    message: string;
    /** Validation problems, if any */
    issues?: Array<unknown>;
  };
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
  txHash?: string;
};

/** Body of POST /v1/universes/{id}/royalties. */
export type ReportRoyaltyInput = {
  periodStart: string;
  periodEnd: string;
  grossRevenue: string;
  currency: string;
  amountWei: string;
  txHash: string;
  notes?: string;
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
