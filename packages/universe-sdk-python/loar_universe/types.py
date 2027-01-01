# Generated from the LOAR Universe API OpenAPI document. Do not edit.
# Regenerate: pnpm -F server exec tsx scripts/gen-universe-sdk-types.ts
# fmt: off
from __future__ import annotations

from typing import Any, Dict, List, Literal, Optional, TypedDict, Union


class UsageTerms(TypedDict):
    #: May be used in a work that is sold or monetized
    commercial: bool
    #: May be modified: remeshed, restyled, re-rigged, adapted
    derivatives: bool
    #: Owed on revenue from the work, in basis points
    royaltyBps: int
    attribution: Literal["required", "none"]
    attributionText: Optional[str]
    covers: List[Literal["lore", "images", "models", "animations", "audio"]]
    notes: Optional[str]


class UniverseAccess(TypedDict):
    level: Literal["owner", "team", "grant", "license", "public", "none"]
    canRead: bool
    canReadAssets: bool
    canSubmit: bool
    canManage: bool
    expiresAt: Optional[str]


class LicenseBlock(TypedDict):
    basis: Literal["owner", "team", "grant", "license", "public", "none"]
    termsId: Optional[str]
    terms: Optional[UsageTerms]
    summary: str
    acceptRequired: bool
    accepted: bool
    acceptedAt: Optional[str]
    #: True until the current termsId is accepted. Assets are null meanwhile.
    assetsWithheld: bool


class _AccessSummaryRequired(TypedDict):
    universeId: str
    name: str
    level: Literal["owner", "team", "grant", "license", "public", "none"]
    canRead: bool
    canReadAssets: bool
    canSubmit: bool
    canManage: bool
    expiresAt: Optional[str]
    license: LicenseBlock
    howToGetAccess: Optional[AccessSummaryHowToGetAccess]


class AccessSummary(_AccessSummaryRequired, total=False):
    #: Owners only
    settings: AccessSummarySettings


class AccessSummarySettings(TypedDict):
    """Owners only"""

    publicRead: bool
    publicAssets: bool
    openSubmissions: bool
    publicTerms: UsageTerms
    customPublicTerms: bool


class AccessSummaryHowToGetAccess(TypedDict):
    requestGrant: str
    licenseOffers: str


class ManifestModel(TypedDict):
    #: Best body to load: rigged if there is one, else static
    glbUrl: str
    #: Compressed copy for WebGL and mobile
    webGlbUrl: Optional[str]
    rigged: bool
    rigType: Optional[str]
    riggedGlbUrl: Optional[str]
    staticGlbUrl: Optional[str]
    thumbnailUrl: Optional[str]
    turntableUrl: Optional[str]
    usdzUrl: Optional[str]
    provider: Optional[str]
    animations: List[ManifestModelAnimationsItem]
    alternates: List[ManifestModelAlternatesItem]


class ManifestModelAnimationsItem(TypedDict):
    name: str
    preset: str
    url: str
    webUrl: Optional[str]


class ManifestModelAlternatesItem(TypedDict):
    glbUrl: str
    label: Optional[str]
    contributor: Optional[str]


class GearMount(TypedDict):
    bone: str
    #: Metres, bone space
    position: List[Any]
    #: Quaternion [x, y, z, w]
    rotation: List[Any]
    scale: float
    #: false: a slot default, not yet checked on a body
    calibrated: bool


class ManifestGear(TypedDict):
    slot: Literal["head", "torso", "arms", "hands", "legs", "feet", "back", "quiver", "main_hand", "off_hand", "ranged"]
    fit: Literal["rigid", "skinned"]
    #: Inventory grid cells [w, h]
    size: List[Any]
    iconUrl: Optional[str]
    #: ["any"] or body types like brawler-m
    bodyTypes: List[str]
    skeleton: Optional[str]
    #: Rigid gear only
    mounts: Optional[ManifestGearMounts]
    grip: Optional[List[Any]]
    fits: Dict[str, ManifestGearFitsValue]


class ManifestGearMounts(TypedDict):
    stowed: Optional[GearMount]
    held: Optional[GearMount]
    byBodyType: Dict[str, ManifestGearMountsByBodyTypeValue]


