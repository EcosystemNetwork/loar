/**
 * AI showrunner: finds contradictions in a universe's canon, writes episodes
 * that respect it, and checks finished shots against it. Runs on Nebius Token
 * Factory behind the `showrunnerEnabled` admin switch.
 *
 * A claim about canon is only kept if it quotes text that is really there.
 */
import { z } from 'zod';
import { askJson } from './ask';
import { canonParts, loadCanon, verifyQuote, type Canon } from './canon';
import { getStoryMemory, memoryPart, sceneParts } from './memory';

export { getStoryMemory, rememberEpisode, type StoryMemory } from './memory';

const text = (max: number) => z.string().transform((s) => s.trim().slice(0, max));
/** One scene is one paragraph: a blank line would split it in two downstream. */
const sceneText = z
  .string()
  .transform((s) => s.replace(/\s+/g, ' ').trim().slice(0, 2_000))
  .refine((s) => s.length > 0);
const quoteSchema = z.object({ source: z.string(), quote: z.string() });

export interface CanonQuote {
  title: string;
  quote: string;
}

function checkedQuote(canon: Canon, q: z.infer<typeof quoteSchema>): CanonQuote | null {
  const source = verifyQuote(canon, q.source, q.quote);
  return source && { title: source.title, quote: q.quote.trim().slice(0, 400) };
}

const coverage = (canon: Canon) => ({ read: canon.sources.length, omitted: canon.omitted });

// ── Plot holes ─────────────────────────────────────────────────────────

const plotHolesSchema = z.object({
  issues: z.array(
    z.object({ problem: text(500), quotes: z.array(quoteSchema), episodeIdea: text(600) })
  ),
});

export async function findPlotHoles(universeId: string, userId: string) {
  const canon = await loadCanon(universeId);
  if (canon.sources.length < 2) return { issues: [], ...coverage(canon) };
  const found = await askJson({
    schema: plotHolesSchema,
    userId,
    system: `You are a continuity editor. Find places where this canon contradicts itself: facts that cannot both be true, such as dates, deaths, relationships, abilities or rules of the world. Mysteries and missing detail are not contradictions. List at most 6, most serious first, and an empty list if there are none.
Each canon entry starts with its source label in brackets. Quote both conflicting passages word for word. For each contradiction, pitch one episode that would resolve it inside the story.
JSON shape: {"issues": [{"problem": string, "quotes": [{"source": "W1", "quote": string}, {"source": "W2", "quote": string}], "episodeIdea": string}]}`,
    parts: canonParts(canon),
  });
  const issues = found.issues.slice(0, 6).flatMap((issue) => {
    const quotes = issue.quotes
      .map((q) => checkedQuote(canon, q))
      .filter((q): q is CanonQuote => q !== null);
    const distinct = new Set(quotes.map((q) => `${q.title}|${q.quote.toLowerCase()}`));
    return distinct.size >= 2 ? [{ ...issue, quotes }] : [];
  });
  return { issues, ...coverage(canon) };
}

// ── Writing ────────────────────────────────────────────────────────────

const draftSchema = z.object({
  title: text(200),
  logline: text(500),
  scenes: z.array(sceneText).min(1),
});

export async function writeEpisode(opts: {
  universeId: string;
  userId: string;
  premise: string;
  sceneCount: number;
  clipDurationSec: number;
}) {
  const [canon, memory] = await Promise.all([
    loadCanon(opts.universeId),
    getStoryMemory(opts.universeId, opts.userId),
  ]);
  const draft = await askJson({
    schema: draftSchema,
    userId: opts.userId,
    system: `You are the showrunner of a series. Write one episode as exactly ${opts.sceneCount} scenes that tell a complete story with a beginning, a turn and an ending. Follow the canon and the story so far, and move at least one open thread forward when there is one.
Each scene becomes one ${opts.clipDurationSec}-second video shot, generated from its text alone. Write it as one paragraph: who is there and how they look, where, what happens, the camera and the light. Name characters and places exactly as the canon does.
JSON shape: {"title": string, "logline": string, "scenes": string[]}`,
    parts: [
      ...canonParts(canon),
      memoryPart(memory),
      `PREMISE: ${opts.premise || 'Your choice: pick the strongest story the canon offers.'}`,
    ],
  });
  return { ...draft, scenes: draft.scenes.slice(0, opts.sceneCount), ...coverage(canon) };
}

