/** Types and URL search params shared by the 2D and 3D character studios. */
import { z } from 'zod';

export type CharacterStudioMode = '2d' | '3d';

export const characterStudioSearch = z.object({
  universe: z.string().optional(),
  entity: z.string().optional(),
});
export type CharacterStudioSearch = z.infer<typeof characterStudioSearch>;

/** The entity fields the studios use. */
export interface CharacterEntity {
  id: string;
  name: string;
  kind: string;
  description?: string | null;
  imageUrl?: string | null;
  creator?: string | null;
  universeAddress?: string | null;
  metadata?: Record<string, unknown> | null;
}

export interface CharacterWorkspaceProps {
  entity: CharacterEntity;
  /** Creator or universe manager: may generate, upload and build. */
  canManage: boolean;
}
