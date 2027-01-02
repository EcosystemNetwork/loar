import { describe, expect, it } from 'vitest';
import { TRPCError } from '@trpc/server';
import { router } from '../../lib/trpc';
import { apiKeyMutationRefusal, registerScopedMutations } from '../../lib/api-key-guard';
import { universeApiRouter } from '../../routers/universeApi/universeApi.routes';
import { DEFAULT_SETTINGS, decideAccess, readSettings, type AccessFacts } from './access';
import { buildManifest } from './manifest';
import { validateSubmitShape } from './submissions';
import { UniverseApiError } from './errors';

const now = new Date('2026-12-12T00:00:00Z');
const later = new Date('2027-01-01T00:00:00Z');
const earlier = new Date('2026-12-01T00:00:00Z');

function facts(over: Partial<AccessFacts> = {}): AccessFacts {
  return {
    exists: true,
    isHidden: false,
    isPrivate: false,
    isAdmin: false,
    isTeam: false,
    grant: null,
    license: null,
    settings: DEFAULT_SETTINGS,
    now,
    ...over,
  };
}

describe('decideAccess', () => {
  it('owner can do everything, even on a hidden private universe', () => {
    expect(decideAccess(facts({ isAdmin: true, isHidden: true, isPrivate: true }))).toMatchObject({
      level: 'owner',
      canRead: true,
      canReadAssets: true,
      canSubmit: true,
      canManage: true,
    });
  });

  it('a moderation-hidden universe is closed to grants and licenses', () => {
    const grant = { status: 'active', permissions: ['read', 'submit'], expiresAt: null };
    expect(decideAccess(facts({ isHidden: true, grant })).level).toBe('none');
    expect(decideAccess(facts({ isHidden: true, isTeam: true })).level).toBe('none');
  });

  it('public universe: text and portraits, no assets, no submissions by default', () => {
    expect(decideAccess(facts())).toMatchObject({
      level: 'public',
      canRead: true,
      canReadAssets: false,
      canSubmit: false,
      canManage: false,
    });
  });

  it('owner settings open assets and submissions to public readers', () => {
    const settings = { publicRead: true, publicAssets: true, openSubmissions: true };
    expect(decideAccess(facts({ settings }))).toMatchObject({
      level: 'public',
      canReadAssets: true,
      canSubmit: true,
    });
  });

  it('publicRead off or private: strangers get nothing', () => {
    const settings = { ...DEFAULT_SETTINGS, publicRead: false };
    expect(decideAccess(facts({ settings })).level).toBe('none');
    expect(decideAccess(facts({ isPrivate: true })).level).toBe('none');
  });

  it('team members read assets and submit, but cannot manage', () => {
    expect(decideAccess(facts({ isTeam: true, isPrivate: true }))).toMatchObject({
      level: 'team',
      canReadAssets: true,
      canSubmit: true,
      canManage: false,
    });
  });

  it('an active grant opens a private universe; submit only if granted', () => {
    const readOnly = { status: 'active', permissions: ['read'], expiresAt: later };
    expect(decideAccess(facts({ isPrivate: true, grant: readOnly }))).toMatchObject({
      level: 'grant',
      canReadAssets: true,
      canSubmit: false,
      expiresAt: later.toISOString(),
    });
    const withSubmit = { ...readOnly, permissions: ['read', 'submit'] };
    expect(decideAccess(facts({ isPrivate: true, grant: withSubmit })).canSubmit).toBe(true);
  });

  it('pending, revoked, and expired grants do nothing', () => {
    for (const grant of [
      { status: 'pending', permissions: ['read', 'submit'], expiresAt: null },
      { status: 'revoked', permissions: ['read', 'submit'], expiresAt: null },
      { status: 'active', permissions: ['read', 'submit'], expiresAt: earlier },
    ]) {
      expect(decideAccess(facts({ isPrivate: true, grant })).level).toBe('none');
    }
  });

  it('a live license gives assets; an expired rental does not', () => {
    expect(decideAccess(facts({ license: { dealType: 'LICENSE', endTime: later } }))).toMatchObject(
      { level: 'license', canReadAssets: true, canSubmit: false }
    );
    expect(decideAccess(facts({ license: { dealType: 'BUY', endTime: earlier } })).level).toBe(
      'license'
    );
    expect(decideAccess(facts({ license: { dealType: 'LICENSE', endTime: earlier } })).level).toBe(
      'public'
    );
    expect(decideAccess(facts({ license: { dealType: 'RENT', endTime: later } })).level).toBe(
      'public'
    );
  });

  it('a missing universe is none', () => {
    expect(decideAccess(facts({ exists: false, isAdmin: true })).level).toBe('none');
  });
});