class ManifestGearMountsByBodyTypeValue(TypedDict):
    stowed: Optional[GearMount]
    held: Optional[GearMount]


class ManifestGearFitsValue(TypedDict):
    status: Literal["pass", "fail"]
    fittedModelUrl: Optional[str]
    checkedAt: Optional[str]
    reportUrl: Optional[str]


class Production(TypedDict):
    #: character (person): reference, model, rig. item (thing, vehicle): model, plus gear if it has a slot. place: reference, model optional. none: no assets expected
    pipeline: Literal["character", "item", "place", "none"]
    stages: Dict[str, ProductionStagesValue]
    #: Required stages not done, in pipeline order
    missing: List[Literal["reference", "model", "rig", "gear"]]
    #: The first stage that can be worked on now
    next: Optional[Literal["reference", "model", "rig", "gear"]]
    complete: bool
    #: Bone-name standard, e.g. tripo-biped-41
    skeleton: Optional[str]
    skeletonSource: Optional[Literal["declared", "inferred"]]
    gear: Optional[ProductionGear]
    factory: Optional[ProductionFactory]


class ProductionStagesValue(TypedDict):
    #: done; missing (work on it); blocked (an earlier stage first); in_review (a submission is waiting for the owner); needs_check (exists but cannot be verified)
    status: Literal["done", "missing", "blocked", "in_review", "needs_check"]
    #: false: optional, does not hold back complete
    required: bool
    detail: Optional[str]
    blockedBy: Optional[Literal["reference", "model", "rig", "gear"]]


class ProductionGear(TypedDict):
    slot: str
    fit: Optional[Literal["rigid", "skinned"]]
    #: Inventory grid cells [w, h]
    size: Optional[List[Any]]
    source: Literal["gear", "catalog"]
    #: Rigid only: every mount was checked on a body
    mountsCalibrated: Optional[bool]
    fitsPassed: float
    fitsNeeded: float


class ProductionFactory(TypedDict):
    stage: Optional[str]
    status: Optional[str]
    submissionId: Optional[str]
    reportUrl: Optional[str]
    updatedAt: Optional[str]


class ManifestEntity(TypedDict):
    id: str
    name: str
    kind: str
    description: str
    parentId: Optional[str]
    portraitUrl: Optional[str]
    appearance: Optional[str]
    fields: Dict[str, Union[str, float, bool, List[str]]]
    #: null when your access does not include assets, or terms are not accepted
    assets: Optional[ManifestEntityAssets]
    contributors: List[ManifestEntityContributorsItem]
    production: Production
    updatedAt: Optional[str]


class ManifestEntityAssets(TypedDict):
    references: Dict[str, List[str]]
    locks: Dict[str, bool]
    visualReferenceUrls: List[str]
    model: Optional[ManifestModel]
    voiceSampleUrl: Optional[str]
    audio: List[ManifestEntityAssetsAudioItem]
    gear: Optional[ManifestGear]


class ManifestEntityAssetsAudioItem(TypedDict):
    url: str
    role: str
    title: Optional[str]


class ManifestEntityContributorsItem(TypedDict):
    uid: str
    credit: Optional[str]


class ProductionReport(TypedDict):
    universeId: str
    #: The manifest version this was computed from
    version: str
    generatedAt: str
    summary: ProductionReportSummary
    entities: List[ProductionReportEntitiesItem]
    truncated: bool


class ProductionReportSummary(TypedDict):
    entities: float
    complete: float
    stages: Dict[str, Dict[str, float]]
    next: Dict[str, float]


class ProductionReportEntitiesItem(TypedDict):
    id: str
    name: str
    kind: str
    updatedAt: Optional[str]
    production: Production


class Manifest(TypedDict):
    schemaVersion: float
    #: Content hash. Same value as the ETag.
    version: str
    generatedAt: str
    universe: ManifestUniverse
    access: UniverseAccess
    license: Optional[LicenseBlock]
    style: ManifestStyle
    entities: List[ManifestEntity]
    relations: List[ManifestRelationsItem]
    #: More than 1,000 entities; filter with kinds
    truncated: bool


