/** Old address of the Compute page; the desktop app still opens it. */
import { createFileRoute, redirect } from '@tanstack/react-router';

export const Route = createFileRoute('/settings/gpu')({
  beforeLoad: () => {
    throw redirect({ to: '/compute', replace: true });
  },
});
