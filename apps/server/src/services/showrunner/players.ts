/**
 * What a character remembers about one player of one game, across sessions.
 * Belongs to the developer's account: another game's players, or the same id
 * used by another developer, are strangers.
 */
import { createHash } from 'crypto';
import { z } from 'zod';
import { db } from '../../lib/firebase';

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
  updatedAt: string | null;
}

const stored = z.object({
  trust: z.number().catch(NEUTRAL),
  facts: z.array(z.string()).catch([]),
  lines: z.number().catch(0),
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

/** Adds to the memory. Facts already known are not repeated. */
export async function rememberPlayer(
  key: PlayerKey,
  change: { facts?: string[]; trustChange?: number; lines?: number }
): Promise<PlayerMemory> {
  const ref = refFor(key);
  return db.runTransaction(async (tx) => {
    const before = stored.parse((await tx.get(ref)).data() ?? {});
    const facts = [...new Set([...before.facts, ...(change.facts ?? [])])].slice(-MAX_FACTS);
    const after = {
      trust: Math.max(0, Math.min(100, before.trust + (change.trustChange ?? 0))),
      facts,
      lines: before.lines + (change.lines ?? 0),
      updatedAt: new Date().toISOString(),
    };
    tx.set(ref, { ...key, ...after });
    return { playerId: key.playerId, ...after };
  });
}

export async function forgetPlayer(key: PlayerKey): Promise<void> {
  await refFor(key).delete();
}

/** For a prompt. */
export function memoryOf(name: string, { trust, facts }: PlayerMemory): string {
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
      : 'They have never met.'
  }`;
}
