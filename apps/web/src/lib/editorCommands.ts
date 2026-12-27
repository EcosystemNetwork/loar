/**
 * Command model for the universe editor's command palette ("/").
 *
 * The editor builds the list from its own handlers; this file holds the parts
 * with no React in them: the shape, the search, and the page links.
 */
import { WORLD_BUILD_ENABLED } from './features';

export type EditorCommandGroup =
  | 'Selected scene'
  | 'Create'
  | 'Canvas'
  | 'Panels'
  | 'Universe pages'
  | 'Studios';

export interface EditorCommand {
  id: string;
  label: string;
  group: EditorCommandGroup;
  /** Extra words to match on that aren't in the label. */
  keywords?: string;
  shortcut?: string;
  /** Opens a page in a new tab, so the canvas is never lost. */
  href?: string;
  run?: () => void;
  /** Shown instead of running, when the command can't apply right now. */
  disabledReason?: string;
}

/** Every typed word must match; label matches sort above keyword matches. */
export function filterCommands(commands: EditorCommand[], query: string): EditorCommand[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return commands;

  return commands
    .map((command, index) => {
      const label = command.label.toLowerCase();
      const all = `${label} ${command.group} ${command.keywords ?? ''}`.toLowerCase();
      if (!words.every((w) => all.includes(w))) return null;
      const score = label.startsWith(words[0]) ? 0 : words.every((w) => label.includes(w)) ? 1 : 2;
      return { command, score, index };
    })
    .filter((m): m is NonNullable<typeof m> => m !== null)
    .sort((a, b) => a.score - b.score || a.index - b.index)
    .map((m) => m.command);
}

const ENTITY_KINDS: [string, string][] = [
  ['person', 'character'],
  ['place', 'place'],
  ['faction', 'faction'],
  ['lore', 'lore entry'],
  ['event', 'event'],
  ['technology', 'technology'],
  ['species', 'species'],
  ['thing', 'item'],
  ['vehicle', 'vehicle'],
  ['organization', 'organization'],
];

/** Pages that work on this universe, plus the standalone studios. */
export function buildPageCommands(
  universeId: string,
  { hasAddress, isOnChain }: { hasAddress: boolean; isOnChain: boolean }
): EditorCommand[] {
  const u = encodeURIComponent(universeId);
  const page = (
    label: string,
    href: string,
    keywords?: string,
    group: EditorCommandGroup = 'Universe pages'
  ): EditorCommand => ({ id: `page:${href}`, label, href, keywords, group });

  return [
    ...ENTITY_KINDS.map(([kind, name]) =>
      page(`New ${name}`, `/create/${kind}?universe=${u}`, 'add wiki entity world', 'Create')
    ),
    page('Upload content', `/upload?universeId=${u}`, 'add file video image', 'Create'),

    page('Wiki', `/wiki?universe=${u}`, 'characters places lore entities'),
    page('Characters', `/characters/${u}`, 'cast people'),
    page('Gallery', `/universe/${u}/gallery`, 'images videos media'),
    page('Style & tone packs', `/universe/${u}/style`, 'look palette lighting'),
    page('Canon', `/canon/${u}`, 'approve official submissions'),
    page('Polls', `/universe/${u}/polls`, 'vote audience'),
    page('World rules', `/universe/${u}/physics`, 'physics laws consistency'),
    page('Bounties', `/bounties?universeId=${u}`, 'reward tasks'),
    page('Shop', `/shop/${u}`, 'products sell merch'),
    page('Analytics', `/analytics/${u}`, 'views stats audience'),
    page('Play timeline', `/play/${u}`, 'watch preview branching'),
    page('Watch page', `/universe/${u}/watch`, 'public viewer'),
    page('Public profile', `/universe/${u}/profile`, 'about'),
    page('Game & Artist API', `/universe/${u}/api`, 'developer license webhooks'),
    ...(hasAddress
      ? [
          page('Generation settings', `/universe/${u}/gen-config`, 'gen config model defaults'),
          page('Lineage', `/universe/${u}/lineage`, 'history remix source'),
          page('Treasury', `/treasury/${u}`, 'funds money'),
        ]
      : []),
    ...(isOnChain ? [page('Governance', `/governance/${u}`, 'proposals votes token')] : []),
    ...(WORLD_BUILD_ENABLED ? [page('3D world sets', `/universe/${u}/world`, 'build')] : []),

    page('Character studio', '/studio/characters', '3d rig animate model', 'Studios'),
    page('Voice studio', '/lab/voice-studio', 'dub captions audio multitrack', 'Studios'),
    page('Asset studio', '/studio', 'image video generate', 'Studios'),
    page('Notebook', '/notebook', 'notes research writing', 'Studios'),
    page('Free canvas', '/canvas', 'board moodboard', 'Studios'),
  ];
}
