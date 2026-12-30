/**
 * Sandbox: a built-in demo universe, id `sandbox`, where any API key can run
 * the whole Universe API flow without real money or a real owner.
 *
 *   - Every caller gets a grant with read + submit (or a license once bought).
 *   - Canon is a fixed fixture (Lanternfall) with real, openly licensed glTF
 *     sample models, so engine import code can be tested end to end.
 *   - Submissions are reviewed instantly: approved, or rejected when the title
 *     contains "reject". Canon never changes.
 *   - License offers are free, like real ones.
 *   - Uploads are checked and hashed but not stored.
 *   - Webhooks work as normal, so receivers can be tested with real deliveries.
 *
 * Sandbox records live in their own collections (`universeApiSandbox*`), each
 * with an `expiresAt` for a Firestore TTL policy.
 */
import { createHash, randomUUID } from 'crypto';
import { db } from '../../lib/firebase';
import { assertHttpsUrl } from '../pipeline/studio';
import { PipelineError } from '../pipeline/errors';
import {
  callerId,
  decideAccess,
  licenseIsLive,
  toDate,
  type Caller,
  type GrantFact,
  type LicenseFact,
  type ResolvedUniverse,
  type UniverseApiSettings,
} from './access';
import { UniverseApiError } from './errors';
import { grantView } from './grants';
import { dealView, offerView, royaltyView, type OfferView } from './licensing';
import { buildManifest, toManifestEntity, isEntityVisible } from './manifest';
import {
  MAX_INLINE_BYTES,
  findReplay,
  idempotentSubmissionId,
  requestFingerprint,
  serializeMetadata,
  submissionView,
  validateSubmitShape,
  type SubmitInput,
} from './submissions';
import {
  progressed,
  withQuest,
  type PlayerQuest,
  type QuestChange,
  type QuestInput,
} from '../showrunner/questlog';
import { COVERED_KINDS, type UsageTerms } from './terms';
import { SANDBOX_UNIVERSE_ID } from './sandbox-id';
import { emitUniverseEvent } from './webhooks';

export { SANDBOX_UNIVERSE_ID, isSandbox } from './sandbox-id';

const TTL_DAYS = 7;
const DAY_MS = 86_400_000;
/** Sandbox uploads are hashed, not stored, so a smaller cap is plenty. */
export const SANDBOX_UPLOAD_MAX_BYTES = 25 * 1024 * 1024;
/** Not an address: wallets refuse it, so nobody pays a sandbox offer by mistake. */
export const SANDBOX_PAYOUT = 'SANDBOX-DO-NOT-PAY';

// ── Fixture canon ─────────────────────────────────────────────────────

const KHRONOS = 'https://raw.githubusercontent.com/KhronosGroup/glTF-Sample-Assets/main/Models';
const FOX_GLB = `${KHRONOS}/Fox/glTF-Binary/Fox.glb`;
const FOX_SHOT = `${KHRONOS}/Fox/screenshot/screenshot.jpg`;
const MAN_GLB = `${KHRONOS}/CesiumMan/glTF-Binary/CesiumMan.glb`;
const MAN_SHOT = `${KHRONOS}/CesiumMan/screenshot/screenshot.gif`;
const LANTERN_GLB = `${KHRONOS}/Lantern/glTF-Binary/Lantern.glb`;
const LANTERN_SHOT = `${KHRONOS}/Lantern/screenshot/screenshot.jpg`;

const UPDATED = '2026-12-12T00:00:00.000Z';

export const SANDBOX_UNIVERSE: Record<string, unknown> = {
  name: 'Lanternfall (sandbox)',
  description:
    'A tiny demo universe for testing the LOAR Universe API. Any key can read it, submit to it, and buy its simulated licenses. Nothing here is real canon and nothing is ever paid.',
  imageUrl: LANTERN_SHOT,
  creator: null,
  chainNamespace: null,
  isPrivate: false,
  gameApi: { publicRead: true, publicAssets: true, openSubmissions: true },
};

const SETTINGS: UniverseApiSettings = {
  publicRead: true,
  publicAssets: true,
  openSubmissions: true,
};

function credit(uid: string, text: string) {
  return [{ uid, credit: text, submissionId: `fixture-${uid}`, kind: 'model' }];
}

