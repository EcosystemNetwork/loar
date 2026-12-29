/**
 * /studio/entry/:id — where an entry's owner writes and builds it.
 *
 * The wiki page (/wiki/entity/:id) is read-only. Everything that changes an
 * entry or makes something for it lives here: bio, profile fields,
 * relationships, 3D, music, voices and reference images.
 */
import { useState } from 'react';
import { createFileRoute, Link } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  ArrowLeft,
  ExternalLink,
  Loader2,
  Music,
  Plus,
  Sparkles,
  Tag,
  Upload,
  Users,
  Wand2,
} from 'lucide-react';
import { trpcClient } from '@/utils/trpc';
import { useWalletAuth } from '@/lib/wallet-auth';
import { requireProviderKey } from '@/lib/apiKeyGate';
import { pageHead } from '@/lib/page-head';
import { useIsUniverseAdmin } from '@/hooks/useIsUniverseAdmin';
import { useMediaAttachments } from '@/hooks/useMediaAttachments';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { SmartImage } from '@/components/SmartImage';
import { UserText } from '@/components/user-text';
import { MediaGallery } from '@/components/MediaGallery';
import { MusicGenerationPanel } from '@/components/MusicGenerationPanel';
import { VoiceProfileCard } from '@/components/VoiceProfileCard';
import { ReferenceBundleEditor } from '@/components/ReferenceBundleEditor';
import { CanonStylePackToggle } from '@/components/CanonStylePackToggle';
import { CharacterVoiceTools } from '@/components/cartesia/CharacterVoiceTools';
import { CollaborativeEntityEditor } from '@/components/collaboration/CollaborativeEntityEditor';
import { PIPELINE_ELIGIBLE_KINDS, PipelineStatus } from '@/components/entity/PipelineStatus';
import { RelationshipsCard } from '@/components/entity/RelationshipsCard';
import { Entity3DStudio } from '@/components/world/Entity3DStudio';
import { CharacterProfileCard } from '@/components/wiki/CharacterProfileCard';
import { ArticleSection } from '@/components/wiki/EntityArticle';
import { EntityUniverseField } from '@/components/wiki/EntityUniverseField';
import { KIND_LABELS } from '@/components/wiki/kindMeta';
import { TALENT_EXTRA_LABELS, isTalentProfile } from '@/components/wiki/talentKit';

export const Route = createFileRoute('/studio/entry/$id')({
  head: () => pageHead('Edit entry', 'Write and build a wiki entry.'),
  component: EntryStudioPage,
});

type Entity = NonNullable<Awaited<ReturnType<typeof trpcClient.entities.get.query>>>;

/** Loads the entry and lets only its creator or universe admins through. */
function EntryStudioPage() {
  const { id } = Route.useParams();
  const { address, isAuthenticating } = useWalletAuth();
  const {
    data: entity,
    isLoading,
    error,
  } = useQuery({
    queryKey: ['entity', id],
    queryFn: () => trpcClient.entities.get.query({ entityId: id }),
  });
  const admin = useIsUniverseAdmin(entity?.universeAddress ?? undefined);

  if (error || (!isLoading && !entity)) {
    return (
      <Notice
        title="This entry doesn't exist"
        body={error?.message ?? 'It may have been removed, or the link is wrong.'}
      >
        <Link to="/wiki">
          <ArrowLeft className="mr-2 h-4 w-4" />
          Back to the wiki
        </Link>
      </Notice>
    );
  }

  const isCreator = !!address && entity?.creator?.toLowerCase() === address.toLowerCase();
  const checking = isAuthenticating || (!!entity?.universeAddress && admin.isLoading);
  if (!entity || (!isCreator && !admin.isAdmin && checking)) {
    return (
      <div className="container mx-auto max-w-6xl space-y-4 px-4 py-8" aria-busy="true">
        <Skeleton className="h-10 w-64" />
        <Skeleton className="h-48 w-full" />
      </div>
    );
  }

  if (!isCreator && !admin.isAdmin) {
    return (
      <Notice
        title={`You can't edit ${entity.name}`}
        body={
          address
            ? 'Only its creator and the admins of its universe can.'
            : 'Sign in as its creator or an admin of its universe first.'
        }
      >
        <Link to="/wiki/entity/$id" params={{ id }}>
          <ArrowLeft className="mr-2 h-4 w-4" />
          Back to the wiki page
        </Link>
      </Notice>
    );
  }

  // Keyed so one entry's drafts and pipeline never carry over to the next.
  return <EntryStudio key={id} entity={entity} isCreator={isCreator} address={address} />;
}

function Notice({
  title,
  body,
  children,
}: {
  title: string;
  body: string;
  children: React.ReactElement;
}) {
  return (
    <div className="container mx-auto max-w-xl px-4 py-24 text-center">
      <h1 className="text-2xl font-semibold">{title}</h1>
      <p className="mt-2 text-sm text-muted-foreground">{body}</p>
      <Button asChild variant="outline" className="mt-6">
        {children}
      </Button>
    </div>
  );
}

