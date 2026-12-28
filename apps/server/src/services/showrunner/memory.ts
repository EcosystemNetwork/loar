/**
 * What happened in the episodes a creator has made with the showrunner. Kept
 * per creator and universe, so one person's drafts never steer another's.
 */
import { z } from 'zod';
import { normalizeUniverseId } from '../../lib/universe-id';
import { db } from '../../lib/firebase';
import { askJson } from './ask';
import { toParts } from './parts';

const line = z.string().transform((s) => s.trim().slice(0, 300));

const memorySchema = z.object({
  openThreads: z.array(line).transform((a) => a.slice(0, 12)),
  characters: z
    .array(z.object({ name: line, status: line, knows: line.default('') }))
    .transform((a) => a.slice(0, 30)),
});

export type StoryMemory = z.infer<typeof memorySchema> & { episodeTitles: string[] };

const memoryDoc = (universeId: string, uid: string) =>
  db.collection('showrunnerMemory').doc(`${normalizeUniverseId(universeId)}__${uid}`);

export async function getStoryMemory(universeId: string, uid: string): Promise<StoryMemory | null> {
  const doc = await memoryDoc(universeId, uid).get();
  if (!doc.exists) return null;
  const { openThreads = [], characters = [], episodeTitles = [] } = doc.data()!;
  return { openThreads, characters, episodeTitles };
}

export function memoryPart(memory: StoryMemory | null): string {
  if (!memory) return 'STORY SO FAR: no earlier episodes.';
  const people = memory.characters.map(
    (c) => `- ${c.name}: ${c.status}${c.knows ? `. Knows: ${c.knows}` : ''}`
  );
  return [
    `STORY SO FAR (episodes: ${memory.episodeTitles.join('; ')})`,
    `Open threads:\n${memory.openThreads.map((t) => `- ${t}`).join('\n') || '- none'}`,
    `Characters now:\n${people.join('\n') || '- none'}`,
  ]
    .join('\n\n')
    .slice(0, 9_000);
}

/** Fold a finished episode into the story so far. Safe to repeat for one episode. */
export async function rememberEpisode(opts: {
  universeId: string;
  uid: string;
  episodeId: string;
  title: string;
  scenes: string[];
}): Promise<void> {
  const ref = memoryDoc(opts.universeId, opts.uid);
  const stored = await ref.get();
  if (stored.data()?.lastEpisodeId === opts.episodeId) return;
  const before = await getStoryMemory(opts.universeId, opts.uid);

  const next = await askJson({
    schema: memorySchema,
    userId: opts.uid,
    system: `You keep the continuity notes for a series. Update them with the new episode: close threads it resolves, add ones it opens, and update where each character stands and what they know. Keep notes that still hold.
JSON shape: {"openThreads": string[], "characters": [{"name": string, "status": string, "knows": string}]}`,
    parts: [memoryPart(before), ...sceneParts(opts.scenes, `NEW EPISODE "${opts.title}"`)],
  });
  await ref.set({
    universeId: normalizeUniverseId(opts.universeId),
    userId: opts.uid,
    ...next,
    episodeTitles: [...(before?.episodeTitles ?? []), opts.title].slice(-20),
    lastEpisodeId: opts.episodeId,
    updatedAt: new Date().toISOString(),
  });
}

/** Numbered scenes as prompt parts. */
export function sceneParts(scenes: string[], heading: string): string[] {
  return toParts(
    heading,
    scenes.map((scene, i) => `Scene ${i + 1}: ${scene.slice(0, 4_000)}`)
  );
}