/** Raw entity docs, mapped by the same code as real entities. */
export const SANDBOX_ENTITIES: Array<{ id: string; data: Record<string, any> }> = [
  {
    id: 'ent_sbx_ember',
    data: {
      name: 'Ember',
      kind: 'person',
      description: 'A fox who guides travellers through the dusk, for a price.',
      imageUrl: FOX_SHOT,
      updatedAt: UPDATED,
      visualDescriptor: { canonicalDescription: 'Low-poly red fox, amber eyes, bushy tail.' },
      metadata: {
        personality: 'Curious, skittish, loyal once paid',
        tags: ['guide', 'animal'],
        animationClips: ['Survey', 'Walk', 'Run'],
        assetLicense:
          'Fox model © 2014 tomkranis; glTF conversion © 2017 @AsoboStudio and @scurest. CC BY 4.0.',
        puppet: {
          riggedModelUrl: FOX_GLB,
          rigType: 'quadruped',
          thumbnailUrl: FOX_SHOT,
          provider: 'khronos-sample-assets',
        },
        contributors: credit('tomkranis', 'Fox model by tomkranis (CC BY 4.0)'),
      },
    },
  },
  {
    id: 'ent_sbx_courier',
    data: {
      name: 'Ari the Courier',
      kind: 'person',
      description: 'A courier of the Lamplighters who never takes the same route twice.',
      imageUrl: MAN_SHOT,
      updatedAt: UPDATED,
      metadata: {
        personality: 'Stubborn, quick-witted',
        age: 23,
        animationClips: ['Walk'],
        assetLicense: 'CesiumMan model © 2017 Cesium. CC BY 4.0.',
        puppet: {
          riggedModelUrl: MAN_GLB,
          rigType: 'biped',
          thumbnailUrl: MAN_SHOT,
          provider: 'khronos-sample-assets',
        },
        contributors: credit('cesium', 'CesiumMan model by Cesium (CC BY 4.0)'),
      },
    },
  },
  {
    id: 'ent_sbx_lantern',
    data: {
      name: 'Dusk Lantern',
      kind: 'thing',
      description: 'An old wooden street light. Every lantern in town is lit by hand at dusk.',
      imageUrl: LANTERN_SHOT,
      updatedAt: UPDATED,
      metadata: {
        material: 'Oak and iron',
        assetLicense: 'Lantern model © 2017 Microsoft. CC0 1.0.',
        model3d: {
          glbUrl: LANTERN_GLB,
          thumbnailUrl: LANTERN_SHOT,
          provider: 'khronos-sample-assets',
        },
      },
    },
  },
  {
    id: 'ent_sbx_town',
    data: {
      name: 'Lanternfall',
      kind: 'place',
      description: 'A hill town where the sun sets for six hours and the lanterns never go out.',
      imageUrl: LANTERN_SHOT,
      updatedAt: UPDATED,
      metadata: { climate: 'Long dusks, cold nights', population: 4200 },
    },
  },
  {
    id: 'ent_sbx_guild',
    data: {
      name: 'The Lamplighters',
      kind: 'faction',
      description: 'The guild that lights the lanterns and carries messages between them.',
      updatedAt: UPDATED,
      metadata: { motto: 'Nobody walks in the dark' },
    },
  },
  {
    id: 'ent_sbx_dusk',
    data: {
      name: 'The Long Dusk',
      kind: 'lore',
      description:
        'Why the sun takes six hours to set over Lanternfall, and what lives in the shadows.',
      updatedAt: UPDATED,
      metadata: {},
    },
  },
];

export const SANDBOX_RELATIONS = [
  { sourceId: 'ent_sbx_courier', targetId: 'ent_sbx_guild', type: 'member_of' },
  { sourceId: 'ent_sbx_courier', targetId: 'ent_sbx_lantern', type: 'uses' },
  { sourceId: 'ent_sbx_ember', targetId: 'ent_sbx_town', type: 'located_in' },
  { sourceId: 'ent_sbx_lantern', targetId: 'ent_sbx_town', type: 'located_in' },
  { sourceId: 'ent_sbx_guild', targetId: 'ent_sbx_town', type: 'located_in' },
];

const SANDBOX_GEN_CONFIG = {
  styleGuide: 'Low-poly, warm lantern light against cold blue dusk.',
  loreRules: [
    { rule: 'Lanterns are always lit by hand', type: 'DO' },
    { rule: 'No electric light', type: 'DONT' },
  ],
  negativePrompts: ['photoreal', 'neon'],
  referenceImageUrls: [LANTERN_SHOT],
};

