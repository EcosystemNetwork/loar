/**
 * Webhooks for the universe owner: register an https endpoint, pick events,
 * see the last delivery, send a test ping, rotate the signing secret.
 * The secret is shown once, when created or rotated.
 */
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Check, Copy, Loader2, Plus, RefreshCw, Send, Trash2 } from 'lucide-react';
import { trpc } from '@/utils/trpc';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  UNIVERSE_API_KEY,
  errorMessage,
  formatDate,
  type Webhook,
  type WebhookEvent,
} from './shared';

const DOCS_URL = 'https://github.com/EcosystemNetwork/loar/blob/main/docs/universe-api.md#webhooks';

const EVENT_LABEL: Record<WebhookEvent, string> = {
  'submission.created': 'Someone submits work',
  'submission.withdrawn': 'A submission is withdrawn',
  'access.requested': 'Someone asks for access',
  'terms.accepted': 'Someone accepts your terms',
  'license.purchased': 'A license is bought',
  'royalty.reported': 'A licensee reports royalties',
  'submission.reviewed': 'Your own submission is reviewed',
  'grant.updated': 'Your own access changes',
};
const OWNER_EVENTS = Object.keys(EVENT_LABEL).slice(0, 6) as WebhookEvent[];

function SecretOnce({ secret, onDone }: { secret: string; onDone: () => void }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="space-y-2 rounded-lg border border-violet-500/40 bg-violet-500/5 p-4">
      <p className="text-sm font-medium">Signing secret: copy it now, it is shown only once.</p>
      <div className="flex gap-2">
        <Input readOnly value={secret} className="font-mono text-xs" aria-label="Signing secret" />
        <Button
          variant="outline"
          size="icon"
          aria-label="Copy secret"
          onClick={() =>
            navigator.clipboard.writeText(secret).then(
              () => setCopied(true),
              () => toast.error('Could not copy; select and copy it by hand')
            )
          }
        >
          {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">
        Your receiver uses it to check the <code>X-Loar-Signature</code> header. The SDKs do this
        for you.
      </p>
      <Button size="sm" variant="secondary" onClick={onDone}>
        I saved it
      </Button>
    </div>
  );
}