// ── Script review ──────────────────────────────────────────────────────

const reviewSchema = z.object({
  problems: z.array(
    quoteSchema.extend({
      scene: z.coerce.number().int(),
      problem: text(400),
      fixedScene: sceneText,
    })
  ),
});

/** Check a script against canon and rewrite the scenes that break it. */
export async function reviewScript(opts: { universeId: string; userId: string; scenes: string[] }) {
  const canon = await loadCanon(opts.universeId);
  const scenes = [...opts.scenes];
  if (canon.sources.length === 0) return { scenes, fixes: [], ...coverage(canon) };
  const review = await askJson({
    schema: reviewSchema,
    userId: opts.userId,
    system: `You are a continuity editor. Check each scene against the canon. Report only scenes that contradict something the canon states; new events, people and places are fine. Quote the canon passage word for word with its source label, and rewrite the scene so it no longer conflicts, changing as little as possible. Report each scene once. Return an empty list if nothing conflicts.
JSON shape: {"problems": [{"scene": number, "problem": string, "source": "W1", "quote": string, "fixedScene": string}]}`,
    parts: [...canonParts(canon), ...sceneParts(scenes, 'SCRIPT')],
  });
  const fixes = [];
  const seen = new Set<number>();
  for (const { scene, problem, source, quote, fixedScene } of review.problems) {
    const canonQuote = checkedQuote(canon, { source, quote });
    const index = scene - 1;
    if (!canonQuote || seen.has(index) || scenes[index] === undefined) continue;
    if (fixedScene === scenes[index]) continue;
    seen.add(index);
    fixes.push({ scene, problem, canon: canonQuote, before: scenes[index], after: fixedScene });
    scenes[index] = fixedScene;
  }
  return { scenes, fixes, ...coverage(canon) };
}

// ── Shot check ─────────────────────────────────────────────────────────

const shotSchema = z.object({
  score: z.coerce.number().transform((n) => Math.max(0, Math.min(100, Math.round(n)))),
  problems: z.array(text(300)).transform((a) => a.filter(Boolean).slice(0, 5)),
  revisedPrompt: text(2_000).default(''),
});

export type ShotReview = z.infer<typeof shotSchema>;

/** Compare frames from a finished shot with its scene and canon. */
export async function reviewShot(opts: {
  canon: Canon;
  userId: string;
  scene: string;
  frameUrls: string[];
}): Promise<ShotReview> {
  return askJson({
    schema: shotSchema,
    userId: opts.userId,
    system: `You are a script supervisor. The images are frames from one finished shot, in order. List what is visibly wrong: something that contradicts the canon (a character's look, a place, an object, the period) or the scene's main action or subject missing. Only report what you can see. Ignore small differences in style, and anything the frames cannot show.
Score how well the shot matches from 0 to 100. If there are problems, rewrite the scene prompt so a new take avoids them, keeping the same story beat.
JSON shape: {"score": number, "problems": string[], "revisedPrompt": string}`,
    parts: [...canonParts(opts.canon), `SCENE: ${opts.scene.slice(0, 4_000)}`],
    imageUrls: opts.frameUrls,
  });
}

export { listBranches, nextScene } from './branches';
export { loadCanon, storyPoints, type Canon } from './canon';
export { barksFrom, sceneBetween } from './ambient';
export { compareLine } from './compare';
export { questsFrom, talkTo, type CharacterLine } from './characters';
export {
  forgetPlayer,
  recallPlayer,
  rememberPlayer,
  reportQuest,
  startQuest,
  type PlayerKey,
} from './players';
export { questIdSchema, questInput, type QuestInput } from './questlog';
export { canonForGames } from './canon-cache';
export { lineWithoutCredits, prepareSpareLines, type LineSource } from './fallback';
export { countNpcCall, npcUsageOf } from './usage';
export { npcSettingsInput, npcSettingsOf, saveNpcSettings, type NpcSettings } from './npcs';
export { useQuota } from './quota';
export { canSearchWeb } from './search';
export { isStockVoice, storedVoice, UNKNOWN_VOICE, voiceOf, voiceSchema } from './voice';
