/**
 * Who can use the universe through the API: pending requests, invitations,
 * active grants (with their usage terms), and the public settings.
 */
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Check, Loader2, Pencil, UserPlus, X } from 'lucide-react';
import { trpc, trpcClient } from '@/utils/trpc';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  DEFAULT_GRANT_TERMS,
  TermsEditor,
  UNIVERSE_API_KEY,
  errorMessage,
  formatDate,
  termsSummary,
  type Grant,
  type UsageTerms,
} from './shared';
import { AccountName } from '@/components/AccountName';
import { findAccountId, useAccountName } from '@/hooks/useAccountName';

type GrantInput = Parameters<typeof trpcClient.universeApi.setGrant.mutate>[0];

/** Returns a function that refetches all Universe API data after a change. */
function useInvalidate() {
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: UNIVERSE_API_KEY });
}

/** Approve, invite, or edit: one form for a grant's permissions, expiry, and terms. */
function GrantForm({
  universeId,
  grant,
  onDone,
}: {
  universeId: string;
  grant?: Grant;
  onDone: () => void;
}) {
  const invalidate = useInvalidate();
  const [grantee, setGrantee] = useState(grant?.grantee ?? '');
  const [canSubmit, setCanSubmit] = useState(grant ? grant.permissions.includes('submit') : true);
  const [expires, setExpires] = useState(grant?.expiresAt ? grant.expiresAt.slice(0, 10) : '');
  const [label, setLabel] = useState(grant?.label ?? '');
  const [terms, setTerms] = useState<UsageTerms>(grant?.terms ?? DEFAULT_GRANT_TERMS);
  const save = useMutation({
    mutationFn: async (input: GrantInput) =>
      trpcClient.universeApi.setGrant.mutate({
        ...input,
        grantee: grant?.grantee ?? (await findAccountId(input.grantee)),
      }),
    onSuccess: () => {
      toast.success(grant?.status === 'pending' ? 'Request approved' : 'Access saved');
      invalidate();
      onDone();
    },
    onError: (err) => toast.error(errorMessage(err)),
  });
  const idPrefix = `grant-${grant?.grantee ?? 'new'}`;

  return (
    <form
      className="space-y-4 rounded-md border bg-muted/30 p-4"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate({
          universeId,
          grantee: grantee.trim(),
          permissions: canSubmit ? ['read', 'submit'] : ['read'],
          // Access lasts through the end of the chosen day (UTC).
          expiresAt: expires ? new Date(`${expires}T23:59:59Z`).toISOString() : null,
          label: label || undefined,
          terms,
        });
      }}
    >
      {!grant && (
        <div className="space-y-1">
          <Label htmlFor={`${idPrefix}-wallet`}>Username</Label>
          <Input
            id={`${idPrefix}-wallet`}
            required
            placeholder="@username"
            value={grantee}
            onChange={(e) => setGrantee(e.target.value)}
          />
        </div>
      )}
      <div className="grid gap-3 sm:grid-cols-3">
        <div className="space-y-1">
          <Label htmlFor={`${idPrefix}-label`}>Label</Label>
          <Input
            id={`${idPrefix}-label`}
            placeholder="Studio name"
            maxLength={120}
            value={label}
            onChange={(e) => setLabel(e.target.value)}
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor={`${idPrefix}-expires`}>Ends on (optional)</Label>
          <Input
            id={`${idPrefix}-expires`}
            type="date"
            min={new Date(Date.now() + 86_400_000).toISOString().slice(0, 10)}
            value={expires}
            onChange={(e) => setExpires(e.target.value)}
          />
        </div>
        <label className="flex items-center gap-2 pt-6 text-sm" htmlFor={`${idPrefix}-submit`}>
          <Checkbox
            id={`${idPrefix}-submit`}
            checked={canSubmit}
            onCheckedChange={(v) => setCanSubmit(v === true)}
          />
          Can submit work
        </label>
      </div>
      <div>
        <p className="mb-2 text-sm font-medium">What they may do with the IP</p>
        <TermsEditor value={terms} onChange={setTerms} idPrefix={idPrefix} />
      </div>
      <p className="text-xs text-muted-foreground">
        Changing the terms asks the grantee to accept them again before they can download assets.
      </p>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" disabled={save.isPending}>
          {save.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
          {grant?.status === 'pending' ? 'Approve' : grant ? 'Save' : 'Give access'}
        </Button>
      </div>
    </form>
  );
}

