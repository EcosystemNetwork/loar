import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'fs';
import { join } from 'path';
import {
  QUESTS,
  GRAND_TOUR_ID,
  TOUR_STEP_IDS,
  countTourStepsDone,
  questsById,
} from './quest-catalog';

const SRC = join(__dirname, '..', '..');

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return sourceFiles(p);
    return /\.ts$/.test(name) && !/\.test\.ts$/.test(name) ? [p] : [];
  });
}

/** Every quest id the server advances: trackQuests calls plus the
 *  hand-written referral and model-usage writers. */
function trackedQuestIds(): Set<string> {
  const ids = new Set<string>();
  for (const file of sourceFiles(SRC)) {
    if (file.endsWith('quest-catalog.ts')) continue;
    const text = readFileSync(file, 'utf8');
    for (const m of text.matchAll(/questId: '([a-z0-9_]+)'/g)) ids.add(m[1]);
    for (const m of text.matchAll(/\? '([a-z0-9_]+)' : '([a-z0-9_]+)'/g)) {
      if (text.includes('trackQuests')) {
        ids.add(m[1]);
        ids.add(m[2]);
      }
    }
  }
  return ids;
}

describe('quest catalog', () => {
  it('has unique ids', () => {
    expect(questsById.size).toBe(QUESTS.length);
  });

  it('has a server-side tracker for every quest', () => {
    const tracked = trackedQuestIds();
    const untracked = QUESTS.filter((q) => q.id !== GRAND_TOUR_ID && !tracked.has(q.id)).map(
      (q) => q.id
    );
    expect(untracked).toEqual([]);
  });

  it('gives every tour step a link to the feature', () => {
    const missing = TOUR_STEP_IDS.filter(
      (id) => id !== 'first_connect' && !questsById.get(id)!.cta
    );
    expect(missing).toEqual([]);
    for (const q of QUESTS) {
      if (q.cta) expect(q.cta.href).toMatch(/^\/[a-zA-Z]/);
    }
  });

  it('sizes the Grand Tour to the tour steps', () => {
    const grand = questsById.get(GRAND_TOUR_ID)!;
    expect(grand.targetCount).toBe(TOUR_STEP_IDS.length);
    expect(TOUR_STEP_IDS).not.toContain(GRAND_TOUR_ID);
    expect(TOUR_STEP_IDS.every((id) => !questsById.get(id)!.repeatable)).toBe(true);
  });

  it('counts a tour step once reached or claimed', () => {
    const progress = new Map([
      ['first_connect', { currentCount: 7, lastRewardAt: null }],
      ['first_universe', { currentCount: 0, lastRewardAt: new Date() }],
      ['first_canvas', { currentCount: 0, lastRewardAt: null }],
      ['daily_generation', { currentCount: 1, lastRewardAt: null }],
    ]);
    expect(countTourStepsDone(progress)).toBe(2);
  });
});
