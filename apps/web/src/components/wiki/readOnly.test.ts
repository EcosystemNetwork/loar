/**
 * The wiki is for reading. Nothing under it may link to a creation page or
 * call a generation/editing endpoint; those live in /create and /studio.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const src = join(__dirname, '../..');
const read = (path: string) => readFileSync(join(src, path), 'utf8');
const pages = readdirSync(join(src, 'routes/wiki'), { recursive: true, encoding: 'utf8' })
  .filter((f) => f.endsWith('.tsx'))
  .map((f) => `routes/wiki/${f}`);

/** Owner-only components that live in components/wiki but render in the entry studio. */
const STUDIO_ONLY = ['EntityUniverseField.tsx', 'CharacterProfileCard.tsx'];
const parts = readdirSync(join(src, 'components/wiki'))
  .filter((f) => f.endsWith('.tsx') && !f.includes('.test.') && !STUDIO_ONLY.includes(f))
  .map((f) => `components/wiki/${f}`);

const MAKING =
  /to="\/(create|editor|upload|sell)\b|to: '\/(create|editor|upload|sell)\b|\b(entities|threed|tripo|characterPipeline|voice|worldSets)\.\w+\.mutate/;

describe('wiki is read-only', () => {
  it.each([...pages, ...parts])('%s has no making controls', (path) => {
    expect(read(path)).not.toMatch(MAKING);
  });

  it('the entry page never passes owner rights to the shared cards', () => {
    const page = read('routes/wiki/entity/$id.tsx');
    expect(page).not.toMatch(/isOwner=\{(?!false\})/);
    expect(page).not.toMatch(/\bisOwner\s*(\/>|\n)/);
    expect(page).not.toContain('EntityUniverseField');
  });
});
