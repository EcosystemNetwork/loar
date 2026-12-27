/** Helpers for the wiki "Activity" tab. */

export interface GeneratedItem {
  id: string;
  title?: string;
  description?: string;
  mediaUrl?: string | null;
  thumbnailUrl?: string | null;
  mediaType?: string;
  universeId?: string | null;
  universeName?: string | null;
  generationId?: string | null;
  createdAt?: string | null;
}

/**
 * Generated audio is stored as plain `audio`, so the media type alone can't
 * tell it from an upload; the generation id can.
 */
export function isGenerated(item: GeneratedItem): boolean {
  return !!item.generationId || !!item.mediaType?.startsWith('ai-') || item.mediaType === '3d';
}

const timeOf = (item: GeneratedItem): number =>
  (item.createdAt ? new Date(item.createdAt).getTime() : 0) || 0;

/** Flatten loaded pages into one list of generated items, latest generation first. */
export function generatedInOrder<T extends GeneratedItem>(pages: T[][]): T[] {
  const byId = new Map<string, T>();
  for (const item of pages.flat()) if (isGenerated(item)) byId.set(item.id, item);
  return [...byId.values()].sort((a, b) => timeOf(b) - timeOf(a));
}