describe('readSettings', () => {
  it('defaults when the universe has no gameApi block', () => {
    expect(readSettings({})).toEqual(DEFAULT_SETTINGS);
    expect(readSettings({ gameApi: { publicAssets: true, publicRead: 'yes' } })).toEqual({
      ...DEFAULT_SETTINGS,
      publicAssets: true,
    });
  });
});

describe('buildManifest', () => {
  const owner = decideAccess(facts({ isAdmin: true }));
  const reader = decideAccess(facts());
  const entities = [
    {
      id: 'hero',
      data: {
        name: 'Ari',
        kind: 'person',
        description: 'A courier.',
        imageUrl: 'https://cdn/ari.png',
        metadata: {
          personality: 'Stubborn',
          age: 23,
          tags: ['courier', 'https://leak/url.png'],
          portfolio: 'https://example.com/private',
          voiceSampleUrl: 'https://cdn/ari.mp3',
          pipelineClientKey: 'abc',
          puppet: {
            modelUrl: 'https://cdn/ari-static.glb',
            riggedModelUrl: 'https://cdn/ari-rigged.glb',
            webRiggedModelUrl: 'https://cdn/ari-rigged-web.glb',
            rigType: 'biped',
            animations: [
              { preset: 'preset:walk', name: 'walk', url: 'https://cdn/walk.glb', webUrl: null },
            ],
          },
          contributors: [{ uid: '0xart', credit: 'Mina', submissionId: 's1' }],
        },
        referenceBundle: {
          slots: { character: ['https://cdn/ref1.png'] },
          locks: { face: true },
        },
      },
    },
    {
      id: 'city',
      data: {
        name: 'Brassport',
        kind: 'place',
        description: 'A harbor.',
        metadata: { model3d: { glbUrl: 'https://cdn/city.glb', webGlbUrl: null } },
      },
    },
    { id: 'real', data: { name: 'Real Person', kind: 'likeness', description: '' } },
    { id: 'gone', data: { name: 'Gone', kind: 'thing', description: '', isHidden: true } },
  ];
  const relations = [
    { sourceId: 'hero', targetId: 'city', type: 'located_in' },
    { sourceId: 'hero', targetId: 'real', type: 'related_to' },
  ];
  const genConfig = {
    styleGuide: 'Painterly, warm.',
    loreRules: [{ rule: 'No guns', type: 'DONT' }],
    referenceImageUrls: ['https://cdn/style.png'],
  };

  it('gives the owner full assets: rig, clips, references, voice', () => {
    const m = buildManifest({
      universeId: 'u1',
      universe: { name: 'Brass', creator: '0xowner' },
      access: owner,
      entities,
      relations,
      genConfig,
      now,
    });
    expect(m.entities.map((e) => e.id)).toEqual(['hero', 'city']);
    const hero = m.entities.find((e) => e.id === 'hero')!;
    expect(hero.assets?.model).toMatchObject({
      glbUrl: 'https://cdn/ari-rigged.glb',
      webGlbUrl: 'https://cdn/ari-rigged-web.glb',
      rigged: true,
      rigType: 'biped',
      staticGlbUrl: 'https://cdn/ari-static.glb',
    });
    expect(hero.assets?.model?.animations).toHaveLength(1);
    expect(hero.assets?.references.character).toEqual(['https://cdn/ref1.png']);
    expect(hero.assets?.voiceSampleUrl).toBe('https://cdn/ari.mp3');
    expect(hero.contributors).toEqual([{ uid: '0xart', credit: 'Mina' }]);
    expect(m.style.referenceImageUrls).toEqual(['https://cdn/style.png']);
    expect(m.relations).toEqual([{ sourceId: 'hero', targetId: 'city', type: 'located_in' }]);
  });

  it('never puts URLs or internal keys in fields', () => {
    const m = buildManifest({
      universeId: 'u1',
      universe: {},
      access: owner,
      entities,
      relations,
      genConfig,
    });
    const hero = m.entities.find((e) => e.id === 'hero')!;
    expect(hero.fields).toEqual({ personality: 'Stubborn', age: 23, tags: ['courier'] });
  });

  it('public readers get canon and portraits, but no assets or style refs', () => {
    const m = buildManifest({
      universeId: 'u1',
      universe: {},
      access: reader,
      entities,
      relations,
      genConfig,
    });
    expect(m.entities.every((e) => e.assets === null)).toBe(true);
    expect(m.entities[0].portraitUrl).toBe('https://cdn/ari.png');
    expect(m.style.referenceImageUrls).toEqual([]);
    expect(m.style.loreRules).toEqual([{ rule: 'No guns', type: 'DONT' }]);
  });

  it('version is stable across calls and changes with content', () => {
    const base = { universeId: 'u1', universe: {}, access: owner, relations, genConfig };
    const a = buildManifest({ ...base, entities, now });
    const b = buildManifest({ ...base, entities, now: later });
    expect(a.version).toBe(b.version);
    const changed = buildManifest({
      ...base,
      entities: [{ ...entities[0], data: { ...entities[0].data, description: 'Changed' } }],
    });
    expect(changed.version).not.toBe(a.version);
  });

  it('filters by kind and drops relations that point outside the filter', () => {
    const m = buildManifest({
      universeId: 'u1',
      universe: {},
      access: owner,
      entities,
      relations,
      genConfig,
      kinds: ['place'],
    });
    expect(m.entities.map((e) => e.id)).toEqual(['city']);
    expect(m.relations).toEqual([]);
  });
});

