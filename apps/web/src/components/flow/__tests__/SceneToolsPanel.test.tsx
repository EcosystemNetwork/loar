/** The docked panels have their own tests; this covers how results flow back. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { toast } from 'sonner';

const extend = vi.fn();
vi.mock('@/hooks/useVideoEditing', () => ({
  useVideoEditing: () => ({
    extend,
    models: [],
    getModelsForOperation: () => [],
    isProcessing: false,
    activeOperation: null,
  }),
}));
vi.mock('@/components/editing/DubLipsyncPanel', () => ({ DubLipsyncPanel: () => null }));
vi.mock('@/components/editing/TalkingScenePanel', () => ({ TalkingScenePanel: () => null }));
vi.mock('@/components/editing/InpaintStudio', () => ({
  InpaintStudio: () => null,
  FramePicker: () => <div>frame picker</div>,
}));
vi.mock('@/components/editing/OutpaintStudio', () => ({ OutpaintStudio: () => null }));
vi.mock('@/components/RelightPanel', () => ({ RelightPanel: () => null }));
vi.mock('@/components/voice-studio/CaptionsPanel', () => ({ CaptionsPanel: () => null }));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

import { SceneToolsPanel, type SceneToolsPanelProps } from '../SceneToolsPanel';

const VIDEO = 'https://cdn.test/a.mp4';

function setup(over: Partial<SceneToolsPanelProps> = {}) {
  const props: SceneToolsPanelProps = {
    universeId: 'u',
    eventId: '3',
    title: 'Scene 3',
    videoUrl: VIDEO,
    sceneImageUrl: null,
    results: [],
    generationEnabled: true,
    onResult: vi.fn(),
    onReplaceVideo: vi.fn(),
    onAddAsNextScene: vi.fn(),
    onDismissResult: vi.fn(),
    onClose: vi.fn(),
    ...over,
  };
  return { props, u: userEvent.setup(), ...render(<SceneToolsPanel {...props} />) };
}

async function runExtend(u: ReturnType<typeof userEvent.setup>) {
  await u.click(screen.getByRole('button', { name: 'Extend' }));
  await u.type(screen.getByPlaceholderText(/walks through the door/), 'she runs');
  await u.click(screen.getByRole('button', { name: 'Apply Extend' }));
}

beforeEach(() => vi.clearAllMocks());

describe('SceneToolsPanel', () => {
  it('reports a finished clip to its own scene, even after closing', async () => {
    let finish!: (v: { videoUrl: string }) => void;
    extend.mockReturnValue(new Promise((r) => (finish = r)));
    const { props, u, unmount } = setup();
    await runExtend(u);
    expect(extend).toHaveBeenCalledWith(expect.objectContaining({ videoUrl: VIDEO }));
    unmount();
    finish({ videoUrl: 'https://cdn.test/b.mp4' });
    await waitFor(() =>
      expect(props.onResult).toHaveBeenCalledWith({
        eventId: '3',
        kind: 'video',
        url: 'https://cdn.test/b.mp4',
        label: 'Extend',
      })
    );
    expect(props.onReplaceVideo).not.toHaveBeenCalled();
  });

  it('shows why a tool failed', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    extend.mockRejectedValue(new Error('Not enough credits'));
    const { props, u } = setup();
    await runExtend(u);
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Extend failed', {
        description: 'Not enough credits',
      })
    );
    expect(props.onResult).not.toHaveBeenCalled();
  });

  it('lets the editor choose what happens to a result', async () => {
    const result = { id: 'r', eventId: '3', kind: 'video' as const, url: VIDEO, label: 'Restyle' };
    const { props, u } = setup({ results: [result] });
    await u.click(screen.getByRole('button', { name: /Replace scene video/ }));
    expect(props.onReplaceVideo).toHaveBeenCalledWith(result);
    await u.click(screen.getByRole('button', { name: /Add as next scene/ }));
    expect(props.onAddAsNextScene).toHaveBeenCalledWith(result);
  });

  it('asks for a frame when the scene has no still', async () => {
    const { u } = setup();
    await u.click(screen.getByRole('tab', { name: 'Still' }));
    expect(screen.getByText('frame picker')).toBeInTheDocument();
  });

  it('offers no tools while generation is off', () => {
    setup({ generationEnabled: false });
    expect(screen.queryByRole('tab')).not.toBeInTheDocument();
    expect(screen.getByText(/temporarily disabled/)).toBeInTheDocument();
  });
});
