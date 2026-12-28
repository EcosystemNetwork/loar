/**
 * /treasury/:universeId page: a universe's credit treasury. Read-only: shows
 * the old pool balance, its history and the treasury rules.
 */
import { createFileRoute, Link } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { trpc } from '@/utils/trpc';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { ArrowLeft, PiggyBank, History, Settings, Banknote } from 'lucide-react';
import { TreasuryBalanceCard } from '@/components/treasury/TreasuryBalanceCard';
import { TreasuryHistoryTable } from '@/components/treasury/TreasuryHistoryTable';
import { TreasuryRulesPanel } from '@/components/treasury/TreasuryRulesPanel';

export const Route = createFileRoute('/treasury/$universeId')({
  component: TreasuryPage,
});

function TreasuryPage() {
  const { universeId } = Route.useParams();

  const { data: universeData } = useQuery(trpc.universes.get.queryOptions({ id: universeId }));

  const universeName =
    (universeData?.data as any)?.name || (universeData?.data as any)?.universeName || 'Universe';

  return (
    <div className="min-h-screen bg-background text-foreground">
      <div className="max-w-6xl mx-auto px-4 py-8">
        {/* Header */}
        <div className="flex items-center justify-between mb-8">
          <div className="flex items-center gap-4">
            <Link to={`/universe/${universeId}` as any}>
              <Button variant="ghost" size="sm" className="text-zinc-400 hover:text-foreground">
                <ArrowLeft className="h-4 w-4 mr-2" />
                Back to Universe
              </Button>
            </Link>
            <div>
              <div className="flex items-center gap-3">
                <h1 className="text-3xl font-bold flex items-center gap-3">
                  <PiggyBank className="h-8 w-8 text-emerald-400" />
                  Treasury
                </h1>
                <Badge variant="outline" className="border-border text-muted-foreground">
                  {universeName}
                </Badge>
              </div>
              <p className="text-muted-foreground mt-1">
                This universe's past credit pool activity
              </p>
            </div>
          </div>
        </div>

        {/* Balance Cards */}
        <div className="mb-8">
          <TreasuryBalanceCard universeId={universeId} />
        </div>

        {/* Tabbed Content */}
        <Tabs defaultValue="overview" className="space-y-6">
          <TabsList className="bg-card border border-border">
            <TabsTrigger
              value="overview"
              className="data-[state=active]:bg-muted data-[state=active]:text-foreground"
            >
              <Banknote className="h-4 w-4 mr-2" />
              Overview
            </TabsTrigger>
            <TabsTrigger
              value="history"
              className="data-[state=active]:bg-muted data-[state=active]:text-foreground"
            >
              <History className="h-4 w-4 mr-2" />
              History
            </TabsTrigger>
            <TabsTrigger
              value="rules"
              className="data-[state=active]:bg-muted data-[state=active]:text-foreground"
            >
              <Settings className="h-4 w-4 mr-2" />
              Rules
            </TabsTrigger>
          </TabsList>

          {/* Overview Tab */}
          <TabsContent value="overview">
            <Card className="bg-card/50 border-border">
              <CardContent className="pt-6 text-sm text-muted-foreground">
                Universes no longer hold their own credits. Credits come from a plan or a credit
                pack and belong to the person who bought them.{' '}
                <Link to="/pricing" className="text-violet-400 hover:underline">
                  See plans and credits
                </Link>
              </CardContent>
            </Card>
          </TabsContent>

          {/* History Tab */}
          <TabsContent value="history">
            <TreasuryHistoryTable universeId={universeId} />
          </TabsContent>

          {/* Rules Tab */}
          <TabsContent value="rules">
            <TreasuryRulesPanel universeId={universeId} />
          </TabsContent>
        </Tabs>
      </div>
    </div>
  );
}
