import { useRouterState } from '@tanstack/react-router';
import { useEffect } from 'react';

type Meta = { title?: string; name?: string; content?: string } | undefined;

/**
 * Copies the deepest matched route's `head()` title and description into the
 * real document head. React 18 does not hoist <title>/<meta> rendered by
 * <HeadContent />, so those land in <body> and the browser ignores them;
 * index.html's static tags would otherwise win on every page.
 */
export function DocumentHead() {
  const metas = useRouterState({
    select: (s) => s.matches.map((m) => (m as { meta?: Meta[] }).meta ?? []),
    structuralSharing: true,
  });

  useEffect(() => {
    let title: string | undefined;
    let description: string | undefined;
    for (let i = metas.length - 1; i >= 0; i--) {
      for (const m of metas[i]) {
        if (!title && m?.title) title = m.title;
        if (!description && m?.name === 'description' && m.content) description = m.content;
      }
    }
    if (title) document.title = title;
    if (description) {
      document.querySelector('meta[name="description"]')?.setAttribute('content', description);
    }
  }, [metas]);

  return null;
}
