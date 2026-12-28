/**
 * Shortcuts Help Dialog
 *
 * Displays all available keyboard shortcuts for the timeline editor.
 * Rendered as a ReactFlow Panel overlay.
 */

import { memo } from 'react';
import { X, Keyboard } from 'lucide-react';

interface ShortcutsHelpDialogProps {
  onClose: () => void;
}

const SHORTCUTS = [
  // Tools
  ['/', 'All tools (search everything)'],
  ['T', 'AI tools for the selected scene'],
  ['H', 'Hand tool (pan)'],
  ['V', 'Select tool (drag-select)'],
  // Navigation & View
  ['Ctrl+K', 'Search & filter nodes'],
  ['F / 0', 'Fit to view (fits selection if any)'],
  ['1', 'Zoom to 100%'],
  ['+/-', 'Zoom in/out'],
  ['M', 'Toggle minimap'],
  ['O', 'Toggle outline panel'],
  ['?', 'Toggle shortcuts'],
  // Selection
  ['Shift+Click', 'Multi-select'],
  ['Ctrl+A', 'Select all nodes'],
  ['Esc', 'Clear selection / close'],
  // Actions
  ['N', 'Add new node'],
  ['D', 'Duplicate selected'],
  ['C', 'Toggle canon status'],
  ['E', 'Edit selected node'],
  ['G', 'Assign to arc/group'],
  ['Del', 'Delete selected'],
  // Undo/Redo
  ['Ctrl+Z', 'Undo'],
  ['Ctrl+Shift+Z', 'Redo'],
] as const;

function ShortcutsHelpDialogImpl({ onClose }: ShortcutsHelpDialogProps) {
  return (
    <div className="bg-card/95 backdrop-blur-md border border-border rounded-xl shadow-2xl p-4 animate-in fade-in duration-150 max-w-md">
      <div className="flex items-center justify-between mb-3">
        <span className="text-sm font-medium text-foreground flex items-center gap-2">
          <Keyboard className="h-4 w-4" /> Keyboard Shortcuts
        </span>
        <button onClick={onClose} className="text-zinc-500 hover:text-foreground">
          <X className="h-4 w-4" />
        </button>
      </div>
      <div className="grid grid-cols-2 gap-x-8 gap-y-1.5 text-xs">
        {SHORTCUTS.map(([key, desc]) => (
          <div key={key} className="flex items-center gap-2">
            <kbd className="text-[10px] text-muted-foreground bg-muted px-1.5 py-0.5 rounded font-mono min-w-[60px] text-center">
              {key}
            </kbd>
            <span className="text-muted-foreground">{desc}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

export const ShortcutsHelpDialog = memo(ShortcutsHelpDialogImpl);
