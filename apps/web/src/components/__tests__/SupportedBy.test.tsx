import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { SupportedBy } from '../SupportedBy';
import { FREE_AI_ACKNOWLEDGEMENT, PARTNERS } from '@/lib/partners';

describe('SupportedBy', () => {
  it('renders a crawlable link for every partner', () => {
    render(<SupportedBy />);

    expect(screen.getByRole('heading', { name: 'Supported by' })).toBeInTheDocument();

    for (const partner of PARTNERS) {
      const link = screen.getByRole('link', { name: partner.name });
      expect(link).toHaveAttribute('href', partner.url);
      expect(link).toHaveAttribute('target', '_blank');
      expect(link).toHaveAttribute('rel', 'noopener');
      expect(link.getAttribute('rel') ?? '').not.toMatch(/nofollow/i);
    }
  });

  it('shows the exact Free.ai acknowledgement with a sponsored link', () => {
    render(<SupportedBy />);
    expect(screen.getByText(/AI tools provided by/)).toBeVisible();
    const freeAi = screen.getByRole('link', { name: 'Free.ai' });
    expect(freeAi).toHaveAttribute('href', FREE_AI_ACKNOWLEDGEMENT.href);
    expect(freeAi.getAttribute('rel') ?? '').toMatch(/\bsponsored\b/);
    expect(freeAi.getAttribute('rel') ?? '').not.toMatch(/nofollow/i);
  });
});
