/**
 * The create prompt at the top of the homepage. Pick image or video, describe
 * it, and `/create` opens with the generation console filled in.
 */
import { useState } from 'react';
import { Link, useNavigate } from '@tanstack/react-router';
import { Clapperboard, Image as ImageIcon, Sparkles, SlidersHorizontal } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { FilterPill } from '@/components/ui/filter-pill';

const MAX_PROMPT = 2000;

const MODES = [
  { id: 'video', label: 'Video', icon: Clapperboard },
  { id: 'image', label: 'Image', icon: ImageIcon },
] as const;

const EXAMPLE_PROMPTS = [
  'A drowned Tokyo ruled by oracles',
  'Rabbits on a vacation planet',
  'A cathedral that remembers everyone',
] as const;

export function HomeComposer() {
  const navigate = useNavigate();
  const [prompt, setPrompt] = useState('');
  const [mode, setMode] = useState<(typeof MODES)[number]['id']>('video');

  const submit = () => {
    const text = prompt.trim();
    navigate({ to: '/create', search: { mode, ...(text ? { prompt: text } : {}) } });
  };

  return (
    <section className="mx-auto w-full max-w-3xl px-4 pb-8 pt-8 md:pt-14">
      <h1 className="mb-6 text-center font-lore text-3xl font-semibold tracking-[-0.02em] text-balance md:text-5xl">
        What do you want to create?
      </h1>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
        className="rounded-2xl border border-border bg-card p-3 transition-colors focus-within:border-primary/60"
      >
        <label htmlFor="home-prompt" className="sr-only">
          Describe what you want to create
        </label>
        <textarea
          id="home-prompt"
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              submit();
            }
          }}
          rows={3}
          maxLength={MAX_PROMPT}
          placeholder="Describe a scene, a character or a whole world…"
          className="block w-full resize-none bg-transparent px-2 pt-1 text-base leading-relaxed text-foreground placeholder:text-muted-foreground focus:outline-none"
        />
        <div className="mt-2 flex items-center justify-between gap-2">
          <div role="group" aria-label="What to make" className="flex items-center gap-1.5">
            {MODES.map(({ id, label, icon: Icon }) => (
              <FilterPill key={id} active={mode === id} onClick={() => setMode(id)}>
                <Icon aria-hidden />
                {label}
              </FilterPill>
            ))}
            <Link
              to="/create"
              className="hidden h-8 items-center gap-1.5 rounded-full px-3 text-[13px] font-medium text-muted-foreground transition-colors hover:text-foreground sm:inline-flex"
            >
              <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden />
              Voice, music, 3D and more
            </Link>
          </div>
          <Button type="submit" className="h-10 shrink-0 rounded-full px-5 font-semibold">
            <Sparkles className="mr-1.5 h-4 w-4" aria-hidden />
            Create
          </Button>
        </div>
      </form>
      <div
        role="group"
        aria-label="Example prompts"
        className="mt-3 flex gap-2 overflow-x-auto scrollbar-none sm:flex-wrap sm:justify-center"
      >
        {EXAMPLE_PROMPTS.map((ex) => (
          <button
            key={ex}
            type="button"
            onClick={() => setPrompt(ex)}
            className="shrink-0 rounded-full px-3 py-1.5 text-[13px] text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {ex}
          </button>
        ))}
      </div>
    </section>
  );
}