export const SANDBOX_GRANT_TERMS: UsageTerms = {
  commercial: false,
  derivatives: true,
  royaltyBps: 0,
  attribution: 'required',
  attributionText: 'Sample models from the Khronos glTF Sample Assets (CC BY 4.0 / CC0).',
  covers: [...COVERED_KINDS],
  notes: 'Sandbox: for testing integrations only. Do not ship these assets as LOAR canon.',
};

const OFFER_DOCS: Array<{ id: string; data: Record<string, unknown> }> = [
  {
    id: 'sbx_offer_eval',
    data: {
      universeId: SANDBOX_UNIVERSE_ID,
      title: 'Evaluation license (free, sandbox)',
      description: 'Free 30-day license.',
      dealType: 'LICENSE',
      priceWei: '0',
      durationDays: 30,
      terms: { ...SANDBOX_GRANT_TERMS },
      payoutAddress: SANDBOX_PAYOUT,
      active: true,
      totalSales: 0,
      createdAt: UPDATED,
      updatedAt: UPDATED,
    },
  },
  {
    id: 'sbx_offer_commercial',
    data: {
      universeId: SANDBOX_UNIVERSE_ID,
      title: 'Indie commercial license (simulated, sandbox)',
      description:
        'Free license whose terms allow commercial use with a 5% royalty, for testing how your code reads terms.',
      dealType: 'LICENSE',
      priceWei: '0',
      durationDays: 365,
      terms: {
        ...SANDBOX_GRANT_TERMS,
        commercial: true,
        royaltyBps: 500,
      },
      payoutAddress: SANDBOX_PAYOUT,
      active: true,
      totalSales: 0,
      createdAt: UPDATED,
      updatedAt: UPDATED,
    },
  },
];

export function sandboxOffers(): OfferView[] {
  return OFFER_DOCS.map((o) => offerView(o.id, o.data));
}

// ── Storage ───────────────────────────────────────────────────────────

function requireDb() {
  if (!db) throw new UniverseApiError('INTERNAL_SERVER_ERROR', 'Firebase is not configured');
  return db;
}

const submissionsCol = () => requireDb().collection('universeApiSandboxSubmissions');
const licensesCol = () => requireDb().collection('universeApiSandboxLicenses');
const royaltiesCol = () => requireDb().collection('universeApiSandboxRoyalties');

const expiry = (now: Date) => new Date(now.getTime() + TTL_DAYS * DAY_MS);

// ── Access ────────────────────────────────────────────────────────────

async function liveSandboxLicense(caller: string, now: Date): Promise<LicenseFact | null> {
  const snap = await licensesCol().where('buyerUid', '==', caller).limit(50).get();
  let best: LicenseFact | null = null;
  for (const doc of snap.docs) {
    const d = doc.data();
    const fact: LicenseFact = {
      dealType: String(d.dealType ?? ''),
      endTime: toDate(d.endTime),
      dealId: doc.id,
      offerId: typeof d.offerId === 'string' ? d.offerId : null,
      terms: d.terms ?? null,
    };
    if (!licenseIsLive(fact, now)) continue;
    if (!best || !fact.endTime || (best.endTime && fact.endTime > best.endTime)) best = fact;
  }
  return best;
}

/** Everyone gets a grant; a live sandbox license replaces it. */
export async function resolveSandbox(user: Caller, now = new Date()): Promise<ResolvedUniverse> {
  const license = await liveSandboxLicense(callerId(user), now);
  const grant: GrantFact | null = license
    ? null
    : {
        status: 'active',
        permissions: ['read', 'submit'],
        expiresAt: null,
        terms: SANDBOX_GRANT_TERMS,
      };
  const access = decideAccess({
    exists: true,
    isHidden: false,
    isPrivate: false,
    isAdmin: false,
    isTeam: false,
    grant,
    license,
    settings: SETTINGS,
    now,
  });
  return {
    id: SANDBOX_UNIVERSE_ID,
    data: SANDBOX_UNIVERSE,
    access,
    settings: SETTINGS,
    grant: access.level === 'grant' ? grant : null,
    license: access.level === 'license' ? license : null,
  };
}

export function sandboxManifest(
  args: Omit<
    Parameters<typeof buildManifest>[0],
    'universeId' | 'universe' | 'entities' | 'relations' | 'genConfig'
  >
) {
  return buildManifest({
    ...args,
    universeId: SANDBOX_UNIVERSE_ID,
    universe: SANDBOX_UNIVERSE,
    entities: SANDBOX_ENTITIES,
    relations: SANDBOX_RELATIONS,
    genConfig: SANDBOX_GEN_CONFIG,
  });
}

