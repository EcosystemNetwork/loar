/**
 * Creator control for attaching an entity to one of their universes.
 * Orphans created while ?universe= was dropped can be fixed from the wiki page.
 */
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { trpcClient } from '@/utils/trpc';

const UNSET = '__unset__';

/** Roles that pass the same `isUniverseAdmin` check `entities.update` uses. */
const ADMIN_ROLES = new Set(['creator', 'safe_signer']);

export type AttachableUniverse = {
  id: string;
  name?: string | null;
  roles?: readonly string[];
};

/**
 * Universes the caller can attach an entity to. `getEditableByMe` also lists
 * active team members, and choosing one of those fails the update.
 */
export function attachableUniverses<T extends AttachableUniverse>(universes: T[]): T[] {
  return universes.filter((u) => !!u?.id && (u.roles ?? []).some((role) => ADMIN_ROLES.has(role)));
}

type UniverseOption = AttachableUniverse;

export function EntityUniverseField({
  entityId,
  universeAddress,
}: {
  entityId: string;
  universeAddress: string | null;
}) {
  const queryClient = useQueryClient();
  const [saving, setSaving] = useState(false);
  const { data, isLoading, isError } = useQuery({
    queryKey: ['universes', 'editable-by-me'],
    queryFn: () => trpcClient.universes.getEditableByMe.query(),
  });

  const mine = attachableUniverses(
    ((data as { data?: UniverseOption[] } | undefined)?.data ?? []) as UniverseOption[]
  );

  const options = [...mine];
  if (universeAddress && !options.some((u) => u.id === universeAddress)) {
    options.unshift({ id: universeAddress, name: null });
  }

  const attach = async (next: string) => {
    if (!next || next === UNSET || next === universeAddress) return;
    setSaving(true);
    try {
      await trpcClient.entities.update.mutate({
        entityId,
        universeAddress: next,
      });
      await queryClient.invalidateQueries({ queryKey: ['entity', entityId] });
      toast.success('Saved to that universe');
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Could not update the universe');
    } finally {
      setSaving(false);
    }
  };

  if (isLoading) {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
        <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
        Loading your universes…
      </span>
    );
  }

  if (isError) {
    return <span className="text-xs text-destructive">Couldn't load your universes.</span>;
  }

  if (options.length === 0) {
    return <span className="text-xs text-muted-foreground">No universes you administer yet.</span>;
  }

  return (
    <div className="space-y-1">
      <Select
        value={universeAddress ?? UNSET}
        onValueChange={(value) => void attach(value)}
        disabled={saving}
      >
        <SelectTrigger aria-label="Universe" className="h-8 text-xs">
          <SelectValue placeholder="Not in a universe" />
        </SelectTrigger>
        <SelectContent>
          {!universeAddress && (
            <SelectItem value={UNSET} disabled>
              Not in a universe
            </SelectItem>
          )}
          {options.map((u) => (
            <SelectItem key={u.id} value={u.id}>
              {u.name?.trim() || `${u.id.slice(0, 10)}…`}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {saving && (
        <span className="inline-flex items-center gap-1 text-[10px] text-muted-foreground">
          <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
          Saving…
        </span>
      )}
    </div>
  );
}
