/**
 * Universe API owner page: who can use this universe through the API, on what
 * terms, what they have submitted, and what licenses have sold.
 * Accessible from the Universe Sidebar "Game & Artist API" button.
 */
import { createFileRoute, Link, useParams } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, BookOpen, Gamepad2, Loader2 } from 'lucide-react';
import { trpc } from '@/utils/trpc';
import { useWalletAuth } from '@/lib/wallet-auth';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { AccessTab, SettingsTab } from '@/components/universe-api/AccessTab';
import { SubmissionsTab } from '@/components/universe-api/SubmissionsTab';
import { LicensesTab, RecordsTab } from '@/components/universe-api/LicensesTab';
import { OverviewTab } from '@/components/universe-api/OverviewTab';
import { WebhooksTab } from '@/components/universe-api/WebhooksTab';

export const Route = createFileRoute('/universe/$id/api')({
  component: UniverseApiPage,
});

const DOCS_URL = 'https://github.com/EcosystemNetwork/loar/blob/main/docs/universe-api.md';

function UniverseApiPage() {
  const { id } = useParams({ from: '/universe/$id/api' });
  const { isAuthenticated } = useWalletAuth();
  const access = useQuery(
    trpc.universeApi.access.queryOptions(
      { universeId: id },
      { enabled: isAuthenticated, retry: false }
    )
  );
  const pendingRequests = useQuery(
    trpc.universeApi.listGrants.queryOptions(
      { universeId: id, status: 'pending' },
      { enabled: access.data?.canManage === true }
    )
  );
  const pendingSubmissions = useQuery(
    trpc.universeApi.listSubmissions.queryOptions(
      { universeId: id, status: 'pending' },
      { enabled: access.data?.canManage === true }
    )
  );

  const header = (
    <div className="mb-6 space-y-2">
      <div className="flex items-center gap-3">
        <Link to="/universe/$id" params={{ id }}>
          <Button variant="ghost" size="icon" className="h-8 w-8" aria-label="Back to universe">
            <ArrowLeft className="h-4 w-4" />
          </Button>
        </Link>
        <Gamepad2 className="h-5 w-5 text-violet-500" />
        <h1 className="text-xl font-bold">Game &amp; Artist API</h1>
      </div>
      <p className="text-sm text-muted-foreground">
        Let game studios and artists build with{' '}
        {access.data?.name ? <strong>{access.data.name}</strong> : 'this universe'}: decide who can
        download its characters, models, and lore, on what terms, and review the work they send
        back.{' '}
        <a
          href={DOCS_URL}
          target="_blank"
          rel="noreferrer noopener"
          className="inline-flex items-center gap-1 underline"
        >
          <BookOpen className="h-3 w-3" /> Developer docs
        </a>
      </p>
    </div>
  );

  if (!isAuthenticated) {
    return (
      <div className="container mx-auto max-w-4xl px-4 py-6">
        {header}
        <p className="text-sm text-muted-foreground">
          Sign in with the account that owns this universe.
        </p>
      </div>
    );
  }
  if (access.isLoading) {
    return (
      <div className="container mx-auto max-w-4xl px-4 py-6">
        {header}
        <Loader2 className="mx-auto my-12 h-6 w-6 animate-spin text-muted-foreground" />
      </div>
    );
  }
  if (!access.data?.canManage) {
    return (
      <div className="container mx-auto max-w-4xl px-4 py-6">
        {header}
        <p className="text-sm text-muted-foreground">
          Only the owner of this universe can manage its API. If you want to build with it, see the
          developer docs.
        </p>
      </div>
    );
  }

  const requestCount = pendingRequests.data?.length ?? 0;
  const submissionCount = pendingSubmissions.data?.length ?? 0;
  const count = (n: number) =>
    n > 0 ? (
      <Badge
        className="ml-1.5 h-5 min-w-5 justify-center px-1.5 text-[11px]"
        aria-label={`${n} waiting`}
      >
        {n}
      </Badge>
    ) : null;

  return (
    <div className="container mx-auto max-w-4xl px-4 py-6">
      {header}
      <Tabs defaultValue={requestCount ? 'access' : submissionCount ? 'submissions' : 'overview'}>
        <TabsList className="mb-6 flex h-auto flex-wrap justify-start">
          <TabsTrigger value="overview">Overview</TabsTrigger>
          <TabsTrigger value="access">Access{count(requestCount)}</TabsTrigger>
          <TabsTrigger value="submissions">Submissions{count(submissionCount)}</TabsTrigger>
          <TabsTrigger value="licenses">Licenses</TabsTrigger>
          <TabsTrigger value="records">Terms accepted</TabsTrigger>
          <TabsTrigger value="webhooks">Webhooks</TabsTrigger>
          <TabsTrigger value="settings">Settings</TabsTrigger>
        </TabsList>
        <TabsContent value="overview">
          <OverviewTab universeId={id} />
        </TabsContent>
        <TabsContent value="access">
          <AccessTab universeId={id} />
        </TabsContent>
        <TabsContent value="submissions">
          <SubmissionsTab universeId={id} />
        </TabsContent>
        <TabsContent value="licenses">
          <LicensesTab universeId={id} />
        </TabsContent>
        <TabsContent value="records">
          <RecordsTab universeId={id} />
        </TabsContent>
        <TabsContent value="webhooks">
          <WebhooksTab universeId={id} />
        </TabsContent>
        <TabsContent value="settings">
          <SettingsTab universeId={id} settings={access.data.settings} />
        </TabsContent>
      </Tabs>
    </div>
  );
}
