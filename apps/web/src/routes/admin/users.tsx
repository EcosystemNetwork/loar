/**
 * /admin/users: who has signed up and how to reach them.
 *
 * Personal data, so the server's adminProcedure is what protects it. The
 * checks here only decide what to draw.
 */
import { createFileRoute, redirect } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { Download, Loader2, RefreshCw, Shield, Users } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { isAdminAddress } from '@/lib/admin-address';
import { usersToCsv, type AdminUserRow } from '@/lib/users-csv';
import { useWalletAuth } from '@/lib/wallet-auth';
import { trpcClient } from '@/utils/trpc';

export const Route = createFileRoute('/admin/users')({
  beforeLoad: ({ context }) => {
    if (!context.hasSession()) {
      throw redirect({ to: '/login', search: { redirect: '/admin/users' } });
    }
  },
  component: AdminUsers,
});

const METHOD_LABELS: Record<string, string> = {
  email: 'Email',
  google: 'Google',
  phone: 'Phone',
  wallet: 'Wallet (old)',
};

const fmtDate = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString() : '—');

function download(users: AdminUserRow[]) {
  // The BOM makes Excel read the file as UTF-8.
  const blob = new Blob(['\uFEFF', usersToCsv(users)], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `loar-users-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function AdminUsers() {
  const { isAuthenticated, isAuthenticating, address } = useWalletAuth();
  const isAdmin = isAdminAddress(address);
  const [search, setSearch] = useState('');

  const { data, isLoading, isFetching, error, refetch } = useQuery({
    queryKey: ['admin-users'],
    queryFn: () => trpcClient.admin.analytics.users.query(),
    enabled: isAuthenticated && isAdmin,
  });

  const users = useMemo(() => {
    const all = data?.users ?? [];
    const term = search.trim().toLowerCase();
    if (!term) return all;
    return all.filter((u) =>
      [u.username, u.email, u.phone, u.recoveryEmail, u.method, u.address].some((v) =>
        v?.toLowerCase().includes(term)
      )
    );
  }, [data, search]);

  if (isAuthenticating) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <Loader2 className="h-8 w-8 animate-spin text-primary" />
      </div>
    );
  }
  if (!isAuthenticated) return null;
  if (!isAdmin) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <div className="space-y-2 text-center">
          <Shield className="mx-auto h-12 w-12 text-red-400" />
          <h2 className="text-xl font-bold">Unauthorized</h2>
          <p className="text-sm text-muted-foreground">Your account does not have admin access.</p>
        </div>
      </div>
    );
  }

  const all = data?.users ?? [];
  const withEmail = all.filter((u) => u.email || u.recoveryEmail).length;
  const withPhone = all.filter((u) => u.phone).length;
  const noContact = all.filter((u) => !u.email && !u.recoveryEmail && !u.phone).length;

  return (
    <div className="mx-auto min-h-screen max-w-6xl bg-background p-6">
      <div className="mb-6 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-bold">
            <Users className="h-6 w-6" /> Users
          </h1>
          {data && (
            <p className="mt-1 text-sm text-muted-foreground">
              {data.total > all.length
                ? `Newest ${all.length} of ${data.total} users`
                : `${all.length} users`}{' '}
              · {withEmail} with an email · {withPhone} with a phone · {noContact} with neither
            </p>
          )}
        </div>
        <div className="flex items-center gap-2">
          <Button
            size="sm"
            variant="ghost"
            aria-label="Refresh"
            onClick={() => refetch()}
            disabled={isFetching}
          >
            <RefreshCw className={`h-4 w-4 ${isFetching ? 'animate-spin' : ''}`} />
          </Button>
          <Button size="sm" onClick={() => download(users)} disabled={users.length === 0}>
            <Download className="mr-2 h-4 w-4" /> Export CSV
          </Button>
        </div>
      </div>

      <Input
        className="mb-4 max-w-sm"
        aria-label="Search users"
        placeholder="Search username, email, phone or account ID"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
      />

      <Card>
        <CardContent className="overflow-x-auto p-4">
          {isLoading ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : error ? (
            <p className="text-sm text-destructive">Could not load users: {error.message}</p>
          ) : users.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              {search ? 'No users match that search.' : 'No users yet.'}
            </p>
          ) : (
            <table className="w-full text-sm">
              <thead className="border-b text-left text-xs uppercase text-muted-foreground">
                <tr>
                  <th className="py-2 pr-4">Username</th>
                  <th className="pr-4">Email</th>
                  <th className="pr-4">Phone (unverified)</th>
                  <th className="pr-4">Method</th>
                  <th className="pr-4">Signed up</th>
                  <th className="pr-4">Last login</th>
                  <th className="pr-4 text-right">Logins</th>
                  <th>Account ID</th>
                </tr>
              </thead>
              <tbody>
                {users.map((u) => (
                  <tr key={u.address} className="border-b last:border-0">
                    <td className="py-2 pr-4 font-medium">{u.username ?? '—'}</td>
                    <td className="pr-4">
                      {u.email ?? u.recoveryEmail ?? '—'}
                      {!u.email && u.recoveryEmail && (
                        <span className="ml-1 text-xs text-muted-foreground">
                          (recovery, unverified)
                        </span>
                      )}
                    </td>
                    <td className="whitespace-nowrap pr-4">{u.phone ?? '—'}</td>
                    <td className="pr-4">
                      <Badge variant="outline">{METHOD_LABELS[u.method] ?? u.method}</Badge>
                    </td>
                    <td className="whitespace-nowrap pr-4">{fmtDate(u.firstLoginAt)}</td>
                    <td className="whitespace-nowrap pr-4">{fmtDate(u.lastLoginAt)}</td>
                    <td className="pr-4 text-right">{u.loginCount}</td>
                    <td className="font-mono text-xs" title={u.address}>
                      {u.address.slice(0, 10)}…
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
