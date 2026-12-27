import { isUniverseExcluded } from '../../lib/universe-id';
import { getExcludedUniverseIds } from '../universes/universes.handlers';
import { getEntity } from './entities.handlers';

/**
 * Throws when the entity is missing or lives in a hidden/private universe the
 * viewer can't see. Used by every public read keyed off an entityId so they
 * can't be used to peek into private universes.
 */
export async function assertEntityVisible(entityId: string, viewerAddress?: string) {
  const entity = await getEntity(entityId);
  if (!entity) throw new Error('Entity not found');
  if (entity.universeAddress) {
    const excluded = await getExcludedUniverseIds({ viewerAddress });
    if (isUniverseExcluded(excluded, entity.universeAddress)) throw new Error('Entity not found');
  }
  return entity;
}
