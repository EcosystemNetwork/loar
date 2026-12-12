import { describe, expect, it } from 'vitest';
import { router } from '../../lib/trpc';
import { universeApiRouter } from '../../routers/universeApi/universeApi.routes';
import { DEFAULT_SETTINGS, decideAccess, type AccessFacts } from './access';
import { buildManifest } from './manifest';
import {
  COVERED_KINDS,
  DEFAULT_GRANT_TERMS,
  buildLicenseBlock,
  computeTermsId,
  parseTerms,
  summarizeTerms,
  termsFor,
} from './terms';

const now = new Date('2026-12-12T00:00:00Z');

function access(over: Partial<AccessFacts> = {}) {
  return decideAccess({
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
  });
}

const liveGrant = (terms?: unknown) => ({
  status: 'active',
  permissions: ['read'],
  expiresAt: null,
  terms,
});

describe('termsFor', () => {
  it('owner and team have no API terms', () => {
    for (const level of ['owner', 'team', 'none'] as const) {
      expect(
        termsFor({ level, universe: {}, publicAssets: false, grant: null, license: null })
      ).toBeNull();
    }
  });

  it('a grant with no terms gets the conservative defaults', () => {
    const t = termsFor({
      level: 'grant',
      universe: {},
      publicAssets: false,
      grant: liveGrant(),
      license: null,
    });
    expect(t).toEqual(DEFAULT_GRANT_TERMS);
    expect(t?.commercial).toBe(false);
    expect(t?.attribution).toBe('required');
  });

  it('owner-set grant terms win, and bad values fall back', () => {
    const t = termsFor({
      level: 'grant',
      universe: {},
      publicAssets: false,
      grant: liveGrant({
        commercial: true,
        royaltyBps: 500,
        covers: ['models', 'bogus'],
        derivatives: 'x',
      }),
      license: null,
    });
    expect(t).toMatchObject({
      commercial: true,
      royaltyBps: 500,
      covers: ['models'],
      derivatives: true,
    });
  });

  it('a license uses the terms frozen on the deal, with commercial defaults', () => {
    const base = { level: 'license' as const, universe: {}, publicAssets: false, grant: null };
    const frozen = termsFor({
      ...base,
      license: {
        dealType: 'LICENSE',
        endTime: null,
        terms: { royaltyBps: 750, derivatives: false },
      },
    });
    expect(frozen).toMatchObject({ commercial: true, derivatives: false, royaltyBps: 750 });
    const bare = termsFor({ ...base, license: { dealType: 'BUY', endTime: null } });
    expect(bare).toMatchObject({ commercial: true, derivatives: true, royaltyBps: 0 });
    expect(bare?.covers).toEqual([...COVERED_KINDS]);
  });

  it('public readers get reference-only terms unless the owner sets public terms', () => {
    const base = { level: 'public' as const, grant: null, license: null };
    const t = termsFor({ ...base, universe: {}, publicAssets: false });
    expect(t).toMatchObject({ commercial: false, derivatives: false, covers: ['lore', 'images'] });
    const open = termsFor({
      ...base,
      publicAssets: true,
      universe: { gameApi: { publicTerms: { commercial: true, royaltyBps: 1000 } } },
    });
    expect(open).toMatchObject({ commercial: true, royaltyBps: 1000, derivatives: false });
    expect(open?.covers).toEqual([...COVERED_KINDS]);
  });
});

describe('computeTermsId', () => {
  it('is stable for the same terms and changes when any term changes', () => {
    const a = computeTermsId('u1', 'grant', DEFAULT_GRANT_TERMS);
    expect(a).toMatch(/^trm_[0-9a-f]{20}$/);
    expect(computeTermsId('u1', 'grant', { ...DEFAULT_GRANT_TERMS })).toBe(a);
    expect(computeTermsId('u1', 'grant', { ...DEFAULT_GRANT_TERMS, royaltyBps: 1 })).not.toBe(a);
    expect(computeTermsId('u1', 'license', DEFAULT_GRANT_TERMS)).not.toBe(a);
    expect(computeTermsId('u2', 'grant', DEFAULT_GRANT_TERMS)).not.toBe(a);
  });
});

describe('summarizeTerms', () => {
  it('reads as one sentence', () => {
    expect(summarizeTerms({ ...DEFAULT_GRANT_TERMS, commercial: true, royaltyBps: 250 })).toBe(
      'Commercial use allowed; changes and adaptations allowed; 2.50% royalty on revenue; credit required. Covers: lore, images, models, animations, audio.'
    );
  });
});

describe('license block and manifest', () => {
  const grantAccess = access({ isPrivate: true, grant: liveGrant() });
  const entities = [
    {
      id: 'hero',
      data: {
        name: 'Ari',
        kind: 'person',
        description: '',
        imageUrl: 'https://cdn/ari.png',
        metadata: { model3d: { glbUrl: 'https://cdn/ari.glb' } },
      },
    },
  ];
  const manifestFor = (acceptedAt: Date | null) => {
    const license = buildLicenseBlock({
      universeId: 'u1',
      access: grantAccess,
      terms: DEFAULT_GRANT_TERMS,
      acceptedAt,
    });
    return buildManifest({
      universeId: 'u1',
      universe: {},
      access: grantAccess,
      entities,
      relations: [],
      genConfig: null,
      license,
    });
  };

  it('withholds assets until the terms are accepted, but still shows canon', () => {
    const m = manifestFor(null);
    expect(m.license).toMatchObject({
      acceptRequired: true,
      accepted: false,
      assetsWithheld: true,
    });
    expect(m.entities[0].assets).toBeNull();
    expect(m.entities[0].portraitUrl).toBe('https://cdn/ari.png');
  });

  it('includes assets once accepted, and the version changes', () => {
    const before = manifestFor(null);
    const after = manifestFor(now);
    expect(after.license).toMatchObject({ accepted: true, assetsWithheld: false });
    expect(after.entities[0].assets?.model?.glbUrl).toBe('https://cdn/ari.glb');
    expect(after.version).not.toBe(before.version);
  });

  it('owners need no acceptance', () => {
    const block = buildLicenseBlock({
      universeId: 'u1',
      access: access({ isAdmin: true }),
      terms: null,
      acceptedAt: null,
    });
    expect(block).toMatchObject({ basis: 'owner', acceptRequired: false, assetsWithheld: false });
  });

  it('parseTerms keeps an explicit null credit line', () => {
    const t = parseTerms(
      { attributionText: null },
      { ...DEFAULT_GRANT_TERMS, attributionText: 'x' }
    );
    expect(t.attributionText).toBeNull();
  });
});

describe('acceptTerms', () => {
  const call = (perms: string[]) =>
    router({ universeApi: universeApiRouter }).createCaller({
      user: { uid: '0xdev', address: '0xdev', apiKeyId: 'k', apiKeyPermissions: perms },
      clientIp: '127.0.0.1',
    } as never).universeApi;

  it('needs universes.read', async () => {
    await expect(
      call(['universes.submit']).acceptTerms({ universeId: 'u1', termsId: 'trm_x' })
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('listAcceptances needs universes.manage', async () => {
    await expect(
      call(['universes.read']).listAcceptances({ universeId: 'u1' })
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
});