export function sandboxEntity(entityId: string, includeAssets: boolean) {
  const e = SANDBOX_ENTITIES.find((x) => x.id === entityId);
  if (!e || !isEntityVisible(e.data)) {
    throw new UniverseApiError('NOT_FOUND', 'Entity not found in this universe');
  }
  return toManifestEntity(e.id, e.data, includeAssets);
}

export function sandboxRequestAccess(
  user: Caller,
  input: { wantSubmit: boolean; message?: string }
) {
  const now = new Date();
  const grant = grantView({
    universeId: SANDBOX_UNIVERSE_ID,
    grantee: callerId(user),
    status: 'active',
    permissions: input.wantSubmit ? ['read', 'submit'] : ['read'],
    expiresAt: null,
    label: 'Sandbox (approved automatically)',
    message: input.message ?? null,
    terms: SANDBOX_GRANT_TERMS,
    createdBy: SANDBOX_UNIVERSE_ID,
    createdAt: now,
    updatedAt: now,
  });
  emitUniverseEvent(SANDBOX_UNIVERSE_ID, 'grant.updated', grant, grant.grantee);
  return grant;
}

// ── Submissions ───────────────────────────────────────────────────────

/** A URL that looks real but resolves nowhere (.invalid is reserved). */
export function sandboxFileUrl(bytes: Buffer, filename: string) {
  const hash = createHash('sha256').update(bytes).digest('hex');
  return { url: `https://sandbox.invalid/uploads/${hash}/${encodeURIComponent(filename)}`, hash };
}

/** Exported for tests: the instant review decision. */
export function sandboxDecision(title: string): 'approved' | 'rejected' {
  return /reject/i.test(title) ? 'rejected' : 'approved';
}

export async function sandboxSubmit(
  user: Caller,
  accessLevel: string,
  input: Omit<SubmitInput, 'universeId'>,
  opts: { operatorOwned?: boolean } = {}
) {
  validateSubmitShape(input);
  const submitter = callerId(user);
  const metadataJson = serializeMetadata(input.metadata);
  const fingerprint = requestFingerprint(input);
  const id = input.idempotencyKey
    ? idempotentSubmissionId(SANDBOX_UNIVERSE_ID, submitter, input.idempotencyKey)
    : randomUUID();
  if (input.idempotencyKey) {
    // Same rule as a real universe; a replay sends no events.
    const replay = await findReplay(submissionsCol().doc(id), fingerprint, submissionView);
    if (replay) return replay;
  }
  if (input.entityId && !SANDBOX_ENTITIES.some((e) => e.id === input.entityId)) {
    throw new UniverseApiError(
      'NOT_FOUND',
      `Entity ${input.entityId} is not in this universe`,
      'ENTITY_NOT_FOUND'
    );
  }
  let url: string | null = null;
  if (input.dataBase64) {
    const bytes = Buffer.from(input.dataBase64, 'base64');
    if (bytes.length === 0) throw new UniverseApiError('BAD_REQUEST', 'Upload is empty');
    if (bytes.length > MAX_INLINE_BYTES) {
      throw new UniverseApiError(
        'PAYLOAD_TOO_LARGE',
        'Upload exceeds 12MB. Use POST /uploads.',
        'FILE_TOO_LARGE'
      );
    }
    const { assertUploadSafe, UploadBlockedError } = await import('../../lib/upload-gate');
    await assertUploadSafe({
      bytes,
      declaredMime: input.mimeType,
      filename: input.filename || `${input.kind}.bin`,
      uploaderUid: callerId(user),
      source: 'universe-api-sandbox-submission',
      operatorOwned: opts.operatorOwned,
    }).catch((err) => {
      if (!(err instanceof UploadBlockedError)) throw err;
      throw new UniverseApiError(
        err.code === 'CSAM_BLOCKED' ? 'UNPROCESSABLE_CONTENT' : 'SERVICE_UNAVAILABLE',
        err.message
      );
    });
    url = sandboxFileUrl(bytes, input.filename || `${input.kind}.bin`).url;
  } else if (input.url) {
    try {
      url = input.url.startsWith('https://sandbox.invalid/')
        ? input.url
        : assertHttpsUrl(input.url);
    } catch (err) {
      if (err instanceof PipelineError) throw new UniverseApiError(err.code, err.message);
      throw err;
    }
  }

  const now = new Date();
  const status = sandboxDecision(input.title);
  const base = {
    universeId: SANDBOX_UNIVERSE_ID,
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
    metadataJson,
    idempotencyKey: input.idempotencyKey ?? null,
    requestFingerprint: fingerprint,
    createdAt: now,
    updatedAt: now,
  };
  const doc = {
    ...base,
    status,
    review: {
      by: SANDBOX_UNIVERSE_ID,
      at: now,
      note:
        status === 'approved'
          ? 'Sandbox: approved automatically. Canon was not changed.'
          : 'Sandbox: rejected because the title contains "reject".',
      appliedTo:
        status === 'approved' ? (input.entityId ?? `ent_sbx_proposed_${id.slice(0, 8)}`) : null,
    },
    expiresAt: expiry(now),
  };
  await submissionsCol().doc(id).set(doc);
  // The same two events a real submission produces, back to back.
  emitUniverseEvent(
    SANDBOX_UNIVERSE_ID,
    'submission.created',
    submissionView(id, { ...base, status: 'pending', review: null }),
    submitter
  );
  const reviewed = submissionView(id, doc);
  emitUniverseEvent(SANDBOX_UNIVERSE_ID, 'submission.reviewed', reviewed, submitter);
  return reviewed;
}

