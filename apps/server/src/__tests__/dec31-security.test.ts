/**
 * Regression coverage for the Dec 31 access-control, upload, SSRF, and
 * transcription-billing fixes. Harmless fixtures only.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mem = vi.hoisted(() => ({ store: new Map<string, any>() }));
vi.mock('../lib/firebase', async () =>
  (await import('./_memory-firestore')).memoryFirebase(mem.store)
);
vi.unmock('../lib/universe-admin');

const OWNER = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const OTHER = '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';

beforeEach(() => mem.store.clear());

describe('ephemeral rehost hosts', () => {
  it('matches provider hosts by suffix and rejects lookalike hosts', async () => {
    const { isEphemeralUrl } = await import('../lib/rehost-ephemeral');
    expect(isEphemeralUrl('https://v3.fal.media/files/a.png')).toBe(true);
    expect(isEphemeralUrl('https://fal.media.attacker.tld/payload.jpg')).toBe(false);
    expect(isEphemeralUrl('https://evil-volces.com/a.png')).toBe(false);
    expect(isEphemeralUrl('http://v3.fal.media/files/a.png')).toBe(false);
    expect(isEphemeralUrl('https://tripo-data.rg1.data.tripo3d.ai/model.glb')).toBe(true);
  });

  it('scans rehosted bytes before they are stored', async () => {
    const uploadFromUrl = vi.fn(async (_url, _file, _uid, opts) => {
      await opts.beforeStore(Buffer.from('not-an-image'), 'image/png');
      return { contentHash: 'h', uploads: [{ url: 'https://gateway.pinata.cloud/ipfs/x' }] };
    });
    const scan = vi.fn(async () => ({ configured: true, match: true, vendor: 'test' }));
    vi.doMock('../services/storage', () => ({
      getStorageManager: () => ({ uploadFromUrl }),
    }));
    vi.doMock('../services/fingerprint/csam-providers', () => ({
      scanForCsamStrict: scan,
      csamScannerConfigured: () => true,
    }));
    const { rehostEphemeralUrl } = await import('../lib/rehost-ephemeral');
    const result = await rehostEphemeralUrl(
      'https://v3.fal.media/files/a.png',
      'entity.png',
      OWNER
    );
    expect(scan).toHaveBeenCalled();
    expect(result.rehosted).toBe(false);
  });
});

describe("private Creator's Room", () => {
  it('does not give a stranger holder access to a private open universe', async () => {
    mem.store.set(`cinematicUniverses/fun_private`, {
      creator: OWNER,
      isPrivate: true,
      accessModel: 'open',
    });
    const { resolveAccessLevel } = await import('../routers/privateSection/privateSection.access');
    await expect(resolveAccessLevel('fun_private', OTHER)).resolves.toBe('none');
    await expect(resolveAccessLevel('fun_private', OWNER)).resolves.toBe('admin');
  });
});

describe('marketplace listing ownership and checkout', () => {
  it("refuses to list someone else's content and refuses purchase", async () => {
    mem.store.set('content/clip-1', {
      creatorUid: OWNER,
      contentStatus: 'active',
    });
    mem.store.set(`userCredits/${OTHER}`, { balance: 500 });
    const { createAuthCaller } = await import('./helpers');
    const stranger = createAuthCaller({ uid: OTHER, address: OTHER });
    await expect(
      stranger.listings.create({
        productType: 'EPISODE_NFT',
        assetRef: 'clip-1',
        title: 'Not mine',
        price: '10',
        publishImmediately: true,
      })
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });

    mem.store.set('listings/sale-1', {
      status: 'ACTIVE',
      rightsLane: 'original',
      currency: 'CREDITS',
      price: '10',
      supply: 0,
      sold: 0,
      sellerUid: OWNER,
    });
    await expect(stranger.listings.purchase({ listingId: 'sale-1', quantity: 1 })).rejects.toThrow(
      /unavailable/
    );
    expect(mem.store.get(`userCredits/${OTHER}`)?.balance).toBe(500);
  });
});

describe('outbound media guard', () => {
  it('allows LOAR and provider hosts and rejects private or lookalike URLs', async () => {
    const { isAllowedOutboundUrl } = await import('../lib/outbound-url');
    expect(isAllowedOutboundUrl('https://gateway.pinata.cloud/ipfs/Qm')).toBe(true);
    expect(isAllowedOutboundUrl('https://v3.fal.media/files/a.glb')).toBe(true);
    expect(isAllowedOutboundUrl('https://fal.media.attacker.tld/a.glb')).toBe(false);
    expect(isAllowedOutboundUrl('https://169.254.169.254/latest/meta-data/')).toBe(false);
    expect(isAllowedOutboundUrl('http://gateway.pinata.cloud/ipfs/Qm')).toBe(false);
  });

  it('allows our own domains and the configured media gateway', async () => {
    const { isAllowedOutboundUrl } = await import('../lib/outbound-url');
    expect(isAllowedOutboundUrl('https://media.loar.fun/ipfs/Qm')).toBe(true);
    expect(isAllowedOutboundUrl('https://notloar.fun/ipfs/Qm')).toBe(false);
    expect(isAllowedOutboundUrl('https://media.example.com/ipfs/Qm')).toBe(false);
    vi.stubEnv('PINATA_GATEWAY_URL', 'https://media.example.com');
    try {
      expect(isAllowedOutboundUrl('https://media.example.com/ipfs/Qm')).toBe(true);
      expect(isAllowedOutboundUrl('http://media.example.com/ipfs/Qm')).toBe(false);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe('HLS download guard', () => {
  it('does not hand a private https URL to ffmpeg', async () => {
    const exec = vi.fn();
    vi.doMock('child_process', () => ({ execFile: exec }));
    const { transcodeToHls } = await import('../services/video-transcode');
    await expect(
      transcodeToHls('https://169.254.169.254/latest/meta-data/', 'poc')
    ).resolves.toBeNull();
    expect(exec).not.toHaveBeenCalled();
  });
});

describe('transcription duration', () => {
  it('measures a real clip instead of assuming one minute', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dur-'));
    const path = join(dir, 'clip.wav');
    execFileSync('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'sine=f=440:d=2', path]);
    const audioBase64 = readFileSync(path).toString('base64');
    rmSync(dir, { recursive: true, force: true });
    const { measureTranscriptionMinutes } = await import('../services/voice-transcribe');
    const minutes = await measureTranscriptionMinutes({ audioBase64, mimeType: 'audio/wav' });
    expect(minutes).toBeGreaterThan(0.02);
    expect(minutes).toBeLessThan(0.1);
  });
});
