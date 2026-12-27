/**
 * Review queue for work artists and studios submit through the Universe API.
 * Approving applies it to canon (reference sheet, model, audio, or a new
 * entity) and credits the submitter on the entity.
 */
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Check, ExternalLink, Loader2, X } from 'lucide-react';
import { trpc } from '@/utils/trpc';
import { ModelViewer } from '@/components/ModelViewerLazy';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  UNIVERSE_API_KEY,
  errorMessage,
  formatDate,
  shortAccount,
  type Submission,
} from './shared';

const KIND_LABEL: Record<Submission['kind'], string> = {
  image: 'Image',
  model: '3D model',
  audio: 'Audio',
  entity: 'New entity',
};

interface FitCheck {
  pass?: boolean;
  overlapPairs?: number;
  tries?: number;
  gearBone?: string | null;
  gear?: string | null;
  renders?: string[];
  tool?: string;
  reportUrl?: string;
}

const isHttps = (v: unknown): v is string => typeof v === 'string' && v.startsWith('https://');

/** A fit-check report sent with a model, shown so the owner can judge the fit. */
function FitCheckPanel({ s }: { s: Submission }) {
  const fit = (s.metadata as { fitCheck?: FitCheck } | null)?.fitCheck;
  if (!fit || typeof fit !== 'object') return null;
  const renders = (Array.isArray(fit.renders) ? fit.renders : []).filter(isHttps).slice(0, 12);
  const facts: Array<[string, string]> = [];
  if (typeof fit.overlapPairs === 'number') facts.push(['Overlaps', String(fit.overlapPairs)]);
  if (typeof fit.tries === 'number') facts.push(['Tries', String(fit.tries)]);
  if (fit.gear) facts.push(['Gear', String(fit.gear)]);
  if (fit.gearBone) facts.push(['Bone', String(fit.gearBone)]);
  return (
    <div className="space-y-2 rounded-md border p-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">Fit check</span>
        <Badge variant={fit.pass ? 'secondary' : 'destructive'}>
          {fit.pass ? 'Passed' : 'Did not pass'}
        </Badge>
        {fit.tool && <span className="text-xs text-muted-foreground">by {String(fit.tool)}</span>}
        {isHttps(fit.reportUrl) && (
          <a
            href={fit.reportUrl}
            target="_blank"
            rel="noreferrer noopener"
            className="inline-flex items-center gap-1 text-xs underline"
          >
            Full report <ExternalLink className="h-3 w-3" />
          </a>
        )}
      </div>
      {facts.length > 0 && (
        <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-xs sm:grid-cols-4">
          {facts.map(([k, v]) => (
            <div key={k}>
              <dt className="text-muted-foreground">{k}</dt>
              <dd className="font-mono">{v}</dd>
            </div>
          ))}
        </dl>
      )}
      {renders.length > 0 && (
        <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
          {renders.map((src) => (
            <a key={src} href={src} target="_blank" rel="noreferrer noopener">
              <img
                src={src}
                alt="Fit-check render"
                loading="lazy"
                referrerPolicy="no-referrer"
                className="aspect-square w-full rounded border bg-muted object-cover"
              />
            </a>
          ))}
        </div>
      )}
    </div>
  );
}

function Preview({ s }: { s: Submission }) {
  if (!s.url) return null;
  const looksLikeModel = s.kind === 'model' || /\.(glb|gltf)(\?|$)/i.test(s.url);
  if (s.kind === 'image' || (s.kind === 'entity' && !looksLikeModel)) {
    return (
      <a href={s.url} target="_blank" rel="noreferrer noopener" className="block">
        <img
          src={s.url}
          alt={s.title}
          loading="lazy"
          className="max-h-64 w-full rounded-md border bg-muted object-contain"
        />
      </a>
    );
  }
  if (looksLikeModel) {
    return (
      <ModelViewer src={s.url} alt={s.title} className="h-64 w-full rounded-md border bg-muted" />
    );
  }
  if (s.kind === 'audio') {
    return <audio controls preload="none" src={s.url} className="w-full" />;
  }
  return null;
}

