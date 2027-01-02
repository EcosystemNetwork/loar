/**
 * What one character knows at one point in the story.
 *
 * Wiki entries carry no dates and often give away later events, so hiding later
 * episodes isn't enough. A first call sorts the canon line by line, and only
 * the lines it names go to the model that plays the character. That model is
 * never told what it is missing, so it can't let it slip.
 */
import { createHash } from 'crypto';
import { TRPCError } from '@trpc/server';
import { z } from 'zod';
import { db } from '../../lib/firebase';
import { askJson } from './ask';
import { canonAt, type Canon, type CanonSource, type StoryPoint } from './canon';
import { toParts } from './parts';
import { allFinished, savedPicks } from './saved';

/** Raise when the sorting prompt changes, so old results aren't reused. */
const VERSION = 2;
/** Lines judged per call. Calls run side by side, and small ones stay accurate. */
const BATCH = 30;

export interface CharacterView {
  character: CanonSource;
  point: StoryPoint;
  /** Canon up to this point. For checking, not for the character's own model. */
  past: Canon;
  /** The only canon the character's model may see. */
  known: Array<{ source: CanonSource; text: string }>;
}

/** Line number, reason, whether the character knows it. */
const verdictsSchema = z.object({
  lines: z.array(z.tuple([z.number().int(), z.string(), z.boolean()])),
});

export const sentences = (text: string) =>
  text
    .split(/(?<=[.!?。！？])\s+|\n+/)
    .map((s) => s.trim())
    .filter(Boolean);

/** The character and the moment, or NOT_FOUND. */
export function placeCharacter(opts: { canon: Canon; characterId: string; at?: string }) {
  const character = opts.canon.sources.find(
    (s) => s.kind === 'wiki' && s.refId === opts.characterId && s.entityKind === 'person'
  );
  if (!character) throw new TRPCError({ code: 'NOT_FOUND', message: 'Character not found' });
  const now = canonAt(opts.canon, opts.at);
  if (!now) throw new TRPCError({ code: 'NOT_FOUND', message: 'Story point not found' });
  return { character, ...now };
}

export async function viewOf(opts: {
  canon: Canon;
  characterId: string;
  at?: string;
  userId: string;
  /** Fail rather than sort the canon now, which costs money. */
  sortedOnly?: boolean;
}): Promise<CharacterView> {
  const { character, point, past, future } = placeCharacter(opts);

  const lines = past.sources.flatMap((source) =>
    sentences(source.text).map((text) => ({ source, text }))
  );
  const key = createHash('sha256')
    .update(
      JSON.stringify([
        VERSION,
        character.refId,
        point.id,
        lines.map((l) => [l.source.title, l.text]),
        future.map((s) => s.text),
      ])
    )
    .digest('hex');
  const cache = db.collection('characterKnowledge').doc(key);
  let known = (await cache.get()).data()?.known as number[] | undefined;

  if (!known) {
    if (opts.sortedOnly) throw new Error('What this character knows is not worked out yet');
    // A short reason before each verdict does the work of thinking first, which
    // took up to half a minute and often ran out of room.
    const starts = Array.from({ length: Math.ceil(lines.length / BATCH) }, (_, i) => i * BATCH);
    const batches = await allFinished(
      starts.map(async (start) => {
        const batch = lines.slice(start, start + BATCH);
        const input = [
          VERSION,
          character.refId,
          character.title,
          point,
          batch.map((l) => [l.source.title, l.text]),
          future.map((s) => [s.title, s.text]),
        ];
        const picks = await savedPicks('characterKnowledge', input, async () => {
          const { lines: verdicts } = await askJson({
            schema: verdictsSchema,
            userId: opts.userId,
            maxTokens: 4_000,
            temperature: 0,
            think: false,
            system: `Decide what the character "${character.title}" knows at one moment in a story: ${point.title === 'Before the first episode' ? 'before the first episode' : `right after "${point.title}"`}.
Go through the numbered lines and keep those the character knows then: who they are, how they look, their personality and past; common knowledge in their world; and events they took part in, saw, or would have heard about.
Leave out anything that happens in LATER EVENTS or only becomes true because of them, even if it is in the character's own entry; secrets nobody has told them; and what only a narrator would know. When unsure, leave the line out.
Judge every line in order. For each, give its number, a reason of at most six words, and whether the character knows it.
JSON shape: {"lines": [[1, "her own trade", true], [2, "secret, nobody told her", false]]}`,
            parts: [
              ...toParts(
                'LINES',
                batch.map((l, i) => `${start + i + 1}. (${l.source.title.slice(0, 100)}) ${l.text}`)
              ),
              ...toParts(
                'LATER EVENTS',
                future.length > 0 ? future.map((s) => `${s.title}\n${s.text}`) : ['None yet.']
              ),
            ],
          });
          return verdicts
            .filter(([n, , knows]) => knows && n > start && n <= start + batch.length)
            .map(([n]) => n - 1 - start);
        });
        return picks.map((i) => start + i);
      })
    );
    const keep = new Set(batches.flat());
    known = [...keep].sort((a, b) => a - b);
    await cache.set({ known, createdAt: new Date().toISOString() });
  }
  return { character, point, past, known: known.map((i) => lines[i]) };
}

/** What the character knows, grouped by where it comes from. */
export function knownParts({ character, known }: CharacterView): string[] {
  const groups = new Map<CanonSource, string[]>();
  for (const { source, text } of known) {
    groups.set(source, [...(groups.get(source) ?? []), text]);
  }
  return toParts(
    `EVERYTHING ${character.title} KNOWS`,
    groups.size > 0
      ? [...groups].map(([source, text]) => `${source.title.slice(0, 200)}\n${text.join(' ')}`)
      : ['Only their own name.']
  );
}
