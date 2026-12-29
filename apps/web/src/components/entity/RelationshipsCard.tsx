/**
 * An entry's relationships to other entries. The wiki shows it read-only; the
 * entry studio (/studio/entry/$id) passes `isOwner` to allow changes.
 */
import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2, Plus, Search, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { trpcClient } from '@/utils/trpc';
import { SmartImage } from '@/components/SmartImage';
import { UserText } from '@/components/user-text';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { ArticleSection } from '@/components/wiki/EntityArticle';
import { kindIcon } from '@/components/wiki/kindMeta';

const RELATION_TYPES = [
  { value: 'allied_with', label: 'Allied With' },
  { value: 'enemy_of', label: 'Enemy Of' },
  { value: 'member_of', label: 'Member Of' },
  { value: 'located_in', label: 'Located In' },
  { value: 'created_by', label: 'Created By' },
  { value: 'owns', label: 'Owns' },
  { value: 'related_to', label: 'Related To' },
  { value: 'appears_in', label: 'Appears In' },
  { value: 'rules', label: 'Rules' },
  { value: 'uses', label: 'Uses' },
] as const;

const INVERSE_LABELS: Record<string, string> = {
  allied_with: 'Allied With',
  enemy_of: 'Enemy Of',
  member_of: 'Has Member',
  located_in: 'Contains',
  created_by: 'Creator Of',
  owns: 'Owned By',
  related_to: 'Related To',
  appears_in: 'Features',
  rules: 'Ruled By',
  uses: 'Used By',
};

