/**
 * How a universe's invented names are said out loud.
 *
 * Stored per universe in LOAR and applied to the text just before it is spoken,
 * which is also what Cartesia's own pronunciation dictionaries do. Theirs belong
 * to one Cartesia account, so collaborators using their own keys couldn't share one.
 */
import { db } from '../lib/firebase';

export interface Pronunciation {
  /** The word as written, e.g. "Kaelynn". */
  text: string;
  /** How to say it: a respelling ("kay-LIN") or IPA (`<<k|eɪ|l|ɪ|n>>`). */
  sayAs: string;
}

export const MAX_PRONUNCIATIONS = 300;

/** Letters and simple punctuation, or one IPA group. Keeps speech tags out of the text. */
export const SAY_AS_PATTERN = /^(?:[\p{L}\p{M}\p{N} '’.-]+|<<[^<>]+>>)$/u;

const col = () => db.collection('universePronunciations');

export async function getPronunciations(universeId: string): Promise<Pronunciation[]> {
  const snap = await col().doc(universeId.toLowerCase()).get();
  return ((snap.data()?.entries as Pronunciation[] | undefined) ?? []).slice(0, MAX_PRONUNCIATIONS);
}

/** Add or replace one word; an empty `sayAs` removes it. */
export async function setPronunciation(
  universeId: string,
  entry: Pronunciation,
  uid: string
): Promise<Pronunciation[]> {
  const ref = col().doc(universeId.toLowerCase());
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const current = (snap.data()?.entries as Pronunciation[] | undefined) ?? [];
    const next = current.filter((e) => e.text.toLowerCase() !== entry.text.toLowerCase());
    if (entry.sayAs) next.push(entry);
    if (next.length > MAX_PRONUNCIATIONS) {
      throw new Error(`A universe can have at most ${MAX_PRONUNCIATIONS} pronunciations`);
    }
    tx.set(ref, { entries: next, updatedAt: new Date(), updatedBy: uid });
    return next;
  });
}

/** Replace whole words only, ignoring case; longer names win over names inside them. */
export function applyPronunciations(text: string, entries: Pronunciation[]): string {
  if (entries.length === 0) return text;
  const bySpelling = new Map(entries.map((e) => [e.text.toLowerCase(), e.sayAs]));
  const alternatives = [...bySpelling.keys()]
    .sort((a, b) => b.length - a.length)
    .map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('|');
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}])(?:${alternatives})(?![\\p{L}\\p{N}])`, 'giu');
  return text.replace(pattern, (match) => bySpelling.get(match.toLowerCase()) ?? match);
}