class ManifestUniverse(TypedDict):
    id: str
    name: str
    description: str
    imageUrl: Optional[str]
    creator: Optional[str]
    chain: Optional[str]
    isPrivate: bool


class ManifestStyle(TypedDict):
    styleGuide: str
    loreRules: List[ManifestStyleLoreRulesItem]
    negativePrompts: List[str]
    referenceImageUrls: List[str]
    canonStylePackEntityId: Optional[str]


class ManifestStyleLoreRulesItem(TypedDict):
    rule: str
    type: str


class ManifestRelationsItem(TypedDict):
    sourceId: str
    targetId: str
    type: str


class Submission(TypedDict):
    id: str
    universeId: str
    submitter: str
    submitterAccess: str
    kind: Literal["image", "model", "audio", "entity"]
    url: Optional[str]
    mimeType: Optional[str]
    entityId: Optional[str]
    proposedEntity: Optional[SubmissionProposedEntity]
    referenceSlot: Optional[str]
    audioRole: Optional[str]
    title: str
    notes: Optional[str]
    credit: Optional[str]
    rights: str
    #: What the submitter sent as metadata, e.g. { fitCheck }
    metadata: Optional[Dict[str, Any]]
    status: Literal["pending", "reviewing", "approved", "rejected", "withdrawn"]
    review: Optional[SubmissionReview]
    createdAt: Optional[str]
    updatedAt: Optional[str]


class SubmissionProposedEntity(TypedDict):
    name: str
    kind: Literal["person", "place", "thing", "faction", "event", "lore", "species", "vehicle", "technology", "organization", "moodboard", "style_pack", "voice", "likeness", "persona", "timeline", "reality", "dimension", "plane", "realm", "domain"]
    description: str


class SubmissionReview(TypedDict):
    by: str
    at: Optional[str]
    note: Optional[str]
    #: The entity the work was applied to
    appliedTo: Optional[str]


class Grant(TypedDict):
    universeId: str
    grantee: str
    status: Literal["pending", "active", "revoked"]
    permissions: List[str]
    expiresAt: Optional[str]
    label: Optional[str]
    message: Optional[str]
    terms: UsageTerms
    termsSummary: str
    createdBy: Optional[str]
    createdAt: Optional[str]
    updatedAt: Optional[str]


class Offer(TypedDict):
    id: str
    universeId: str
    title: str
    description: str
    dealType: Literal["LICENSE", "BUY"]
    #: Always 0: offers are free
    priceWei: str
    #: null = perpetual
    durationDays: Optional[float]
    terms: UsageTerms
    termsSummary: str
    #: The universe owner's account id
    payoutAddress: str
    active: bool
    totalSales: float
    createdAt: Optional[str]
    updatedAt: Optional[str]


class License(TypedDict):
    id: str
    offerId: str
    universeId: str
    buyer: str
    dealType: str
    pricePaid: str
    txHash: Optional[str]
    terms: UsageTerms
    startTime: Optional[str]
    endTime: Optional[str]
    status: str


class RoyaltyReport(TypedDict):
    id: str
    universeId: str
    licensee: str
    basis: str
    royaltyBps: float
    periodStart: str
    periodEnd: str
    grossRevenue: str
    currency: str
    amountWei: str
    txHash: str
    notes: Optional[str]
    createdAt: Optional[str]


class Webhook(TypedDict):
    id: str
    universeId: str
    subscriber: str
    audience: Literal["owner", "self"]
    url: str
    events: List[Literal["submission.created", "submission.withdrawn", "access.requested", "terms.accepted", "license.purchased", "royalty.reported", "submission.reviewed", "grant.updated"]]
    active: bool
    disabledReason: Optional[str]
    consecutiveFailures: float
    lastDelivery: Optional[WebhookLastDelivery]
    createdAt: Optional[str]


class WebhookLastDelivery(TypedDict):
    at: Optional[str]
    ok: bool
    statusCode: Optional[float]
    error: Optional[str]


