/**
 * What a character says when the developer's credits have run out, or a daily
 * credit limit is reached. Costs LOAR nothing: first the small model on the
 * developer's own GPU, then a line written ahead, while there were credits.
 */
import { createHash } from 'crypto';
import { z } from 'zod';
import { db } from '../../lib/firebase';
import { sendNotification } from '../activity';
import { creditsEnabled } from '../credits';
import { barksFrom } from './ambient';
import type { AskOptions } from './ask';
import { talkTo, type CharacterLine } from './characters';
import { placeCharacter } from './knowledge';
import { MOODS } from './moods';
import { npcSettingsOf, type NpcSettings } from './npcs';
import { askOwnGpu } from './own-gpu';
import { recallPlayer } from './players';

export type LineSource = 'ai' | 'own_gpu' | 'written';
type LineOptions = Omit<Parameters<typeof talkTo>[0], 'ask' | 'sortedOnly'>;

// ── Written ahead ──────────────────────────────────────────────────────

/** Raise when the prompt for them changes, so old ones aren't used. */
const VERSION = 1;
const SPARE_LINES = 12;
/** How long this server trusts that a character has them. */
const PREPARED_MS = 10 * 60_000;
const MAX_REMEMBERED = 5_000;
const prepared = new Map<string, number>();

const spareLinesSchema = z.object({
  lines: z
    .array(z.object({ text: z.string().min(1), mood: z.enum(MOODS).catch('neutral') }))
    .min(1),
});

/** New ones are written when the team changes the character: a topic may be off limits now. */
function spareLinesRef(opts: LineOptions, settings: NpcSettings) {
  const { character, point } = placeCharacter(opts);
  const { style, background, offLimits } = settings;
  const key = createHash('sha256')
    .update(
      JSON.stringify([
        VERSION,
        character.refId,
        character.title,
        character.text,
        point.id,
        opts.language?.toLowerCase() ?? '',
        [style, background, offLimits],
      ])
    )
    .digest('hex');
  return db.collection('npcSpareLines').doc(key);
}

/**
 * Has a few lines written for the day the credits run out. Once per character,
 * story point and language, for every game together, so LOAR pays for it. Never
 * throws: call it after a line, without waiting.
 */
export async function prepareSpareLines(opts: LineOptions): Promise<void> {
  if (!creditsEnabled()) return;
  const id = JSON.stringify([opts.characterId, opts.at, opts.language]);
  if ((prepared.get(id) ?? 0) > Date.now()) return;
  if (prepared.size >= MAX_REMEMBERED) prepared.clear();
  prepared.set(id, Date.now() + PREPARED_MS);
  try {
    const [settings] = await npcSettingsOf([opts.characterId]);
    const ref = spareLinesRef(opts, settings);
    if ((await ref.get()).exists) return;
    const { canon, characterId, at, language, userId } = opts;
    const { lines } = await barksFrom({
      canon,
      characterId,
      at,
      language,
      userId,
      count: SPARE_LINES,
      brushOff: true,
    });
    if (lines.length === 0) return;
    await ref.set({ characterId, lines, createdAt: new Date().toISOString() });
  } catch (err) {
    console.warn('[showrunner] no spare lines written:', (err as Error).message);
  }
}

/** A line that fits anything, or null when none was written. */
async function writtenLine(
  opts: LineOptions,
  settings: NpcSettings
): Promise<CharacterLine | null> {
  const { character, point } = placeCharacter(opts);
  const [saved, player] = await Promise.all([
    spareLinesRef(opts, settings).get(),
    opts.player ? recallPlayer(opts.player) : null,
  ]);
  const greeting = !opts.message && !opts.language ? settings.greeting : '';
  const lines = spareLinesSchema.safeParse(saved.data()).data?.lines ?? [];
  const said = new Set(opts.history.map((t) => t.text));
  const fresh = lines.filter((l) => !said.has(l.text));
  const from = greeting
    ? [{ text: greeting, mood: 'neutral' as const }]
    : fresh.length > 0
      ? fresh
      : lines;
  const line = from[Math.floor(Math.random() * from.length)];
  if (!line) return null;
  return {
    reply: line.text,
    mood: line.mood,
    character: { id: character.refId, name: character.title },
    storyPoint: point,
    action: null,
    suggestions: [],
    trust: player?.trust ?? null,
    quest: null,
  };
}

