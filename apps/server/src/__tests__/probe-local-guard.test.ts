import { execFile } from 'child_process';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  extractFramePng,
  localProbeGuard,
  probeAudioChannels,
  probeHasAudio,
  probeVideo,
} from '../services/ffmpeg/probe';

vi.mock('child_process', async () => {
  const { promisify } = await import('node:util');
  const execFile = vi.fn();
  function stdoutFor(cmd: string): string | Buffer {
    return cmd === 'ffmpeg'
      ? Buffer.from([0x89, 0x50, 0x4e, 0x47])
      : '{"streams":[{"width":8,"height":8,"codec_type":"audio","channels":2}],"format":{"duration":"1"}}';
  }
  Object.assign(execFile, {
    [promisify.custom]: (cmd: string, args: string[], opts?: unknown) => {
      execFile(cmd, args, opts);
      return Promise.resolve({ stdout: stdoutFor(cmd), stderr: '' });
    },
  });
  return { execFile };
});

describe('local ffprobe guard', () => {
  beforeEach(() => {
    vi.mocked(execFile).mockClear();
  });

  it('allows only the local file protocol and a non-playlist demuxer list', async () => {
    const path = '/tmp/clip.mp4';
    await probeVideo(path);
    await extractFramePng(path, 0);
    await probeHasAudio(path);
    await probeAudioChannels(path);

    const calls = vi.mocked(execFile).mock.calls;
    expect(calls).toHaveLength(4);
    const guard = localProbeGuard();
    for (const call of calls) {
      const args = call[1] as string[];
      const at = args.indexOf('-protocol_whitelist');
      expect(args.slice(at, at + guard.length)).toEqual(guard);
      expect(at).toBeGreaterThanOrEqual(0);
      expect(at).toBeLessThan(args.indexOf(path));
      expect(args).not.toContain('concat');
      expect(guard.join(' ')).not.toContain('hls');
    }
  });
});
