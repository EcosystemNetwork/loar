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

/** Raise when the sorting prompt changes, so old results aren't reused. */
const VERSION = 1;

export interface CharacterView {
  character: CanonSource;
  point: StoryPoint;
  /** Canon up to this point. For checking, not for the character's own model. */
  past: Canon;
  /** The only canon the character's model may see. */
  known: Array<{ source: CanonSource; text: string }>;
}

const knownSchema = z.object({ known: z.array(z.tuple([z.number().int(), z.number().int()])) });

const sentences = (text: string) =>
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
    const sorted = await askJson({
      schema: knownSchema,
      userId: opts.userId,
      system: `Decide what the character "${character.title}" knows at one moment in a story: ${point.title === 'Before the first episode' ? 'before the first episode' : `right after "${point.title}"`}.
Go through the numbered lines and keep those the character knows then: who they are, how they look, their personality and past; common knowledge in their world; and events they took part in, saw, or would have heard about.
Leave out anything that happens in LATER EVENTS or only becomes true because of them, even if it is in the character's own entry; secrets nobody has told them; and what only a narrator would know. When unsure, leave the line out.
Answer with ranges of line numbers, first and last included.
JSON shape: {"known": [[1, 4], [9, 9]]}`,
      parts: [
        ...toParts(
          'LINES',
          lines.map((l, i) => `${i + 1}. (${l.source.title.slice(0, 100)}) ${l.text}`)
        ),
        ...toParts(
          'LATER EVENTS',
          future.length > 0 ? future.map((s) => `${s.title}\n${s.text}`) : ['None yet.']
        ),
      ],
    });
    const keep = new Set<number>();
    for (const [first, last] of sorted.known) {
      for (let n = Math.max(1, first); n <= Math.min(last, lines.length); n++) keep.add(n - 1);
    }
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
