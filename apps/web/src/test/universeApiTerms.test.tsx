/**
 * The usage-terms editor on the Universe API owner page: royalty is typed as a
 * percent and stored as basis points, capped at 50%, and "covers" can never be
 * emptied (terms that cover nothing would be meaningless).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useState } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import {
  DEFAULT_GRANT_TERMS,
  TermsEditor,
  termsSummary,
  type UsageTerms,
} from '@/components/universe-api/shared';

afterEach(cleanup);

function Harness({ onChange }: { onChange: (t: UsageTerms) => void }) {
  const [terms, setTerms] = useState<UsageTerms>(DEFAULT_GRANT_TERMS);
  return (
    <TermsEditor
      idPrefix="t"
      value={terms}
      onChange={(next) => {
        setTerms(next);
        onChange(next);
      }}
    />
  );
}

describe('TermsEditor', () => {
  it('stores the royalty percent as basis points and caps it at 50%', () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    const royalty = screen.getByLabelText('Royalty on revenue (%)');
    fireEvent.change(royalty, { target: { value: '2.5' } });
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ royaltyBps: 250 }));
    fireEvent.change(royalty, { target: { value: '80' } });
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ royaltyBps: 5000 }));
  });

  it('toggles commercial use and credit', () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    fireEvent.click(screen.getByRole('checkbox', { name: /Commercial use/ }));
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ commercial: true }));
    fireEvent.click(screen.getByRole('checkbox', { name: /Credit required/ }));
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ attribution: 'none' }));
  });

  it('never lets covers go empty', () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    for (const kind of ['lore', 'images', 'models', 'animations']) {
      fireEvent.click(screen.getByRole('checkbox', { name: kind }));
    }
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ covers: ['audio'] }));
    onChange.mockClear();
    fireEvent.click(screen.getByRole('checkbox', { name: 'audio' }));
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByRole('checkbox', { name: 'audio' })).toBeChecked();
  });

  it('summarizes terms in one line', () => {
    expect(termsSummary({ ...DEFAULT_GRANT_TERMS, commercial: true, royaltyBps: 500 })).toBe(
      'Commercial · changes allowed · 5% royalty · credit required'
    );
  });
});
