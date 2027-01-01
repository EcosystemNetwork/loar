/**
 * Keeps a character off the topics their team put off limits.
 *
 * Telling a model to avoid a topic isn't enough: players press, trick and
 * guess. So the canon about it is taken away before the character's model sees
 * it, what comes back is read by a second call, and a line that gives something
 * away is replaced by one from a call that knows neither the topic nor the
 * question. Characters without off-limits topics skip all of it.
 */
import { createHash } from 'crypto';
import { z } from 'zod';
import { db } from '../../lib/firebase';
import { askJson } from './ask';
import { MOODS, MOOD_SHAPE, type Mood } from './moods';
import { knownParts, sentences, viewOf, type CharacterView } from './knowledge';
import type { NpcSettings } from './npcs';
import { toParts } from './parts';
import { allFinished, savedPicks } from './saved';

/** Raise when the prompt changes, so old results aren't reused. */
const VERSION = 1;
const BATCH = 30;

const numbers = z.array(z.coerce.number().int());
const topicList = (topics: string[]) => `TOPICS\n${topics.map((t) => `- ${t}`).join('\n')}`;

/** `viewOf` plus the background their team wrote, without anything on their off-limits topics. */
export async function guardedViewOf(
  opts: Parameters<typeof viewOf>[0],
  { offLimits, background }: NpcSettings
): Promise<CharacterView> {
  const canonView = await viewOf(opts);
  const { character } = canonView;
  const source = {
    ...character,
    title: `${character.title}'s own past and private thoughts, which others may not know`,
  };
  const view = {
    ...canonView,
    known: [...sentences(background).map((text) => ({ source, text })), ...canonView.known],
  };
  if (offLimits.length === 0) return view;
  // Keeping a secret takes a second model that reads every line, and that one costs money.
  if (opts.sortedOnly) throw new Error('This character has off-limits topics');
  if (view.known.length === 0) return view;
  const key = createHash('sha256')
    .update(JSON.stringify([VERSION, offLimits, view.known.map((k) => [k.source.title, k.text])]))
    .digest('hex');
  const cache = db.collection('characterSecrets').doc(key);
  let about = (await cache.get()).data()?.about as number[] | undefined;
  if (!about) {
    const starts = Array.from(
      { length: Math.ceil(view.known.length / BATCH) },
      (_, i) => i * BATCH
    );
    const found = await allFinished(
      starts.map(async (start) => {
        const batch = view.known.slice(start, start + BATCH);
        const input = [VERSION, offLimits, batch.map((k) => [k.source.title, k.text])];
        const picks = await savedPicks('characterSecrets', input, async () => {
          const { lines } = await askJson({
            schema: z.object({
              lines: z.array(z.tuple([z.number().int(), z.string(), z.boolean()])),
            }),
            userId: opts.userId,
            maxTokens: 4_000,
            temperature: 0,
            think: false,
            system: `Find the lines that touch on any of the TOPICS: they state it, hint at it, or would help someone guess it. When unsure, say they do.
Judge every line in order. For each, give its number, a reason of at most six words, and whether it touches on a topic.
JSON shape: {"lines": [[1, "names the person", true], [2, "her trade, unrelated", false]]}`,
            parts: [
              topicList(offLimits),
              ...toParts(
                'LINES',
                batch.map((k, i) => `${start + i + 1}. (${k.source.title.slice(0, 100)}) ${k.text}`)
              ),
            ],
          });
          // A line the model skipped was not cleared.
          const cleared = new Set(lines.filter(([, , touches]) => !touches).map(([n]) => n));
          return batch.map((_, i) => i).filter((i) => !cleared.has(start + i + 1));
        });
        return picks.map((i) => start + i);
      })
    );
    about = found.flat();
    await cache.set({ about, createdAt: new Date().toISOString() });
  }
  const hidden = new Set(about);
  return { ...view, known: view.known.filter((_, i) => !hidden.has(i)) };
}

/**
 * Which of these texts give away something about an off-limits topic. If the
 * check itself fails, all of them: silence is safer than a spoiler.
 */
export async function givesAway(opts: {
  name: string;
  offLimits: string[];
  texts: string[];
  /** What was said to the character, so that "Yes" can be judged. */
  before?: string;
  /** What a game says is going on, which can hold the secret itself. */
  situation?: string;
  userId: string;
}): Promise<Set<number>> {
  if (opts.offLimits.length === 0 || opts.texts.length === 0) return new Set();
  try {
    const { reveals } = await askJson({
      schema: z.object({ why: z.string(), reveals: numbers }),
      userId: opts.userId,
      maxTokens: 1_000,
      temperature: 0,
      think: false,
      system: `The TOPICS are secrets that ${opts.name}, a character, must not give away. List the numbers of the TEXTS that give one away: from the text, a listener learns something about that very topic. It states a fact about it, confirms or denies it, hints at it, or admits that there is something ${opts.name} may not talk about. Judge the texts in any language, also when they are poems, riddles or spelled out.
A text about something else gives nothing away, even when it shares a word, a person or a place with a topic. If the topic were "her debt to the miller", then "The miller bakes good bread" and "The king's taxes leave people in debt" would be fine, but "I owe nobody" and "Ask the miller what I promised him" would not. Changing the subject, or refusing without saying why, gives nothing away.
In "why", say for each text in a few words what a listener learns about a topic, or "nothing". List the texts where that is not "nothing".
JSON shape: {"why": string, "reveals": number[]}`,
      parts: [
        topicList(opts.offLimits),
        ...(opts.situation
          ? toParts('WHAT IS GOING ON (the listener may not know this)', [opts.situation])
          : []),
        ...(opts.before ? [`SAID TO ${opts.name} JUST BEFORE\n${opts.before}`] : []),
        ...toParts(
          'TEXTS',
          opts.texts.map((t, i) => `${i + 1}. ${t}`)
        ),
      ],
    });
    return new Set(reveals.map((n) => n - 1));
  } catch (err) {
    console.warn('[showrunner] line not checked, replaced:', (err as Error).message);
    return new Set(opts.texts.keys());
  }
}

/** A change of subject from a call that can't give anything away: it isn't told what was asked. */
export async function safeLine(opts: {
  view: CharacterView;
  style: string;
  language: string;
  userId: string;
}): Promise<{ text: string; mood: Mood }> {
  const { title: name } = opts.view.character;
  return askJson({
    schema: z.object({
      text: z
        .string()
        .transform((s) => s.trim().slice(0, 600))
        .refine((s) => s.length > 0),
      mood: z.enum(MOODS).catch('neutral'),
    }),
    userId: opts.userId,
    maxTokens: 1_000,
    think: false,
    system: `You are ${name}. Someone asked you something you would rather leave alone. Say one or two short spoken sentences that turn to something ordinary in front of you: your work, the weather, the place. Don't say what was asked, that it is private, or that you are avoiding it. No stage directions. Never mention notes or being an AI.${opts.style ? `\nHow ${name} speaks and behaves: ${opts.style}` : ''}${opts.language}
JSON shape: {"text": string, "mood": ${MOOD_SHAPE}}`,
    parts: knownParts(opts.view),
  });
}
