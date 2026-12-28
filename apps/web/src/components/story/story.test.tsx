import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
  talk: vi.fn(),
  branches: vi.fn(),
  start: vi.fn(),
  choose: vi.fn(),
  synthesize: vi.fn(),
  setVoice: vi.fn(),
  npcSettings: vi.fn(),
  setNpc: vi.fn(),
  hear: vi.fn(),
}));
vi.mock('@/utils/trpc', () => ({
  trpcClient: {
    showrunner: {
      talk: { mutate: api.talk },
      branches: { query: api.branches },
      startBranch: { mutate: api.start },
      choose: { mutate: api.choose },
      setVoice: { mutate: api.setVoice },
      npcSettings: { query: api.npcSettings },
      npcUsage: {
        query: async () => ({ month: '2026-12', calls: { tomas: 1200 }, developers: 2 }),
      },
      setNpc: { mutate: api.setNpc },
    },
    voice: {
      hear: { mutate: api.hear },
      listenOptions: {
        query: async () => [
          { modelId: 'dg', provider: 'deepgram', name: 'Deepgram', usable: false },
          { modelId: 'el', provider: 'elevenlabs', name: 'ElevenLabs', usable: true },
        ],
      },
    },
    tts: {
      synthesize: { mutate: api.synthesize },
      listModels: {
        query: async () => [
          {
            id: 'm',
            provider: 'deepgram',
            displayName: 'M',
            forNpcs: true,
            voices: [
              { id: 'v', name: 'V' },
              { id: 'w', name: 'W' },
            ],
          },
          {
            id: 'other',
            provider: 'google',
            displayName: 'Other',
            forNpcs: false,
            voices: [{ id: 'x', name: 'X' }],
          },
        ],
      },
    },
  },
}));

import { BranchStory } from './BranchStory';
import { CharacterChat, type Cast } from './CharacterChat';
import { NpcSettings } from './NpcSettings';

