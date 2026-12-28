/** NPC dialogue and quests over REST, against the sandbox. */
import { beforeEach, expect, it, vi } from 'vitest';
import {
  BarkList,
  Heard,
  NpcPlayer,
  NpcReply,
  NpcScene,
  NpcStatus,
  QuestList,
  QuestReport,
  StoryPoint,
} from './universe-api.openapi';

const who = vi.hoisted(() => ({ perms: ['universes.read'] as string[] | null, allowed: true }));
vi.mock('../services/npc-access', async (original) => ({
  ...(await original<object>()),
  canUseNpcs: async () => who.allowed,
}));
vi.mock('../lib/context', () => ({
  createContext: async () => ({
    user: who.perms
      ? { uid: 'dev', address: '0x5', apiKeyId: 'k', apiKeyPermissions: who.perms }
      : null,
    clientIp: '127.0.0.1',
  }),
}));
const { universeApiRoutes } = await import('./universe-api');

const ember = '/sandbox/characters/ent_sbx_ember';
const post = (path: string, body: object) =>
  universeApiRoutes.request(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

const npcsOf = async () => {
  const res = await universeApiRoutes.request('/sandbox/npcs');
  return ((await res.json()) as Array<{ id: string }>).map((n) => n.id);
};

beforeEach(() => {
  who.allowed = true;
  who.perms = ['universes.read'];
});

it('answers in the documented shapes', async () => {
  const points = await universeApiRoutes.request('/sandbox/story-points');
  StoryPoint.array()
    .min(1)
    .parse(await points.json());
  expect(await npcsOf()).toContain('ent_sbx_ember');
  const status = await universeApiRoutes.request(`${ember}/npc`);
  expect(NpcStatus.strict().parse(await status.json()).ready).toBe(true);
  const reply = await post(`${ember}/dialogue`, { message: 'Hello' });
  expect(reply.status).toBe(200);
  expect(NpcReply.strict().parse(await reply.json()).character.name).toBe('Ember');
  const quests = await post(`${ember}/quests`, {});
  expect(quests.status).toBe(200);
  expect(QuestList.strict().parse(await quests.json()).quests).toHaveLength(1);
  BarkList.strict().parse(await (await post(`${ember}/barks`, {})).json());
  const people = (await npcsOf()).slice(0, 2);
  const scene = await post('/sandbox/scenes', { characterIds: people });
  NpcScene.strict().parse(await scene.json());
  who.perms = ['universes.read', 'generation.audio'];
  const clip = { audioBase64: 'AAAA', mimeType: 'audio/webm' };
  Heard.strict().parse(await (await post('/sandbox/hear', clip)).json());
  expect((await post('/sandbox/hear', { ...clip, mimeType: 'text/html' })).status).toBe(400);
  who.perms = ['universes.read'];
  expect((await post('/sandbox/hear', clip)).status).toBe(403);
  const player = await universeApiRoutes.request(`${ember}/players/p%2F1`);
  expect(NpcPlayer.strict().parse(await player.json()).playerId).toBe('p/1');
  const forgotten = await universeApiRoutes.request(`${ember}/players/p1`, { method: 'DELETE' });
  expect(await forgotten.json()).toEqual({ playerId: 'p1', deleted: true });
});

it('gives and tracks quests in the documented shapes', async () => {
  const quest = { id: 'q1', title: 'T', summary: 'S', objectives: [{ description: 'Go' }] };
  const body = { message: 'Yes', playerId: 'p1', quests: [quest] };
  const reply = await (await post(`${ember}/dialogue`, body)).json();
  expect(NpcReply.strict().parse(reply).quest).toMatchObject({ id: 'q1', status: 'active' });
  const player = await post(`${ember}/players/p1/quests`, { quest });
  expect(NpcPlayer.strict().parse(await player.json()).quests).toHaveLength(1);
  const report = (change: object) =>
    universeApiRoutes.request(`${ember}/players/p1/quests/q%2F1`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...change, questId: 'other' }),
    });
  const done = QuestReport.strict().parse(await (await report({ progress: [1] })).json());
  expect(done).toMatchObject({ justEnded: true, quest: { id: 'q/1', status: 'done' } });
  expect((await report({ progress: [-1] })).status).toBe(400);
  expect((await post(`${ember}/dialogue`, { ...body, playerId: undefined })).status).toBe(400);
});

it('takes the character from the path, not the body', async () => {
  const res = await post(`${ember}/dialogue`, {
    message: 'Hello',
    universeId: 'other',
    characterId: 'ent_sbx_courier',
  });
  expect((await res.json()).character.id).toBe('ent_sbx_ember');
});

it('rejects bad input, unknown characters and keys without read access', async () => {
  expect((await post(`${ember}/dialogue`, { message: ' ' })).status).toBe(400);
  expect((await post(`${ember}/dialogue`, {})).status).toBe(200);
  expect((await post('/sandbox/characters/nope/dialogue', { message: 'Hi' })).status).toBe(404);
  who.perms = ['universes.submit'];
  expect((await post(`${ember}/dialogue`, { message: 'Hi' })).status).toBe(403);
  who.perms = null;
  expect((await post(`${ember}/quests`, {})).status).toBe(401);
});

it('refuses every NPC call, sandbox included, for accounts without access', async () => {
  who.allowed = false;
  who.perms = ['universes.read', 'generation.audio'];
  const get = (path: string, method = 'GET') => universeApiRoutes.request(path, { method });
  for (const res of [
    await get('/sandbox/npcs'),
    await get(`${ember}/npc`),
    await post(`${ember}/dialogue`, { message: 'Hi' }),
    await post(`${ember}/quests`, {}),
    await post(`${ember}/barks`, {}),
    await post('/sandbox/scenes', { characterIds: ['ent_sbx_ember', 'ent_sbx_courier'] }),
    await post('/sandbox/hear', { audioBase64: 'AAAA', mimeType: 'audio/webm' }),
    await get(`${ember}/players/p1`),
    await get(`${ember}/players/p1`, 'DELETE'),
  ]) {
    expect(res.status).toBe(412);
    expect((await res.json()).error.reason).toBe('NPC_UNAVAILABLE');
  }
  expect((await get('/sandbox/story-points')).status).toBe(200);
});
