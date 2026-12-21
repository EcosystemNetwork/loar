/**
 * Shared pieces for the Universe API owner page: types inferred from the
 * server router, the usage-terms editor, and small formatting helpers.
 */
import type { inferRouterInputs, inferRouterOutputs } from '@trpc/server';
import type { AppRouter } from '@loar/shared/trpc';
import { formatEther, parseEther } from 'viem';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';

type Out = inferRouterOutputs<AppRouter>['universeApi'];
type In = inferRouterInputs<AppRouter>['universeApi'];

export type Grant = Out['listGrants'][number];
export type Submission = Out['listSubmissions'][number];
export type Offer = Out['listOffers'][number];
export type License = Out['listLicenses'][number];
export type RoyaltyReport = Out['listRoyaltyReports'][number];
export type Acceptance = Out['listAcceptances'][number];
export type Webhook = Out['listWebhooks'][number];
export type WebhookEvent = Webhook['events'][number];
export type UsageTerms = Grant['terms'];
export type UsageTermsInput = NonNullable<In['setGrant']['terms']>;

export const COVERED_KINDS = ['lore', 'images', 'models', 'animations', 'audio'] as const;

/** The universeApi query keys all start with this, for invalidation. */
export const UNIVERSE_API_KEY = [['universeApi']] as const;

export function shortWallet(addr: string): string {
  return /^0x[0-9a-fA-F]{40}$/.test(addr) ? `${addr.slice(0, 6)}…${addr.slice(-4)}` : addr;
}

export function formatDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? '—'
    : d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

/** For display only: cuts to 6 decimals. Use weiToEthInput for values that get saved back. */
export function formatEth(wei: string): string {
  try {
    const eth = formatEther(BigInt(wei));
    return `${eth.replace(/(\.\d{0,6})\d*$/, '$1').replace(/\.$/, '')} ETH`;
  } catch {
    return `${wei} wei`;
  }
}

/** Parse a typed ETH amount into a wei string, or null if it isn't a valid amount. */
export function ethToWei(eth: string): string | null {
  const trimmed = eth.trim();
  if (!/^\d+(\.\d{1,18})?$/.test(trimmed)) return null;
  try {
    return parseEther(trimmed).toString();
  } catch {
    return null;
  }
}

/** Stored wei price → exact ETH text for an input, so saving it unchanged keeps the price. */
export function weiToEthInput(wei: string): string {
  try {
    return formatEther(BigInt(wei));
  } catch {
    return '';
  }
}

export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : 'Something went wrong';
}

/**
 * Edit usage terms. Royalty is shown as a percent and stored as basis points.
 */
export function TermsEditor({
  value,
  onChange,
  idPrefix,
}: {
  value: UsageTerms;
  onChange: (next: UsageTerms) => void;
  idPrefix: string;
}) {
  const set = <K extends keyof UsageTerms>(key: K, v: UsageTerms[K]) =>
    onChange({ ...value, [key]: v });
  const toggleCover = (kind: (typeof COVERED_KINDS)[number], on: boolean) => {
    const next = on
      ? COVERED_KINDS.filter((k) => k === kind || value.covers.includes(k))
      : value.covers.filter((k) => k !== kind);
    if (next.length) set('covers', next);
  };

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="flex items-start gap-2 text-sm" htmlFor={`${idPrefix}-commercial`}>
          <Checkbox
            id={`${idPrefix}-commercial`}
            checked={value.commercial}
            onCheckedChange={(v) => set('commercial', v === true)}
          />
          <span>
            <span className="font-medium">Commercial use</span>
            <span className="block text-muted-foreground">
              May be used in a game that is sold or monetized
            </span>
          </span>
        </label>
        <label className="flex items-start gap-2 text-sm" htmlFor={`${idPrefix}-derivatives`}>
          <Checkbox
            id={`${idPrefix}-derivatives`}
            checked={value.derivatives}
            onCheckedChange={(v) => set('derivatives', v === true)}
          />
          <span>
            <span className="font-medium">Changes allowed</span>
            <span className="block text-muted-foreground">
              May remesh, restyle, re-rig, or adapt
            </span>
          </span>
        </label>
        <label className="flex items-start gap-2 text-sm" htmlFor={`${idPrefix}-attribution`}>
          <Checkbox
            id={`${idPrefix}-attribution`}
            checked={value.attribution === 'required'}
            onCheckedChange={(v) => set('attribution', v === true ? 'required' : 'none')}
          />
          <span>
            <span className="font-medium">Credit required</span>
            <span className="block text-muted-foreground">The game must credit this universe</span>
          </span>
        </label>
        <div className="space-y-1">
          <Label htmlFor={`${idPrefix}-royalty`}>Royalty on revenue (%)</Label>
          <Input
            id={`${idPrefix}-royalty`}
            type="number"
            inputMode="decimal"
            min={0}
            max={50}
            step={0.25}
            value={value.royaltyBps / 100}
            onChange={(e) => {
              const pct = Number(e.target.value);
              if (Number.isFinite(pct))
                set('royaltyBps', Math.round(Math.min(50, Math.max(0, pct)) * 100));
            }}
          />
        </div>
      </div>

      <div className="space-y-1">
        <Label htmlFor={`${idPrefix}-credit`}>Credit line (optional)</Label>
        <Input
          id={`${idPrefix}-credit`}
          placeholder="Characters from Brassport by …"
          maxLength={300}
          value={value.attributionText ?? ''}
          onChange={(e) => set('attributionText', e.target.value || null)}
        />
      </div>

      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">Covers</legend>
        <div className="flex flex-wrap gap-x-4 gap-y-2">
          {COVERED_KINDS.map((kind) => (
            <label
              key={kind}
              className="flex items-center gap-2 text-sm capitalize"
              htmlFor={`${idPrefix}-cover-${kind}`}
            >
              <Checkbox
                id={`${idPrefix}-cover-${kind}`}
                checked={value.covers.includes(kind)}
                onCheckedChange={(v) => toggleCover(kind, v === true)}
              />
              {kind}
            </label>
          ))}
        </div>
      </fieldset>

      <div className="space-y-1">
        <Label htmlFor={`${idPrefix}-notes`}>Notes (optional)</Label>
        <Textarea
          id={`${idPrefix}-notes`}
          rows={2}
          maxLength={2000}
          placeholder="Anything else, in plain words"
          value={value.notes ?? ''}
          onChange={(e) => set('notes', e.target.value || null)}
        />
      </div>
    </div>
  );
}

export const DEFAULT_GRANT_TERMS: UsageTerms = {
  commercial: false,
  derivatives: true,
  royaltyBps: 0,
  attribution: 'required',
  attributionText: null,
  covers: [...COVERED_KINDS],
  notes: null,
};

export const DEFAULT_LICENSE_TERMS: UsageTerms = { ...DEFAULT_GRANT_TERMS, commercial: true };

export function termsSummary(t: UsageTerms): string {
  return [
    t.commercial ? 'Commercial' : 'Non-commercial',
    t.derivatives ? 'changes allowed' : 'no changes',
    t.royaltyBps ? `${t.royaltyBps / 100}% royalty` : 'no royalty',
    t.attribution === 'required' ? 'credit required' : 'credit optional',
  ].join(' · ');
}
