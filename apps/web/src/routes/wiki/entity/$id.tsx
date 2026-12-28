/**
 * Entity detail page — shows a single worldbuilding entity.
 *
 * Route: /wiki/entity/:id
 * Works for all creator kinds: person, place, thing, faction, event, lore, etc.
 *
 * Read-only for everyone, owners included: nothing is made or edited here. Owners
 * get an "Edit entry" link to /studio/entry/:id, which has all the tools.
 */
import { createFileRoute, Link, useSearch } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { z } from 'zod';
import { useWalletAuth } from '@/lib/wallet-auth';
import { UserText } from '@/components/user-text';
import { trpcClient } from '@/utils/trpc';
import { useFeatureFlags } from '@/hooks/useFeatureFlags';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { ArrowLeft, MessagesSquare, Pencil } from 'lucide-react';
import { MediaGallery } from '@/components/MediaGallery';
import { RelationshipsCard } from '@/components/entity/RelationshipsCard';
import { Entity3DStudio, MODELABLE_KINDS } from '@/components/world/Entity3DStudio';
import { InteractiveModelTile } from '@/components/wiki/InteractiveModelTile';
import { CharacterProfileCard } from '@/components/wiki/CharacterProfileCard';
import { TalentKitCard } from '@/components/wiki/TalentKitCard';
import { SimilarCreators } from '@/components/wiki/SimilarCreators';
import { ShortlistButton } from '@/components/wiki/Shortlist';
import { formatDollars, toRosterEntry } from '@/components/wiki/roster';
import type { WikiEntity } from '@/components/wiki/types';
import { TalkToCharacterButton } from '@/components/voice/CharacterTalk';
import { TALENT_EXTRA_LABELS, isTalentProfile } from '@/components/wiki/talentKit';
import {
  ArticleSection,
  EntityArticleHero,
  EntityInfobox,
  type InfoboxRow,
} from '@/components/wiki/EntityArticle';
import { kindIcon, KIND_LABELS } from '@/components/wiki/kindMeta';
import { splitMetadata } from '@/components/wiki/frontPage';
import { Skeleton } from '@/components/ui/skeleton';
import { useMediaAttachments } from '@/hooks/useMediaAttachments';
import { VoiceProfileCard } from '@/components/VoiceProfileCard';
import { CharacterVoiceTools } from '@/components/cartesia/CharacterVoiceTools';
import { ReferenceBundleEditor } from '@/components/ReferenceBundleEditor';
import { CanonStylePackToggle } from '@/components/CanonStylePackToggle';
import { useIsUniverseAdmin } from '@/hooks/useIsUniverseAdmin';
import { SmartImage } from '@/components/SmartImage';
import { EndorseButton } from '@/components/curation/EndorseButton';

// Firestore Timestamps serialize to {_seconds, _nanoseconds} over JSON, which
// `new Date(...)` can't parse. Accept both the serialized shape and native
// Date/number/string representations.
function formatEntityDate(v: unknown): string {
  if (!v) return '—';
  const d =
    typeof v === 'object' && v !== null && '_seconds' in v
      ? new Date((v as { _seconds: number })._seconds * 1000)
      : new Date(v as string | number | Date);
  return isNaN(d.getTime()) ? '—' : d.toLocaleDateString();
}

const METADATA_LABELS: Record<string, string> = {
  role: 'Role / Archetype',
  appearance: 'Appearance',
  motivations: 'Motivations',
  abilities: 'Abilities',
  homePlace: 'Home / Origin',
  affiliations: 'Affiliations',
  placeType: 'Type',
  atmosphere: 'Atmosphere',
  rulesAndDangers: 'Rules / Dangers',
  inhabitants: 'Inhabitants',
  governingFaction: 'Governing Faction',
  thingType: 'Type',
  origin: 'Origin',
  powersAndUse: 'Powers / Use',
  rarity: 'Rarity',
  currentOwner: 'Current Owner',
  mission: 'Mission',
  ideology: 'Ideology',
  leader: 'Leader',
  rivals: 'Rivals',
  hq: 'Headquarters',
  resources: 'Resources',
  era: 'Date / Era',
  participants: 'Participants',
  location: 'Location',
  causes: 'Causes',
  outcome: 'Outcome',
  canonStatus: 'Canon Status',
  loreType: 'Type',
  article: 'Article',
  relatedConcepts: 'Related Concepts',
  canonWeight: 'Canon Weight',
  biologicalType: 'Biological Type',
  traits: 'Defining Traits',
  homeworld: 'Homeworld',
  culture: 'Culture',
  vehicleType: 'Type',
  crew: 'Crew / Operator',
  capabilities: 'Capabilities',
  currentStatus: 'Current Status',
  techType: 'Type',
  inventor: 'Inventor',
  howItWorks: 'How It Works',
  limitations: 'Limitations',
  users: 'Primary Users',
  orgType: 'Type',
  purpose: 'Purpose',
  structure: 'Structure',
  members: 'Notable Members',
  influence: 'Influence / Reach',
};

