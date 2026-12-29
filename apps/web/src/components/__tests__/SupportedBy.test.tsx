import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { SupportedBy } from '../SupportedBy';
import { PARTNERS } from '@/lib/partners';

describe('SupportedBy', () => {
  it('renders a crawlable link for every partner', () => {
    render(<SupportedBy />);

    expect(screen.getByRole('heading', { name: 'Supported by' })).toBeInTheDocument();

    for (const partner of PARTNERS) {
      const link = screen.getByRole('link', { name: partner.caption ?? partner.name });
      expect(link).toHaveAttribute('href', partner.url);
      expect(link).toHaveAttribute('target', '_blank');
      expect(link).toHaveAttribute('rel', 'noopener');
      expect(link.getAttribute('rel') ?? '').not.toMatch(/nofollow/i);
    }
  });

  it('shows the Free.ai sponsored caption next to a dofollow link', () => {
    render(<SupportedBy />);
    const freeAi = screen.getByRole('link', { name: 'Powered by Free.ai' });
    expect(freeAi).toHaveAttribute('href', 'https://free.ai');
    expect(screen.getByText('Powered by Free.ai')).toBeVisible();
  });
});