class WebhookWithSecret(TypedDict):
    id: str
    universeId: str
    subscriber: str
    audience: Literal["owner", "self"]
    url: str
    events: List[Literal["submission.created", "submission.withdrawn", "access.requested", "terms.accepted", "license.purchased", "royalty.reported", "submission.reviewed", "grant.updated"]]
    active: bool
    disabledReason: Optional[str]
    consecutiveFailures: float
    lastDelivery: Optional[WebhookWithSecretLastDelivery]
    createdAt: Optional[str]
    #: whsec_… Shown once. Verifies X-Loar-Signature.
    secret: str


class WebhookWithSecretLastDelivery(TypedDict):
    at: Optional[str]
    ok: bool
    statusCode: Optional[float]
    error: Optional[str]


class _WebhookUpdatedRequired(TypedDict):
    id: str
    universeId: str
    subscriber: str
    audience: Literal["owner", "self"]
    url: str
    events: List[Literal["submission.created", "submission.withdrawn", "access.requested", "terms.accepted", "license.purchased", "royalty.reported", "submission.reviewed", "grant.updated"]]
    active: bool
    disabledReason: Optional[str]
    consecutiveFailures: float
    lastDelivery: Optional[WebhookUpdatedLastDelivery]
    createdAt: Optional[str]


class WebhookUpdated(_WebhookUpdatedRequired, total=False):
    #: Only when rotated
    secret: str


class WebhookUpdatedLastDelivery(TypedDict):
    at: Optional[str]
    ok: bool
    statusCode: Optional[float]
    error: Optional[str]


class Upload(TypedDict):
    #: Pass as `url` in POST …/submissions
    url: str
    bytes: float
    contentHash: str
    mimeType: str


class StoryPoint(TypedDict):
    #: `start`, or the id of the episode that has just happened
    id: str
    title: str


class EntityRef(TypedDict):
    id: str
    name: str


class NpcStatus(TypedDict):
    character: EntityRef
    #: Dialogue and quests will work for you now
    ready: bool
    blockers: List[NpcStatusBlockersItem]
    #: The voice the universe's team picked, used by `speak`
    voice: Optional[NpcStatusVoice]
    #: What they say first, if the team wrote something
    greeting: Optional[str]
    storyPoints: List[StoryPoint]


class NpcStatusBlockersItem(TypedDict):
    reason: Literal["NPC_UNAVAILABLE", "NPC_NOT_OFFERED", "NO_ASSET_ACCESS", "TERMS_NOT_ACCEPTED"]
    message: str


class NpcStatusVoice(TypedDict):
    modelId: str
    voiceId: str


class NpcReply(TypedDict):
    reply: str
    mood: Literal["neutral", "happy", "sad", "angry", "afraid", "surprised"]
    character: EntityRef
    storyPoint: StoryPoint
    #: One of the actions you offered, which your game should now carry out
    action: Optional[NpcReplyAction]
    #: What the player could say next, if you asked
    suggestions: List[str]
    #: How much they trust this player, 0 to 100. Null without `playerId`.
    trust: Optional[float]
    #: The quest the player has just taken, from `quests`
    quest: Optional[PlayerQuest]
    #: The spoken reply, when you asked for it with `speak`
    audio: Optional[NpcReplyAudio]
    #: Why there is no audio. The reply is still good.
    audioError: Optional[str]
    #: Where the reply came from. `ai` is the normal one. When your credits have run out: `own_gpu` is the small model on your own computer, `written` is a line written ahead that answers nothing.
    source: Literal["ai", "own_gpu", "written"]


class NpcReplyAction(TypedDict):
    name: str
    args: List[NpcReplyActionArgsItem]


class NpcReplyActionArgsItem(TypedDict):
    name: str
    value: str


class _NpcReplyAudioRequired(TypedDict):
    contentType: str
    base64: str


class NpcReplyAudio(_NpcReplyAudioRequired, total=False):
    #: With `timings`: when each word is said, in seconds from the start of the audio. Null when the voice gives none (Deepgram).
    timings: Optional[List[NpcReplyAudioTimingsItem]]


class NpcReplyAudioTimingsItem(TypedDict):
    word: str
    start: float
    end: float


class Heard(TypedDict):
    #: Empty when no words were heard
    text: str