/** One wallet's request or grant, with review/edit and decline/revoke actions. */
function GrantRow({ universeId, grant }: { universeId: string; grant: Grant }) {
  const invalidate = useInvalidate();
  const [editing, setEditing] = useState(false);
  const { label: granteeName } = useAccountName(grant.grantee);
  const revoke = useMutation(
    trpc.universeApi.revokeGrant.mutationOptions({
      onSuccess: () => {
        toast.success(grant.status === 'pending' ? 'Request declined' : 'Access revoked');
        invalidate();
      },
      onError: (err) => toast.error(errorMessage(err)),
    })
  );

  return (
    <li className="space-y-3 py-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <AccountName uid={grant.grantee} link className="text-sm font-medium hover:underline" />
            {grant.label && <span className="text-sm text-muted-foreground">{grant.label}</span>}
            <Badge variant="outline">
              {grant.permissions.includes('submit') ? 'Read + submit' : 'Read'}
            </Badge>
            {grant.expiresAt && (
              <span className="text-xs text-muted-foreground">
                until {formatDate(grant.expiresAt)}
              </span>
            )}
          </div>
          {grant.status === 'pending' && grant.message && (
            <p className="text-sm text-muted-foreground">“{grant.message}”</p>
          )}
          {grant.status !== 'pending' && (
            <p className="text-xs text-muted-foreground">{termsSummary(grant.terms)}</p>
          )}
        </div>
        {grant.status !== 'revoked' && !editing && (
          <div className="flex gap-2">
            <Button
              size="sm"
              variant={grant.status === 'pending' ? 'default' : 'outline'}
              onClick={() => setEditing(true)}
            >
              {grant.status === 'pending' ? (
                <>
                  <Check className="mr-1 h-4 w-4" /> Review
                </>
              ) : (
                <>
                  <Pencil className="mr-1 h-4 w-4" /> Edit
                </>
              )}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={revoke.isPending}
              onClick={() => {
                // Declining a request needs no confirmation; cutting off access does.
                if (
                  grant.status === 'active' &&
                  !confirm(`Revoke access for ${granteeName || 'this account'}?`)
                )
                  return;
                revoke.mutate({ universeId, grantee: grant.grantee });
              }}
            >
              <X className="mr-1 h-4 w-4" />
              {grant.status === 'pending' ? 'Decline' : 'Revoke'}
            </Button>
          </div>
        )}
      </div>
      {editing && (
        <GrantForm universeId={universeId} grant={grant} onDone={() => setEditing(false)} />
      )}
    </li>
  );
}

/** Rows for a set of grants, or the `empty` message. */
function GrantList({
  universeId,
  grants,
  empty,
}: {
  universeId: string;
  grants: Grant[];
  empty: string;
}) {
  if (!grants.length) return <p className="py-3 text-sm text-muted-foreground">{empty}</p>;
  return (
    <ul className="divide-y">
      {grants.map((g) => (
        <GrantRow key={g.grantee} universeId={universeId} grant={g} />
      ))}
    </ul>
  );
}

/** Access tab: pending requests, granted wallets, and a collapsed list of revoked ones. */
export function AccessTab({ universeId }: { universeId: string }) {
  const [inviting, setInviting] = useState(false);
  const { data: grants, isLoading } = useQuery(
    trpc.universeApi.listGrants.queryOptions({ universeId })
  );
  if (isLoading)
    return <Loader2 className="mx-auto my-8 h-6 w-6 animate-spin text-muted-foreground" />;
  const pending = grants?.filter((g) => g.status === 'pending') ?? [];
  const active = grants?.filter((g) => g.status === 'active') ?? [];
  const revoked = grants?.filter((g) => g.status === 'revoked') ?? [];

  return (
    <div className="space-y-8">
      <section>
        <h3 className="text-base font-semibold">
          Requests {pending.length > 0 && <Badge className="ml-1">{pending.length}</Badge>}
        </h3>
        <p className="text-sm text-muted-foreground">
          Developers and artists asking to use this universe.
        </p>
        <GrantList universeId={universeId} grants={pending} empty="No requests waiting." />
      </section>

      <section>
        <div className="flex items-center justify-between gap-3">
          <div>
            <h3 className="text-base font-semibold">Granted access</h3>
            <p className="text-sm text-muted-foreground">
              These accounts can download assets once they accept their terms. Private universes are
              invite-only.
            </p>
          </div>
          {!inviting && (
            <Button size="sm" variant="outline" onClick={() => setInviting(true)}>
              <UserPlus className="mr-1 h-4 w-4" /> Invite someone
            </Button>
          )}
        </div>
        {inviting && (
          <div className="mt-3">
            <GrantForm universeId={universeId} onDone={() => setInviting(false)} />
          </div>
        )}
        <GrantList
          universeId={universeId}
          grants={active}
          empty="No one has been granted access yet."
        />
      </section>

      {revoked.length > 0 && (
        <details>
          <summary className="cursor-pointer text-sm text-muted-foreground">
            Revoked ({revoked.length})
          </summary>
          <GrantList universeId={universeId} grants={revoked} empty="" />
        </details>
      )}
    </div>
  );
}

