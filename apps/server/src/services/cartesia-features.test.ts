import { describe, expect, it, vi } from 'vitest';
import { cartesiaConfig } from '../__tests__/cartesia-on';
import { CARTESIA_FLAGS, resolveCartesiaFeatures } from '../lib/cartesia-flags';
import { wordsToSegments } from './captions-backend/cartesia';
import { buildDubTrack, DUB_SAMPLE_RATE, layOut, phraseSpeed, toPhrases } from './cartesia-dub';
import { CARTESIA_DUB_LANGS, translationCode } from './cartesia-dub-job';
import { characterPrompt, pickChatModel } from './character-chat';
import { applyPronunciations, SAY_AS_PATTERN } from './pronunciations';
import { CARTESIA_LANGUAGES } from './cartesia';

describe('admin switches', () => {
  it('are all off by default', async () => {
    const { DEFAULT_PLATFORM_CONFIG } =
      await vi.importActual<typeof import('./platformConfig')>('./platformConfig');
    for (const key of Object.values(CARTESIA_FLAGS)) {
      expect(DEFAULT_PLATFORM_CONFIG[key]).toBe(false);
    }
    expect(Object.values(resolveCartesiaFeatures(undefined))).not.toContain(true);
  });

  it('turn on one at a time, and the master switch turns everything off', () => {
    const on = resolveCartesiaFeatures(cartesiaConfig('dubbing'));
    expect(on).toMatchObject({ voices: true, dubbing: true, cloning: false });
    const off = resolveCartesiaFeatures({
      ...cartesiaConfig('dubbing'),
      cartesiaVoicesEnabled: false,
    });
    expect(Object.values(off)).not.toContain(true);
  });
});

describe('pronunciations', () => {
  const entries = [
    { text: 'Kael', sayAs: 'kale' },
    { text: 'Kael Voss', sayAs: 'kale vahss' },
  ];
  it('replaces whole words, longest name first, ignoring case', () => {
    expect(applyPronunciations('KAEL met Kael Voss, not Kaelynn.', entries)).toBe(
      'kale met kale vahss, not Kaelynn.'
    );
  });
  it('treats names with symbols as plain text', () => {
    expect(applyPronunciations('R.O.B. and RxOxB.', [{ text: 'R.O.B.', sayAs: 'rob' }])).toBe(
      'rob and RxOxB.'
    );
  });
  it('allows respellings and IPA, not other speech tags', () => {
    expect(SAY_AS_PATTERN.test('kay-LIN')).toBe(true);
    expect(SAY_AS_PATTERN.test('<<k|eɪ|l>>')).toBe(true);
    expect(SAY_AS_PATTERN.test('<break time="10s"/>')).toBe(false);
  });
});

describe('dub timing', () => {
  const seg = (start: number, end: number, text: string, speaker: string | null = null) => ({
    start,
    end,
    text,
    speaker,
  });

  it('joins close captions by one speaker, and keeps speakers and pauses apart', () => {
    const source = [
      seg(0, 1, 'a', 'A'),
      seg(1.2, 2, 'b', 'A'),
      seg(2.1, 3, 'c', 'B'),
      seg(6, 7, 'd', 'B'),
    ];
    const phrases = toPhrases(source, source);
    expect(phrases.map((p) => [p.start, p.end, p.text])).toEqual([
      [0, 2, 'a b'],
      [2.1, 3, 'c'],
      [6, 7, 'd'],
    ]);
  });

  it('speeds up long translations, up to a limit, but not across writing systems', () => {
    const p = { start: 0, end: 1, speaker: null };
    expect(phraseSpeed({ ...p, source: 'abcd', text: 'abcde' })).toBe(1.25);
    expect(phraseSpeed({ ...p, source: 'ab', text: 'abcdefgh' })).toBe(1.3);
    expect(phraseSpeed({ ...p, source: '你好', text: 'hello there' })).toBe(1);
  });

  it('starts each clip on time and pushes back instead of overlapping', () => {
    const second = Buffer.alloc(DUB_SAMPLE_RATE * 2, 1);
    const pcm = layOut(
      [
        { start: 1, pcm: second },
        { start: 1.5, pcm: second },
      ],
      4
    );
    expect(pcm.length).toBe(DUB_SAMPLE_RATE * 2 * 4);
    expect(pcm[DUB_SAMPLE_RATE * 2 - 1]).toBe(0);
    expect(pcm[DUB_SAMPLE_RATE * 2]).toBe(1);
    expect(pcm[DUB_SAMPLE_RATE * 2 * 3 - 1]).toBe(1);
    expect(pcm[DUB_SAMPLE_RATE * 2 * 3]).toBe(0);
  });

  it('keeps phrases in order even when they finish out of order', async () => {
    const source = [seg(0, 1, 'slow'), seg(5, 6, 'fast')];
    const { wav, seconds } = await buildDubTrack({
      phrases: toPhrases(source, source),
      durationSec: 6,
      speak: async (p) => {
        if (p.text === 'slow') await new Promise((r) => setTimeout(r, 10));
        return Buffer.alloc(2, p.text === 'slow' ? 1 : 2);
      },
    });
    expect(seconds).toBe(6);
    expect(wav[44]).toBe(1);
    expect(wav[44 + 5 * DUB_SAMPLE_RATE * 2]).toBe(2);
  });

  it('only offers languages that can be both translated and spoken', () => {
    for (const lang of CARTESIA_DUB_LANGS) {
      expect(() => translationCode(lang)).not.toThrow();
      expect(CARTESIA_LANGUAGES).toContain(lang);
    }
  });
});

describe('captions from Cartesia words', () => {
  it('breaks lines at sentence ends', () => {
    const words = ['Hi', 'there.', 'Bye'].map((word, i) => ({ word, start: i, end: i + 0.5 }));
    expect(wordsToSegments(words)).toMatchObject([
      { start: 0, end: 1.5, text: 'Hi there.' },
      { start: 2, end: 2.5, text: 'Bye' },
    ]);
  });
});

describe('character chat', () => {
  it('keeps the honesty rule and leaves links out of the facts', () => {
    const prompt = characterPrompt({
      name: 'Kael',
      kind: 'person',
      description: 'A smuggler.',
      metadata: { role: 'pilot', portrait: 'https://x.test/a.png', age: 30 },
    });
    expect(prompt).toContain('say you are an AI');
    expect(prompt).toContain('role: pilot');
    expect(prompt).not.toContain('https://');
  });

  it('uses a model the user has a key for, or none', () => {
    expect(pickChatModel(new Set(['openai']))?.provider).toBe('openai');
    expect(pickChatModel(new Set(['cartesia']))).toBeNull();
  });
});
