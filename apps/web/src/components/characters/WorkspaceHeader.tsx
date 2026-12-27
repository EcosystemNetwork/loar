/** Name, kind, job count and wiki link above a character studio workspace. */
import { Link } from '@tanstack/react-router';
import { ExternalLink, Loader2 } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import type { CharacterEntity } from '@/components/characters/studio';

export function WorkspaceHeader({
  entity,
  detail,
  building = 0,
}: {
  entity: CharacterEntity;
  detail?: string;
  building?: number;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="min-w-0">
        <h2 className="truncate text-xl font-semibold">{entity.name}</h2>
        <p className="text-sm capitalize text-muted-foreground">
          {entity.kind}
          {detail && ` · ${detail}`}
        </p>
      </div>
      <div className="flex items-center gap-2">
        {building > 0 && (
          <Badge variant="secondary" className="gap-1 font-normal">
            <Loader2 className="h-3 w-3 animate-spin" />
            {building} building
          </Badge>
        )}
        <Button asChild size="sm" variant="outline">
          <Link to="/wiki/entity/$id" params={{ id: entity.id }}>
            <ExternalLink className="mr-1 h-3.5 w-3.5" />
            Wiki page
          </Link>
        </Button>
      </div>
    </div>
  );
}
