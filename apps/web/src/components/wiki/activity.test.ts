import { describe, expect, it } from 'vitest';
import { generatedInOrder } from './activity';

const item = (id: string, createdAt: string | null, extra = {}) => ({
  id,
  createdAt,
  mediaType: 'ai-image',
  ...extra,
});

describe('generatedInOrder', () => {
  it('orders items by generation time across pages, latest first', () => {
    const pages = [
      [item('b', '2026-12-24T10:00:00Z'), item('undated', null)],
      [item('c', '2026-12-25T10:00:00Z'), item('a', '2026-12-23T10:00:00Z')],
    ];
    expect(generatedInOrder(pages).map((i) => i.id)).toEqual(['c', 'b', 'a', 'undated']);
  });

  it('leaves out uploads but keeps generated audio', () => {
    const at = '2026-12-24T10:00:00Z';
    const page = [
      item('upload', at, { mediaType: 'image' }),
      item('song', at, { mediaType: 'audio', generationId: 'g1' }),
    ];
    expect(generatedInOrder([page]).map((i) => i.id)).toEqual(['song']);
  });

  it('shows an item once when pages overlap', () => {
    const a = item('a', '2026-12-24T10:00:00Z');
    expect(generatedInOrder([[a], [a]])).toHaveLength(1);
  });
});
