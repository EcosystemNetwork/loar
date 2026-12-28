/**
 * Command Palette ("/")
 *
 * One searchable list of everything the universe editor can do. Pages open in
 * a new tab so the canvas, and anything generating on it, stays put.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { ExternalLink, Search } from 'lucide-react';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { filterCommands, type EditorCommand } from '@/lib/editorCommands';

interface CommandPaletteProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  commands: EditorCommand[];
}

export function CommandPalette({ open, onOpenChange, commands }: CommandPaletteProps) {
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);

  const matches = useMemo(() => filterCommands(commands, query), [commands, query]);
  const activeIndex = Math.min(active, Math.max(0, matches.length - 1));

  useEffect(() => {
    if (open) {
      setQuery('');
      setActive(0);
    }
  }, [open]);

  useEffect(() => {
    listRef.current
      ?.querySelector('[aria-selected="true"]')
      ?.scrollIntoView?.({ block: 'nearest' });
  }, [activeIndex, query]);

  const execute = (command: EditorCommand | undefined) => {
    if (!command || command.disabledReason) return;
    onOpenChange(false);
    if (command.href) window.open(command.href, '_blank', 'noopener');
    else command.run?.();
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (matches.length === 0) return;
      const step = e.key === 'ArrowDown' ? 1 : -1;
      setActive((activeIndex + step + matches.length) % matches.length);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      execute(matches[activeIndex]);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        showCloseButton={false}
        className="p-0 gap-0 overflow-hidden sm:max-w-xl top-[15%] translate-y-0"
      >
        <DialogTitle className="sr-only">All tools</DialogTitle>
        <div className="flex items-center gap-2 px-4 border-b border-border">
          <Search className="h-4 w-4 text-muted-foreground shrink-0" />
          <input
            autoFocus
            role="combobox"
            aria-expanded="true"
            aria-controls="editor-command-list"
            aria-activedescendant={matches[activeIndex] ? `cmd-${activeIndex}` : undefined}
            aria-label="Search all tools"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActive(0);
            }}
            onKeyDown={onKeyDown}
            placeholder="What do you want to do?"
            className="flex-1 h-12 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
          />
        </div>
        <div
          ref={listRef}
          id="editor-command-list"
          role="listbox"
          aria-label="Tools"
          className="max-h-[55vh] overflow-y-auto py-2"
        >
          {matches.length === 0 && (
            <p className="px-4 py-6 text-center text-sm text-muted-foreground">
              Nothing matches “{query}”.
            </p>
          )}
          {matches.map((command, i) => (
            <div key={command.id} role="presentation">
              {/* Search results are ranked, so headings only make sense unfiltered. */}
              {!query.trim() && command.group !== matches[i - 1]?.group && (
                <div
                  role="presentation"
                  className="px-4 pt-3 pb-1 text-xs font-medium text-muted-foreground"
                >
                  {command.group}
                </div>
              )}
              <div
                id={`cmd-${i}`}
                role="option"
                aria-selected={i === activeIndex}
                aria-disabled={!!command.disabledReason}
                onMouseMove={() => setActive(i)}
                onClick={() => execute(command)}
                className={`mx-2 flex items-center gap-2 rounded-md px-2 py-1.5 text-sm ${
                  i === activeIndex ? 'bg-violet-500/15' : ''
                } ${command.disabledReason ? 'text-muted-foreground/70 cursor-not-allowed' : 'cursor-pointer'}`}
              >
                <span className="flex-1 truncate">{command.label}</span>
                {command.disabledReason && (
                  <span className="text-xs text-muted-foreground">{command.disabledReason}</span>
                )}
                {command.href && (
                  <ExternalLink
                    className="h-3.5 w-3.5 text-muted-foreground"
                    aria-label="Opens in a new tab"
                  />
                )}
                {command.shortcut && (
                  <kbd className="text-[10px] text-muted-foreground bg-muted px-1.5 py-0.5 rounded font-mono">
                    {command.shortcut}
                  </kbd>
                )}
              </div>
            </div>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}
