/** An API key may only call a mutation that declares a scope the key holds. */
import { describe, expect, it, vi } from 'vitest';

vi.mock('../services/platformConfig', async (orig) => ({
  ...(await orig<typeof import('../services/platformConfig')>()),
  isShowrunnerEnabled: vi.fn(async () => true),
}));

import { appRouter } from '../routers/index';

const USER = {
  uid: '0x1234567890abcdef1234567890abcdef12345678',
  address: '0x1234567890abcdef1234567890abcdef12345678',
};
const caller = (permissions?: string[]) =>
  appRouter.createCaller({
    user: permissions ? { ...USER, apiKeyId: 'k', apiKeyPermissions: permissions } : USER,
    clientIp: '127.0.0.1',
  }) as any;

const procedures = Object.entries(appRouter._def.procedures as Record<string, any>);
const call = (path: string, permissions?: string[]) =>
  path.split('.').reduce((o, k) => o[k], caller(permissions))({});

/** Open to anyone, signed in or not, so a key adds nothing. */
const PUBLIC = ['analytics.recordView', 'analytics.recordEngagement', 'moderation.submitTakedown'];

/**
 * Declared with `universes.read` on purpose: rate-limited AI replies that change
 * nothing but the caller's own drafts and story branches. Think before adding one.
 */
const READ_SCOPED = [
  'showrunner.compareLocal',
  'showrunner.findPlotHoles',
  'showrunner.writeEpisode',
  'showrunner.reviewScript',
  'showrunner.talk',
  'showrunner.startBranch',
  'showrunner.choose',
  // The game NPC API: replies, plus what a character remembers about the caller's own players.
  'universeApi.npcBarks',
  'universeApi.npcDialogue',
  'universeApi.npcForget',
  // Also needs `generation.audio`, but only checks it once the NPC gate passes.
  'universeApi.npcHear',
  'universeApi.npcQuests',
  'universeApi.npcRemember',
  'universeApi.npcReportQuest',
  'universeApi.npcScene',
  'universeApi.npcStartQuest',
  // Also need `entities.update`, but only check it once the input parses.
  'showrunner.setNpc',
  'showrunner.setVoice',
];

describe('API key mutations are denied by default', () => {
  it('refuses a read-only key on every signed-in mutation not scoped for reading', async () => {
    const readOnly = [
      'entities.read',
      'universes.read',
      'marketplace.read',
      'credits.read',
      'profiles.read',
    ];
    const mutations = procedures.filter(
      ([p, d]) => d._def.type === 'mutation' && !PUBLIC.includes(p)
    );
    expect(mutations.length).toBeGreaterThan(400);
    const allowed: string[] = [];
    for (const [path] of mutations) {
      const err = await call(path, readOnly).then(
        () => null,
        (e: any) => e
      );
      if (err?.code !== 'FORBIDDEN') allowed.push(path);
    }
    expect(allowed.sort()).toEqual([...READ_SCOPED].sort());
  });

  it('refuses owner-level changes to a key that can only create', async () => {
    const perms = ['entities.create', 'entities.update', 'generation.image'];
    for (const path of ['universes.setPrivate', 'universeTeam.addMember', 'content.delete']) {
      await expect(call(path, perms)).rejects.toMatchObject({
        code: 'FORBIDDEN',
        message: expect.stringContaining('session'),
      });
    }
  });

  it('refuses a key whose permission list is empty', async () => {
    await expect(call('content.create', [])).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(call('entities.create', [])).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('lets a scoped key, a relay key and a session through to input validation', async () => {
    const reached = { code: 'BAD_REQUEST' };
    await expect(call('content.create', ['entities.create'])).rejects.toMatchObject(reached);
    await expect(call('universes.setPrivate', ['mcp_server'])).rejects.toMatchObject(reached);
    await expect(call('universes.setPrivate')).rejects.toMatchObject(reached);
  });

  // Every mutation the MCP server, CLI and voice agent call must stay reachable
  // with a key. A new one needs `requirePermission(...)`, not a wider default.
  it.each([
    'aiPipelines.run',
    'aiPipelines.update',
    'content.create',
    'director.executeStoryAction',
    'director.submitCanonProposal',
    'dubbing.createProject',
    'editing.extend',
    'editing.removeBackground',
    'editing.restyle',
    'editing.upscale',
    'episodes.create',
    'episodes.export',
    'episodes.generateFromScript',
    'episodes.publishAsCanon',
    'threed.imageTo3D',
    'zai.canonCheck',
  ])('%s asks for a scope rather than a session', async (path) => {
    await expect(call(path, ['entities.read'])).rejects.toMatchObject({
      message: expect.stringContaining('lacks required permission'),
    });
  });
});