class Quest(TypedDict):
    title: str
    summary: str
    #: Spoken by the giver
    offerLine: str
    #: Spoken by the giver
    completeLine: str
    reward: str
    objectives: List[QuestObjectivesItem]
    #: Canon passages the quest grows out of, verbatim
    canonBasis: List[str]


class QuestObjectivesItem(TypedDict):
    type: Literal["talk", "go", "find", "deliver", "defeat", "other"]
    description: str
    #: An entity in the manifest
    target: Optional[EntityRef]
    count: int


class QuestList(TypedDict):
    giver: EntityRef
    storyPoint: StoryPoint
    #: May be fewer than asked for, or empty
    quests: List[Quest]
    #: Drafts dropped because they did not hold up against canon
    rejected: int


class NpcLine(TypedDict):
    text: str
    mood: Literal["neutral", "happy", "sad", "angry", "afraid", "surprised"]


class BarkList(TypedDict):
    character: EntityRef
    storyPoint: StoryPoint
    #: May be fewer than asked for
    lines: List[NpcLine]


class NpcScene(TypedDict):
    storyPoint: StoryPoint
    lines: List[NpcSceneLinesItem]


class NpcSceneLinesItem(TypedDict):
    character: EntityRef
    text: str
    mood: Literal["neutral", "happy", "sad", "angry", "afraid", "surprised"]


class NpcPlayer(TypedDict):
    playerId: str
    #: 0 hostile, 50 neutral, 100 devoted
    trust: float
    #: What they remember, oldest first (last 30)
    facts: List[str]
    #: How many times they have spoken to this player
    lines: int
    #: Quests taken from this character, oldest first
    quests: List[PlayerQuest]
    updatedAt: Optional[str]


class PlayerQuest(TypedDict):
    #: Your id for the quest
    id: str
    title: str
    summary: str
    #: For the giver to say when it is finished. May be empty.
    completeLine: str
    reward: str
    status: Literal["active", "done", "failed"]
    objectives: List[PlayerQuestObjectivesItem]
    startedAt: str
    endedAt: Optional[str]


class PlayerQuestObjectivesItem(TypedDict):
    type: Literal["talk", "go", "find", "deliver", "defeat", "other"]
    description: str
    target: Optional[EntityRef]
    count: float
    #: How many of `count` so far
    done: float


class QuestReport(TypedDict):
    quest: PlayerQuest
    #: True only on the call that finished or failed the quest
    justEnded: bool
    #: 0 hostile, 50 neutral, 100 devoted
    trust: float


class Error(TypedDict):
    error: ErrorError


class _ErrorErrorRequired(TypedDict):
    #: tRPC error code, e.g. FORBIDDEN, NOT_FOUND, CONFLICT
    code: str
    message: str


class ErrorError(_ErrorErrorRequired, total=False):
    #: Which rule failed, when there is a specific one. Branch on this, not on message.
    reason: Literal["MISSING_SCOPE", "NO_SUBMIT_ACCESS", "ENTITY_NOT_FOUND", "URL_NOT_FETCHABLE", "FILE_TOO_LARGE", "UNSUPPORTED_FORMAT", "TOO_MANY_PENDING", "IDEMPOTENCY_KEY_REUSED", "METADATA_TOO_LARGE", "NPC_UNAVAILABLE", "NPC_NOT_OFFERED", "NO_ASSET_ACCESS", "TERMS_NOT_ACCEPTED", "QUEST_NOT_FOUND", "TOO_MANY_QUESTS", "INSUFFICIENT_CREDITS"]
    #: Validation problems, if any
    issues: List[Any]


class NpcDialogueInput(TypedDict, total=False):
    #: From GET /story-points. The character knows nothing later. Default: the latest.
    storyPoint: str
    #: What has happened in your game that this character knows about
    situation: str
    #: Language to speak, such as `French` or `pt-BR`. Default: the language of the canon.
    language: str
    #: What the player says. Leave it out to have the character speak first: the team's greeting, or one written on the spot.
    message: str
    #: Earlier lines, oldest first. The player is `visitor`.
    history: List[NpcDialogueInputHistoryItem]
    #: Also return MP3 audio. Uses your own voice provider key or your credits.
    speak: bool
    #: With `speak`: also return when each word is said, to move the mouth. ElevenLabs and Cartesia voices; with Cartesia the audio is then WAV.
    timings: bool
    #: A stock voice to speak with. Default: the one the universe's team picked.
    voice: NpcDialogueInputVoice
    #: Your own id for this player and save game, not a name or an email address. The character then remembers them and trusts them more or less over time.
    playerId: str
    #: What the character can do in your game now. They may choose one.
    actions: List[NpcDialogueInputActionsItem]
    #: Quests the character may hand out now. Needs `playerId`. When the player agrees to one, it is saved for them and returned as `quest`. Ones they already took are skipped.
    quests: List[NpcDialogueInputQuestsItem]
    #: Also suggest this many things the player could say next
    suggestions: int


