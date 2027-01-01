/** Lines nobody asked for: what characters mutter, and say to each other. */
import { z } from 'zod';
import { askJson } from './ask';
import { STAY_IN_CHARACTER, inLanguage, situationPart } from './characters';
import type { Canon } from './canon';
import { knownParts } from './knowledge';
import { MOODS, MOOD_SHAPE, type Mood } from './moods';
import { directionFor, npcSettingsOf } from './npcs';
import { toParts } from './parts';
import { givesAway, guardedViewOf, safeLine } from './secrets';

const spoken = (max: number) =>
  z
    .string()
    .transform((s) => s.trim().slice(0, max))
    .refine((s) => s.length > 0);
const lineSchema = z.object({ text: spoken(600), mood: z.enum(MOODS).catch('neutral') });

const BRUSH_OFF =
  'you might say to a visitor when you have no time to talk just now. You may have been asked anything, or told anything, so each line must fit all of it: never answer, agree, refuse or promise, and never ask a question';

interface Setting {
  canon: Canon;
  at?: string;
  userId: string;
  situation?: string;
  language?: string;
}

/** Short lines to play as the player passes by. Written in one go, ahead of play. */
export async function barksFrom(
  opts: Setting & {
    characterId: string;
    count: number;
    /** Lines that end a talk instead, whatever the visitor just said. */
    brushOff?: boolean;
  }
) {
  const [settings] = await npcSettingsOf([opts.characterId]);
  const view = await guardedViewOf(opts, settings);
  const { title: name, refId } = view.character;
  const { lines } = await askJson({
    schema: z.object({ lines: z.array(lineSchema) }),
    userId: opts.userId,
    maxTokens: 4_000,
    think: false,
    system: `You are ${name}. Write ${opts.count} different short lines ${opts.brushOff ? BRUSH_OFF : 'you might say to yourself or call out while people pass by'}, each under 15 words, with no stage directions. ${STAY_IN_CHARACTER}${directionFor(name, settings)}${inLanguage(opts.language)}
JSON shape: {"lines": [{"text": string, "mood": ${MOOD_SHAPE}}]}`,
    parts: [...knownParts(view), ...situationPart(opts.situation)],
  });
  const distinct = [...new Map(lines.map((l) => [l.text.toLowerCase(), l])).values()];
  const leaks = await givesAway({
    name,
    offLimits: settings.offLimits,
    texts: distinct.map((l) => l.text),
    situation: opts.situation,
    userId: opts.userId,
  });
  return {
    character: { id: refId, name },
    storyPoint: view.point,
    lines: distinct.filter((_, i) => !leaks.has(i)).slice(0, opts.count),
  };
}

/**
 * Characters talking to each other. Every line is a call of its own that sees
 * only what its speaker knows, so nobody lets slip someone else's secret.
 */
export async function sceneBetween(
  opts: Setting & { characterIds: string[]; count: number; topic?: string }
) {
  const settings = await npcSettingsOf(opts.characterIds);
  const views = await Promise.all(
    opts.characterIds.map((characterId, i) => guardedViewOf({ ...opts, characterId }, settings[i]))
  );
  const lines: Array<{
    character: { id: string; name: string };
    text: string;
    mood: Mood;
  }> = [];
  for (let i = 0; i < opts.count; i++) {
    const turn = i % views.length;
    const { title: name, refId } = views[turn].character;
    const others = views.filter((_, n) => n !== turn).map((v) => v.character.title);
    let line = await askJson({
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
    const { offLimits, style } = settings[turn];
    const leaks = await givesAway({
      name,
      offLimits,
      texts: [line.text],
      before: lines.at(-1)?.text ?? opts.topic,
      situation: opts.situation,
      userId: opts.userId,
    });
    if (leaks.size > 0) {
      const language = inLanguage(opts.language);
      line = await safeLine({ view: views[turn], style, language, userId: opts.userId });
    }
    lines.push({ character: { id: refId, name }, ...line });
  }
  return { storyPoint: views[0].point, lines };
}
