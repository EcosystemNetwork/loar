import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';

const status = vi.fn();
vi.mock('@/utils/trpc', () => ({
  trpcClient: { multilingualDub: { status: { mutate: (i: unknown) => status(i) } } },
}));
import { useDubTracks, type DubTrack } from '../useDubTracks';

const job: DubTrack = { langCode: 'es', jobId: 'j1', status: 'queued', sceneId: '3' };

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  status.mockReset();
});
afterEach(() => vi.useRealTimers());

it('reports a finished dub once, and stops asking', async () => {
  status
    .mockResolvedValueOnce({ status: 'dubbing' })
    .mockResolvedValue({ status: 'complete', outputVideoUrl: 'https://x/es.mp4' });
  const onSettled = vi.fn();
  const { result } = renderHook(() => useDubTracks({ onSettled }));
  act(() => result.current.setTracks(() => [job]));
  await act(() => vi.advanceTimersByTimeAsync(60_000));
  expect(onSettled).toHaveBeenCalledOnce();
  expect(onSettled.mock.calls[0][0]).toMatchObject({ sceneId: '3', status: 'complete' });
  expect(status).toHaveBeenCalledTimes(2);
});

it('picks a running dub up again after a reload', async () => {
  status.mockResolvedValue({ status: 'complete' });
  const first = renderHook(() => useDubTracks({ storageKey: 'k' }));
  act(() => first.result.current.setTracks(() => [{ ...job, startedAt: Date.now() }]));
  first.unmount();
  const onSettled = vi.fn();
  renderHook(() => useDubTracks({ storageKey: 'k', onSettled }));
  await act(() => vi.advanceTimersByTimeAsync(7_000));
  expect(onSettled).toHaveBeenCalledOnce();
});

it('does not carry jobs into another universe', () => {
  const { result, rerender } = renderHook(({ k }) => useDubTracks({ storageKey: k }), {
    initialProps: { k: 'a' },
  });
  act(() => result.current.setTracks(() => [{ ...job, startedAt: Date.now() }]));
  rerender({ k: 'b' });
  expect(result.current.tracks).toEqual([]);
  expect(JSON.parse(localStorage.getItem('b') ?? '[]')).toEqual([]);
  rerender({ k: 'a' });
  expect(result.current.tracks).toHaveLength(1);
});
