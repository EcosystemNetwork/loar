import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
  talk: vi.fn(),
  branches: vi.fn(),
  start: vi.fn(),
  choose: vi.fn(),
  synthesize: vi.fn(),
}));
vi.mock('@/utils/trpc', () => ({
  trpcClient: {
    showrunner: {
      talk: { mutate: api.talk },
      branches: { query: api.branches },
      startBranch: { mutate: api.start },
      choose: { mutate: api.choose },
      setVoice: { mutate: vi.fn() },
    },
    tts: { synthesize: { mutate: api.synthesize }, listModels: { query: async () => [] } },
  },
}));

import { BranchStory } from './BranchStory';
import { CharacterChat, type Cast } from './CharacterChat';

const spoken: string[] = [];
const play = vi.fn(async () => {});
beforeEach(() => {
  vi.resetAllMocks();
  play.mockResolvedValue(undefined);
  spoken.length = 0;
  vi.stubGlobal('speechSynthesis', {
    speak: (u: { text: string }) => spoken.push(u.text),
    cancel: () => {},
  });
  vi.stubGlobal(
    'SpeechSynthesisUtterance',
    class {
      constructor(public text: string) {}
    }
  );
  vi.stubGlobal(
    'Audio',
    class {
      play = play;
      pause() {}
    }
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const show = (ui: React.ReactNode) =>
  render(<QueryClientProvider client={new QueryClient()}>{ui}</QueryClientProvider>);

const storyPoints = [
  { id: 'start', title: 'Before the first episode' },
  { id: 'ep1', title: 'Low Tide' },
];
const cast: Cast = {
  universeName: 'Orion',
  storyPoints,
  characters: [
    { id: 'mira', name: 'Mira', imageUrl: null, voice: { modelId: 'm', voiceId: 'v' } },
    { id: 'tomas', name: 'Tomas', imageUrl: null, voice: null },
  ],
  canSetVoices: false,
};
const say = (text: string) => {
  fireEvent.change(screen.getByPlaceholderText(/Say something/), { target: { value: text } });
  fireEvent.click(screen.getByLabelText('Send'));
};

it('talks at the chosen moment, sends the conversation back and speaks for free', async () => {
  api.talk.mockResolvedValue({ reply: 'Hello, stranger.' });
  show(<CharacterChat universeId="u1" cast={cast} initialCharacterId="mira" />);
  fireEvent.change(screen.getByLabelText('When in the story'), { target: { value: 'start' } });
  say('Hi');
  await screen.findByText('Hello, stranger.');
  expect(api.talk).toHaveBeenLastCalledWith({
    universeId: 'u1',
    characterId: 'mira',
    at: 'start',
    message: 'Hi',
    history: [],
  });
  expect(spoken).toEqual(['Hello, stranger.']);
  // Paid voices are never used unless the viewer picks them.
  expect(api.synthesize).not.toHaveBeenCalled();

  say('Who are you?');
  await waitFor(() => expect(api.talk).toHaveBeenCalledTimes(2));
  expect(api.talk.mock.calls[1][0].history).toEqual([
    { who: 'visitor', text: 'Hi' },
    { who: 'character', text: 'Hello, stranger.' },
  ]);
  await waitFor(() => expect(spoken).toHaveLength(2));

  // Someone else, or another time, doesn't remember this.
  fireEvent.change(screen.getByLabelText('Character'), { target: { value: 'tomas' } });
  expect(screen.queryByText('Who are you?')).toBeNull();
});

it("uses the character's voice when picked, and the device's if that fails", async () => {
  api.talk.mockResolvedValue({ reply: 'Aye.' });
  api.synthesize.mockResolvedValueOnce({ contentType: 'audio/mpeg', audioBase64: 'AA' });
  api.synthesize.mockRejectedValueOnce(new Error('Not enough credits'));
  show(<CharacterChat universeId="u1" cast={cast} />);
  fireEvent.change(screen.getByLabelText('Voice'), { target: { value: 'character' } });
  say('One');
  await waitFor(() => expect(play).toHaveBeenCalledTimes(1));
  expect(api.synthesize.mock.calls[0][0]).toMatchObject({ modelId: 'm', voiceId: 'v' });
  expect(spoken).toEqual([]);
  say('Two');
  expect((await screen.findByRole('alert')).textContent).toContain('Not enough credits');
  expect(spoken).toEqual(['Aye.']);
});

it('gives the message back when sending fails', async () => {
  api.talk.mockRejectedValue(new Error('hourly limit'));
  show(<CharacterChat universeId="u1" cast={cast} />);
  say('Long question');
  expect((await screen.findByRole('alert')).textContent).toContain('hourly limit');
  expect(screen.getByPlaceholderText<HTMLInputElement>(/Say something/).value).toBe(
    'Long question'
  );
});

it('starts a branch, follows a choice and goes back', async () => {
  const node = (id: string, parentId: string | null, choice: string | null, choices: string[]) => ({
    id,
    parentId,
    choice,
    choices,
    title: `Title ${id}`,
    scene: `Scene ${id}`,
    facts: [],
    check: 'passed',
    depth: parentId ? 1 : 0,
    startPoint: storyPoints[1],
  });
  api.branches.mockResolvedValue([]);
  api.start.mockResolvedValue(node('a', null, null, ['Go left', 'Go right']));
  api.choose.mockResolvedValue(node('b', 'a', 'Go left', []));
  show(<BranchStory universeId="u1" storyPoints={storyPoints} />);
  await waitFor(() =>
    expect(screen.getByText<HTMLButtonElement>('Start here').disabled).toBe(false)
  );
  fireEvent.click(screen.getByText('Start here'));
  fireEvent.click(await screen.findByText('Go left'));
  await screen.findByText('Scene b');
  expect(api.start).toHaveBeenCalledWith({ universeId: 'u1', startPoint: 'ep1' });
  expect(api.choose).toHaveBeenCalledWith({ universeId: 'u1', nodeId: 'a', choice: 'Go left' });
  expect(screen.getByText('Scene a')).toBeTruthy();
  expect(screen.getByText(/The end/)).toBeTruthy();
  fireEvent.click(screen.getByText('Undo last choice'));
  expect(screen.queryByText('Scene b')).toBeNull();
  expect(screen.getByText('Seen')).toBeTruthy();
});