function EntryStudio({
  entity,
  isCreator,
  address,
}: {
  entity: Entity;
  isCreator: boolean;
  address?: string | null;
}) {
  const id = entity.id;
  const queryClient = useQueryClient();
  const [generating, setGenerating] = useState(false);
  const [showMusicPanel, setShowMusicPanel] = useState(false);
  const [collaborativeMode, setCollaborativeMode] = useState(false);
  const [launchingPipeline, setLaunchingPipeline] = useState(false);
  const [launchedPipelineId, setLaunchedPipelineId] = useState<string | null>(null);

  const universe = entity.universeAddress ?? undefined;
  const metadata = (entity.metadata ?? {}) as Record<string, unknown>;
  const isTalent = entity.kind === 'person' && isTalentProfile(metadata);
  const isPipelineEligible = PIPELINE_ELIGIBLE_KINDS.includes(entity.kind);

  const { data: mediaAttachments = [] } = useMediaAttachments('entity', id);
  const { data: pipelineHistory } = useQuery({
    queryKey: ['character-pipeline-history', id],
    queryFn: async () => {
      const history = await trpcClient.characterPipeline.history.query({ limit: 5 });
      return history.filter((p: any) => p.entityId === id);
    },
    enabled: isPipelineEligible,
  });
  const pipelineId =
    launchedPipelineId ?? (pipelineHistory?.[0] as { id: string } | undefined)?.id ?? null;

  const handleGenerateBio = async () => {
    setGenerating(true);
    try {
      const profile = await trpcClient.entities.generateProfile.mutate({
        name: entity.name,
        kind: entity.kind,
        hint: entity.description || '',
      });
      // Update entity with generated profile
      await trpcClient.entities.update.mutate({
        entityId: id,
        description: profile.description,
        metadata: { ...(entity.metadata ?? {}), ...profile.metadata } as Record<
          string,
          string | number | boolean | null
        >,
      });
      queryClient.invalidateQueries({ queryKey: ['entity', id] });
      toast.success('AI bio generated and saved!');
    } catch (err: any) {
      toast.error(err.message ?? 'AI generation failed');
    } finally {
      setGenerating(false);
    }
  };

  const handleLaunchPipeline = async () => {
    setLaunchingPipeline(true);
    try {
      const result = await trpcClient.characterPipeline.launch.mutate({
        name: entity.name,
        description: entity.description || `A ${entity.kind} character`,
        kind: entity.kind as any,
        universeAddress: entity.universeAddress || undefined,
        metadata: (entity.metadata as Record<string, string>) || undefined,
        characterStyle: 'realistic',
        artStyle: 'realistic',
      });
      setLaunchedPipelineId(result.pipelineId);
      toast.success(`Character pipeline started! ${result.creditsCharged} credits charged.`);
      // Refresh entity data as the pipeline will update imageUrl
      queryClient.invalidateQueries({ queryKey: ['entity', id] });
      queryClient.invalidateQueries({ queryKey: ['mediaAttachments', 'entity', id] });
    } catch (err: any) {
      // The 3D pipeline needs the caller's own Google + Meshy keys (see
      // characterPipeline.launch's pre-flight check) — pop the "connect
      // your key" modal and retry once instead of just toasting a dead end.
      const provider = err?.data?.byokRequired ? err.data.provider : undefined;
      if (provider) {
        const saved = await requireProviderKey(provider, { reason: err.message });
        if (saved) {
          setLaunchingPipeline(false);
          return handleLaunchPipeline();
        }
      } else {
        toast.error(err.message ?? 'Failed to launch pipeline');
      }
    } finally {
      setLaunchingPipeline(false);
    }
  };

  return (
    <div className="container mx-auto max-w-6xl px-4 py-8 pb-bottom-nav md:pb-12">
      <div className="mb-6 flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            Edit {KIND_LABELS[entity.kind] ?? entity.kind}
          </p>
          <h1 className="break-words text-2xl font-bold sm:text-3xl">{entity.name}</h1>
        </div>
        <Button asChild size="sm" variant="outline">
          <Link to="/wiki/entity/$id" params={{ id }}>
            <ExternalLink className="mr-1 h-3.5 w-3.5" />
            Wiki page
          </Link>
        </Button>
      </div>

      <div className="mb-8 flex flex-wrap gap-2">
        <Button size="sm" onClick={handleGenerateBio} disabled={generating}>
          {generating ? (
            <Loader2 className="mr-2 h-4 w-4 animate-spin" />
          ) : (
            <Sparkles className="mr-2 h-4 w-4" />
          )}
          {generating ? 'Generating bio…' : 'Generate bio with AI'}
        </Button>
        <Button
          size="sm"
          variant="outline"
          onClick={() => setCollaborativeMode(true)}
          disabled={collaborativeMode}
        >
          <Users className="mr-2 h-4 w-4" />
          Edit collaboratively
        </Button>
        {isPipelineEligible && !pipelineId && (
          <Button
            size="sm"
            variant="outline"
            onClick={handleLaunchPipeline}
            disabled={launchingPipeline}
          >
            <Wand2 className="mr-2 h-4 w-4" />
            {launchingPipeline ? 'Starting…' : 'Generate 3D character'}
          </Button>
        )}
        {universe && (
          <Button asChild size="sm" variant="outline">
            <Link to="/create/$kind" params={{ kind: entity.kind }} search={{ universe }}>
              <Plus className="mr-2 h-4 w-4" />
              Create another in this universe
            </Link>
          </Button>
        )}
        <Button asChild size="sm" variant="outline">
          <Link
            to="/sell/new"
            search={{
              assetRef: entity.id,
              universeId: universe,
              productType: entity.kind === 'person' ? 'CHARACTER_NFT' : 'ARTIFACT',
              title: entity.name,
              description: entity.description || undefined,
              thumbnailUrl: entity.imageUrl || undefined,
            }}
          >
            <Tag className="mr-2 h-4 w-4" />
            List for sale
          </Link>
        </Button>
      </div>

      <div className="grid gap-10 lg:grid-cols-[minmax(0,1fr)_280px]">
        <div className="min-w-0 space-y-10">
          {collaborativeMode ? (
            <CollaborativeEntityEditor
              entityId={id}
              initialEntity={entity as any}
              currentUserId={address || ''}
              currentAddress={address ?? undefined}
              onClose={() => setCollaborativeMode(false)}
            />
          ) : (
            <>
              <p className="max-w-[70ch] whitespace-pre-line break-words leading-7">
                {entity.description ? (
                  <UserText>{entity.description}</UserText>
                ) : (
                  <span className="text-muted-foreground">No description yet.</span>
                )}
              </p>
              {entity.kind === 'person' && (
                <CharacterProfileCard
                  entityId={id}
                  metadata={metadata}
                  isOwner
                  hiddenExtraLabels={isTalent ? TALENT_EXTRA_LABELS : undefined}
                  labelOverrides={isTalent ? { ancestry: 'Heritage' } : undefined}
                />
              )}
            </>
          )}

          <RelationshipsCard entityId={id} isOwner />

          <Entity3DStudio entity={entity} isOwner />

          <ArticleSection
            id="media"
            title="Media & assets"
            count={mediaAttachments.length}
            action={
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  className="flex items-center gap-1 text-xs font-normal text-primary hover:underline"
                  onClick={() => setShowMusicPanel((v) => !v)}
                >
                  <Music className="h-3 w-3" />
                  {showMusicPanel ? 'Hide music gen' : 'Generate music'}
                </button>
                <Link
                  to="/upload"
                  search={{}}
                  className="flex items-center gap-1 text-xs font-normal text-primary hover:underline"
                >
                  <Upload className="h-3 w-3" />
                  Upload &amp; attach
                </Link>
              </div>
            }
          >
            <div className="space-y-4">
              {showMusicPanel && (
                <MusicGenerationPanel
                  entityId={id}
                  universeId={universe}
                  entityName={entity.name}
                  entityKind={entity.kind}
                  onGenerated={() => {
                    queryClient.invalidateQueries({ queryKey: ['mediaAttachments', 'entity', id] });
                  }}
                />
              )}
              <MediaGallery targetType="entity" targetId={id} isOwner />
              {mediaAttachments.length === 0 && !showMusicPanel && (
                <p className="text-sm text-muted-foreground">
                  No media attached yet. Upload artwork, 3D models, video, music or design files. 3D
                  models you generate attach here on their own.
                </p>
              )}
            </div>
          </ArticleSection>

          <div className="space-y-4 empty:hidden">
            {pipelineId && <PipelineStatus pipelineId={pipelineId} />}
            <VoiceProfileCard
              entityId={id}
              entityName={entity.name}
              entityKind={entity.kind}
              entityDescription={entity.description || ''}
              universeId={universe ?? null}
              isOwner
            />
            {/* signedIn only adds the "talk to them" chat, which stays on the wiki page. */}
            <CharacterVoiceTools
              entityId={id}
              entityName={entity.name}
              entityKind={entity.kind}
              universeId={universe ?? null}
              isOwner
              signedIn={false}
            />
            <ReferenceBundleEditor entityId={id} isOwner />
          </div>
        </div>

        <aside className="space-y-4">
          {entity.imageUrl && (
            <SmartImage
              src={entity.imageUrl}
              alt={entity.name}
              className="w-full rounded-xl border object-cover"
            />
          )}
          {isCreator && (
            <div className="space-y-1.5">
              <p className="text-xs font-medium text-muted-foreground">Universe</p>
              <EntityUniverseField entityId={id} universeAddress={entity.universeAddress ?? null} />
            </div>
          )}
          {entity.kind === 'style_pack' && universe && (
            <CanonStylePackToggle stylePackEntityId={id} universeAddress={universe} />
          )}
        </aside>
      </div>
    </div>
  );
}
