/**
 * Quest catalog.
 *
 * Every quest id here is advanced server-side by `trackQuests` on the success
 * path of the feature it names. A quest with no tracker can never complete, so
 * `quest-catalog.test.ts` fails if a catalog id has no `trackQuests` call.
 *
 * The Feature Tour walks a new user through each part of LOAR. Each step has a
 * `cta` that deep-links to the page where the feature lives, and the Grand Tour
 * pays a bonus once every tour step is done.
 */

export type QuestCategory = 'onboarding' | 'feature_tour' | 'engagement' | 'social' | 'power_user';

/** Feature Tour sections, shown as groups in the quest panel. */
export type QuestTrack = 'create' | 'edit' | 'story' | 'community' | 'market';

export interface QuestDefinition {
  id: string;
  category: QuestCategory;
  track?: QuestTrack;
  title: string;
  description: string;
  loarReward: number;
  targetCount: number;
  icon: string;
  repeatable: boolean;
  repeatCooldownHours?: number;
  /** Where the user goes to do it. A web route path. */
  cta?: { label: string; href: string };
}

/** Quest whose progress is the number of tour steps done, computed on read. */
export const GRAND_TOUR_ID = 'feature_tour_complete';

export const QUESTS: QuestDefinition[] = [
  // ── Onboarding ──────────────────────────────────────────────────
  {
    id: 'first_connect',
    category: 'onboarding',
    title: 'Connect Your Wallet',
    description: 'Connect a wallet to the platform',
    loarReward: 50,
    targetCount: 1,
    icon: 'wallet',
    repeatable: false,
  },
  {
    id: 'complete_profile',
    category: 'onboarding',
    title: 'Set Up Profile',
    description: 'Pick a username and save your profile',
    loarReward: 50,
    targetCount: 1,
    icon: 'edit',
    repeatable: false,
    cta: { label: 'Edit profile', href: '/profile/edit' },
  },
  {
    id: 'first_generation',
    category: 'onboarding',
    title: 'First Creation',
    description: 'Generate your first AI video',
    loarReward: 100,
    targetCount: 1,
    icon: 'video',
    repeatable: false,
    cta: { label: 'Open Sandbox', href: '/sandbox' },
  },
  {
    id: 'first_universe',
    category: 'onboarding',
    title: 'World Builder',
    description: 'Create your first cinematic universe',
    loarReward: 200,
    targetCount: 1,
    icon: 'globe',
    repeatable: false,
    cta: { label: 'Create universe', href: '/cinematicUniverseCreate' },
  },
  {
    id: 'first_character',
    category: 'onboarding',
    title: 'Character Creator',
    description: 'Add your first character to the wiki',
    loarReward: 75,
    targetCount: 1,
    icon: 'user',
    repeatable: false,
    cta: { label: 'New character', href: '/create/person' },
  },

  // ── Feature Tour: Create ────────────────────────────────────────
  {
    id: 'first_image_generation',
    category: 'feature_tour',
    track: 'create',
    title: 'Paint a Frame',
    description: 'Generate an image',
    loarReward: 25,
    targetCount: 1,
    icon: 'image',
    repeatable: false,
    cta: { label: 'Open Sandbox', href: '/sandbox' },
  },
  {
    id: 'first_voice_generation',
    category: 'feature_tour',
    track: 'create',
    title: 'Find a Voice',
    description: 'Generate a line of voice in Voice Studio',
    loarReward: 25,
    targetCount: 1,
    icon: 'mic',
    repeatable: false,
    cta: { label: 'Voice Studio', href: '/lab/voice-studio' },
  },
  {
    id: 'first_music_generation',
    category: 'feature_tour',
    track: 'create',
    title: 'Score It',
    description: 'Generate a music track',
    loarReward: 25,
    targetCount: 1,
    icon: 'music',
    repeatable: false,
    cta: { label: 'Open Sandbox', href: '/sandbox' },
  },
  {
    id: 'first_3d_generation',
    category: 'feature_tour',
    track: 'create',
    title: 'Third Dimension',
    description: 'Turn a character into a 3D model',
    loarReward: 40,
    targetCount: 1,
    icon: 'cube',
    repeatable: false,
    cta: { label: '3D Character Studio', href: '/studio/characters/3d' },
  },

  // ── Feature Tour: Edit ──────────────────────────────────────────
  {
    id: 'first_edit',
    category: 'feature_tour',
    track: 'edit',
    title: 'Touch Up',
    description: 'Save an inpaint, outpaint or restyle edit',
    loarReward: 25,
    targetCount: 1,
    icon: 'eraser',
    repeatable: false,
    cta: { label: 'Inpaint', href: '/edit/inpaint' },
  },
  {
    id: 'first_lipsync',
    category: 'feature_tour',
    track: 'edit',
    title: 'Make It Talk',
    description: 'Lip-sync a video to a voice track',
    loarReward: 30,
    targetCount: 1,
    icon: 'lips',
    repeatable: false,
    cta: { label: 'Open Editor', href: '/editor' },
  },
  {
    id: 'create_cutdown',
    category: 'feature_tour',
    track: 'edit',
    title: 'Cut It Down',
    description: 'Make a short-form cutdown of a video',
    loarReward: 25,
    targetCount: 1,
    icon: 'scissors',
    repeatable: false,
    cta: { label: 'Open Editor', href: '/editor' },
  },
  {
    id: 'first_captions',
    category: 'feature_tour',
    track: 'edit',
    title: 'Caption It',
    description: 'Burn captions onto a video',
    loarReward: 20,
    targetCount: 1,
    icon: 'captions',
    repeatable: false,
    cta: { label: 'Voice Studio', href: '/lab/voice-studio' },
  },
  {
    id: 'first_transcription',
    category: 'feature_tour',
    track: 'edit',
    title: 'Transcribe',
    description: 'Transcribe speech from a clip',
    loarReward: 15,
    targetCount: 1,
    icon: 'text',
    repeatable: false,
    cta: { label: 'Open Editor', href: '/editor' },
  },

  // ── Feature Tour: Story ─────────────────────────────────────────
  {
    id: 'add_lore',
    category: 'feature_tour',
    track: 'story',
    title: 'Lore Keeper',
    description: 'Add a place, faction, item or lore entry to the wiki',
    loarReward: 15,
    targetCount: 1,
    icon: 'book',
    repeatable: false,
    cta: { label: 'Add to wiki', href: '/create' },
  },
  {
    id: 'first_episode',
    category: 'feature_tour',
    track: 'story',
    title: 'Episode One',
    description: 'Start an episode in one of your universes',
    loarReward: 30,
    targetCount: 1,
    icon: 'film',
    repeatable: false,
    cta: { label: 'Open Studio', href: '/studio' },
  },
  {
    id: 'script_to_episode',
    category: 'feature_tour',
    track: 'story',
    title: 'Script to Screen',
    description: 'Turn a script into an episode with Script to Episode',
    loarReward: 50,
    targetCount: 1,
    icon: 'clapper',
    repeatable: false,
    cta: { label: 'Open Studio', href: '/studio' },
  },
  {
    id: 'scene_audio_complete',
    category: 'feature_tour',
    track: 'story',
    title: 'Full Mix',
    description: 'Generate dialogue, SFX and music for a scene',
    loarReward: 30,
    targetCount: 1,
    icon: 'sliders',
    repeatable: false,
    cta: { label: 'Open Studio', href: '/studio' },
  },
  {
    id: 'export_episode',
    category: 'feature_tour',
    track: 'story',
    title: 'Premiere',
    description: 'Export a finished episode',
    loarReward: 30,
    targetCount: 1,
    icon: 'download',
    repeatable: false,
    cta: { label: 'Open Studio', href: '/studio' },
  },
  {
    id: 'talk_to_character',
    category: 'feature_tour',
    track: 'story',
    title: 'Talk to Your Character',
    description: 'Ask a character a question with the Voice Director',
    loarReward: 20,
    targetCount: 1,
    icon: 'chat',
    repeatable: false,
    cta: { label: 'Open Studio', href: '/studio' },
  },
  {
    id: 'first_canvas',
    category: 'feature_tour',
    track: 'story',
    title: 'Storyboard',
    description: 'Create a canvas to lay out scenes',
    loarReward: 10,
    targetCount: 1,
    icon: 'grid',
    repeatable: false,
    cta: { label: 'Open Canvas', href: '/canvas' },
  },
  {
    id: 'first_notebook',
    category: 'feature_tour',
    track: 'story',
    title: "Writer's Notebook",
    description: 'Write a notebook entry',
    loarReward: 10,
    targetCount: 1,
    icon: 'notebook',
    repeatable: false,
    cta: { label: 'Open Notebook', href: '/notebook' },
  },

  // ── Feature Tour: Community ─────────────────────────────────────
  {
    id: 'follow_creator',
    category: 'feature_tour',
    track: 'community',
    title: 'Follow a Creator',
    description: 'Follow another creator',
    loarReward: 5,
    targetCount: 1,
    icon: 'users',
    repeatable: false,
    cta: { label: 'Discover', href: '/discover' },
  },
  {
    id: 'like_content',
    category: 'feature_tour',
    track: 'community',
    title: 'Leave a Like',
    description: 'Like a character, place or creation',
    loarReward: 5,
    targetCount: 1,
    icon: 'heart',
    repeatable: false,
    cta: { label: 'Browse wiki', href: '/wiki' },
  },

  // ── Feature Tour: Market ────────────────────────────────────────
  {
    id: 'first_listing',
    category: 'feature_tour',
    track: 'market',
    title: 'Open Shop',
    description: 'List something for sale',
    loarReward: 25,
    targetCount: 1,
    icon: 'shop',
    repeatable: false,
    cta: { label: 'New listing', href: '/sell/new' },
  },
  {
    id: 'mint_nft',
    category: 'feature_tour',
    track: 'market',
    title: 'On-Chain Creator',
    description: 'Mint your first content NFT',
    loarReward: 150,
    targetCount: 1,
    icon: 'diamond',
    repeatable: false,
    cta: { label: 'My works', href: '/my-works' },
  },

  // ── Feature Tour: finale ────────────────────────────────────────
  {
    id: GRAND_TOUR_ID,
    category: 'feature_tour',
    title: 'Grand Tour',
    description: 'Finish every Getting Started and Feature Tour quest',
    loarReward: 250,
    targetCount: 0, // set below to the number of tour steps
    icon: 'trophy',
    repeatable: false,
  },

  // ── Engagement ──────────────────────────────────────────────────
  {
    id: 'daily_generation',
    category: 'engagement',
    title: 'Daily Creator',
    description: 'Generate an image or video today',
    loarReward: 10,
    targetCount: 1,
    icon: 'calendar',
    repeatable: true,
    repeatCooldownHours: 24,
    cta: { label: 'Open Sandbox', href: '/sandbox' },
  },
  {
    id: 'generate_5_videos',
    category: 'engagement',
    title: 'Video Streak',
    description: 'Generate 5 videos',
    loarReward: 50,
    targetCount: 5,
    icon: 'film',
    repeatable: true,
    repeatCooldownHours: 168, // weekly
    cta: { label: 'Open Sandbox', href: '/sandbox' },
  },
  {
    id: 'share_content',
    category: 'engagement',
    title: 'Share the Story',
    description: 'Publish a creation to the gallery',
    loarReward: 25,
    targetCount: 1,
    icon: 'share',
    repeatable: true,
    repeatCooldownHours: 24,
    cta: { label: 'Open Sandbox', href: '/sandbox' },
  },
  {
    id: 'vote_governance',
    category: 'engagement',
    title: 'Voice of Canon',
    description: 'Vote in a universe poll',
    loarReward: 30,
    targetCount: 1,
    icon: 'vote',
    repeatable: true,
    repeatCooldownHours: 24,
    cta: { label: 'Governance', href: '/governance' },
  },

  // ── Social ──────────────────────────────────────────────────────
  {
    id: 'invite_friend',
    category: 'social',
    title: 'Bring a Friend',
    description: 'Invite a friend who connects their wallet',
    loarReward: 100,
    targetCount: 1,
    icon: 'users',
    repeatable: true,
    repeatCooldownHours: 0, // no cooldown, per-invite
  },
  {
    id: 'invite_5_friends',
    category: 'social',
    title: 'Squad Leader',
    description: 'Invite 5 friends to the platform',
    loarReward: 500,
    targetCount: 5,
    icon: 'crown',
    repeatable: false,
  },
  {
    id: 'collaborate',
    category: 'social',
    title: 'Collaborator',
    description: "Add an entry to someone else's universe",
    loarReward: 50,
    targetCount: 1,
    icon: 'handshake',
    repeatable: true,
    repeatCooldownHours: 24,
  },

  // ── Power User ──────────────────────────────────────────────────
  {
    id: 'try_5_models',
    category: 'power_user',
    title: 'Model Explorer',
    description: 'Generate videos with 5 different AI models',
    loarReward: 200,
    targetCount: 5,
    icon: 'layers',
    repeatable: false,
    cta: { label: 'Open Sandbox', href: '/sandbox' },
  },
  {
    id: 'generate_10_images',
    category: 'power_user',
    title: 'Image Run',
    description: 'Generate 10 images',
    loarReward: 50,
    targetCount: 10,
    icon: 'image',
    repeatable: false,
    cta: { label: 'Open Sandbox', href: '/sandbox' },
  },
  {
    id: 'generate_100_videos',
    category: 'power_user',
    title: 'Production Studio',
    description: 'Generate 100 videos total',
    loarReward: 1000,
    targetCount: 100,
    icon: 'trophy',
    repeatable: false,
  },
  {
    id: 'smart_auto_10',
    category: 'power_user',
    title: 'Trust the Algorithm',
    description: 'Use Smart Auto routing for 10 generations',
    loarReward: 50,
    targetCount: 10,
    icon: 'cpu',
    repeatable: false,
    cta: { label: 'Open Sandbox', href: '/sandbox' },
  },
];

/** Quests that count toward the Grand Tour: every one-off onboarding and tour step. */
export const TOUR_STEP_IDS: string[] = QUESTS.filter(
  (q) =>
    (q.category === 'onboarding' || q.category === 'feature_tour') &&
    !q.repeatable &&
    q.id !== GRAND_TOUR_ID
).map((q) => q.id);

QUESTS.find((q) => q.id === GRAND_TOUR_ID)!.targetCount = TOUR_STEP_IDS.length;

export const questsById = new Map(QUESTS.map((q) => [q.id, q]));

/** A tour step counts as done once its target is reached or its reward was claimed. */
export function countTourStepsDone(
  progress: Map<string, { currentCount: number; lastRewardAt: Date | null }>
): number {
  let done = 0;
  for (const id of TOUR_STEP_IDS) {
    const quest = questsById.get(id)!;
    const p = progress.get(id);
    if (p && (p.lastRewardAt || p.currentCount >= quest.targetCount)) done++;
  }
  return done;
}