function SubmissionCard({ universeId, s }: { universeId: string; s: Submission }) {
  const queryClient = useQueryClient();
  const [note, setNote] = useState('');
  const [setAsPortrait, setSetAsPortrait] = useState(false);
  const [setAsPrimaryModel, setSetAsPrimaryModel] = useState(true);
  const review = useMutation(
    trpc.universeApi.reviewSubmission.mutationOptions({
      onSuccess: (res) => {
        toast.success(res.status === 'approved' ? 'Approved and added to canon' : 'Rejected');
        queryClient.invalidateQueries({ queryKey: UNIVERSE_API_KEY });
      },
      onError: (err) => toast.error(errorMessage(err)),
    })
  );
  const decide = (decision: 'approve' | 'reject') =>
    review.mutate({
      universeId,
      submissionId: s.id,
      decision,
      note: note || undefined,
      ...(s.kind === 'image' ? { setAsPortrait } : {}),
      ...(s.kind === 'model' ? { setAsPrimaryModel } : {}),
    });

  return (
    <li className="grid gap-4 rounded-lg border p-4 md:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]">
      <div className="space-y-2">
        <Preview s={s} />
        {s.url && (
          <a
            href={s.url}
            target="_blank"
            rel="noreferrer noopener"
            className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
          >
            Open file <ExternalLink className="h-3 w-3" />
          </a>
        )}
      </div>
      <div className="space-y-3">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="secondary">{KIND_LABEL[s.kind]}</Badge>
            {s.audioRole && <Badge variant="outline">{s.audioRole}</Badge>}
            <Badge variant="outline">
              {s.rights === 'original' ? 'Original work' : 'Licensed work'}
            </Badge>
          </div>
          <h4 className="font-semibold">{s.title}</h4>
          <p className="text-xs text-muted-foreground">
            From{' '}
            <span className="font-mono" title={s.submitter}>
              {s.credit ?? shortAccount(s.submitter)}
            </span>{' '}
            · {s.submitterAccess} access · {formatDate(s.createdAt)}
          </p>
        </div>

        {s.proposedEntity ? (
          <div className="rounded-md bg-muted/40 p-3 text-sm">
            <p className="font-medium">
              New {s.proposedEntity.kind}: {s.proposedEntity.name}
            </p>
            <p className="mt-1 whitespace-pre-wrap text-muted-foreground">
              {s.proposedEntity.description}
            </p>
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">
            For entity <span className="font-mono">{s.entityId}</span>
            {s.referenceSlot && <> · {s.referenceSlot} slot</>}
          </p>
        )}
        {s.notes && <p className="whitespace-pre-wrap text-sm">“{s.notes}”</p>}
        <FitCheckPanel s={s} />

        {s.status === 'pending' ? (
          <div className="space-y-3 border-t pt-3">
            {s.kind === 'image' && !s.proposedEntity && (
              <label className="flex items-center gap-2 text-sm" htmlFor={`portrait-${s.id}`}>
                <Checkbox
                  id={`portrait-${s.id}`}
                  checked={setAsPortrait}
                  onCheckedChange={(v) => setSetAsPortrait(v === true)}
                />
                Also make it the portrait
              </label>
            )}
            {s.kind === 'model' && !s.proposedEntity && (
              <label className="flex items-center gap-2 text-sm" htmlFor={`primary-${s.id}`}>
                <Checkbox
                  id={`primary-${s.id}`}
                  checked={setAsPrimaryModel}
                  onCheckedChange={(v) => setSetAsPrimaryModel(v === true)}
                />
                Make it the main model (otherwise it is listed as an alternate)
              </label>
            )}
            <Input
              aria-label="Note to the submitter"
              placeholder="Note to the submitter (optional)"
              maxLength={2000}
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
            <div className="flex gap-2">
              <Button size="sm" disabled={review.isPending} onClick={() => decide('approve')}>
                {review.isPending ? (
                  <Loader2 className="mr-1 h-4 w-4 animate-spin" />
                ) : (
                  <Check className="mr-1 h-4 w-4" />
                )}
                Approve
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={review.isPending}
                onClick={() => decide('reject')}
              >
                <X className="mr-1 h-4 w-4" /> Reject
              </Button>
            </div>
          </div>
        ) : (
          <p className="border-t pt-3 text-sm text-muted-foreground">
            {s.status === 'approved'
              ? 'Approved'
              : s.status === 'rejected'
                ? 'Rejected'
                : 'Withdrawn'}
            {s.review?.at && <> on {formatDate(s.review.at)}</>}
            {s.review?.note && <> · “{s.review.note}”</>}
          </p>
        )}
      </div>
    </li>
  );
}

export function SubmissionsTab({ universeId }: { universeId: string }) {
  const [status, setStatus] = useState<'pending' | 'approved' | 'rejected'>('pending');
  const { data, isLoading } = useQuery(
    trpc.universeApi.listSubmissions.queryOptions({ universeId, status })
  );

  return (
    <div className="space-y-4">
      <Tabs value={status} onValueChange={(v) => setStatus(v as typeof status)}>
        <TabsList>
          <TabsTrigger value="pending">Waiting</TabsTrigger>
          <TabsTrigger value="approved">Approved</TabsTrigger>
          <TabsTrigger value="rejected">Rejected</TabsTrigger>
        </TabsList>
      </Tabs>
      {isLoading ? (
        <Loader2 className="mx-auto my-8 h-6 w-6 animate-spin text-muted-foreground" />
      ) : !data?.length ? (
        <p className="py-8 text-center text-sm text-muted-foreground">
          {status === 'pending'
            ? 'Nothing waiting. Submissions from your team and the people you grant show up here.'
            : 'None yet.'}
        </p>
      ) : (
        <ul className="space-y-4">
          {data.map((s) => (
            <SubmissionCard key={s.id} universeId={universeId} s={s} />
          ))}
        </ul>
      )}
    </div>
  );
}
