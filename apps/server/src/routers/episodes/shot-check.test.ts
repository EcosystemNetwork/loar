import { describe, expect, it, vi } from 'vitest';
import type { ShotReview } from '../../services/showrunner';
import { pickBestTake, type Take } from './shot-check';

const take = (id: string): Take => ({
  videoUrl: `https://cdn.test/${id}.mp4`,
  generationId: id,
  modelId: 'm',
  lastFrameUrl: null,
});
const bad = (score: number): ShotReview => ({
  score,
  problems: [`wrong at ${score}`],
  revisedPrompt: `fix ${score}`,
});
const good: ShotReview = { score: 95, problems: [], revisedPrompt: '' };

function run(
  reviews: (ShotReview | null)[],
  {
    maxReshoots = 2,
    reshoot = vi.fn(async (_p: string, n: number) => take(`t${n}`)),
    stop = false,
  }: {
    maxReshoots?: number;
    reshoot?: any;
    stop?: boolean;
  } = {}
) {
  const result = pickBestTake({
    first: take('t0'),
    maxReshoots,
    review: async () => reviews.shift() ?? null,
    reshoot,
    shouldStop: async () => stop,
    onProgress: async () => {},
  });
  return { result, reshoot };
}

describe('pickBestTake', () => {
  it('keeps a good first take without spending on another', async () => {
    const { result, reshoot } = run([good]);
    expect(await result).toMatchObject({
      take: { generationId: 't0' },
      check: { status: 'passed' },
    });
    expect(reshoot).not.toHaveBeenCalled();
  });

  it('reshoots with the corrected prompt until the shot passes', async () => {
    const { result, reshoot } = run([bad(30), good]);
    expect(await result).toMatchObject({
      take: { generationId: 't1' },
      check: { status: 'passed', reshoots: 1 },
    });
    expect(reshoot).toHaveBeenCalledWith('fix 30', 1);
  });

  it('stops at the limit and keeps the best take, not the last', async () => {
    const { result, reshoot } = run([bad(30), bad(60), bad(40), good]);
    expect(await result).toMatchObject({
      take: { generationId: 't1' },
      check: { status: 'problems', problems: ['wrong at 60'], reshoots: 2 },
    });
    expect(reshoot).toHaveBeenCalledTimes(2);
  });

  it('never reshoots when only checking, or once the user asks to stop', async () => {
    for (const opts of [{ maxReshoots: 0 }, { stop: true }]) {
      const { result, reshoot } = run([bad(30)], opts);
      expect((await result).check).toMatchObject({ status: 'problems', reshoots: 0 });
      expect(reshoot).not.toHaveBeenCalled();
    }
  });

  it('keeps the first take when the check or the reshoot fails', async () => {
    expect((await run([null]).result).check.status).toBe('unavailable');
    const failed = await run([bad(30)], { reshoot: vi.fn(async () => null) }).result;
    expect(failed).toMatchObject({ take: { generationId: 't0' }, check: { status: 'problems' } });
  });
});
