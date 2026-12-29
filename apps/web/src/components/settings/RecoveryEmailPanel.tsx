/** Shows a phone account's recovery email, and adds or changes it after a code sent there. */
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  fetchPhoneRecovery,
  requestRecoveryCode,
  savePhoneRecovery,
  useWalletAuth,
} from '@/lib/wallet-auth';

export function RecoveryEmailPanel() {
  const { address } = useWalletAuth();
  const queryClient = useQueryClient();
  const queryKey = ['phone-recovery', address];
  const recovery = useQuery({ queryKey, queryFn: fetchPhoneRecovery, enabled: !!address });
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');

  const send = useMutation({
    mutationFn: async () => {
      const result = await requestRecoveryCode(email);
      if (result.throttled) {
        throw new Error('Too many codes requested for this email. Try again in a few minutes.');
      }
      return result;
    },
    onSuccess: (result) => setCode(result._devOtp ?? ''),
  });
  const save = useMutation({
    mutationFn: () => savePhoneRecovery(email, password, code),
    onSuccess: (data) => {
      queryClient.setQueryData(queryKey, data);
      setEmail('');
      setPassword('');
      setCode('');
      send.reset();
      toast.success('Recovery email saved');
    },
  });

  if (recovery.isError) {
    return (
      <div role="alert" className="space-y-3 text-sm">
        <p>Could not load your account.</p>
        <Button variant="outline" onClick={() => recovery.refetch()}>
          Try again
        </Button>
      </div>
    );
  }
  if (!recovery.data) {
    return <Loader2 className="h-6 w-6 animate-spin text-primary" aria-label="Loading" />;
  }
  if (!recovery.data.phone) {
    return (
      <p className="text-sm text-muted-foreground">
        You sign in with email or Google, so there is no LOAR password to forget. Nothing to set up
        here.
      </p>
    );
  }

  const codeSent = send.isSuccess;
  const busy = send.isPending || save.isPending;
  const error = send.error ?? save.error;
  const current = recovery.data.recoveryEmail;
  return (
    <Card>
      <CardContent className="space-y-5 pt-6">
        {current ? (
          <p className="text-sm">
            Reset codes go to <span className="font-medium break-all">{current}</span>.
          </p>
        ) : (
          <p className="text-sm">
            <span className="font-medium">You have no recovery email.</span> If you forget your
            password, you could lose this account.
          </p>
        )}
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (codeSent) save.mutate();
            else send.mutate();
          }}
        >
          <div className="space-y-2">
            <Label htmlFor="recovery-email">
              {current ? 'New recovery email' : 'Recovery email'}
            </Label>
            <Input
              id="recovery-email"
              type="email"
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              readOnly={codeSent}
              required
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="recovery-password">Your LOAR password</Label>
            <Input
              id="recovery-password"
              type="password"
              autoComplete="current-password"
              maxLength={128}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
            />
          </div>
          {codeSent && (
            <div className="space-y-2">
              <Label htmlFor="recovery-code">6-digit code we sent to that address</Label>
              <Input
                id="recovery-code"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
                required
              />
            </div>
          )}
          {error && (
            <p role="alert" className="text-sm text-red-400">
              {error.message}
            </p>
          )}
          <Button
            type="submit"
            disabled={busy || !email || !password || (codeSent && code.length < 6)}
          >
            {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
            {codeSent ? 'Save recovery email' : 'Email me a code'}
          </Button>
          {codeSent && (
            <Button
              type="button"
              variant="ghost"
              disabled={busy}
              onClick={() => {
                send.reset();
                save.reset();
                setCode('');
              }}
            >
              Change email
            </Button>
          )}
        </form>
      </CardContent>
    </Card>
  );
}