/** Shows an entry's connections. With `isOwner`, they can also be added and removed. */
export function RelationshipsCard({ entityId, isOwner }: { entityId: string; isOwner: boolean }) {
  const queryClient = useQueryClient();
  const [adding, setAdding] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedTarget, setSelectedTarget] = useState<string | null>(null);
  const [relationType, setRelationType] = useState('related_to');
  const [relDescription, setRelDescription] = useState('');
  const [saving, setSaving] = useState(false);

  const { data: relData, isLoading: loadingRels } = useQuery({
    queryKey: ['entity-relations', entityId],
    queryFn: () => trpcClient.entities.relations.query({ entityId }),
  });

  const { data: searchResults } = useQuery({
    queryKey: ['entity-search', searchQuery],
    queryFn: () => trpcClient.entities.search.query({ query: searchQuery, limit: 10 }),
    enabled: searchQuery.length >= 2,
  });

  const relations = relData?.relations ?? [];

  const handleAdd = async () => {
    if (!selectedTarget) return;
    setSaving(true);
    try {
      await trpcClient.entities.createRelation.mutate({
        sourceId: entityId,
        targetId: selectedTarget,
        type: relationType as any,
        description: relDescription,
      });
      queryClient.invalidateQueries({ queryKey: ['entity-relations', entityId] });
      setAdding(false);
      setSearchQuery('');
      setSelectedTarget(null);
      setRelDescription('');
      toast.success('Relationship added');
    } catch (err: any) {
      toast.error(err.message ?? 'Failed to add relationship');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (relationId: string) => {
    try {
      await trpcClient.entities.deleteRelation.mutate({ relationId });
      queryClient.invalidateQueries({ queryKey: ['entity-relations', entityId] });
      toast.success('Relationship removed');
    } catch (err: any) {
      toast.error(err.message ?? 'Failed to remove relationship');
    }
  };

  if (loadingRels) return null;

  // Don't render if no relations and not owner
  if (relations.length === 0 && !isOwner) return null;

  return (
    <ArticleSection
      id="relationships"
      title="Relationships"
      count={relations.length}
      action={
        isOwner && !adding ? (
          <Button variant="outline" size="sm" onClick={() => setAdding(true)}>
            <Plus className="w-3 h-3 mr-1" />
            Add
          </Button>
        ) : undefined
      }
    >
      <div className="space-y-3">
        {/* Add relationship form */}
        {adding && (
          <div className="space-y-3 p-3 rounded-lg border border-dashed">
            <div className="relative">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input
                placeholder="Search for an entity to link..."
                value={searchQuery}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  setSelectedTarget(null);
                }}
                className="pl-9"
              />
            </div>
            {searchResults?.entities && searchResults.entities.length > 0 && !selectedTarget && (
              <div className="max-h-32 overflow-y-auto space-y-1 rounded border p-1">
                {searchResults.entities
                  .filter((e: any) => e.id !== entityId)
                  .map((e: any) => (
                    <button
                      key={e.id}
                      onClick={() => {
                        setSelectedTarget(e.id);
                        setSearchQuery(e.name);
                      }}
                      className="w-full text-left px-2 py-1.5 text-sm hover:bg-muted rounded flex items-center gap-2"
                    >
                      {e.imageUrl ? (
                        <SmartImage
                          src={e.imageUrl}
                          alt=""
                          className="w-5 h-5 rounded-full object-cover"
                        />
                      ) : (
                        <div className="w-5 h-5 rounded-full bg-muted" />
                      )}
                      <span className="font-medium">{e.name}</span>
                      <Badge variant="outline" className="text-[10px] ml-auto">
                        {e.kind}
                      </Badge>
                    </button>
                  ))}
              </div>
            )}
            <div className="flex gap-2">
              <Select value={relationType} onValueChange={setRelationType}>
                <SelectTrigger className="w-40 h-8 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {RELATION_TYPES.map((rt) => (
                    <SelectItem key={rt.value} value={rt.value} className="text-xs">
                      {rt.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Input
                placeholder="Description (optional)"
                value={relDescription}
                onChange={(e) => setRelDescription(e.target.value)}
                className="h-8 text-xs flex-1"
              />
            </div>
            <div className="flex gap-2 justify-end">
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  setAdding(false);
                  setSearchQuery('');
                  setSelectedTarget(null);
                }}
              >
                Cancel
              </Button>
              <Button size="sm" onClick={handleAdd} disabled={!selectedTarget || saving}>
                {saving ? <Loader2 className="w-3 h-3 mr-1 animate-spin" /> : null}
                Add Relationship
              </Button>
            </div>
          </div>
        )}

        {/* Existing relationships */}
        {relations.length === 0 && !adding && (
          <p className="text-sm text-muted-foreground">
            No connections yet. Add relationships to build your universe's lore graph.
          </p>
        )}
        <ul className="grid gap-2 sm:grid-cols-2">
          {relations.map((rel: any) => {
            const isSource = rel.sourceId === entityId;
            const otherName = isSource ? rel.targetName : rel.sourceName;
            const otherId = isSource ? rel.targetId : rel.sourceId;
            const otherKind = isSource ? rel.targetKind : rel.sourceKind;
            const otherImage = isSource ? rel.targetImageUrl : rel.sourceImageUrl;
            const label = isSource
              ? (RELATION_TYPES.find((rt) => rt.value === rel.type)?.label ?? rel.type)
              : (INVERSE_LABELS[rel.type] ?? rel.type);
            const Icon = kindIcon(otherKind);

            return (
              <li
                key={rel.id}
                className="group relative flex items-center gap-3 rounded-lg border bg-card/40 p-2.5 transition-colors hover:border-primary/40"
              >
                <div className="relative flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-md bg-muted">
                  <Icon className="h-5 w-5 text-muted-foreground/40" />
                  {otherImage && (
                    <SmartImage
                      src={otherImage}
                      alt=""
                      className="absolute inset-0 h-full w-full object-cover"
                    />
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                    {label}
                  </p>
                  <Link
                    to="/wiki/entity/$id"
                    params={{ id: otherId }}
                    className="block truncate font-medium after:absolute after:inset-0 hover:text-primary"
                  >
                    {otherName}
                  </Link>
                  {rel.description && (
                    <p className="truncate text-xs text-muted-foreground">
                      <UserText>{rel.description}</UserText>
                    </p>
                  )}
                </div>
                {isOwner && (
                  <button
                    onClick={() => handleDelete(rel.id)}
                    className="relative z-10 text-muted-foreground opacity-0 transition-opacity hover:text-destructive focus-visible:opacity-100 group-hover:opacity-100"
                    title="Remove relationship"
                    aria-label={`Remove relationship with ${otherName}`}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      </div>
    </ArticleSection>
  );
}
