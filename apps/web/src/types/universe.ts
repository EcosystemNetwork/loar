/**
 * Shared Universe type used across sidebar and editor components.
 */
export interface UniverseData {
  id: string;
  name: string;
  description: string;
  imageUrl?: string;
  portraitImageUrl?: string;

  address?: string;

  /** True for the default/sandbox universe */
  isDefault?: boolean;

  /** The owner's account ID */
  creator?: string;
  /** Human-readable universe name */
  universeName?: string;

  /** Access model */
  accessModel?: 'open' | 'subscription';

  /** Label distinguishing sandbox/play universes from revenue-bearing ones. */
  universeType?: 'fun' | 'monetized';
}
