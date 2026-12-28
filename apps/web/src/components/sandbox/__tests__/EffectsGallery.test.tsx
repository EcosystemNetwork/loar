import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { EffectsGallery } from '../EffectsGallery';

describe('EffectsGallery previews', () => {
  it('renders a lazy preview image for every effect template', () => {
    render(<EffectsGallery onPick={() => {}} />);

    const characterSheet = screen.getByTitle('Turnaround: front, side, back — works on your photo');
    const preview = characterSheet.querySelector('img');
    expect(preview).toHaveAttribute('src', '/create/effects/character-sheet.webp');
    expect(preview).toHaveAttribute('loading', 'lazy');
    expect(preview).toHaveAttribute('decoding', 'async');
    expect(preview).toHaveClass('object-cover');

    const previews = document.querySelectorAll('img[src^="/create/effects/"]');
    expect(previews).toHaveLength(20);
  });

  it('collapses the full list but keeps the selected effect visible', () => {
    render(<EffectsGallery onPick={() => {}} activeId="portal-step" />);
    const hiddenCards = () =>
      [...document.querySelectorAll('button[title]')].filter((b) => b.classList.contains('hidden'));
    const selected = document.querySelector('button[title][aria-pressed="true"]');

    expect(selected).toHaveTextContent('Through the portal');
    expect(selected).not.toHaveClass('hidden');
    expect(hiddenCards().length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole('button', { name: 'Show all 20 effects' }));
    expect(hiddenCards()).toHaveLength(0);
  });

  it('keeps the selected ring and falls back to the gradient if a preview fails', () => {
    const onPick = vi.fn();
    render(<EffectsGallery onPick={onPick} activeId="character-sheet" />);

    const characterSheet = screen.getByTitle('Turnaround: front, side, back — works on your photo');
    expect(characterSheet.className).toContain('ring-primary');

    const preview = characterSheet.querySelector('img');
    expect(preview).toBeTruthy();
    fireEvent.error(preview!);
    expect(characterSheet.querySelector('img')).toBeNull();
    expect(characterSheet.className).toContain('from-sky-500/40');
    expect(characterSheet.className).toContain('ring-primary');

    fireEvent.click(characterSheet);
    expect(onPick).toHaveBeenCalledTimes(1);
    expect(onPick.mock.calls[0][0].id).toBe('character-sheet');
  });
});
