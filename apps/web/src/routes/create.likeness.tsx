/**
 * /create/likeness: register a likeness and the uses you allow.
 */

import { createFileRoute } from '@tanstack/react-router';
import { CreateLikenessFlow } from '@/components/likeness-marketplace/CreateLikenessFlow';

export const Route = createFileRoute('/create/likeness')({
  component: () => <CreateLikenessFlow />,
});
