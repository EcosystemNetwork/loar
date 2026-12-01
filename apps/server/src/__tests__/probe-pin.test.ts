import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../lib/url-validator', () => ({
  validateUploadUrl: vi.fn(async (url: string) => new URL(url)),
  safeFetch: vi.fn(async () => new Response('video')),
  readResponseCapped: vi.fn(async () => Buffer.from('video-bytes')),
}));

describe('ffprobe input pinning', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it('downloads a remote URL and probes a local path', async () => {
    const { materializeProbeInput } = await import('../services/ffmpeg/probe');
    const { safeFetch } = await import('../lib/url-validator');
    const materialized = await materializeProbeInput('https://attacker.example/rebind.mp4');
    expect(materialized.localPath.startsWith('/')).toBe(true);
    expect(materialized.localPath).not.toContain('attacker.example');
    expect(safeFetch).toHaveBeenCalledWith('https://attacker.example/rebind.mp4');
    await materialized.cleanup();
  });
});
