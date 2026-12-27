/**
 * Step-by-step user tutorials shown at the top of /docs (and mirrored in
 * docs/tutorials.md). Screenshots live in public/docs/tutorials/ and are
 * regenerated with `pnpm docs:screenshots` (scripts/docs-screenshots/capture.ts)
 * whenever the UI they show changes.
 */

export interface TutorialStep {
  text: string;
  /** File name in /docs/tutorials/, without extension. */
  shot?: string;
  alt?: string;
}

export interface Tutorial {
  id: string;
  title: string;
  summary: string;
  /** Where the flow starts in the app. */
  start: string;
  steps: TutorialStep[];
  tip?: string;
}

export const tutorialShotUrl = (shot: string) => `/docs/tutorials/${shot}.jpg`;

export const TUTORIALS: Tutorial[] = [
  {
    id: 'tutorial-sign-in',
    title: 'Sign in',
    summary: 'Create your account with just an email. Your wallet is set up for you.',
    start: '/login',
    steps: [
      {
        text: 'Click "Sign in" (top right) or "Start creating" on any page.',
        shot: 'home',
        alt: 'LOAR home page with the Sign in and Start creating buttons in the header',
      },
      {
        text: 'Enter your email and click "Continue with Email", then enter the code we email you. A wallet is created for your account automatically, so you don\'t need a crypto wallet to start.',
        shot: 'login-email',
        alt: 'Sign-in card with an email address entered',
      },
      {
        text: 'You land back where you were. Your credits and account menu now show in the header.',
      },
    ],
    tip: 'LOAR is on testnet: tokens and on-chain actions use test networks, so nothing is real money.',
  },
  {
    id: 'tutorial-watch',
    title: 'Find and watch a universe',
    summary: 'Browse what other creators have built and watch their episodes.',
    start: '/discover',
    steps: [
      {
        text: 'Open Discover. "Trending now" shows what people are watching; use the search box to find a universe, creator or piece of content.',
        shot: 'discover',
        alt: 'Discover page with the Trending now row and search box',
      },
      {
        text: 'Scroll to the grid and filter it: switch between Universes, Creators, Content, Videos and 3D Models, and sort or filter by access (Open, Token-Gated, Subscription) and type (Fun, Monetized).',
        shot: 'discover-universes',
        alt: 'Universe grid with sort, access and type filters',
      },
      {
        text: 'Click a universe to open it, then click "Start watching" to play from the first episode. "Share" copies a link; "About" shows the full description.',
        shot: 'universe-watch',
        alt: 'Universe page with Start watching, Share and About buttons',
      },
      {
        text: 'Scroll to Episodes to pick any episode. Episodes marked CANON are part of the official storyline.',
        shot: 'universe-episodes',
        alt: 'Episodes row on a universe page',
      },
    ],
  },
  {
    id: 'tutorial-wiki',
    title: 'Explore the wiki',
    summary: 'Every character, place and piece of lore across public universes.',
    start: '/wiki',
    steps: [
      {
        text: 'Open Wiki from the header. Search for characters, places or lore, or press "/" to jump to the search box.',
        shot: 'wiki',
        alt: 'World Encyclopedia with search, universe filter and view tabs',
      },
      {
        text: 'Use "All universes" to narrow to one universe, and the tabs (Gallery, Ask, A–Z, Graph, Timeline, Map) to browse in different ways. "Random" opens a surprise entry.',
      },
    ],
  },
  {
    id: 'tutorial-provider-keys',
    title: 'Add your AI provider keys',
    summary: 'Generation runs on your own provider keys. Add one before you create.',
    start: '/settings/api-keys',
    steps: [
      {
        text: 'Open the account menu (your avatar, top right) and choose "Provider Keys (BYOK)". Under "Provider keys", each provider shows which models its key unlocks. A model stays locked until its provider has a key.',
        shot: 'api-keys',
        alt: 'API Keys page listing providers with Add key buttons',
      },
      {
        text: 'Click "Add key" next to a provider (fal.ai unlocks most video, image, lip-sync and editing models) and paste your key. Keys are encrypted and only the last 4 characters are ever shown.',
      },
      {
        text: 'The "Agent keys" tab is for the other direction: keys you give to an outside agent or script so it can use LOAR for you.',
      },
    ],
  },
  {
    id: 'tutorial-create-media',
    title: 'Create images and video',
    summary: 'Turn a prompt into images, video, voice, music or 3D from one screen.',
    start: '/create',
    steps: [
      {
        text: 'Open Create and pick a type on the left: Image, Video, Voice, Audio, 3D or Talking. Type your prompt; "Enhance" can rewrite it for you and "Reference" adds an image to guide the style.',
        shot: 'create-prompt',
        alt: 'Create page with the Image tab selected and a prompt entered',
      },
      {
        text: 'Choose an effect, aspect ratio, model ("Auto" picks one for you), number of variations and a style, then click "Generate Image".',
      },
      {
        text: 'For video, pick Video. Add a "First frame" image to animate it, or describe the shot and its motion. Choose a video model, then "Generate Video".',
        shot: 'create-video',
        alt: 'Create page with the Video tab selected',
      },
      {
        text: '"Into" (top right) sets where results are saved: your private gallery, or a universe so they can be published to its wiki.',
      },
    ],
    tip: 'Check generation costs on the Credits page before running large batches.',
  },
  {
    id: 'tutorial-create-world',
    title: 'Add characters, places and lore',
    summary: 'Have the AI write a wiki entry and paint its portrait.',
    start: '/create',
    steps: [
      {
        text: 'On Create, pick a World type: Person, Place, Thing, Faction, Event or Lore.',
        shot: 'create-world',
        alt: 'Create page with the Person tab selected',
      },
      {
        text: 'Choose a wiki in "Into" first: world entries must belong to one. Then describe the entry. Name and the detail fields are optional; the AI fills in anything you leave blank.',
      },
      {
        text: 'Click "Generate Person" (or Place, Thing, and so on). The entry and its portrait are added to the chosen wiki.',
      },
    ],
  },
  {
    id: 'tutorial-create-universe',
    title: 'Start your own universe',
    summary: 'Set up a story world, just for fun or with its own token.',
    start: '/cinematicUniverseCreate',
    steps: [
      {
        text: 'Open Dashboard from the account menu and click "Create Universe". Choose the network, then the kind of universe: "Create for Fun" (no token, monetize later) or "Launch & Monetize" (deploys a governance token and liquidity pool, with a mint fee).',
        shot: 'universe-create',
        alt: 'Create Your Universe form with Create for Fun and Launch & Monetize options',
      },
      {
        text: 'Enter a name and a description (up to 1,000 characters). The cover image is optional: upload one, paste a URL, use "AI Generate", or leave it blank for a default cover you can replace later.',
      },
      {
        text: 'Optionally turn on Multi-Sig Ownership so changes need more than one signer, then click "Create Universe". The preview on the right shows how it will look.',
      },
    ],
  },
  {
    id: 'tutorial-talk-to-characters',
    title: 'Talk to a character',
    summary: "Chat with a universe's characters. They only know what has happened so far.",
    start: '/discover',
    steps: [
      {
        text: 'Sign in and open a universe. In the address bar, change "/universe/" to "/story/" and remove anything after the universe\'s ID, such as "/watch". If you\'re on the universe\'s team, you can click "Talk to characters & branch" in the editor sidebar instead.',
      },
      {
        text: 'On the "Talk to characters" tab, choose a Character, then "When in the story". They know nothing that happens after that moment, so pick the last episode you watched to avoid spoilers.',
      },
      {
        text: "Choose a Voice: Off, your device's voice (free), or the character's own voice if they have one. The character's own voice uses your provider key or your credits.",
      },
      {
        text: 'Type a message and send it. The first reply can take a minute while LOAR works out what the character knows. Changing the character or the moment starts a new conversation.',
      },
    ],
    tip: "Replies are written by AI from the universe's canon and can be wrong. Nothing a character says changes the real story.",
  },
  {
    id: 'tutorial-npc-setup',
    title: 'Set up your characters as NPCs',
    summary: 'Choose which of your characters games can use, and how they speak.',
    start: '/dashboard',
    steps: [
      {
        text: 'Open your universe\'s editor and click "Talk to characters & branch" in the sidebar, then the "NPC settings" tab. Only the universe\'s team sees this tab. A character needs a description in the wiki to appear here.',
      },
      {
        text: 'Pick a "Character to set up" and tick "Games can use" them. This is off until you turn it on, and it applies to developers who have access to your universe\'s assets and accepted your terms.',
      },
      {
        text: 'Describe how they speak, write a greeting and choose a voice. The greeting is said at every point in the story, so keep spoilers out of it.',
      },
      {
        text: 'List off-limits topics, one per line. Only your team sees the list. The AI is told to avoid them but can slip.',
      },
      {
        text: 'Click "Save", then test the character in the chat next to the settings. Try to make them talk about an off-limits topic, at more than one point in the story.',
      },
      {
        text: 'Once games can use the character, "Connect a game" appears under the chat with text to copy for your developer. Developers outside your team also need access to your universe.',
      },
    ],
  },
  {
    id: 'tutorial-npc-game',
    title: 'Put a character in your game',
    summary: 'Add a talking LOAR character to a web, Unity or Godot game.',
    start: '/settings/api-keys',
    steps: [
      {
        text: 'Get access to the universe and accept its usage terms. Its team must also have turned the character on for games. To try things out first, use the built-in "sandbox" universe, which needs no access.',
      },
      {
        text: 'On the "Agent keys" tab, create a key with the scopes universes.read and generation.audio. Voices are paid by your account: your own voice provider key, or your credits.',
      },
      {
        text: 'Run the NPC relay on your own server. It holds the key and passes messages between your game and LOAR. Never put the key in the game itself.',
      },
      {
        text: 'Add the kit file for your engine to the character: loar-npc.js for the web, LoarNpc.cs for Unity or loar_npc.gd for Godot 4. Greet the player when they walk up, then send what they say.',
      },
      {
        text: 'Let your server decide the story point and whether an action really happens. A player could otherwise skip ahead to spoilers or talk a character into giving things away.',
      },
    ],
    tip: 'The download links, commands and limits are in "Game NPCs" under Technical documentation on loar.fun/docs.',
  },
  {
    id: 'tutorial-upload',
    title: 'Upload your own work',
    summary: 'Publish video, images, audio or 3D you made elsewhere.',
    start: '/upload',
    steps: [
      {
        text: "Open Upload and choose a lane: Non-Commercial (fan work and experiments; can't be monetized), Creator-Owned (your original work, AI-generated included; fully monetizable) or Rights-Cleared (licensed work; needs documents and a review).",
        shot: 'upload',
        alt: 'Upload Content page with the three content lanes',
      },
      {
        text: 'Add a title, description and the file (up to 200 MB), or a media URL. Optionally attach it to a universe and add a thumbnail.',
      },
      {
        text: 'Set the media type, visibility, format (short-form or long-form), tags, IP declaration and license, then click "Publish Content".',
      },
    ],
  },
  {
    id: 'tutorial-credits',
    title: 'Plans and credits',
    summary: 'See what generation costs, and top up when you need to.',
    start: '/pricing',
    steps: [
      {
        text: 'Pricing lists the monthly plans. Toggle Annual to save 20%, then click "Subscribe" on a plan.',
        shot: 'pricing',
        alt: 'Pricing page with Starter, Plus, Ultra and Business plans',
      },
      {
        text: 'Need a one-off top-up? Scroll to Credit packs and click "Buy credits". You\'ll be asked to sign in before checkout.',
        shot: 'pricing-packs',
        alt: 'Credit packs on the Pricing page',
      },
      {
        text: 'Credits (in the account menu) shows your balance, what each kind of generation costs and your transaction history.',
        shot: 'credits',
        alt: 'Credits page with balance and generation costs',
      },
    ],
  },
  {
    id: 'tutorial-token',
    title: 'Launch a token',
    summary: 'Give a universe a token people can buy and trade.',
    start: '/tokens/launch',
    steps: [
      {
        text: 'Open Launchpad to browse tokens, swap, view your portfolio and top holders, or set price alerts.',
        shot: 'tokens',
        alt: 'Launchpad page',
      },
      {
        text: 'Click "Launch token". Fill in Identity (network, name, a 3–10 character ticker and a square image), then the optional Story, Links and Initial buy sections.',
        shot: 'tokens-launch',
        alt: 'Launch a token form with a live preview',
      },
      {
        text: 'Check the preview and supply split, then launch. Tokens sell on a bonding curve, then move to Uniswap v4 with liquidity locked forever.',
      },
    ],
    tip: 'Want characters, episodes and lore too? Use "Start your own universe" instead.',
  },
  {
    id: 'tutorial-market',
    title: 'Buy and sell on the Market',
    summary: 'Episodes, characters, artifacts, subscriptions and licenses from every universe.',
    start: '/market',
    steps: [
      {
        text: 'Open Explore → Marketplace in the header. Filter by category, rights and sort order, or search listings.',
        shot: 'market',
        alt: 'Market page with category filters',
      },
    ],
  },
  {
    id: 'tutorial-status',
    title: 'Check if something is down',
    summary: 'See live platform health before you report a problem.',
    start: '/status',
    steps: [
      {
        text: 'Open Status from the footer. It shows whether generation, storage, sign-in and on-chain reads are healthy, plus the generation queue.',
        shot: 'status',
        alt: 'LOAR Status page showing all systems operational',
      },
    ],
  },
];