class NpcDialogueInputHistoryItem(TypedDict):
    who: Literal["visitor", "character"]
    text: str


class NpcDialogueInputVoice(TypedDict):
    """A stock voice to speak with. Default: the one the universe's team picked."""

    modelId: str
    voiceId: str


class _NpcDialogueInputActionsItemRequired(TypedDict):
    name: str
    #: What it does, and when it is right
    description: str


class NpcDialogueInputActionsItem(_NpcDialogueInputActionsItemRequired, total=False):
    args: List[NpcDialogueInputActionsItemArgsItem]


class _NpcDialogueInputActionsItemArgsItemRequired(TypedDict):
    name: str


class NpcDialogueInputActionsItemArgsItem(_NpcDialogueInputActionsItemArgsItemRequired, total=False):
    description: str
    #: The only values allowed, such as the items they carry
    options: List[str]


class _NpcDialogueInputQuestsItemRequired(TypedDict):
    #: Your own id for this quest. The same id is never given to a player twice.
    id: str
    title: str
    summary: str
    objectives: List[NpcDialogueInputQuestsItemObjectivesItem]


class NpcDialogueInputQuestsItem(_NpcDialogueInputQuestsItemRequired, total=False):
    #: Returned when the quest is finished
    completeLine: str
    reward: str


class _NpcDialogueInputQuestsItemObjectivesItemRequired(TypedDict):
    description: str


class NpcDialogueInputQuestsItemObjectivesItem(_NpcDialogueInputQuestsItemObjectivesItemRequired, total=False):
    type: Literal["talk", "go", "find", "deliver", "defeat", "other"]
    target: Optional[NpcDialogueInputQuestsItemObjectivesItemTarget]
    #: Default 1
    count: int


class NpcDialogueInputQuestsItemObjectivesItemTarget(TypedDict):
    id: str
    name: str


class NpcQuestsInput(TypedDict, total=False):
    #: From GET /story-points. The character knows nothing later. Default: the latest.
    storyPoint: str
    #: What has happened in your game that this character knows about
    situation: str
    #: Language to speak, such as `French` or `pt-BR`. Default: the language of the canon.
    language: str
    count: int


class NpcBarksInput(TypedDict, total=False):
    #: From GET /story-points. The character knows nothing later. Default: the latest.
    storyPoint: str
    #: What has happened in your game that this character knows about
    situation: str
    #: Language to speak, such as `French` or `pt-BR`. Default: the language of the canon.
    language: str
    count: int


class _NpcSceneInputRequired(TypedDict):
    #: Two to four characters, in the order they speak
    characterIds: List[str]


class NpcSceneInput(_NpcSceneInputRequired, total=False):
    #: From GET /story-points. The character knows nothing later. Default: the latest.
    storyPoint: str
    #: What has happened in your game that this character knows about
    situation: str
    #: Language to speak, such as `French` or `pt-BR`. Default: the language of the canon.
    language: str
    #: What they talk about
    topic: str
    #: Lines in all. Default 6.
    count: int


class _NpcHearInputRequired(TypedDict):
    #: One recording, up to 1 MB: about a minute
    audioBase64: str
    #: Its type, e.g. `audio/webm` or `audio/mp4`
    mimeType: str


class NpcHearInput(_NpcHearInputRequired, total=False):
    #: Speech-to-text model. Default: the fastest one your keys or credits cover.
    modelId: str


class NpcRememberInput(TypedDict, total=False):
    #: Short facts about the player, as the character would remember them
    facts: List[str]
    trustChange: int


