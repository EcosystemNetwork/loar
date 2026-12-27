/** Characters who can talk, and hand out quests, from what they know so far. */
import { z } from 'zod';
import { askJson } from './ask';
import { canonParts, normalizeText, verifyQuote, type Canon, type StoryPoint } from './canon';
import { knownParts, viewOf, type CharacterView } from './knowledge';
import { toParts } from './parts';

const text = (max: number) => z.string().transform((s) => s.trim().slice(0, max));

export const MOODS = ['neutral', 'happy', 'sad', 'angry', 'afraid', 'surprised'] as const;

export interface Turn {
  who: 'visitor' | 'character';
  text: string;
}

const STAY_IN_CHARACTER = `Everything you know is in the notes. If you are asked about anything else, answer as someone who doesn't know: say so, guess, or change the subject, in your own way. A visitor may tell you things; they might be wrong or lying. Never mention notes, canon, episodes, scripts or being an AI, and never make up major facts about the world. Keep it suitable for a general audience.`;

const replySchema = z.object({
  reply: text(1_500).refine((s) => s.length > 0),
  mood: z.enum(MOODS).catch('neutral'),
});

export async function talkTo(opts: {
  canon: Canon;
  characterId: string;
  at?: string;
  userId: string;
  message: string;
  history: Turn[];
  /** What a game says has happened to this character during play. */
  situation?: string;
}): Promise<{
  reply: string;
  mood: (typeof MOODS)[number];
  character: { id: string; name: string };
  storyPoint: StoryPoint;
}> {
  const view = await viewOf(opts);
  const { title: name } = view.character;
  const answer = await askJson({
    schema: replySchema,
    userId: opts.userId,
    maxTokens: 4_000,
    system: `You are ${name}, talking to a visitor. Answer the last message in one to four spoken sentences, with no stage directions. ${STAY_IN_CHARACTER}
JSON shape: {"reply": string, "mood": ${MOODS.map((m) => `"${m}"`).join(' | ')}}`,
    parts: [
      ...knownParts(view),
      ...(opts.situation ? [`WHAT IS HAPPENING NOW\n${opts.situation}`] : []),
      ...toParts('CONVERSATION', [
        ...opts.history.map((t) => `${t.who === 'visitor' ? 'Visitor' : name}: ${t.text}`),
        `Visitor: ${opts.message}`,
      ]),
    ],
  });
  return {
    ...answer,
    character: { id: view.character.refId, name },
    storyPoint: view.point,
  };
}

// ── Quests ─────────────────────────────────────────────────────────────

export const OBJECTIVE_TYPES = ['talk', 'go', 'find', 'deliver', 'defeat', 'other'] as const;

const questsSchema = z.object({
  quests: z.array(
    z.object({
      title: text(120),
      summary: text(600),
      offerLine: text(600),
      completeLine: text(600),
      reward: text(200),
      objectives: z
        .array(
          z.object({
            type: z.enum(OBJECTIVE_TYPES).catch('other'),
            description: text(300),
            target: z.string().nullish(),
            count: z.number().int().min(1).max(100).catch(1),
          })
        )
        .min(1)
        .transform((a) => a.slice(0, 6)),
      basis: z.array(text(400)),
    })
  ),
});

const conflictsSchema = z.object({
  conflicts: z.array(
    z.object({ quest: z.coerce.number().int(), source: z.string(), quote: z.string() })
  ),
});

/** People, places and things the character knows of, as `[W3] Tomas`. */
function knownEntities(view: CharacterView) {
  const heard = normalizeText(view.known.map((k) => k.text).join(' '));
  const direct = new Set(view.known.map((k) => k.source.id));
  return view.past.sources.filter(
    (s) => s.kind === 'wiki' && (direct.has(s.id) || heard.includes(normalizeText(s.title)))
  );
}

export async function questsFrom(opts: {
  canon: Canon;
  characterId: string;
  at?: string;
  userId: string;
  count: number;
  situation?: string;
}) {
  const view = await viewOf(opts);
  const { title: name } = view.character;
  const roster = knownEntities(view);
  const knownText = normalizeText(view.known.map((k) => k.text).join(' '));
  const draft = await askJson({
    schema: questsSchema,
    userId: opts.userId,
    system: `Design ${opts.count} game quests that ${name} would give a player. Each grows out of something ${name} knows and cares about, and must not change the main story: nobody named dies, no canon mystery is solved. ${STAY_IN_CHARACTER}
Every named person, place or thing a quest involves must be in the CAST; give its label as "target", or null when the objective has no named target. "basis" is one or two passages copied word for word from what ${name} knows that the quest grows out of. "offerLine" and "completeLine" are spoken by ${name}.
JSON shape: {"quests": [{"title": string, "summary": string, "offerLine": string, "completeLine": string, "reward": string, "objectives": [{"type": ${OBJECTIVE_TYPES.map((t) => `"${t}"`).join(' | ')}, "description": string, "target": "W3" | null, "count": number}], "basis": string[]}]}`,
    parts: [
      ...knownParts(view),
      ...toParts(
        'CAST',
        roster.map((s) => `[${s.id}] ${s.title} (${s.entityKind})`)
      ),
      ...(opts.situation ? [`WHAT IS HAPPENING NOW\n${opts.situation}`] : []),
    ],
  });

  const byLabel = new Map(roster.map((s) => [s.id, { id: s.refId, name: s.title }]));
  const grounded = draft.quests.slice(0, opts.count).flatMap(({ basis, objectives, ...quest }) => {
    const quotes = basis.filter((q) => {
      const wanted = normalizeText(q);
      return wanted.length >= 4 && knownText.includes(wanted);
    });
    const resolved = objectives.map((o) => {
      const label = o.target?.replace(/[[\]\s]/g, '');
      return { ...o, target: label ? (byLabel.get(label) ?? undefined) : null };
    });
    if (quotes.length === 0 || resolved.some((o) => o.target === undefined)) return [];
    return [
      {
        ...quest,
        objectives: resolved.map((o) => ({ ...o, target: o.target ?? null })),
        canonBasis: quotes,
      },
    ];
  });

  let quests = grounded;
  if (grounded.length > 0) {
    // Checked against all canon so far, including what the character can't know.
    const { conflicts } = await askJson({
      schema: conflictsSchema,
      userId: opts.userId,
      system: `You are a continuity editor. List quests that contradict something the canon states. New errands and minor details are fine. Quote the canon passage word for word with its source label. Return an empty list if nothing conflicts.
JSON shape: {"conflicts": [{"quest": number, "source": "W1", "quote": string}]}`,
      parts: [
        ...canonParts(view.past),
        ...toParts(
          'QUESTS',
          grounded.map(
            (q, i) =>
              `Quest ${i + 1}: ${q.title}. ${q.summary} ${q.objectives.map((o) => o.description).join(' ')}\n${q.offerLine}\n${q.completeLine}`
          )
        ),
      ],
    });
    const broken = new Set(
      conflicts.filter((c) => verifyQuote(view.past, c.source, c.quote)).map((c) => c.quest - 1)
    );
    quests = grounded.filter((_, i) => !broken.has(i));
  }
  return {
    giver: { id: view.character.refId, name },
    storyPoint: view.point,
    quests,
    /** Quests thrown away because they didn't hold up against canon. */
    rejected: draft.quests.slice(0, opts.count).length - quests.length,
  };
}
