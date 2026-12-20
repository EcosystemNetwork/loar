/**
 * Paid licenses: the owner's standing offers for using the universe in a game,
 * who bought them, royalty reports, and the record of accepted terms.
 */
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { parseEther } from 'viem';
import { Copy, Loader2, Pencil, Plus } from 'lucide-react';
import { trpc } from '@/utils/trpc';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  DEFAULT_LICENSE_TERMS,
  TermsEditor,
  UNIVERSE_API_KEY,
  errorMessage,
  formatDate,
  formatEth,
  shortWallet,
  termsSummary,
  type Offer,
  type UsageTerms,
} from './shared';

/** Parse a typed ETH amount into a wei string, or null if it isn't a valid amount. */
function ethToWei(eth: string): string | null {
  const trimmed = eth.trim();
  if (!/^\d+(\.\d{1,18})?$/.test(trimmed)) return null;
  try {
    return parseEther(trimmed).toString();
  } catch {
    return null;
  }
}

/** Stored wei price → text for the price field (formatEth without its unit). */
function weiToEthInput(wei: string): string {
  return formatEth(wei).replace(/ ETH$/, '').replace(/ wei$/, '');
}

/** Create a new offer, or edit `offer` when one is passed. */
function OfferForm({
  universeId,
  offer,
  onDone,
}: {
  universeId: string;
  offer?: Offer;
  onDone: () => void;
}) {
  const queryClient = useQueryClient();
  const [title, setTitle] = useState(offer?.title ?? '');
  const [description, setDescription] = useState(offer?.description ?? '');
  const [dealType, setDealType] = useState<'LICENSE' | 'BUY'>(offer?.dealType ?? 'LICENSE');
  const [price, setPrice] = useState(offer ? weiToEthInput(offer.priceWei) : '');
  const [days, setDays] = useState(String(offer?.durationDays ?? 365));
  const [terms, setTerms] = useState<UsageTerms>(offer?.terms ?? DEFAULT_LICENSE_TERMS);
  // Shared success path: refresh all Universe API queries and close the form.
  const done = (msg: string) => {
    toast.success(msg);
    queryClient.invalidateQueries({ queryKey: UNIVERSE_API_KEY });
    onDone();
  };
  const create = useMutation(
    trpc.universeApi.createOffer.mutationOptions({
      onSuccess: () => done('Offer published'),
      onError: (err) => toast.error(errorMessage(err)),
    })
  );
  const update = useMutation(
    trpc.universeApi.updateOffer.mutationOptions({
      onSuccess: () => done('Offer updated'),
      onError: (err) => toast.error(errorMessage(err)),
    })
  );
  const pending = create.isPending || update.isPending;
  const idPrefix = `offer-${offer?.id ?? 'new'}`;

  return (
    <form
      className="space-y-4 rounded-md border bg-muted/30 p-4"
      onSubmit={(e) => {
        e.preventDefault();
        const priceWei = ethToWei(price || '0');
        if (priceWei === null) {
          toast.error('Enter the price in ETH, like 0.05 (use 0 for a free license)');
          return;
        }
        // A perpetual license (BUY) has no end date, so no duration.
        const durationDays = dealType === 'BUY' ? null : Number(days);
        if (dealType === 'LICENSE' && (!Number.isInteger(durationDays) || durationDays! < 1)) {
          toast.error('Enter how many days the license lasts');
          return;
        }
        const body = { title, description, dealType, priceWei, durationDays, terms };
        if (offer) update.mutate({ universeId, offerId: offer.id, ...body });
        else create.mutate({ universeId, ...body });
      }}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1 sm:col-span-2">
          <Label htmlFor={`${idPrefix}-title`}>Name</Label>
          <Input
            id={`${idPrefix}-title`}
            required
            maxLength={200}
            placeholder="Indie game license"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor={`${idPrefix}-type`}>Kind</Label>
          <Select value={dealType} onValueChange={(v) => setDealType(v as 'LICENSE' | 'BUY')}>
            <SelectTrigger id={`${idPrefix}-type`}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="LICENSE">License for a set time</SelectItem>
              <SelectItem value="BUY">Perpetual license</SelectItem>
            </SelectContent>
          </Select>
        </div>
        {dealType === 'LICENSE' && (
          <div className="space-y-1">
            <Label htmlFor={`${idPrefix}-days`}>Lasts (days)</Label>
            <Input
              id={`${idPrefix}-days`}
              type="number"
              min={1}
              max={3650}
              value={days}
              onChange={(e) => setDays(e.target.value)}
            />
          </div>
        )}
        <div className="space-y-1">
          <Label htmlFor={`${idPrefix}-price`}>Price (ETH)</Label>
          <Input
            id={`${idPrefix}-price`}
            inputMode="decimal"
            placeholder="0.05"
            value={price}
            onChange={(e) => setPrice(e.target.value)}
          />
          <p className="text-xs text-muted-foreground">
            0 makes it free. Paid to your wallet directly.
          </p>
        </div>
        <div className="space-y-1 sm:col-span-2">
          <Label htmlFor={`${idPrefix}-desc`}>Description (optional)</Label>
          <Textarea
            id={`${idPrefix}-desc`}
            rows={2}
            maxLength={4000}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
          />
        </div>
      </div>
      <div>
        <p className="mb-2 text-sm font-medium">What a buyer may do with the IP</p>
        <TermsEditor value={terms} onChange={setTerms} idPrefix={idPrefix} />
      </div>
      {offer && (
        <p className="text-xs text-muted-foreground">
          Changes apply to new buyers. Anyone who already bought keeps the terms they bought.
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" disabled={pending}>
          {pending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
          {offer ? 'Save' : 'Publish offer'}
        </Button>
      </div>
    </form>
  );
}

/** One offer with its price, terms and sales, plus edit and pause/resume. */
function OfferRow({ universeId, offer }: { universeId: string; offer: Offer }) {
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState(false);
  const toggle = useMutation(
    trpc.universeApi.updateOffer.mutationOptions({
      onSuccess: (o) => {
        toast.success(o.active ? 'Offer is on sale' : 'Offer paused');
        queryClient.invalidateQueries({ queryKey: UNIVERSE_API_KEY });
      },
      onError: (err) => toast.error(errorMessage(err)),
    })
  );
  return (
    <li className="space-y-3 py-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium">{offer.title}</span>
            <Badge variant={offer.active ? 'default' : 'outline'}>
              {offer.active ? 'On sale' : 'Paused'}
            </Badge>
          </div>
          <p className="text-sm">
            {offer.priceWei === '0' ? 'Free' : formatEth(offer.priceWei)} ·{' '}
            {offer.dealType === 'BUY' ? 'perpetual' : `${offer.durationDays} days`} ·{' '}
            {offer.totalSales} sold
          </p>
          <p className="text-xs text-muted-foreground">{termsSummary(offer.terms)}</p>
        </div>
        {!editing && (
          <div className="flex gap-2">
            <Button size="sm" variant="outline" onClick={() => setEditing(true)}>
              <Pencil className="mr-1 h-4 w-4" /> Edit
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={toggle.isPending}
              onClick={() =>
                toggle.mutate({ universeId, offerId: offer.id, active: !offer.active })
              }
            >
              {offer.active ? 'Pause' : 'Resume'}
            </Button>
          </div>
        )}
      </div>
      {editing && (
        <OfferForm universeId={universeId} offer={offer} onDone={() => setEditing(false)} />
      )}
    </li>
  );
}

/** Shortened transaction hash with a copy button, or a dash when nothing was paid on-chain. */
function TxLink({ hash }: { hash: string | null }) {
  if (!hash) return <span className="text-muted-foreground">—</span>;
  return (
    <span className="inline-flex items-center gap-1 font-mono text-xs" title={hash}>
      {hash.slice(0, 10)}…
      <button
        type="button"
        className="text-muted-foreground hover:text-foreground"
        aria-label="Copy transaction hash"
        onClick={() => navigator.clipboard.writeText(hash).then(() => toast.success('Copied'))}
      >
        <Copy className="h-3 w-3" />
      </button>
    </span>
  );
}

/** Licenses tab: offers for sale, licenses sold, and royalty reports. */
export function LicensesTab({ universeId }: { universeId: string }) {
  const [creating, setCreating] = useState(false);
  const offers = useQuery(trpc.universeApi.listOffers.queryOptions({ universeId }));
  const sales = useQuery(trpc.universeApi.listLicenses.queryOptions({ universeId }));
  const royalties = useQuery(trpc.universeApi.listRoyaltyReports.queryOptions({ universeId }));
  // Sales store only the offer id; fall back to it if the offer isn't in the list.
  const offerTitle = (id: string) => offers.data?.find((o) => o.id === id)?.title ?? id;

  return (
    <div className="space-y-8">
      <section>
        <div className="flex items-center justify-between gap-3">
          <div>
            <h3 className="text-base font-semibold">Offers</h3>
            <p className="text-sm text-muted-foreground">
              What a game studio can buy without asking you first. Payment goes straight to your
              wallet on-chain.
            </p>
          </div>
          {!creating && (
            <Button size="sm" variant="outline" onClick={() => setCreating(true)}>
              <Plus className="mr-1 h-4 w-4" /> New offer
            </Button>
          )}
        </div>
        {creating && (
          <div className="mt-3">
            <OfferForm universeId={universeId} onDone={() => setCreating(false)} />
          </div>
        )}
        {offers.isLoading ? (
          <Loader2 className="mx-auto my-6 h-5 w-5 animate-spin text-muted-foreground" />
        ) : !offers.data?.length ? (
          !creating && <p className="py-3 text-sm text-muted-foreground">No offers yet.</p>
        ) : (
          <ul className="divide-y">
            {offers.data.map((o) => (
              <OfferRow key={o.id} universeId={universeId} offer={o} />
            ))}
          </ul>
        )}
      </section>

      <section>
        <h3 className="text-base font-semibold">Licenses sold</h3>
        {!sales.data?.length ? (
          <p className="py-3 text-sm text-muted-foreground">None yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-left text-xs text-muted-foreground">
                <tr>
                  <th className="py-2 pr-3 font-medium">Buyer</th>
                  <th className="py-2 pr-3 font-medium">Offer</th>
                  <th className="py-2 pr-3 font-medium">Paid</th>
                  <th className="py-2 pr-3 font-medium">Runs</th>
                  <th className="py-2 font-medium">Payment</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {sales.data.map((d) => (
                  <tr key={d.id}>
                    <td className="py-2 pr-3 font-mono text-xs" title={d.buyer}>
                      {shortWallet(d.buyer)}
                    </td>
                    <td className="py-2 pr-3">{offerTitle(d.offerId)}</td>
                    <td className="py-2 pr-3">
                      {d.pricePaid === '0' ? 'Free' : formatEth(d.pricePaid)}
                    </td>
                    <td className="py-2 pr-3">
                      {formatDate(d.startTime)} → {d.endTime ? formatDate(d.endTime) : 'no end'}
                    </td>
                    <td className="py-2">
                      <TxLink hash={d.txHash} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section>
        <h3 className="text-base font-semibold">Royalty reports</h3>
        <p className="text-sm text-muted-foreground">
          Licensees with a royalty report each period and pay you on-chain. LOAR checks the payment
          reached your wallet. It cannot check their reported revenue.
        </p>
        {!royalties.data?.length ? (
          <p className="py-3 text-sm text-muted-foreground">None yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-left text-xs text-muted-foreground">
                <tr>
                  <th className="py-2 pr-3 font-medium">Licensee</th>
                  <th className="py-2 pr-3 font-medium">Period</th>
                  <th className="py-2 pr-3 font-medium">Reported revenue</th>
                  <th className="py-2 pr-3 font-medium">Royalty paid</th>
                  <th className="py-2 font-medium">Payment</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {royalties.data.map((r) => (
                  <tr key={r.id}>
                    <td className="py-2 pr-3 font-mono text-xs" title={r.licensee}>
                      {shortWallet(r.licensee)}
                    </td>
                    <td className="py-2 pr-3">
                      {formatDate(r.periodStart)} → {formatDate(r.periodEnd)}
                    </td>
                    <td className="py-2 pr-3">
                      {r.grossRevenue} {r.currency}{' '}
                      <span className="text-xs text-muted-foreground">
                        ({r.royaltyBps / 100}% owed)
                      </span>
                    </td>
                    <td className="py-2 pr-3">{formatEth(r.amountWei)}</td>
                    <td className="py-2">
                      <TxLink hash={r.txHash} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

/** Records tab: who accepted which terms, and when. */
export function RecordsTab({ universeId }: { universeId: string }) {
  const { data, isLoading } = useQuery(
    trpc.universeApi.listAcceptances.queryOptions({ universeId })
  );
  if (isLoading)
    return <Loader2 className="mx-auto my-8 h-6 w-6 animate-spin text-muted-foreground" />;
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">
        Every time someone accepts terms for this universe, LOAR keeps a full copy of what they
        agreed to.
      </p>
      {!data?.length ? (
        <p className="py-3 text-sm text-muted-foreground">No one has accepted terms yet.</p>
      ) : (
        <ul className="divide-y">
          {data.map((a) => (
            <li key={`${a.wallet}-${a.termsId}`} className="space-y-1 py-3">
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <span className="font-mono" title={a.wallet}>
                  {shortWallet(a.wallet)}
                </span>
                <Badge variant="outline">{a.basis}</Badge>
                <span className="text-muted-foreground">accepted {formatDate(a.acceptedAt)}</span>
              </div>
              <p className="text-sm">{a.summary}</p>
              <p className="font-mono text-xs text-muted-foreground">{a.termsId}</p>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
