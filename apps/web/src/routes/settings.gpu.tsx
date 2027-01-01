/** Old address of the Compute page; the desktop app still opens it. */
import { pageHead } from '@/lib/page-head';
import { createFileRoute, redirect } from '@tanstack/react-router';

export const Route = createFileRoute('/settings/gpu')({
  head: () => pageHead('My GPU', 'Connect and manage your own GPU.'),
  beforeLoad: () => {
    throw redirect({ to: '/compute', replace: true });
  },
});