/** Settings tab: what anyone with an API key can do without being granted access. */
export function SettingsTab({
  universeId,
  settings,
}: {
  universeId: string;
  settings:
    | {
        publicRead: boolean;
        publicAssets: boolean;
        openSubmissions: boolean;
        publicTerms: UsageTerms;
        customPublicTerms: boolean;
      }
    | undefined;
}) {
  const invalidate = useInvalidate();
  const [publicRead, setPublicRead] = useState(settings?.publicRead ?? true);
  const [publicAssets, setPublicAssets] = useState(settings?.publicAssets ?? false);
  const [openSubmissions, setOpenSubmissions] = useState(settings?.openSubmissions ?? false);
  const [customTerms, setCustomTerms] = useState(settings?.customPublicTerms ?? false);
  // Starting terms for public readers are stricter than for a grant: no
  // derivatives, and only lore and images.
  const [terms, setTerms] = useState<UsageTerms>(
    settings?.publicTerms ?? {
      ...DEFAULT_GRANT_TERMS,
      derivatives: false,
      covers: ['lore', 'images'],
    }
  );
  const save = useMutation(
    trpc.universeApi.updateSettings.mutationOptions({
      onSuccess: (next) => {
        toast.success('Settings saved');
        setTerms(next.publicTerms);
        invalidate();
      },
      onError: (err) => toast.error(errorMessage(err)),
    })
  );

  const toggles = [
    {
      id: 'publicRead',
      checked: publicRead,
      set: setPublicRead,
      title: 'Anyone with an API key can read the canon',
      body: 'Names, lore, relations, style rules, and portraits. Has no effect on a private universe.',
    },
    {
      id: 'publicAssets',
      checked: publicAssets,
      set: setPublicAssets,
      title: 'Public readers also get models, rigs, and audio',
      body: 'Off: only people you grant access, your team, and licensees get assets.',
    },
    {
      id: 'openSubmissions',
      checked: openSubmissions,
      set: setOpenSubmissions,
      title: 'Anyone who can read may submit work for review',
      body: 'Off: only your team and people you grant with "can submit".',
    },
  ];

  return (
    <form
      className="space-y-6"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate({
          universeId,
          publicRead,
          publicAssets,
          openSubmissions,
          // Unticking custom terms after saving some resets to reference only.
          ...(customTerms
            ? { publicTerms: terms }
            : settings?.customPublicTerms
              ? { publicTerms: null }
              : {}),
        });
      }}
    >
      <div className="space-y-4">
        {toggles.map((t) => (
          <label key={t.id} className="flex items-start gap-3" htmlFor={`settings-${t.id}`}>
            <Checkbox
              id={`settings-${t.id}`}
              checked={t.checked}
              onCheckedChange={(v) => t.set(v === true)}
            />
            <span className="text-sm">
              <span className="font-medium">{t.title}</span>
              <span className="block text-muted-foreground">{t.body}</span>
            </span>
          </label>
        ))}
      </div>

      <div className="space-y-3 border-t pt-4">
        <label className="flex items-start gap-3" htmlFor="settings-customTerms">
          <Checkbox
            id="settings-customTerms"
            checked={customTerms}
            onCheckedChange={(v) => setCustomTerms(v === true)}
          />
          <span className="text-sm">
            <span className="font-medium">Set terms for public readers</span>
            <span className="block text-muted-foreground">
              By default public readers may look but not ship anything. Tick this to allow more, for
              example free non-commercial fan games.
            </span>
          </span>
        </label>
        {customTerms && <TermsEditor value={terms} onChange={setTerms} idPrefix="public" />}
      </div>

      <div className="flex justify-end">
        <Button type="submit" disabled={save.isPending}>
          {save.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
          Save settings
        </Button>
      </div>
    </form>
  );
}
