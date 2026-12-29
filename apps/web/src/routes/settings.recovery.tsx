/**
 * /settings/recovery — where a phone account's password reset codes go.
 */
import { createFileRoute, redirect } from '@tanstack/react-router';
import { RecoveryEmailPanel } from '@/components/settings/RecoveryEmailPanel';

export const Route = createFileRoute('/settings/recovery')({
  beforeLoad: ({ context }) => {
    if (!context.hasSession()) {
      throw redirect({ to: '/login', search: { redirect: '/settings/recovery' } });
    }
  },
  component: RecoveryPage,
});

function RecoveryPage() {
  return (
    <div className="container mx-auto max-w-xl px-4 py-8 space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Account recovery</h1>
        <p className="text-sm text-muted-foreground mt-1">
          How you get back in if you forget your password.
        </p>
      </div>
      <RecoveryEmailPanel />
    </div>
  );
}
