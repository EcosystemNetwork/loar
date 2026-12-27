/** /studio/characters/3d — 3D character studio. */
import { createFileRoute } from '@tanstack/react-router';
import { CharacterStudio } from '@/components/characters/CharacterStudio';
import { characterStudioSearch } from '@/components/characters/studio';
import { pageHead } from '@/lib/page-head';

export const Route = createFileRoute('/studio/characters/3d')({
  head: () => pageHead('3D character studio', 'Turn characters into rigged, animated 3D models.'),
  validateSearch: characterStudioSearch,
  component: CharacterStudioPage,
});

function CharacterStudioPage() {
  return <CharacterStudio mode="3d" search={Route.useSearch()} />;
}
