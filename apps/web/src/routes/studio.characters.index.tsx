/** /studio/characters — old single-studio address; opens the 2D studio, where characters start. */
import { createFileRoute, redirect } from '@tanstack/react-router';
import { characterStudioSearch } from '@/components/characters/studio';

export const Route = createFileRoute('/studio/characters/')({
  validateSearch: characterStudioSearch,
  beforeLoad: ({ search }) => {
    throw redirect({ to: '/studio/characters/2d', search, replace: true });
  },
});
