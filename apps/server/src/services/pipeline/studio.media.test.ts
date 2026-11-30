import { describe, expect, it } from 'vitest';
import { prepareEntityMedia } from './studio';

describe('prepareEntityMedia', () => {
  it('rejects an unsafe reference before any entity would be written', () => {
    expect(() =>
      prepareEntityMedia({
        clientKey: 'zeus',
        kind: 'person',
        references: [
          { url: 'https://cdn.example.com/zeus-face.jpg', slot: 'character' },
          { url: 'http://127.0.0.1/secret.jpg', slot: 'outfit' },
        ],
      })
    ).toThrow(/references/);
  });

  it('keeps a valid https portrait and groups slots', () => {
    const media = prepareEntityMedia({
      clientKey: 'zeus',
      kind: 'person',
      references: [
        { url: 'https://cdn.example.com/zeus-face.jpg', slot: 'character' },
        { url: 'https://cdn.example.com/zeus-robe.jpg', slot: 'outfit' },
      ],
      locks: { face: true },
    });
    expect(media.imageUrl).toBe('https://cdn.example.com/zeus-face.jpg');
    expect(media.slots.character).toEqual(['https://cdn.example.com/zeus-face.jpg']);
    expect(media.slots.outfit).toEqual(['https://cdn.example.com/zeus-robe.jpg']);
    expect(media.locks).toEqual({ face: true });
  });
});
