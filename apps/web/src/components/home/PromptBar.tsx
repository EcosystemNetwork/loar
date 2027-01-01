/**
 * "Describe a world…" prompt bar. Hands the text to `/cinematicUniverseCreate`
 * as the new universe's description. Signed-out visitors sign in on the way and
 * keep their text. Used by the visitor hero and
 * the closing band on the homepage.
 */
import { useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { Sparkles } from 'lucide-react';
import { Button } from '@/components/ui/button';

/** Matches the description limit on the create page. */
const MAX_PROMPT = 1000;

const EXAMPLE_PROMPTS = [
  'A drowned Tokyo ruled by oracles',
  'Rabbits on a vacation planet',
  'A cathedral that remembers everyone',
] as const;

export function PromptBar({
  id,
  align = 'start',
}: {
  /** Input id — must be unique on the page. */
  id: string;
  align?: 'start' | 'center';
}) {
  const navigate = useNavigate();
  const [prompt, setPrompt] = useState('');

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const text = prompt.trim();
    navigate({
      to: '/cinematicUniverseCreate',
      search: text ? { description: text.slice(0, MAX_PROMPT) } : {},
    });
  };

  return (
    <div className="w-full max-w-xl">
      <form
        onSubmit={submit}
        className="flex w-full items-center gap-2 rounded-full border border-foreground/20 bg-background/75 p-1.5 pl-5 backdrop-blur-md transition-colors focus-within:border-primary"
      >
        <label htmlFor={id} className="sr-only">
          Describe a world
        </label>
        <input
          id={id}
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          placeholder="Describe a world…"
          maxLength={MAX_PROMPT}
          className="min-w-0 flex-1 bg-transparent text-base text-foreground placeholder:text-foreground/65 focus:outline-none"
        />
        <Button type="submit" className="h-11 shrink-0 rounded-full px-5 font-semibold sm:px-6">
          <Sparkles className="mr-1.5 h-4 w-4" aria-hidden />
          Create
        </Button>
      </form>
      <div
        role="group"
        aria-label="Example prompts"
        className={`mt-3 flex gap-x-5 gap-y-1 overflow-x-auto px-1 scrollbar-none sm:flex-wrap ${align === 'center' ? 'sm:justify-center' : ''}`}
      >
        {EXAMPLE_PROMPTS.map((ex) => (
          <button
            key={ex}
            type="button"
            onClick={() => setPrompt(ex)}
            className="shrink-0 rounded py-1 text-left text-[13px] text-foreground/75 underline decoration-foreground/25 underline-offset-4 transition-colors hover:text-foreground hover:decoration-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          >
            {ex}
          </button>
        ))}
      </div>
    </div>
  );
}
