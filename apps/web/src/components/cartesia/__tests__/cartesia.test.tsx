import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const m = vi.hoisted(() => ({
  flags: vi.fn(),
  talk: vi.fn(),
  clone: vi.fn(),
  assign: vi.fn(),
  setPronunciation: vi.fn(),
}));
vi.mock('@/utils/trpc', () => ({
  SERVER_URL: '',
  trpcClient: {
    credits: { getFeatureFlags: { query: m.flags } },
    voice: {
      listVoices: { query: async () => [{ id: 'voice-1', name: 'Dan', gender: 'male' }] },
    },
    sceneAudio: { assignCartesiaVoice: { mutate: m.assign } },
    cartesia: {
      talk: { mutate: m.talk },
      cloneVoice: { mutate: m.clone },
      accents: { query: async () => [] },
      pronunciations: { query: async () => [{ text: 'kael', sayAs: 'kale' }] },
      setPronunciation: { mutate: m.setPronunciation },
    },
  },
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { CartesiaStudio } from '../CartesiaStudio';
import { CharacterVoiceTools } from '../CharacterVoiceTools';

const enable = (...on: string[]) =>
  m.flags.mockResolvedValue({ cartesia: Object.fromEntries(on.map((f) => [f, true])) });
const show = (ui: React.ReactNode) =>
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      {ui}
    </QueryClientProvider>
  );
const tools = (over = {}) => (
  <CharacterVoiceTools
    entityId="e1"
    entityName="Kael"
    entityKind="person"
    universeId="uni"
    isOwner
    signedIn
    {...over}
  />
);

beforeEach(() => {
  vi.clearAllMocks();
  URL.createObjectURL = vi.fn(() => 'blob:x');
  URL.revokeObjectURL = vi.fn();
});

describe('CharacterVoiceTools', () => {
  it('shows nothing while the switches are off', async () => {
    enable();
    const { container } = show(tools());
    await waitFor(() => expect(m.flags).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });

  it('gives visitors only the chat, and only on characters', async () => {
    enable('sceneVoices', 'pronunciation', 'characterChat');
    const { unmount } = show(tools({ isOwner: false }));
    expect(await screen.findByText('Talk to Kael')).toBeInTheDocument();
    expect(screen.queryByText('Cartesia voice')).toBeNull();
    unmount();
    const { container } = show(tools({ entityKind: 'place' }));
    expect(container).toBeEmptyDOMElement();
  });

  it('sends the conversation so far with each message', async () => {
    enable('characterChat');
    m.talk.mockImplementation(async ({ message }) => ({
      heard: message,
      reply: `re: ${message}`,
      audioBase64: 'YQ==',
      contentType: 'audio/mpeg',
    }));
    show(tools());
    const box = await screen.findByLabelText('Message to Kael');
    await userEvent.type(box, 'one{Enter}');
    await screen.findByText('re: one');
    await userEvent.type(box, 'two{Enter}');
    await screen.findByText('re: two');
    expect(m.talk.mock.calls[1][0].history).toEqual([
      { role: 'user', content: 'one' },
      { role: 'assistant', content: 're: one' },
    ]);
  });

  it('loads the saved pronunciation and saves a change', async () => {
    enable('pronunciation');
    m.setPronunciation.mockResolvedValue([{ text: 'Kael', sayAs: 'kyle' }]);
    show(tools());
    const box = await screen.findByLabelText('How to say Kael');
    await waitFor(() => expect(box).toHaveValue('kale'));
    await userEvent.clear(box);
    await userEvent.type(box, 'kyle');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(m.setPronunciation).toHaveBeenCalledWith({
      universeId: 'uni',
      text: 'Kael',
      sayAs: 'kyle',
    });
  });

  it('assigns a picked voice to the character', async () => {
    enable('sceneVoices');
    m.assign.mockResolvedValue({});
    show(tools());
    await screen.findByRole('option', { name: 'Dan' });
    await userEvent.selectOptions(screen.getByLabelText('Cartesia voice for Kael'), 'voice-1');
    await userEvent.click(screen.getByRole('button', { name: 'Use this voice' }));
    expect(m.assign.mock.calls[0][0]).toMatchObject({ castMemberId: 'e1', voiceId: 'voice-1' });
  });
});

describe('CartesiaStudio', () => {
  it('shows only the tools that are on, and needs consent to clone', async () => {
    enable('cloning');
    m.clone.mockResolvedValue({ id: 'v', name: 'Me' });
    show(<CartesiaStudio />);
    const button = await screen.findByRole('button', { name: 'Clone voice' });
    expect(screen.queryByText('Change an accent')).toBeNull();
    expect(screen.queryByText('Fix part of a recording')).toBeNull();
    await userEvent.upload(
      screen.getByLabelText('Recording'),
      new File(['abc'], 'me.wav', { type: 'audio/wav' })
    );
    await userEvent.type(screen.getByLabelText('Voice name'), 'Me');
    expect(button).toBeDisabled();
    await userEvent.click(screen.getByRole('checkbox'));
    await userEvent.click(button);
    await waitFor(() =>
      expect(m.clone).toHaveBeenCalledWith({
        name: 'Me',
        audioBase64: 'YWJj',
        mimeType: 'audio/wav',
        voiceConsent: true,
      })
    );
  });
});
