/**
 * Saves a generated clip as a scene on the universe timeline: copies the video
 * into LOAR storage, creates the node, then writes its wiki entry in the
 * background.
 */
import { useCallback, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { trpcClient } from '@/utils/trpc';
import type { GraphData } from '@/hooks/universeGraphData';
import { universeGraphKey } from '@/hooks/useUniverseGraph';

interface UseSaveSceneProps {
  universeId: string;
  videoUrl: string | null;
  title: string;
  description: string;
  additionType: 'after' | 'branch';
  sourceNodeId: string | null;
  characterIds: string[];
  graphData: GraphData;
  /** The clip's permanent URL, once it is stored. */
  onStored: (url: string) => void;
}

/** Leading number of a node id: `3b` is a draft branch of node 3. */
const leadingNumber = (id: unknown): number => parseInt(String(id), 10) || 0;

export function useSaveScene({
  universeId,
  videoUrl,
  title,
  description,
  additionType,
  sourceNodeId,
  characterIds,
  graphData,
  onStored,
}: UseSaveSceneProps) {
  const queryClient = useQueryClient();
  const [isSaving, setIsSaving] = useState(false);
  // The stored URL of the clip saved last: loading another clip means nothing
  // is saved yet.
  const [savedUrl, setSavedUrl] = useState<string | null>(null);
  const savingRef = useRef(false);
  // The newest node saved here, so a second save can follow it before the
  // node list has been fetched again.
  const lastSavedRef = useRef(0);

  const saveScene = useCallback(async () => {
    if (!videoUrl || !title || !description) {
      toast.error('A video, title and description are required');
      return;
    }
    if (savingRef.current) return;
    savingRef.current = true;
    setIsSaving(true);

    try {
      let storedUrl = videoUrl;
      let contentHash: string | undefined;
      try {
        const manifest = await trpcClient.storage.upload.mutate({
          url: videoUrl,
          filename: `${crypto.randomUUID()}.mp4`,
        });
        storedUrl = manifest.uploads[0]?.url || videoUrl;
        contentHash = manifest.contentHash;
        onStored(storedUrl);
      } catch (err) {
        console.error('[useSaveScene] storage upload failed, keeping the source URL:', err);
        toast.warning('Could not copy the video to storage', {
          description: 'The scene is saved with the original link, which may expire.',
          duration: 8000,
        });
      }

      const previousNodeId =
        additionType === 'branch' && sourceNodeId
          ? leadingNumber(sourceNodeId)
          : Math.max(lastSavedRef.current, 0, ...graphData.nodeIds.map(leadingNumber));

      const node = await trpcClient.offChainNodes.create.mutate({
        universeId,
        videoUrl: storedUrl,
        contentHash,
        title,
        plot: description,
        previousNodeId,
      });
      lastSavedRef.current = node.nodeId;
      setSavedUrl(storedUrl);
      toast.success('Scene saved to the timeline');

      const previousEvents = graphData.nodeIds
        .map((nodeId, i) => ({
          title: `Event ${nodeId}`,
          description: graphData.descriptions[i] ?? '',
        }))
        .filter((event) => event.description)
        .slice(-3);
      trpcClient.wiki.generateFromVideo
        .mutate({
          universeId,
          eventId: String(node.nodeId),
          videoUrl: storedUrl,
          title,
          description,
          characterIds: characterIds.length > 0 ? characterIds : undefined,
          previousEvents: previousEvents.length > 0 ? previousEvents : undefined,
        })
        .then(() => toast.success('Wiki entry created'))
        .catch((err) => console.warn('[useSaveScene] wiki entry failed:', err));

      await queryClient.invalidateQueries({ queryKey: universeGraphKey(universeId) });
    } catch (err) {
      toast.error('Could not save the scene', {
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      savingRef.current = false;
      setIsSaving(false);
    }
  }, [
    universeId,
    videoUrl,
    title,
    description,
    additionType,
    sourceNodeId,
    characterIds,
    graphData,
    onStored,
    queryClient,
  ]);

  return { saveScene, isSaving, saved: !!videoUrl && videoUrl === savedUrl };
}