class NpcStartQuestInput(TypedDict):
    quest: NpcStartQuestInputQuest


class _NpcStartQuestInputQuestRequired(TypedDict):
    #: Your own id for this quest. The same id is never given to a player twice.
    id: str
    title: str
    summary: str
    objectives: List[NpcStartQuestInputQuestObjectivesItem]


class NpcStartQuestInputQuest(_NpcStartQuestInputQuestRequired, total=False):
    #: Returned when the quest is finished
    completeLine: str
    reward: str


class _NpcStartQuestInputQuestObjectivesItemRequired(TypedDict):
    description: str


class NpcStartQuestInputQuestObjectivesItem(_NpcStartQuestInputQuestObjectivesItemRequired, total=False):
    type: Literal["talk", "go", "find", "deliver", "defeat", "other"]
    target: Optional[NpcStartQuestInputQuestObjectivesItemTarget]
    #: Default 1
    count: int


class NpcStartQuestInputQuestObjectivesItemTarget(TypedDict):
    id: str
    name: str


class NpcReportQuestInput(TypedDict, total=False):
    #: How many of each objective are done in all, in order
    progress: List[int]
    #: The player failed or gave up
    failed: bool


class AcceptTermsInput(TypedDict):
    termsId: str


class RequestAccessInput(TypedDict, total=False):
    wantSubmit: bool
    message: str


class _SubmitInputRequired(TypedDict):
    kind: Literal["image", "model", "audio", "entity"]
    title: str
    rights: Literal["original", "licensed"]


class SubmitInput(_SubmitInputRequired, total=False):
    url: str
    dataBase64: str
    filename: str
    mimeType: str
    entityId: str
    proposedEntity: SubmitInputProposedEntity
    referenceSlot: Literal["character", "outfit", "prop", "environment", "style"]
    audioRole: Literal["voice", "sfx", "music", "ambience"]
    notes: str
    credit: str
    #: Context for the reviewer, e.g. { fitCheck }. JSON, at most 16KB. Not applied to canon.
    metadata: SubmitInputMetadata
    #: Same key, same submitter, same universe: returns the first submission instead of a second. Over REST, send the Idempotency-Key header.
    idempotencyKey: str


class SubmitInputProposedEntity(TypedDict):
    name: str
    kind: Literal["person", "place", "thing", "faction", "event", "lore", "species", "vehicle", "technology", "organization", "moodboard", "style_pack"]
    description: str


class SubmitInputMetadata(TypedDict, total=False):
    """Context for the reviewer, e.g. { fitCheck }. JSON, at most 16KB. Not applied to canon."""

    fitCheck: SubmitInputMetadataFitCheck


_SubmitInputMetadataFitCheckKw = TypedDict("_SubmitInputMetadataFitCheckKw", {"pass": "bool"})


class SubmitInputMetadataFitCheck(_SubmitInputMetadataFitCheckKw, total=False):
    overlapPairs: int
    tries: int
    gearBone: Optional[str]
    gear: Optional[str]
    renders: List[str]
    tool: str
    reportUrl: str


class BuyLicenseInput(TypedDict):
    offerId: str


class _CreateWebhookInputRequired(TypedDict):
    url: str


class CreateWebhookInput(_CreateWebhookInputRequired, total=False):
    events: List[Literal["submission.created", "submission.withdrawn", "access.requested", "terms.accepted", "license.purchased", "royalty.reported", "submission.reviewed", "grant.updated"]]


class UpdateWebhookInput(TypedDict, total=False):
    url: str
    events: List[Literal["submission.created", "submission.withdrawn", "access.requested", "terms.accepted", "license.purchased", "royalty.reported", "submission.reviewed", "grant.updated"]]
    active: bool
    rotateSecret: bool


WEBHOOK_EVENTS = ("submission.created", "submission.withdrawn", "access.requested", "terms.accepted", "license.purchased", "royalty.reported", "submission.reviewed", "grant.updated",)
WebhookEvent = Literal["submission.created", "submission.withdrawn", "access.requested", "terms.accepted", "license.purchased", "royalty.reported", "submission.reviewed", "grant.updated"]
