import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { CommandPalette } from '../CommandPalette';
import { buildPageCommands, filterCommands, type EditorCommand } from '@/lib/editorCommands';

function setup(commands: EditorCommand[]) {
  const onOpenChange = vi.fn();
  render(<CommandPalette open onOpenChange={onOpenChange} commands={commands} />);
  return { onOpenChange, u: userEvent.setup() };
}

afterEach(() => vi.restoreAllMocks());

describe('CommandPalette', () => {
  it('runs the match picked with the keyboard, then closes', async () => {
    const first = vi.fn();
    const second = vi.fn();
    const { u, onOpenChange } = setup([
      { id: 'a', label: 'Scene outline', group: 'Panels', run: first },
      { id: 'b', label: 'Scene page', group: 'Panels', run: second },
    ]);
    await u.type(screen.getByRole('combobox'), 'scene{ArrowDown}{Enter}');
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledOnce();
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('explains a command that cannot run instead of running it', async () => {
    const run = vi.fn();
    const { u } = setup([
      { id: 'a', label: 'Edit', group: 'Panels', run, disabledReason: 'Select one scene' },
    ]);
    await u.click(screen.getByText('Edit'));
    expect(run).not.toHaveBeenCalled();
    expect(screen.getByText('Select one scene')).toBeInTheDocument();
  });

  it('opens pages in a new tab', async () => {
    const open = vi.spyOn(window, 'open').mockImplementation(() => null);
    const { u } = setup([{ id: 'a', label: 'Wiki', group: 'Universe pages', href: '/wiki' }]);
    await u.click(screen.getByText('Wiki'));
    expect(open).toHaveBeenCalledWith('/wiki', '_blank', 'noopener');
  });
});

describe('editor commands', () => {
  it('finds a command by keyword and ranks label matches first', () => {
    const commands: EditorCommand[] = [
      { id: 'kw', label: 'AI tools', group: 'Panels', keywords: 'music' },
      { id: 'label', label: 'Music studio', group: 'Panels' },
    ];
    expect(filterCommands(commands, 'music').map((c) => c.id)).toEqual(['label', 'kw']);
    expect(filterCommands(commands, 'music nope')).toEqual([]);
  });

  it('only lists on-chain pages for universes that have them', () => {
    const labels = (o: { hasAddress: boolean; isOnChain: boolean }) =>
      buildPageCommands('fun_1', o).map((c) => c.label);
    expect(labels({ hasAddress: false, isOnChain: false })).not.toContain('Treasury');
    expect(labels({ hasAddress: true, isOnChain: false })).not.toContain('Governance');
    expect(labels({ hasAddress: true, isOnChain: true })).toContain('Governance');
  });
});