const safeUrl = (url: string | null | undefined): string | undefined => {
  if (!url) return undefined;
  try {
    const parsed = new URL(url);
    return ['http:', 'https:'].includes(parsed.protocol) ? parsed.toString() : undefined;
  } catch {
    return undefined;
  }
};

/** Small linked tile used by the "Contains" and "Mentioned in" sections. */
function EntityLinkTile({
  id,
  name,
  kind,
  imageUrl,
  snippet,
  universe,
}: {
  id: string;
  name: string;
  kind: string;
  imageUrl?: string | null;
  snippet?: string;
  universe?: string;
}) {
  const Icon = kindIcon(kind);
  return (
    <Link
      to="/wiki/entity/$id"
      params={{ id }}
      search={universe ? { universe } : {}}
      className="flex items-start gap-3 rounded-lg border bg-card/40 p-2.5 transition-colors hover:border-primary/40"
    >
      <div className="relative flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-md bg-muted">
        <Icon className="h-4 w-4 text-muted-foreground/40" />
        {imageUrl && (
          <SmartImage
            src={imageUrl}
            alt=""
            className="absolute inset-0 h-full w-full object-cover"
          />
        )}
      </div>
      <span className="min-w-0">
        <span className="block truncate text-sm font-medium">{name}</span>
        {snippet ? (
          <span className="line-clamp-2 text-xs text-muted-foreground">{snippet}</span>
        ) : (
          <span className="block text-xs text-muted-foreground">{KIND_LABELS[kind] ?? kind}</span>
        )}
      </span>
    </Link>
  );
}

/** Child entities section — shows direct children of this entity. */
function ChildEntities({ entityId, universe }: { entityId: string; universe?: string }) {
  const { data } = useQuery({
    queryKey: ['entity-children', entityId],
    queryFn: () => trpcClient.entities.children.query({ parentId: entityId, limit: 20 }),
  });

  const children = data?.children ?? [];
  if (children.length === 0) return null;

  return (
    <ArticleSection id="contains" title="Contains" count={children.length}>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-3">
        {children.map((child: any) => (
          <EntityLinkTile
            key={child.id}
            id={child.id}
            name={child.name}
            kind={child.kind}
            imageUrl={child.imageUrl}
            universe={universe}
          />
        ))}
      </div>
    </ArticleSection>
  );
}

/** Backlinks — other entities in this universe whose text mentions this one by name. */
function MentionedIn({ entityId, universe }: { entityId: string; universe?: string }) {
  const { data } = useQuery({
    queryKey: ['entity-mentions', entityId],
    queryFn: () => trpcClient.entities.mentions.query({ entityId }),
    staleTime: 5 * 60 * 1000,
  });

  const mentions = data?.mentions ?? [];
  if (mentions.length === 0) return null;

  return (
    <ArticleSection id="mentioned-in" title="Mentioned in" count={mentions.length}>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {mentions.map((m) => (
          <EntityLinkTile
            key={m.id}
            id={m.id}
            name={m.name}
            kind={m.kind}
            imageUrl={m.imageUrl}
            snippet={m.snippet}
            universe={universe}
          />
        ))}
      </div>
    </ArticleSection>
  );
}

