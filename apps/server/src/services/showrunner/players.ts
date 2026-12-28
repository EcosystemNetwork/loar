/**
 * What a character remembers about one player of one game, across sessions.
 * Belongs to the developer's account: another game's players, or the same id
 * used by another developer, are strangers.
 */
import { createHash } from 'crypto';
import { z } from 'zod';
import { db } from '../../lib/firebase';
import { UniverseApiError } from '../universe-api/errors';
import {
  isFull,
  progressed,
  questLogSchema,
  QUEST_TRUST,
  withQuest,
  type PlayerQuest,
  type QuestChange,
  type QuestInput,
} from './questlog';

const MAX_FACTS = 30;
const NEUTRAL = 50;

export interface PlayerKey {
  /** The developer's account. */
  uid: string;
  universeId: string;
  characterId: string;
  playerId: string;
}

export interface PlayerMemory {
  playerId: string;
  /** 0 hates them, 50 neutral, 100 would die for them. */
  trust: number;
  /** Oldest first. */
  facts: string[];
  /** Lines exchanged so far. */
  lines: number;
  /** Quests they took from this character, oldest first. */
  quests: PlayerQuest[];
  updatedAt: string | null;
}

const stored = z.object({
  trust: z.number().catch(NEUTRAL),
  facts: z.array(z.string()).catch([]),
  lines: z.number().catch(0),
  quests: questLogSchema,
  updatedAt: z.string().nullable().catch(null),
});

const refFor = ({ uid, universeId, characterId, playerId }: PlayerKey) =>
  db.collection('npcPlayers').doc(
    createHash('sha256')
      .update(JSON.stringify([uid, universeId, characterId, playerId]))
      .digest('hex')
  );

export async function recallPlayer(key: PlayerKey): Promise<PlayerMemory> {
  const data = (await refFor(key).get()).data() ?? {};
  return { playerId: key.playerId, ...stored.parse(data) };
}

const trusted = (trust: number, change = 0) => Math.max(0, Math.min(100, trust + change));

type Stored = z.infer<typeof stored>;

/** `next` may run more than once, so it only works out the new state. */
function update(key: PlayerKey, next: (before: Stored) => Partial<Stored>): Promise<PlayerMemory> {
  const ref = refFor(key);
  return db.runTransaction(async (tx) => {
    const before = stored.parse((await tx.get(ref)).data() ?? {});
    const after = { ...before, ...next(before), updatedAt: new Date().toISOString() };
    tx.set(ref, { ...key, ...after });
    return { playerId: key.playerId, ...after };
  });
}

/** Adds to the memory. Facts already known, and quests already taken, are not repeated. */
export function rememberPlayer(
  key: PlayerKey,
  change: { facts?: string[]; trustChange?: number; lines?: number; quest?: QuestInput }
): Promise<PlayerMemory> {
  return update(key, (before) => ({
    trust: trusted(before.trust, change.trustChange),
    facts: [...new Set([...before.facts, ...(change.facts ?? [])])].slice(-MAX_FACTS),
    lines: before.lines + (change.lines ?? 0),
    quests: change.quest ? withQuest(before.quests, change.quest) : before.quests,
  }));
}

/** Gives a player a quest without a conversation. Giving it again changes nothing. */
export function startQuest(key: PlayerKey, quest: QuestInput): Promise<PlayerMemory> {
  return update(key, ({ quests }) => {
    if (isFull(quests) && !quests.some((q) => q.id === quest.id)) {
      throw new UniverseApiError(
        'CONFLICT',
        'This player has too many unfinished quests from this character',
        'TOO_MANY_QUESTS'
      );
    }
    return { quests: withQuest(quests, quest) };
  });
}

/** What the game says about a quest. Kept and broken promises change trust, once. */
export async function reportQuest(key: PlayerKey, questId: string, change: QuestChange) {
  let justEnded = false;
  const { trust, quests } = await update(key, (before) => {
    const quest = before.quests.find((q) => q.id === questId);
    if (!quest) {
      throw new UniverseApiError('NOT_FOUND', 'This player has no such quest', 'QUEST_NOT_FOUND');
    }
    if (change.progress && change.progress.length !== quest.objectives.length) {
      throw new UniverseApiError(
        'BAD_REQUEST',
        `Send one number for each of the ${quest.objectives.length} objectives`
      );
    }
    const now = progressed(quest, change);
    justEnded = quest.status === 'active' && now.status !== 'active';
    return {
      quests: before.quests.map((q) => (q === quest ? now : q)),
      trust: justEnded
        ? trusted(before.trust, now.status === 'done' ? QUEST_TRUST : -QUEST_TRUST)
        : before.trust,
    };
  });
  return { quest: quests.find((q) => q.id === questId)!, justEnded, trust };
}

export async function forgetPlayer(key: PlayerKey): Promise<void> {
  await refFor(key).delete();
}

/** For a prompt. */
export function memoryOf(name: string, { trust, facts, quests }: PlayerMemory): string {
  const feeling =
    trust < 20
      ? 'hostile'
      : trust < 40
        ? 'wary'
        : trust < 60
          ? 'neutral'
          : trust < 80
            ? 'friendly'
            : 'devoted';
  return `HOW ${name} SEES THIS VISITOR\nTrust: ${trust} of 100 (${feeling}).\n${
    facts.length > 0
      ? `Remembers from before:\n${facts.map((f) => `- ${f}`).join('\n')}`
      : quests.length > 0
        ? 'They have met before.'
        : 'They have never met.'
  }`;
}