const spoken: string[] = [];
let voices: object[] = [];
let played = '';
const play = vi.fn(async () => {});
beforeEach(() => {
  vi.resetAllMocks();
  play.mockResolvedValue(undefined);
  spoken.length = 0;
  vi.stubGlobal('speechSynthesis', {
    speak: (u: { text: string }) => spoken.push(u.text),
    cancel: () => {},
    getVoices: () => voices,
    addEventListener: () => {},
  });
  voices = [{}];
  vi.stubGlobal(
    'SpeechSynthesisUtterance',
    class {
      constructor(public text: string) {}
    }
  );
  vi.stubGlobal(
    'Audio',
    class {
      constructor(src: string) {
        played = src;
      }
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
    {
      id: 'mira',
      name: 'Mira',
      imageUrl: null,
      voice: { modelId: 'm', voiceId: 'v' },
      greeting: '',
    },
    { id: 'tomas', name: 'Tomas', imageUrl: null, voice: null, greeting: 'Halt!' },
  ],
  canTalk: true,
  canEditNpcs: false,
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
  // The site's content security policy blocks data: audio.
  expect(played).toMatch(/^blob:/);
  expect(spoken).toEqual([]);
  say('Two');
  expect((await screen.findByRole('alert')).textContent).toContain('Not enough credits');
  expect(spoken).toEqual(['Aye.']);
});

it('says so when the browser has no voice, instead of staying silent', async () => {
  voices = [];
  api.talk.mockResolvedValue({ reply: 'Aye.' });
  show(<CharacterChat universeId="u1" cast={cast} />);
  say('One');
  expect((await screen.findByRole('alert', {}, { timeout: 3_000 })).textContent).toContain(
    'no voice of its own'
  );
  expect(spoken).toEqual([]);
});

it('sends what is said, recording it when the browser cannot recognize speech', async () => {
  let level = 0;
  const stopTrack = vi.fn();
  // Has the API, but the service behind it is blocked.
  vi.stubGlobal(
    'SpeechRecognition',
    class {
      onerror = (_: { error: string }) => {};
      onend = () => {};
      start() {
        setTimeout(() => (this.onerror({ error: 'network' }), this.onend()));
      }
      abort() {}
    }
  );
  vi.stubGlobal(
    'MediaRecorder',
    class {
      static isTypeSupported = () => true;
      state = 'inactive';
      mimeType = 'audio/webm;codecs=opus';
      ondataavailable = (_: { data: Blob }) => {};
      onstop = () => {};
      start() {
        this.state = 'recording';
      }
      stop() {
        this.state = 'inactive';
        this.ondataavailable({ data: new Blob(['sound']) });
        this.onstop();
      }
    }
  );
  vi.stubGlobal(
    'AudioContext',
    class {
      createAnalyser = () => ({
        fftSize: 0,
        getFloatTimeDomainData: (a: Float32Array) => void a.fill(level),
      });
      createMediaStreamSource = () => ({ connect: () => {} });
      resume = async () => {};
      close = async () => {};
    }
  );
  const getUserMedia = vi.fn(async (_: MediaStreamConstraints) => ({
    getTracks: () => [{ stop: stopTrack }],
    getAudioTracks: () => [{}],
  }));
  const enumerateDevices = async () => [
    { kind: 'audioinput', deviceId: 'default', label: 'Default - USB' },
    { kind: 'audioinput', deviceId: 'usb', label: 'USB microphone' },
    { kind: 'videoinput', deviceId: 'cam', label: 'Camera' },
  ];
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia, enumerateDevices },
  });
  api.hear.mockResolvedValue({ text: ' Who are you? ' });
  api.talk.mockResolvedValue({ reply: 'Mira.' });
  show(<CharacterChat universeId="u1" cast={cast} />);
  fireEvent.click(screen.getByLabelText('Talk to Mira'));
  await screen.findByLabelText('Stop and send');
  // Speak, then go quiet: it sends by itself.
  await new Promise((r) => setTimeout(r, 200));
  // A faint microphone.
  level = 0.008;
  await new Promise((r) => setTimeout(r, 400));
  level = 0;
  await screen.findByText('Mira.', { selector: 'p' }, { timeout: 4_000 });
  expect(api.hear).toHaveBeenCalledWith({
    audioBase64: btoa('sound'),
    mimeType: 'audio/webm',
  });
  expect(api.talk.mock.calls[0][0].message).toBe('Who are you?');
  expect(stopTrack).toHaveBeenCalled();

  // Providers without a key are listed but can't be picked. The choice is remembered.
  expect((await screen.findByText<HTMLOptionElement>(/^Deepgram/)).disabled).toBe(true);
  fireEvent.change(screen.getByLabelText('Speech to text'), { target: { value: 'el' } });
  const microphones = screen.getByLabelText<HTMLSelectElement>('Microphone');
  expect([...microphones.options].map((o) => o.text)).toEqual(['System default', 'USB microphone']);
  fireEvent.change(microphones, { target: { value: 'usb' } });
  level = 0;
  fireEvent.click(screen.getByLabelText('Talk to Mira'));
  fireEvent.click(await screen.findByLabelText('Stop and send'));
  await new Promise((r) => setTimeout(r, 100));
  if (api.hear.mock.calls.length < 2) fireEvent.click(screen.getByLabelText('Stop and send'));
  await waitFor(() => expect(api.hear.mock.calls[1]?.[0].modelId).toBe('el'));
  expect(getUserMedia.mock.lastCall?.[0].audio).toMatchObject({ deviceId: { ideal: 'usb' } });
  expect(localStorage.getItem('loar:microphone')).toBe('usb');
  expect(localStorage.getItem('loar:listen-with')).toBe('el');
  localStorage.clear();
  Reflect.deleteProperty(navigator, 'mediaDevices');
}, 10_000);

it('gives the message back when sending fails', async () => {
  api.talk.mockRejectedValue(new Error('hourly limit'));
  show(<CharacterChat universeId="u1" cast={cast} />);
  say('Long question');
  expect((await screen.findByRole('alert')).textContent).toContain('hourly limit');
  expect(screen.getByPlaceholderText<HTMLInputElement>(/Say something/).value).toBe(
    'Long question'
  );
});

