/**
 * ffmpeg blind SSRF (Wave 2, Medium/High): sceneControls.applyVfx and
 * editing.extend passed caller URLs straight to `ffmpeg -i`. Media is now
 * downloaded server-side (allowlisted https host, every resolved IP public,
 * pinned connection, no redirects, size cap) and ffmpeg reads a local file.
 */
import { existsSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const dnsState = vi.hoisted(() => ({ v4: ['34.1.2.3'] as string[], v6: [] as string[] }));
vi.mock('dns/promises', () => ({
  default: {
    resolve4: vi.fn(async () => dnsState.v4),
    resolve6: vi.fn(async () => dnsState.v6),
  },
}));

const fetchSpy = vi.hoisted(() => ({ calls: [] as Array<{ url: string; init: any }> }));
vi.stubGlobal(
  'fetch',
  vi.fn(async (url: string, init: any) => {
    fetchSpy.calls.push({ url: String(url), init });
    return new Response(new Uint8Array(2048), { status: 200 });
  })
);

import {
  assertFfmpegMediaUrl,
  downloadMediaForFfmpeg,
  FFMPEG_LOCAL_INPUT_ARGS,
} from '../lib/ffmpeg-input';
import { createAuthCaller } from './helpers';

const GOOD = 'https://storage.googleapis.com/loar-media/clip.mp4';

beforeEach(() => {
  dnsState.v4 = ['34.1.2.3'];
  dnsState.v6 = [];
  fetchSpy.calls = [];
});

describe('assertFfmpegMediaUrl', () => {
  it.each([
    ['http://storage.googleapis.com/x.mp4', /https/],
    ['file:///etc/passwd', /https/],
    ['https://169.254.169.254/latest/meta-data', /not allowed/],
    ['https://attacker.example/redirect.m3u8', /not allowed/],
    ['https://user:pw@storage.googleapis.com/x.mp4', /credentials/],
    ['not a url', /Invalid/],
  ])('rejects %s', (url, msg) => {
    expect(() => assertFfmpegMediaUrl(url)).toThrow(msg);
  });

  it('accepts an allowlisted https media URL', () => {
    expect(assertFfmpegMediaUrl(GOOD).hostname).toBe('storage.googleapis.com');
  });

  it('only lets ffmpeg open local files', () => {
    expect(FFMPEG_LOCAL_INPUT_ARGS).toEqual(['-protocol_whitelist', 'file']);
  });
});

describe('downloadMediaForFfmpeg', () => {
  it('refuses an allowlisted host that resolves to a private / metadata address', async () => {
    for (const ip of ['127.0.0.1', '10.0.0.5', '169.254.169.254', '100.100.1.1']) {
      dnsState.v4 = [ip];
      await expect(downloadMediaForFfmpeg(GOOD)).rejects.toThrow(/private address/);
    }
    dnsState.v4 = ['34.1.2.3'];
    dnsState.v6 = ['fd00::1'];
    await expect(downloadMediaForFfmpeg(GOOD)).rejects.toThrow(/private address/);
    expect(fetchSpy.calls).toHaveLength(0);
  });

  it('downloads to a local temp file with redirects disabled', async () => {
    const { path, cleanup } = await downloadMediaForFfmpeg(GOOD, { ext: '.mp4' });
    expect(fetchSpy.calls[0].init.redirect).toBe('error');
    expect(fetchSpy.calls[0].init.dispatcher).toBeDefined(); // IP-pinned
    expect(path.startsWith('/')).toBe(true);
    expect(existsSync(path)).toBe(true);
    await cleanup();
    expect(existsSync(path)).toBe(false);
  });

  it('enforces the byte cap', async () => {
    await expect(downloadMediaForFfmpeg(GOOD, { maxBytes: 100 })).rejects.toThrow(/exceeds/);
  });
});

describe('route-level rejection', () => {
  it('sceneControls.applyVfx rejects a non-allowlisted URL before queuing a job', async () => {
    await expect(
      createAuthCaller().sceneControls.applyVfx({
        videoUrl: 'https://attacker.example/x.mp4',
        presets: ['film_grain'],
      })
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(fetchSpy.calls).toHaveLength(0);
  });
});