export async function sandboxListSubmissions(
  user: Caller,
  opts: { status?: string; limit?: number }
) {
  const snap = await submissionsCol().where('submitter', '==', callerId(user)).limit(500).get();
  return snap.docs
    .map((d) => submissionView(d.id, d.data()))
    .filter((s) => !opts.status || s.status === opts.status)
    .sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? ''))
    .slice(0, opts.limit ?? 100);
}

export async function sandboxGetSubmission(user: Caller, submissionId: string) {
  const doc = await submissionsCol().doc(submissionId).get();
  const data = doc.data() ?? {};
  if (!doc.exists || data.submitter !== callerId(user)) {
    throw new UniverseApiError('NOT_FOUND', 'Submission not found');
  }
  return submissionView(doc.id, data);
}

export async function sandboxWithdraw(user: Caller, submissionId: string) {
  const doc = await submissionsCol().doc(submissionId).get();
  const data = doc.data() ?? {};
  if (!doc.exists || data.submitter !== callerId(user)) {
    throw new UniverseApiError('NOT_FOUND', 'Submission not found');
  }
  // Sandbox review is instant, so there is never a pending one to withdraw.
  throw new UniverseApiError('CONFLICT', `Submission is already ${data.status}`);
}

// ── Licenses and royalties ────────────────────────────────────────────

export async function sandboxBuyLicense(user: Caller, input: { offerId: string }) {
  const offer = OFFER_DOCS.find((o) => o.id === input.offerId);
  if (!offer) throw new UniverseApiError('NOT_FOUND', 'Offer not found');
  const now = new Date();
  const days = offer.data.durationDays as number | null;
  const doc = {
    universeId: SANDBOX_UNIVERSE_ID,
    offerId: offer.id,
    buyerUid: callerId(user),
    dealType: offer.data.dealType,
    pricePaid: '0',
    txHash: null,
    terms: offer.data.terms,
    startTime: now,
    endTime: days ? new Date(now.getTime() + days * DAY_MS) : null,
    status: 'ACTIVE',
    simulated: true,
    createdAt: now,
    expiresAt: expiry(now),
  };
  const ref = await licensesCol().add(doc);
  const deal = dealView(ref.id, doc);
  emitUniverseEvent(SANDBOX_UNIVERSE_ID, 'license.purchased', deal, deal.buyer);
  return deal;
}

export async function sandboxListLicenses(user: Caller) {
  const snap = await licensesCol().where('buyerUid', '==', callerId(user)).limit(200).get();
  return snap.docs
    .map((d) => dealView(d.id, d.data()))
    .sort((a, b) => (b.startTime ?? '').localeCompare(a.startTime ?? ''));
}

export async function sandboxListRoyalties(user: Caller) {
  const snap = await royaltiesCol().where('licensee', '==', callerId(user)).limit(200).get();
  return snap.docs
    .map((d) => royaltyView(d.id, d.data()))
    .sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? ''));
}

// ── NPCs ──────────────────────────────────────────────────────────────

const SANDBOX_POINT = { id: 'start', title: 'Before the first episode' };