it('opens with the greeting, and drops a reply to a conversation that was left', async () => {
  let answer = (_: { reply: string }) => {};
  api.talk.mockReturnValue(new Promise((resolve) => (answer = resolve)));
  show(<CharacterChat universeId="u1" cast={cast} initialCharacterId="tomas" />);
  expect(screen.getByText('Halt!')).toBeTruthy();
  say('Why?');
  await waitFor(() =>
    expect(api.talk.mock.calls[0]?.[0].history).toEqual([{ who: 'character', text: 'Halt!' }])
  );
  fireEvent.change(screen.getByLabelText('Character'), { target: { value: 'mira' } });
  answer({ reply: 'Too late.' });
  await new Promise((r) => setTimeout(r, 20));
  expect(screen.queryByText('Too late.')).toBeNull();
  expect(spoken).toEqual([]);
});

it("saves a character's NPC settings, and keeps drafts of the others", async () => {
  const off = {
    enabled: false,
    style: '',
    background: '',
    offLimits: [],
    greeting: '',
    search: false,
    canSearch: true,
  };
  api.npcSettings.mockResolvedValue([
    { characterId: 'mira', name: 'Mira', ...off, offLimits: ['Her brother'] },
    { characterId: 'tomas', name: 'Tomas', ...off, enabled: true },
  ]);
  api.setNpc.mockResolvedValue(off);
  show(<NpcSettings universeId="u1" cast={cast} />);
  const style = async () => screen.findByLabelText<HTMLTextAreaElement>('How they speak');
  fireEvent.change(await style(), { target: { value: 'Rhymes.' } });
  fireEvent.change(screen.getByLabelText(/^Background/), { target: { value: 'Owes Tomas.' } });
  const pick = (value: string) =>
    fireEvent.change(screen.getByLabelText('Character to set up'), { target: { value } });
  // How to connect a game shows only for characters that are on.
  expect(screen.queryByText(/Connect a game/)).toBeNull();
  pick('tomas');
  expect((await style()).value).toBe('');
  expect(screen.getByText('Connect a game to Tomas')).toBeTruthy();
  expect(await screen.findByText(/Used 1,200 times/)).toBeTruthy();
  expect(screen.getByText<HTMLButtonElement>('Save').disabled).toBe(true);
  pick('mira');
  expect((await style()).value).toBe('Rhymes.');

  const topics = screen.getByLabelText(/Off-limits/);
  fireEvent.change(topics, { target: { value: 'x'.repeat(201) } });
  expect(screen.getByText<HTMLButtonElement>('Save').disabled).toBe(true);
  fireEvent.change(topics, { target: { value: 'Her brother\n\n  The king ' } });
  fireEvent.click(screen.getByRole('checkbox', { name: /Games can use/ }));
  fireEvent.click(screen.getByRole('checkbox', { name: /can search the web/ }));
  fireEvent.click(screen.getByText('Save'));
  await waitFor(() =>
    expect(api.setNpc).toHaveBeenCalledWith({
      universeId: 'u1',
      characterId: 'mira',
      enabled: true,
      style: 'Rhymes.',
      background: 'Owes Tomas.',
      offLimits: ['Her brother', 'The king'],
      greeting: '',
      search: true,
    })
  );
  // The voice didn't change, so it isn't sent.
  expect(api.setVoice).not.toHaveBeenCalled();
});

it('says which provider each voice is from', async () => {
  api.npcSettings.mockResolvedValue([
    {
      characterId: 'mira',
      name: 'Mira',
      enabled: false,
      style: '',
      background: '',
      offLimits: [],
      greeting: '',
      search: false,
      canSearch: false,
    },
  ]);
  show(<NpcSettings universeId="u1" cast={cast} />);
  // Nobody can turn on a search LOAR doesn't have.
  const search = await screen.findByRole<HTMLButtonElement>('checkbox', { name: /search the web/ });
  expect(search.disabled).toBe(true);
  expect(await screen.findByRole('option', { name: 'V · Deepgram' })).toBeTruthy();
  expect(screen.queryByRole('option', { name: /^X/ })).toBeNull();
  expect(
    screen.getByRole('option', { name: "Mira's voice · Deepgram (your key or credits)" })
  ).toBeTruthy();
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
