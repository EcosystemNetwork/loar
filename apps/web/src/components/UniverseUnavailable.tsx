import { Link } from '@tanstack/react-router';
import { Lock } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useWalletAuth } from '@/lib/wallet-auth';

/**
 * Shown when a universe lookup 404s. The server answers NOT_FOUND for both
 * missing and private universes (so private ids aren't confirmed), so the copy
 * covers both and points signed-out viewers at signing in.
 */
export function UniverseUnavailable({ compact = false }: { compact?: boolean }) {
  const { address } = useWalletAuth();
  const hint = address
    ? 'It may be private to another account, or it no longer exists.'
    : 'If it is private, sign in with the account that owns it to view it.';

  if (compact) {
    return (
      <div className="mb-6 flex items-start gap-3 rounded-lg border border-border bg-muted/40 p-4 text-sm">
        <Lock className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
        <div>
          <p className="font-medium">This universe isn't available.</p>
          <p className="text-muted-foreground">{hint}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-background flex flex-col items-center justify-center gap-3 px-4 text-center">
      <Lock className="h-6 w-6 text-muted-foreground" />
      <p className="text-lg font-medium">This universe isn't available.</p>
      <p className="max-w-sm text-sm text-muted-foreground">{hint}</p>
      <Button asChild variant="outline" className="mt-2">
        <Link to="/">Back to home</Link>
      </Button>
    </div>
  );
}
