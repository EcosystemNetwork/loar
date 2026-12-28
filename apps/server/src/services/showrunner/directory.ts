/**
 * The NPCs page: published characters across universes. Published means their
 * team turned them on in NPC settings. Lists the ones on the caller's own teams,
 * and the ones in universes approved for site-wide pages.
 */
import { db } from '../../lib/firebase';
import { isAdminAddress } from '../../lib/trpc';
import { normalizeUniverseId } from '../../lib/universe-id';
import type { Entity } from '../../routers/entities/entities.types';
import { getEditableUniversesForUser } from '../../routers/universes/universes.handlers';
import { approvedEntities, approvedUniverses } from '../showcase';
import { isCharacter, wikiKeys } from './canon';
import { publishedNpcIds } from './npcs';

/** Firestore allows 30 values in one `in` filter. */
const IN_LIMIT = 30;

/** Universe name by each key its wiki entries may be stored under. */
type Names = Map<string, { universeId: string; universeName: string }>;

function namesOf(universes: Array<{ id: string; name?: string }>): Names {
  return new Map(
    universes.flatMap(({ id, name }) =>
      wikiKeys(id).map((key) => [
        key,
        { universeId: id, universeName: name || 'Untitled universe' },
      ])
    )
  );
}

const toCard = (e: Entity, names: Names) => ({
  id: e.id,
  name: e.name,
  imageUrl: e.imageUrl ?? null,
  about: (e.description ?? '').trim().slice(0, 200),
  ...names.get(e.universeAddress!)!,
});

async function entitiesIn(keys: string[]): Promise<Entity[]> {
  const chunks = Array.from({ length: Math.ceil(keys.length / IN_LIMIT) }, (_, i) =>
    keys.slice(i * IN_LIMIT, (i + 1) * IN_LIMIT)
  );
  const snaps = await Promise.all(
    chunks.map((chunk) => db.collection('entities').where('universeAddress', 'in', chunk).get())
  );
  return snaps.flatMap((s) => s.docs).map((d) => ({ ...d.data(), id: d.id }) as Entity);
}

async function ownCharacters(caller: string) {
  const { data } = await getEditableUniversesForUser(caller);
  // Platform admins can edit every universe, but those aren't theirs.
  const own = isAdminAddress(caller)
    ? data.filter((u) => String(u.creator ?? '').toLowerCase() === caller.toLowerCase())
    : data;
  const names = namesOf(own);
  return (await entitiesIn([...names.keys()]))
    .filter(isCharacter)
    .map((p) => toCard(p, names))
    .sort((a, b) => a.universeName.localeCompare(b.universeName) || a.name.localeCompare(b.name));
}

async function approvedCharacters() {
  const [entities, universes] = await Promise.all([approvedEntities(), approvedUniverses()]);
  const people = entities.filter((e) => e.universeAddress && isCharacter(e));
  const ids = [...new Set(people.map((p) => normalizeUniverseId(p.universeAddress!)))].filter(
    (id) => universes.has(id)
  );
  if (ids.length === 0) return [];
  const docs = await db.getAll(...ids.map((id) => db.collection('cinematicUniverses').doc(id)));
  const names = namesOf(docs.map((d) => ({ id: d.id, name: d.data()?.name })));
  return people.filter((p) => names.has(p.universeAddress!)).map((p) => toCard(p, names));
}

export async function listCharacters(caller: string) {
  const [own, approved, published] = await Promise.all([
    ownCharacters(caller),
    approvedCharacters(),
    publishedNpcIds(),
  ]);
  const ownIds = new Set(own.map((c) => c.id));
  return {
    mine: own.filter((c) => published.has(c.id)),
    explore: approved.filter((c) => published.has(c.id) && !ownIds.has(c.id)),
  };
}
