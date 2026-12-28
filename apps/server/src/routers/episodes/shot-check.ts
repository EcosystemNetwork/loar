/**
 * Showrunner shot check: review a finished take, and optionally shoot the scene
 * again with a corrected prompt. Every reshoot is another paid video.
 */
import type { ShotReview } from '../../services/showrunner';

export interface Take {
  videoUrl: string;
  generationId: string;
  modelId: string;
  lastFrameUrl: string | null;
}

export interface ShotCheck {
  /** `unavailable`: the check itself couldn't run, so the take is unreviewed. */
  status: 'checking' | 'reshooting' | 'passed' | 'problems' | 'unavailable';
  problems: string[];
  /** Extra takes attempted, including any that failed to generate. */
  reshoots: number;
}

export async function pickBestTake(opts: {
  first: Take;
  maxReshoots: number;
  /** Null when the check can't run. */
  review: (take: Take) => Promise<ShotReview | null>;
  /** Null when the new take couldn't be generated; throws only to stop the job. */
  reshoot: (prompt: string, attempt: number) => Promise<Take | null>;
  /** The user asked to stop or skip, so don't spend on another take. */
  shouldStop: () => Promise<boolean>;
  onProgress: (check: ShotCheck) => Promise<void>;
}): Promise<{ take: Take; check: ShotCheck }> {
  let reshoots = 0;
  await opts.onProgress({ status: 'checking', problems: [], reshoots });
  let latest = await opts.review(opts.first);
  if (!latest) {
    return { take: opts.first, check: { status: 'unavailable', problems: [], reshoots } };
  }
  let best = { take: opts.first, review: latest };

  while (
    latest &&
    latest.problems.length > 0 &&
    latest.revisedPrompt &&
    reshoots < opts.maxReshoots &&
    !(await opts.shouldStop())
  ) {
    reshoots++;
    await opts.onProgress({ status: 'reshooting', problems: latest.problems, reshoots });
    const take = await opts.reshoot(latest.revisedPrompt, reshoots);
    if (!take) break;
    await opts.onProgress({ status: 'checking', problems: [], reshoots });
    latest = await opts.review(take);
    if (latest && (latest.problems.length === 0 || latest.score > best.review.score)) {
      best = { take, review: latest };
    }
  }

  const { problems } = best.review;
  return {
    take: best.take,
    check: { status: problems.length === 0 ? 'passed' : 'problems', problems, reshoots },
  };
}