function EntityPage() {
  const { id } = Route.useParams();
  const { universe: routeUniverse } = useSearch({ from: '/wiki/entity/$id' });
  const { address, isAuthenticated } = useWalletAuth();
  const { npcsEnabled } = useFeatureFlags();

  const {
    data: entity,
    isLoading,
    error,
  } = useQuery({
    queryKey: ['entity', id],
    queryFn: () => trpcClient.entities.get.query({ entityId: id }),
  });

  const { data: mediaAttachments = [] } = useMediaAttachments('entity', id);

  // Must be called before any conditional returns (Rules of Hooks)
  const { isAdmin: isUniverseManager } = useIsUniverseAdmin(
    (entity?.universeAddress as `0x${string}` | undefined) ?? undefined
  );

  // Same key/shape as the wiki hub's scoped-universe query, so it's usually cached.
  const { data: universeResult } = useQuery({
    queryKey: ['universe', entity?.universeAddress],
    queryFn: () => trpcClient.universes.get.query({ id: entity!.universeAddress! }),
    enabled: !!entity?.universeAddress,
    staleTime: 5 * 60 * 1000,
  });
  const universeName = (universeResult?.data as { name?: string } | undefined)?.name;

  if (isLoading) {
    return (
      <div aria-busy="true" aria-label="Loading entry">
        <Skeleton className="h-[320px] w-full rounded-none md:h-[440px]" />
        <div className="container mx-auto grid max-w-6xl gap-10 px-4 py-10 lg:grid-cols-[minmax(0,1fr)_320px]">
          <div className="space-y-3">
            <Skeleton className="h-4 w-full" />
            <Skeleton className="h-4 w-11/12" />
            <Skeleton className="h-4 w-4/5" />
          </div>
          <Skeleton className="hidden h-96 rounded-xl lg:block" />
        </div>
      </div>
    );
  }

  if (error || !entity) {
    return (
      <div className="container mx-auto max-w-xl px-4 py-24 text-center">
        <h1 className="font-lore text-3xl font-semibold">This entry doesn't exist</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          {error?.message ?? 'It may have been removed, or the link is wrong.'}
        </p>
        <Button asChild variant="outline" className="mt-6">
          <Link to="/wiki">
            <ArrowLeft className="w-4 h-4 mr-2" />
            Back to the wiki
          </Link>
        </Button>
      </div>
    );
  }

  const kindLabel = KIND_LABELS[entity.kind] ?? entity.kind;
  // 3D/world data is rendered by Entity3DStudio, not as raw metadata rows.
  const HIDDEN_METADATA_KEYS = new Set([
    'characterVariants',
    'modelUrl',
    'model3d',
    'puppet',
    'environment',
    'usdzUrl',
  ]);
  // Short facts sit in the infobox; long-form fields become article sections.
  // People get the structured CharacterProfileCard instead.
  const { facts: metadataFacts, sections: metadataSections } =
    entity.kind === 'person'
      ? { facts: [], sections: [] }
      : splitMetadata(entity.metadata as Record<string, unknown>, HIDDEN_METADATA_KEYS);
  const isCreator = !!address && entity.creator?.toLowerCase() === address.toLowerCase();
  const isOwner = isCreator || isUniverseManager;
  const isTalent =
    entity.kind === 'person' && isTalentProfile(entity.metadata as Record<string, unknown>);
  const scopeUniverse = entity.universeAddress || routeUniverse || undefined;

  const heroImage = safeUrl(entity.imageUrl);
  // Same model Entity3DStudio shows: prefer the web-optimised copy.
  const entityMeta = (entity.metadata ?? {}) as {
    modelUrl?: string;
    model3d?: { glbUrl?: string; webGlbUrl?: string };
  };
  const rawModelUrl =
    entityMeta.model3d?.webGlbUrl ?? entityMeta.model3d?.glbUrl ?? entityMeta.modelUrl;
  const heroModelUrl = !MODELABLE_KINDS.includes(entity.kind)
    ? undefined
    : typeof rawModelUrl === 'string' && rawModelUrl.startsWith('ipfs://')
      ? rawModelUrl
      : safeUrl(rawModelUrl);
  const variants = (entity.metadata as any)?.characterVariants;

  const infoboxRows: InfoboxRow[] = [
    {
      label: 'Type',
      value: kindLabel,
    },
  ];
  if (isTalent) {
    const booking = toRosterEntry(entity as unknown as WikiEntity);
    const rows: Array<[string, string]> = [
      ['Category', booking.category],
      ['Videos from', booking.from === null ? '' : `${formatDollars(booking.from)} (estimate)`],
      ['Platforms', booking.platforms.join(', ')],
      ['Based in', booking.home],
      ['Handle', booking.handle],
    ];
    for (const [label, value] of rows) {
      if (value) infoboxRows.push({ label, value: <UserText>{value}</UserText> });
    }
  }
  if (entity.universeAddress) {
    infoboxRows.push({
      label: 'Universe',
      value: (
        <Link
          to="/universe/$id/watch"
          params={{ id: entity.universeAddress }}
          className="text-primary hover:underline"
        >
          {universeName ?? `${entity.universeAddress.slice(0, 10)}…`}
        </Link>
      ),
    });
  }
  for (const [key, value] of metadataFacts) {
    infoboxRows.push({ label: METADATA_LABELS[key] ?? key, value: <UserText>{value}</UserText> });
  }
  if (entity.monetized) {
    infoboxRows.push({
      label: 'Rights',
      value: (
        <Badge variant="outline" className="text-violet-500 border-violet-500/30">
          {entity.rightsDeclaration === 'original' ? 'Original' : 'Licensed'}
        </Badge>
      ),
    });
  }
  infoboxRows.push({ label: 'Created', value: formatEntityDate(entity.createdAt) });

  return (
    <div className="pb-bottom-nav md:pb-12">
      <EntityArticleHero
        entity={entity as any}
        imageUrl={heroImage}
        universeName={universeName}
        actions={
          <>
            {entity.kind === 'person' && !isTalent && entity.universeAddress && (
              <TalkToCharacterButton
                universeId={entity.universeAddress}
                entityId={entity.id}
                name={entity.name}
              />
            )}
            {isTalent && entity.universeAddress && (
              <ShortlistButton
                universeAddress={entity.universeAddress}
                id={entity.id}
                name={entity.name}
              />
            )}
            <EndorseButton
              targetType="entity"
              targetId={entity.id}
              universeAddress={entity.universeAddress ?? null}
              variant="inline"
            />
            {npcsEnabled && entity.kind === 'person' && !isTalent && scopeUniverse && (
              <Button
                asChild
                variant="outline"
                size="sm"
                className="bg-background/60 backdrop-blur"
              >
                <Link
                  to="/story/$universeId"
                  params={{ universeId: scopeUniverse }}
                  search={{ character: entity.id }}
                >
                  <MessagesSquare className="mr-2 h-4 w-4" /> Talk to {entity.name}
                </Link>
              </Button>
            )}
            {isOwner && (
              <Button
                asChild
                variant="outline"
                size="sm"
                className="bg-background/60 backdrop-blur"
              >
                <Link to="/studio/entry/$id" params={{ id: entity.id }}>
                  <Pencil className="mr-2 h-4 w-4" /> Edit entry
                </Link>
              </Button>
            )}
          </>
        }
      />

      <div className="container mx-auto grid max-w-6xl gap-10 px-4 py-8 md:py-10 lg:grid-cols-[minmax(0,1fr)_320px] lg:gap-12">
        {/* Article body */}
        <article className="min-w-0 space-y-12">
          {entity.description ? (
            <div className="max-w-[70ch] whitespace-pre-line break-words text-[17px] leading-8 text-foreground/85 first-letter:float-left first-letter:mr-2 first-letter:mt-1 first-letter:font-lore first-letter:text-[3.6rem] first-letter:font-semibold first-letter:leading-[0.8] first-letter:text-primary">
              <UserText>{entity.description}</UserText>
            </div>
          ) : (
            <div className="rounded-xl border border-dashed px-5 py-8 text-center">
              <p className="font-lore text-lg">Nothing has been written about {entity.name} yet.</p>
            </div>
          )}

          {entity.kind === 'person' && isTalent && (
            <TalentKitCard
              name={entity.name}
              metadata={(entity.metadata ?? {}) as Record<string, unknown>}
            />
          )}

          {entity.kind === 'person' && (
            <CharacterProfileCard
              entityId={id}
              metadata={(entity.metadata ?? {}) as Record<string, unknown>}
              isOwner={false}
              hiddenExtraLabels={isTalent ? TALENT_EXTRA_LABELS : undefined}
              labelOverrides={isTalent ? { ancestry: 'Heritage' } : undefined}
            />
          )}

          {metadataSections.map(([key, value]) => (
            <ArticleSection key={key} id={`field-${key}`} title={METADATA_LABELS[key] ?? key}>
              <div className="max-w-[70ch] whitespace-pre-line break-words leading-7 text-foreground/85">
                <UserText>{value}</UserText>
              </div>
            </ArticleSection>
          ))}

          {isTalent && entity.universeAddress && (
            <SimilarCreators entityId={id} universeAddress={entity.universeAddress} />
          )}

          {/* Relationships */}
          <RelationshipsCard entityId={id} isOwner={false} />

          {/* Child entities */}
          <ChildEntities entityId={id} universe={scopeUniverse} />

          {/* Backlinks */}
          <MentionedIn entityId={id} universe={scopeUniverse} />

          {/* 3D model, turnaround, environment */}
          <Entity3DStudio entity={entity} isOwner={false} />

          {mediaAttachments.length > 0 && (
            <ArticleSection id="media" title="Media & assets" count={mediaAttachments.length}>
              <MediaGallery targetType="entity" targetId={id} />
            </ArticleSection>
          )}

          {/* Voices, chat and references — each card hides itself when it has nothing to show */}
          <div className="space-y-4 empty:hidden">
            <VoiceProfileCard
              entityId={id}
              entityName={entity.name}
              entityKind={entity.kind}
              entityDescription={entity.description || ''}
              universeId={entity.universeAddress || null}
              isOwner={false}
            />

            <CharacterVoiceTools
              entityId={id}
              entityName={entity.name}
              entityKind={entity.kind}
              universeId={entity.universeAddress || null}
              isOwner={false}
              signedIn={isAuthenticated}
            />

            <ReferenceBundleEditor entityId={id} isOwner={false} />
          </div>
        </article>
        {/* Infobox — below the article on mobile, pinned beside it on desktop */}
        <aside className="space-y-4 lg:sticky lg:top-20 lg:self-start">
          <EntityInfobox
            entity={entity as any}
            imageUrl={heroImage}
            modelUrl={heroModelUrl}
            rows={infoboxRows}
          >
            {/* Character variants — outfits / alternate versions captured during creation. */}
            {Array.isArray(variants) && variants.length > 0 && (
              <div className="border-t px-4 py-3">
                <p className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                  Versions &amp; outfits
                </p>
                <div className="grid grid-cols-2 gap-2">
                  {variants.map((v: any, idx: number) => (
                    <div
                      key={`${v.generationId ?? v.label ?? idx}`}
                      className={`relative overflow-hidden rounded-lg border-2 bg-muted/30 ${
                        v.isMain ? 'border-primary' : 'border-muted'
                      }`}
                    >
                      <div className="aspect-square w-full bg-muted/50">
                        {v.type === '3d' && safeUrl(v.modelUrl) ? (
                          <InteractiveModelTile
                            src={safeUrl(v.modelUrl)!}
                            poster={v.imageUrl}
                            alt={v.label ?? `Variant ${idx + 1}`}
                            hint={false}
                          />
                        ) : v.imageUrl ? (
                          <SmartImage
                            src={v.imageUrl}
                            alt={v.label ?? `Variant ${idx + 1}`}
                            className="h-full w-full object-cover"
                          />
                        ) : (
                          <div className="flex h-full w-full items-center justify-center text-xs text-muted-foreground">
                            {v.type === '3d' ? '3D' : 'No preview'}
                          </div>
                        )}
                      </div>
                      <div className="pointer-events-none absolute bottom-0 left-0 right-0 flex items-center justify-between gap-1 bg-gradient-to-t from-black/80 to-transparent p-2">
                        <span className="truncate text-[11px] font-medium text-white">
                          {v.label ?? `Variant ${idx + 1}`}
                        </span>
                        <span className="shrink-0 text-[9px] uppercase tracking-wider text-white/70">
                          {v.type ?? '2d'}
                        </span>
                      </div>
                      {safeUrl(v.modelUrl) && (
                        <a
                          href={safeUrl(v.modelUrl)}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="absolute left-1 top-1 rounded bg-violet-500/90 px-1.5 py-0.5 text-[9px] font-medium text-primary-foreground hover:bg-primary"
                        >
                          GLB
                        </a>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </EntityInfobox>

          {entity.kind === 'style_pack' && entity.universeAddress && (
            <CanonStylePackToggle
              stylePackEntityId={entity.id}
              universeAddress={entity.universeAddress}
              readOnly
            />
          )}
        </aside>
      </div>
    </div>
  );
}

const entitySearchSchema = z.object({
  universe: z.string().optional(),
});

export const Route = createFileRoute('/wiki/entity/$id')({
  component: EntityPage,
  validateSearch: entitySearchSchema,
});
