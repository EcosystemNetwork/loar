import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { VoiceTierSelector } from '../VoiceTierSelector';

describe('VoiceTierSelector', () => {
  it('shows Standard vs Pro Voice and the credit savings', async () => {
    const onChange = vi.fn();
    render(
      <VoiceTierSelector value="standard" onChange={onChange} standardCredits={1} proCredits={4} />
    );
    expect(screen.getByRole('button', { name: /Standard/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Pro Voice/ })).toBeTruthy();
    expect(screen.getByText(/Saves 3 credits vs Pro Voice/)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: /Pro Voice/ }));
    expect(onChange).toHaveBeenCalledWith('pro');
  });
});