function EventPicker({
  value,
  onChange,
  idPrefix,
}: {
  value: WebhookEvent[];
  onChange: (next: WebhookEvent[]) => void;
  idPrefix: string;
}) {
  return (
    <fieldset className="space-y-2">
      <legend className="text-sm font-medium">Events</legend>
      <div className="grid gap-2 sm:grid-cols-2">
        {OWNER_EVENTS.map((e) => (
          <label key={e} className="flex items-start gap-2 text-sm" htmlFor={`${idPrefix}-${e}`}>
            <Checkbox
              id={`${idPrefix}-${e}`}
              checked={value.includes(e)}
              onCheckedChange={(on) =>
                onChange(
                  on === true
                    ? OWNER_EVENTS.filter((x) => x === e || value.includes(x))
                    : value.filter((x) => x !== e)
                )
              }
            />
            <span>
              {EVENT_LABEL[e]}
              <code className="block text-xs text-muted-foreground">{e}</code>
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function WebhookRow({
  universeId,
  hook,
  onSecret,
}: {
  universeId: string;
  hook: Webhook;
  onSecret: (s: string) => void;
}) {
  const queryClient = useQueryClient();
  const refresh = () => queryClient.invalidateQueries({ queryKey: UNIVERSE_API_KEY });
  const [editing, setEditing] = useState(false);
  const [events, setEvents] = useState<WebhookEvent[]>(hook.events);

  const update = useMutation(
    trpc.universeApi.updateWebhook.mutationOptions({
      onSuccess: (res) => {
        if (res.secret) onSecret(res.secret);
        setEditing(false);
        refresh();
      },
      onError: (err) => toast.error(errorMessage(err)),
    })
  );
  const remove = useMutation(
    trpc.universeApi.deleteWebhook.mutationOptions({
      onSuccess: () => {
        toast.success('Webhook deleted');
        refresh();
      },
      onError: (err) => toast.error(errorMessage(err)),
    })
  );
  const test = useMutation(
    trpc.universeApi.testWebhook.mutationOptions({
      onSuccess: () => {
        toast.success('Test ping queued. Refresh in a few seconds to see the result.');
        setTimeout(refresh, 5000);
      },
      onError: (err) => toast.error(errorMessage(err)),
    })
  );
  const busy = update.isPending || remove.isPending || test.isPending;
  const last = hook.lastDelivery;

  return (
    <li className="space-y-3 rounded-lg border p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 space-y-1">
          <p className="truncate font-mono text-sm" title={hook.url}>
            {hook.url}
          </p>
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            {hook.active ? (
              <Badge variant="secondary">On</Badge>
            ) : (
              <Badge variant="outline">Off</Badge>
            )}
            <span>
              {hook.events.length} event{hook.events.length === 1 ? '' : 's'}
            </span>
            <span>· added {formatDate(hook.createdAt)}</span>
          </div>
        </div>
        <div className="flex flex-wrap gap-1">
          <Button
            size="sm"
            variant="outline"
            disabled={busy || !hook.active}
            onClick={() => test.mutate({ universeId, webhookId: hook.id })}
          >
            <Send className="mr-1 h-3.5 w-3.5" /> Test
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => update.mutate({ universeId, webhookId: hook.id, active: !hook.active })}
          >
            {hook.active ? 'Turn off' : 'Turn on'}
          </Button>
          <Button size="sm" variant="outline" disabled={busy} onClick={() => setEditing(!editing)}>
            Events
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => {
              if (window.confirm('Make a new secret? The old one stops working right away.'))
                update.mutate({ universeId, webhookId: hook.id, rotateSecret: true });
            }}
          >
            <RefreshCw className="mr-1 h-3.5 w-3.5" /> New secret
          </Button>
          <Button
            size="sm"
            variant="ghost"
            aria-label="Delete webhook"
            disabled={busy}
            onClick={() => {
              if (window.confirm('Delete this webhook?'))
                remove.mutate({ universeId, webhookId: hook.id });
            }}
          >
            <Trash2 className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>

      {hook.disabledReason && (
        <p className="text-sm text-destructive">Turned off: {hook.disabledReason}</p>
      )}
      <p className="text-xs text-muted-foreground">
        {last
          ? `Last delivery ${formatDate(last.at)}: ${
              last.ok
                ? `delivered (${last.statusCode ?? 'ok'})`
                : `failed${last.statusCode ? ` (${last.statusCode})` : ''}${last.error ? `: ${last.error}` : ''}`
            }${hook.consecutiveFailures ? ` · ${hook.consecutiveFailures} failures in a row` : ''}`
          : 'No deliveries yet.'}
      </p>

      {editing && (
        <div className="space-y-3 border-t pt-3">
          <EventPicker value={events} onChange={setEvents} idPrefix={`edit-${hook.id}`} />
          <Button
            size="sm"
            disabled={busy || events.length === 0}
            onClick={() => update.mutate({ universeId, webhookId: hook.id, events })}
          >
            Save events
          </Button>
        </div>
      )}
    </li>
  );
}

export function WebhooksTab({ universeId }: { universeId: string }) {
  const queryClient = useQueryClient();
  const hooks = useQuery(trpc.universeApi.listWebhooks.queryOptions({ universeId }));
  const [url, setUrl] = useState('');
  const [events, setEvents] = useState<WebhookEvent[]>(OWNER_EVENTS);
  const [secret, setSecret] = useState<string | null>(null);

  const create = useMutation(
    trpc.universeApi.createWebhook.mutationOptions({
      onSuccess: (res) => {
        setSecret(res.secret);
        setUrl('');
        queryClient.invalidateQueries({ queryKey: UNIVERSE_API_KEY });
      },
      onError: (err) => toast.error(errorMessage(err)),
    })
  );

  return (
    <div className="space-y-6">
      <p className="text-sm text-muted-foreground">
        Get a signed POST to your server when something happens here, instead of checking the page.
        Failed deliveries are retried; an endpoint that keeps failing is turned off.{' '}
        <a href={DOCS_URL} target="_blank" rel="noreferrer noopener" className="underline">
          How to receive them
        </a>
      </p>

      {secret && <SecretOnce secret={secret} onDone={() => setSecret(null)} />}

      <form
        className="space-y-4 rounded-lg border p-4"
        onSubmit={(e) => {
          e.preventDefault();
          create.mutate({ universeId, url: url.trim(), events });
        }}
      >
        <div className="space-y-1">
          <Label htmlFor="webhook-url">Endpoint URL</Label>
          <Input
            id="webhook-url"
            type="url"
            required
            placeholder="https://your-server.example/loar-webhook"
            maxLength={2000}
            value={url}
            onChange={(e) => setUrl(e.target.value)}
          />
        </div>
        <EventPicker value={events} onChange={setEvents} idPrefix="new" />
        <Button type="submit" disabled={create.isPending || !url.trim() || events.length === 0}>
          {create.isPending ? (
            <Loader2 className="mr-1 h-4 w-4 animate-spin" />
          ) : (
            <Plus className="mr-1 h-4 w-4" />
          )}
          Add webhook
        </Button>
      </form>

      {hooks.isLoading ? (
        <Loader2 className="mx-auto h-5 w-5 animate-spin text-muted-foreground" />
      ) : hooks.error ? (
        <p className="text-sm text-destructive">{errorMessage(hooks.error)}</p>
      ) : hooks.data?.length ? (
        <ul className="space-y-3">
          {hooks.data.map((h) => (
            <WebhookRow key={h.id} universeId={universeId} hook={h} onSecret={setSecret} />
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted-foreground">No webhooks yet.</p>
      )}
    </div>
  );
}
