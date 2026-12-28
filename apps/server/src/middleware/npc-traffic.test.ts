import { expect, it } from 'vitest';
import { isNpcTraffic } from './npc-traffic';

it('knows a game speaking for its players from everything else', () => {
  const u = '/v1/universes/0xabc';
  for (const path of [
    `${u}/characters/c1/dialogue`,
    `${u}/characters/c1/npc`,
    `${u}/characters/c1/players/p1/quests/q1`,
    `${u}/npcs`,
    `${u}/scenes`,
    `${u}/hear`,
  ]) {
    expect(isNpcTraffic(path), path).toBe(true);
  }
  for (const path of [
    u,
    `${u}/submissions`,
    `${u}/uploads`,
    `${u}/webhooks/scenes`,
    `${u}/manifest`,
    '/trpc/showrunner.talk',
    '/api/v1/universes/0xabc/npcs',
  ]) {
    expect(isNpcTraffic(path), path).toBe(false);
  }
});