describe('validateSubmitShape', () => {
  const base = { title: 'Ari turnaround', rights: 'original' as const };

  it('needs a file and a target for media', () => {
    expect(() => validateSubmitShape({ ...base, kind: 'image', entityId: 'hero' })).toThrow(
      UniverseApiError
    );
    expect(() => validateSubmitShape({ ...base, kind: 'model', url: 'https://cdn/a.glb' })).toThrow(
      /entityId/
    );
    expect(() =>
      validateSubmitShape({ ...base, kind: 'model', url: 'https://cdn/a.glb', entityId: 'hero' })
    ).not.toThrow();
  });

  it('entity proposals need proposedEntity, file optional', () => {
    expect(() => validateSubmitShape({ ...base, kind: 'entity' })).toThrow(/proposedEntity/);
    expect(() =>
      validateSubmitShape({
        ...base,
        kind: 'entity',
        proposedEntity: { name: 'Mo', kind: 'person', description: 'A smith.' },
      })
    ).not.toThrow();
  });

  it('audio must target an existing entity', () => {
    expect(() =>
      validateSubmitShape({
        ...base,
        kind: 'audio',
        url: 'https://cdn/a.mp3',
        proposedEntity: { name: 'Mo', kind: 'person', description: 'A smith.' },
      })
    ).toThrow(/existing entity/);
  });
});

describe('universeApi router scopes', () => {
  const call = (user: Record<string, unknown> | null) => {
    const root = router({ universeApi: universeApiRouter });
    registerScopedMutations(root);
    return root.createCaller({
      user,
      clientIp: '127.0.0.1',
    } as never).universeApi;
  };
  const wallet = { uid: '0xdev', address: '0xdev' };

  it('rejects anonymous callers', async () => {
    await expect(call(null).manifest({ universeId: 'u1' })).rejects.toBeInstanceOf(TRPCError);
  });

  it('read needs universes.read', async () => {
    await expect(
      call({ ...wallet, apiKeyId: 'k', apiKeyPermissions: ['entities.read'] }).manifest({
        universeId: 'u1',
      })
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('submit needs universes.submit', async () => {
    await expect(
      call({ ...wallet, apiKeyId: 'k', apiKeyPermissions: ['universes.read'] }).submit({
        universeId: 'u1',
        kind: 'entity',
        title: 'x',
        rights: 'original',
        proposedEntity: { name: 'Mo', kind: 'person', description: 'A smith.' },
      })
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('reading one submission needs universes.submit or universes.manage', async () => {
    await expect(
      call({ ...wallet, apiKeyId: 'k', apiKeyPermissions: ['universes.read'] }).getSubmission({
        universeId: 'u1',
        submissionId: 's1',
      })
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it.each(['universes.submit', 'universes.manage'])(
    'a key with %s can list and read submissions',
    async (permission) => {
      const api = call({ ...wallet, apiKeyId: 'k', apiKeyPermissions: [permission] });
      expect(await api.listSubmissions({ universeId: 'sandbox' })).toEqual([]);
      await expect(
        api.getSubmission({ universeId: 'sandbox', submissionId: 'nope' })
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    }
  );

  // Every call here is part of the public API, so an unscoped one is a dead endpoint.
  it('has no procedure that API keys can never call', () => {
    const root = router({ universeApi: universeApiRouter });
    registerScopedMutations(root);
    const key = { apiKeyId: 'k', apiKeyPermissions: ['universes.read'] };
    const refused = Object.keys(root._def.procedures).filter((p) => apiKeyMutationRefusal(key, p));
    expect(refused).toEqual([]);
  });

  it('owner actions need universes.manage', async () => {
    await expect(
      call({ ...wallet, apiKeyId: 'k', apiKeyPermissions: ['universes.submit'] }).setGrant({
        universeId: 'u1',
        grantee: '0xart',
      })
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('a scoped key reaches the universe lookup (NOT_FOUND on the stub DB)', async () => {
    await expect(
      call({ ...wallet, apiKeyId: 'k', apiKeyPermissions: ['universes.read'] }).manifest({
        universeId: 'u1',
      })
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});
