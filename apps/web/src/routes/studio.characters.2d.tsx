/** /studio/characters/2d — 2D character studio. */
import { createFileRoute } from '@tanstack/react-router';
import { CharacterStudio } from '@/components/characters/CharacterStudio';
import { characterStudioSearch } from '@/components/characters/studio';
import { pageHead } from '@/lib/page-head';

export const Route = createFileRoute('/studio/characters/2d')({
  head: () =>
    pageHead(
      '2D character studio',
      'Design characters: portraits, turnarounds, expressions, poses and outfits.'
    ),
  validateSearch: characterStudioSearch,
  component: CharacterStudioPage,
});

function CharacterStudioPage() {
  return <CharacterStudio mode="2d" search={Route.useSearch()} />;
}