function sandboxPerson(characterId: string) {
  const found = SANDBOX_ENTITIES.find((e) => e.id === characterId && e.data.kind === 'person');
  if (!found) {
    throw new UniverseApiError('NOT_FOUND', 'Character not found', 'ENTITY_NOT_FOUND');
  }
  return { id: found.id, name: String(found.data.name) };
}

export function sandboxStoryPoints() {
  return [SANDBOX_POINT];
}

export function sandboxNpcs() {
  return SANDBOX_ENTITIES.filter((e) => e.data.kind === 'person').map((e) => sandboxPerson(e.id));
}

export function sandboxNpcStatus(characterId: string) {
  return {
    character: sandboxPerson(characterId),
    ready: true,
    blockers: [],
    voice: null,
    greeting: null,
    storyPoints: sandboxStoryPoints(),
  };
}

/** Fixed lines, so an integration can be built without an AI call. */
export function sandboxDialogue(input: {
  characterId: string;
  playerId?: string;
  message?: string;
  quests?: QuestInput[];
  suggestions?: number;
  actions?: Array<{ name: string; args?: Array<{ name: string; options?: string[] }> }>;
}) {
  // Always the first action offered, so a game can test its side of it.
  const offered = input.actions?.[0];
  return {
    action: offered
      ? {
          name: offered.name,
          args: (offered.args ?? []).map((a) => ({
            name: a.name,
            value: a.options?.[0] ?? 'example',
          })),
        }
      : null,
    suggestions: ['Who are you?', 'What happens at dusk?', 'I need work.', 'Goodbye.'].slice(
      0,
      input.suggestions ?? 0
    ),
    trust: input.playerId ? 50 : null,
    // Always taken, for the same reason.
    quest: (input.playerId && input.message && input.quests?.[0]
      ? withQuest([], input.quests[0])[0]
      : null) as PlayerQuest | null,
    reply: 'Dusk comes early here. Stay close to the lanterns and we will get along.',
    mood: 'neutral' as const,
    character: sandboxPerson(input.characterId),
    storyPoint: SANDBOX_POINT,
  };
}

export function sandboxBarks(characterId: string) {
  return {
    character: sandboxPerson(characterId),
    storyPoint: SANDBOX_POINT,
    lines: [
      { text: 'Mind the lanterns.', mood: 'neutral' as const },
      { text: 'Dusk already?', mood: 'surprised' as const },
      { text: 'Quiet road today. I like it.', mood: 'happy' as const },
    ],
  };
}

export function sandboxScene(characterIds: string[]) {
  const people = characterIds.map(sandboxPerson);
  return {
    storyPoint: SANDBOX_POINT,
    lines: ['Did you hear that?', 'Only the wind.', 'The wind does not carry a lantern.'].map(
      (text, i) => ({ character: people[i % people.length], text, mood: 'neutral' as const })
    ),
  };
}

/** The sandbox remembers nobody. */
export function sandboxPlayer({
  characterId,
  playerId,
  quest,
}: {
  characterId: string;
  playerId: string;
  quest?: QuestInput;
}) {
  sandboxPerson(characterId);
  const quests = quest ? withQuest([], quest) : [];
  return { playerId, trust: 50, facts: [], lines: 0, quests, updatedAt: null };
}

/** Whatever the id, the player is on the sandbox's own quest, with nothing done yet. */
export function sandboxQuestReport(input: { characterId: string; questId: string } & QuestChange) {
  const [sample] = sandboxQuests(input.characterId).quests;
  const quest = progressed(withQuest([], { ...sample, id: input.questId })[0], input);
  return { quest, justEnded: quest.status !== 'active', trust: 50 };
}

export function sandboxQuests(characterId: string) {
  const giver = sandboxPerson(characterId);
  return {
    giver,
    storyPoint: SANDBOX_POINT,
    quests: [
      {
        title: 'Before the Dusk',
        summary: `Find ${giver.name} again before the lanterns go out.`,
        offerLine: 'Walk the road, then come back and tell me what you saw.',
        completeLine: 'Still in one piece. Good.',
        reward: 'Safe passage',
        objectives: [
          {
            type: 'talk' as const,
            description: `Return to ${giver.name}`,
            target: giver,
            count: 1,
          },
        ],
        canonBasis: [String(SANDBOX_ENTITIES.find((e) => e.id === characterId)!.data.description)],
      },
    ],
    rejected: 0,
  };
}