// ── The developer's own GPU ────────────────────────────────────────────

/** A player is waiting. Loading the model takes longer, but then the next line has it. */
const GPU_WAIT_MS = 15_000;
/** After a line that didn't come: long enough to load, or to notice it is off. */
const GPU_REST_MS = 30_000;
/** One card answers one player at a time, in about 3 seconds. */
const GPU_AT_ONCE = 3;
const gpus = new Map<string, { running: number; restUntil: number }>();

async function ownGpuLine(opts: LineOptions): Promise<CharacterLine | null> {
  const gpu = gpus.get(opts.userId) ?? { running: 0, restUntil: 0 };
  if (gpu.running >= GPU_AT_ONCE || gpu.restUntil > Date.now()) return null;
  gpus.set(opts.userId, gpu);
  gpu.running++;
  try {
    return await talkTo({
      ...opts,
      sortedOnly: true,
      ask: <T>(o: AskOptions<T>) => askOwnGpu(o, { timeoutMs: GPU_WAIT_MS }),
    });
  } catch (err) {
    console.warn('[showrunner] no line from their own GPU:', (err as Error).message);
    gpu.restUntil = Date.now() + GPU_REST_MS;
    return null;
  } finally {
    gpu.running--;
    if (gpu.running === 0 && gpu.restUntil <= Date.now()) gpus.delete(opts.userId);
  }
}

// ── Both ───────────────────────────────────────────────────────────────

/**
 * Null when there is neither. `team` is whether the developer is on the
 * character's own team: their GPU is given the whole prompt, and with it what
 * the team wrote about the character in private.
 */
export async function lineWithoutCredits(
  opts: LineOptions & { team: boolean; tell?: boolean }
): Promise<{ line: CharacterLine; source: LineSource } | null> {
  const { team, tell = true, ...rest } = opts;
  if (tell) void tellThem(opts.userId);
  const [settings] = await npcSettingsOf([opts.characterId]);
  // The small model gives secrets away, and checking it takes the one that costs money.
  if (team && settings.offLimits.length === 0) {
    const line = await ownGpuLine(rest);
    if (line) return { line, source: 'own_gpu' };
  }
  const line = await writtenLine(rest, settings);
  return line && { line, source: 'written' };
}

const TELL_EVERY_MS = 24 * 60 * 60_000;
const told = new Map<string, number>();

/** Once a day, however many servers and players notice. Never throws. */
async function tellThem(uid: string): Promise<void> {
  const now = Date.now();
  if ((told.get(uid) ?? 0) > now) return;
  if (told.size >= MAX_REMEMBERED) told.clear();
  told.set(uid, now + 60 * 60_000);
  try {
    const ref = db.collection('creditTabs').doc(uid);
    const first = await db.runTransaction(async (tx) => {
      const last = ((await tx.get(ref)).data()?.toldAt as number) ?? 0;
      if (last > now - TELL_EVERY_MS) return false;
      tx.set(ref, { toldAt: now }, { merge: true });
      return true;
    });
    if (!first) return;
    await sendNotification({
      recipientUid: uid,
      type: 'credits_out',
      actorUid: 'loar',
      actorDisplayName: 'LOAR',
      message:
        'Your credits ran out. Your game characters now answer from your own GPU, if it is on, or with lines written ahead. Add credits to bring them back.',
      targetType: 'credits',
    });
  } catch (err) {
    console.warn('[showrunner] not told about credits:', (err as Error).message);
  }
}
