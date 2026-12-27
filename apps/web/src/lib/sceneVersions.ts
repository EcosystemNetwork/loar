/**
 * Scene video versions — the pure part of "give this scene a new video".
 *
 * A stored scene event keeps its current clip in `videoUrl`/`latestVideoUrl`
 * and every earlier clip in `videoVersions`, which is what the node's version
 * arrows step through. Every path that replaces a clip has to push the old one
 * there first, otherwise the replaced (often paid-for) video is unreachable.
 */

export interface SceneVideoVersion {
  videoUrl: string;
  versionNumber: number;
  generatedAt: number;
  model: string;
  prompt?: string;
  duration?: number;
  aspectRatio?: string;
  negativePrompt?: string;
  imageUrl?: string | null;
}

export interface ReplaceSceneVideoArgs {
  eventId: string;
  /** The stored event, if there is one. On-chain scenes often have none. */
  existing: Record<string, any> | undefined;
  newVideoUrl: string;
  /** The clip on the canvas now — kept as a version when nothing is stored. */
  currentVideoUrl?: string | null;
  /** What produced the new clip ("Restyle"), recorded as its model. */
  model?: string;
  /** Drop trim points: they index into the old clip's timeline. */
  resetTrim?: boolean;
  now?: number;
}

/** Returns a new event; `existing` is not mutated. */
export function replaceSceneVideo({
  eventId,
  existing,
  newVideoUrl,
  currentVideoUrl,
  model,
  resetTrim = false,
  now = Date.now(),
}: ReplaceSceneVideoArgs): Record<string, any> & { videoVersions: SceneVideoVersion[] } {
  const versions: SceneVideoVersion[] = [...(existing?.videoVersions ?? [])];
  const oldVideoUrl = existing?.videoRemoved
    ? null
    : existing?.latestVideoUrl || existing?.videoUrl || currentVideoUrl;

  if (oldVideoUrl && oldVideoUrl !== newVideoUrl) {
    versions.push({
      videoUrl: oldVideoUrl,
      generatedAt: existing?.timestamp || now,
      model: existing?.latestVideoModel || existing?.videoModel || 'manual',
      prompt: existing?.videoPrompt || existing?.description || '',
      duration: existing?.videoDuration || 0,
      aspectRatio: existing?.videoRatio || '16:9',
      negativePrompt: existing?.negativePrompt || '',
      imageUrl: existing?.imageUrl || null,
      versionNumber: versions.length + 1,
    });
  }

  const next: Record<string, any> & { videoVersions: SceneVideoVersion[] } = {
    ...existing,
    eventId,
    videoUrl: newVideoUrl,
    latestVideoUrl: newVideoUrl,
    // `videoModel` stays put: Regenerate reads it to pick a generation model.
    latestVideoModel: model,
    videoVersions: versions,
    currentVersionIndex: -1,
    timestamp: now,
    // Drafts are ordered by creation, so a new clip must not move the scene.
    createdAt: existing?.createdAt ?? existing?.timestamp ?? now,
  };
  delete next.videoRemoved;
  if (resetTrim) {
    delete next.trimStart;
    delete next.trimEnd;
  }
  return next;
}
