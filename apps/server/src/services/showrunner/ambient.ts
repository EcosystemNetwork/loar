/** Lines nobody asked for: what characters mutter, and say to each other. */
import { z } from 'zod';
import { askJson } from './ask';
import { MOODS, MOOD_SHAPE, STAY_IN_CHARACTER, inLanguage, situationPart } from './characters';
import type { Canon } from './canon';
import { knownParts, viewOf } from './knowledge';
import { directionFor, npcSettingsOf } from './npcs';
import { toParts } from './parts';

const spoken = (max: number) =>
  z
    .string()
    .transform((s) => s.trim().slice(0, max))
    .refine((s) => s.length > 0);
const lineSchema = z.object({ text: spoken(600), mood: z.enum(MOODS).catch('neutral') });

interface Setting {
  canon: Canon;
  at?: string;
  userId: string;
  situation?: string;
  language?: string;
}

/** Short lines to play as the player passes by. Written in one go, ahead of play. */
export async function barksFrom(opts: Setting & { characterId: string; count: number }) {
  const view = await viewOf(opts);
  const { title: name, refId } = view.character;
  const [settings] = await npcSettingsOf([refId]);
  const { lines } = await askJson({
    schema: z.object({ lines: z.array(lineSchema) }),
    userId: opts.userId,
    maxTokens: 4_000,
    think: false,
    system: `You are ${name}. Write ${opts.count} different short lines you might say to yourself or call out while people pass by, each under 15 words, with no stage directions. ${STAY_IN_CHARACTER}${directionFor(name, settings)}${inLanguage(opts.language)}
JSON shape: {"lines": [{"text": string, "mood": ${MOOD_SHAPE}}]}`,
    parts: [...knownParts(view), ...situationPart(opts.situation)],
  });
  const distinct = new Map(lines.map((l) => [l.text.toLowerCase(), l]));
  return {
    character: { id: refId, name },
    storyPoint: view.point,
    lines: [...distinct.values()].slice(0, opts.count),
  };
}

/**
 * Characters talking to each other. Every line is a call of its own that sees
 * only what its speaker knows, so nobody lets slip someone else's secret.
 */
export async function sceneBetween(
  opts: Setting & { characterIds: string[]; count: number; topic?: string }
) {
  const [views, settings] = await Promise.all([
    Promise.all(opts.characterIds.map((characterId) => viewOf({ ...opts, characterId }))),
    npcSettingsOf(opts.characterIds),
  ]);
  const lines: Array<{
    character: { id: string; name: string };
    text: string;
    mood: (typeof MOODS)[number];
  }> = [];
  for (let i = 0; i < opts.count; i++) {
    const turn = i % views.length;
    const { title: name, refId } = views[turn].character;
    const others = views.filter((_, n) => n !== turn).map((v) => v.character.title);
    const line = await askJson({
      schema: lineSchema,
      userId: opts.userId,
      maxTokens: 1_000,
      think: false,
      system: `You are ${name}, talking with ${others.join(' and ')}. Say ${i === 0 ? 'the first line' : i >= opts.count - views.length ? 'your last line, so the talk comes to a natural end' : 'your next line'}: one or two spoken sentences, with no stage directions. ${STAY_IN_CHARACTER}${directionFor(name, settings[turn])}${inLanguage(opts.language)}
JSON shape: {"text": string, "mood": ${MOOD_SHAPE}}`,
      parts: [
        ...knownParts(views[turn]),
        ...situationPart(opts.situation),
        ...(opts.topic ? [`WHAT THEY TALK ABOUT\n${opts.topic}`] : []),
        ...toParts(
          'CONVERSATION',
          lines.length > 0
            ? lines.map((l) => `${l.character.name}: ${l.text}`)
            : ['(Nobody has spoken yet.)']
        ),
      ],
    });
    lines.push({ character: { id: refId, name }, ...line });
  }
  return { storyPoint: views[0].point, lines };
}
