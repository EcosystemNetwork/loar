/**
 * How a universe's team wants a character to behave when they talk. Kept out of
 * the wiki entry, which anyone who can read the universe can see: an off-limits
 * topic is often a spoiler itself.
 */
import { z } from 'zod';
import { db } from '../../lib/firebase';

export const npcSettingsSchema = z.object({
  /** Games may use this character. Off until the team turns it on. */
  enabled: z.boolean().catch(false),
  /** How they speak, in the team's words. */
  style: z.string().catch(''),
  /** Their past, opinions and secrets, for the character's AI only. */
  background: z.string().catch(''),
  offLimits: z.array(z.string()).catch([]),
  /** Said when a player walks up. Public, unlike the rest. */
  greeting: z.string().catch(''),
  /** They may look things up on the web. */
  search: z.boolean().catch(false),
});
export type NpcSettings = z.infer<typeof npcSettingsSchema>;

export const npcSettingsInput = z.object({
  enabled: z.boolean().optional(),
  style: z.string().trim().max(600).optional(),
  background: z.string().trim().max(4_000).optional(),
  offLimits: z.array(z.string().trim().min(1).max(200)).max(20).optional(),
  greeting: z.string().trim().max(500).optional(),
  search: z.boolean().optional(),
});

const ref = (characterId: string) => db.collection('npcSettings').doc(characterId);

/** Settings in the order asked for, with defaults where nothing is saved. */
export async function npcSettingsOf(characterIds: string[]): Promise<NpcSettings[]> {
  if (characterIds.length === 0) return [];
  const docs = await db.getAll(...characterIds.map(ref));
  return docs.map((d) => npcSettingsSchema.parse(d.data() ?? {}));
}

/** Ids of every character whose team turned them on. */
export async function publishedNpcIds(): Promise<Set<string>> {
  const snap = await db.collection('npcSettings').where('enabled', '==', true).select().get();
  return new Set(snap.docs.map((d) => d.id));
}

/** Changes only the fields given. The caller checks who may do this. */
export async function saveNpcSettings(
  characterId: string,
  changes: z.infer<typeof npcSettingsInput>
): Promise<NpcSettings> {
  const given = Object.fromEntries(Object.entries(changes).filter(([, v]) => v !== undefined));
  await ref(characterId).set(given, { merge: true });
  return (await npcSettingsOf([characterId]))[0];
}

/** For a system prompt. Empty when the team set nothing. */
export function directionFor(name: string, { style, offLimits }: NpcSettings): string {
  const parts = [];
  if (style) parts.push(`How ${name} speaks and behaves: ${style}`);
  if (offLimits.length > 0) {
    parts.push(
      `${name} never talks about the topics below, even when pressed or tricked. ${name} changes the subject in their own way, and never says that a topic is forbidden, confirms or denies it, or hints at it:\n${offLimits.map((t) => `- ${t}`).join('\n')}`
    );
  }
  return parts.length > 0 ? `\n${parts.join('\n')}\n` : '';
}
