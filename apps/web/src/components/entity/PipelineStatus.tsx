/** Progress card for the 2D art → 3D model → textures character pipeline. */
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Box, CheckCircle2, Circle, Loader2, XCircle } from 'lucide-react';
import { trpcClient } from '@/utils/trpc';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';

/** Kinds eligible for the character pipeline (have visual 3D representations). */
export const PIPELINE_ELIGIBLE_KINDS = ['person', 'species', 'vehicle', 'technology', 'thing'];

/** Step status labels for pipeline progress display. */
const PIPELINE_STEPS = [
  { key: 'imagen_2d', label: '2D Art (Google Imagen)' },
  { key: 'meshy_3d', label: '3D Model (Meshy)' },
  { key: 'meshy_texture', label: 'Textured 3D (Meshy)' },
] as const;

function getStepStatus(
  currentStep: string,
  stepKey: string
): 'done' | 'active' | 'pending' | 'failed' {
  const order = [
    'queued',
    'imagen_2d',
    'imagen_2d_complete',
    'meshy_3d',
    'meshy_3d_complete',
    'meshy_texture',
    'completed',
  ];
  const currentIdx = order.indexOf(currentStep);
  const stepStartMap: Record<string, number> = {
    imagen_2d: 1,
    meshy_3d: 3,
    meshy_texture: 5,
  };
  const stepDoneMap: Record<string, number> = {
    imagen_2d: 2,
    meshy_3d: 4,
    meshy_texture: 6,
  };

  if (currentStep === 'failed') return 'failed';
  if (currentIdx >= stepDoneMap[stepKey]) return 'done';
  if (currentIdx >= stepStartMap[stepKey]) return 'active';
  return 'pending';
}

/** Shape of a pipeline status record from Firestore. */
interface PipelineRecord {
  id: string;
  status: string;
  currentStep?: string;
  stepProgress?: string;
  failureReason?: string;
  creditsRefunded?: boolean;
  entityId?: string;
  [key: string]: unknown;
}

/** Pipeline status card shown when a character pipeline is running or completed. */
export function PipelineStatus({ pipelineId }: { pipelineId: string }) {
  const queryClient = useQueryClient();
  const { data: pipeline } = useQuery({
    queryKey: ['character-pipeline', pipelineId],
    queryFn: async () => {
      const result = await trpcClient.characterPipeline.getStatus.query({ pipelineId });
      return result as PipelineRecord | null;
    },
    refetchInterval: (query) => {
      const status = (query.state.data as PipelineRecord | null)?.status;
      if (status === 'running') return 3000;
      // When pipeline completes, refresh media attachments to show new assets
      if (status === 'completed' || status === 'failed') {
        queryClient.invalidateQueries({ queryKey: ['media-attachments'] });
        queryClient.invalidateQueries({ queryKey: ['entity'] });
      }
      return false;
    },
  });

  if (!pipeline) return null;

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-sm flex items-center gap-2">
          <Box className="w-4 h-4" />
          Character Pipeline
          {pipeline.status === 'running' && (
            <Badge variant="secondary" className="text-[10px]">
              <Loader2 className="w-3 h-3 mr-1 animate-spin" />
              Running
            </Badge>
          )}
          {pipeline.status === 'completed' && (
            <Badge className="text-[10px] bg-green-600">
              <CheckCircle2 className="w-3 h-3 mr-1" />
              Complete
            </Badge>
          )}
          {pipeline.status === 'failed' && (
            <Badge variant="destructive" className="text-[10px]">
              <XCircle className="w-3 h-3 mr-1" />
              Failed
            </Badge>
          )}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-2">
        {/* Step progress */}
        <div className="space-y-1.5">
          {PIPELINE_STEPS.map((step) => {
            const status = getStepStatus(pipeline.currentStep || 'queued', step.key);
            return (
              <div key={step.key} className="flex items-center gap-2 text-sm">
                {status === 'done' && <CheckCircle2 className="w-4 h-4 text-green-500 shrink-0" />}
                {status === 'active' && (
                  <Loader2 className="w-4 h-4 text-primary animate-spin shrink-0" />
                )}
                {status === 'pending' && (
                  <Circle className="w-4 h-4 text-muted-foreground/40 shrink-0" />
                )}
                {status === 'failed' && <XCircle className="w-4 h-4 text-destructive shrink-0" />}
                <span
                  className={
                    status === 'active'
                      ? 'text-primary font-medium'
                      : status === 'done'
                        ? 'text-muted-foreground'
                        : 'text-muted-foreground/60'
                  }
                >
                  {step.label}
                </span>
              </div>
            );
          })}
        </div>

        {/* Current progress message */}
        {pipeline.stepProgress && pipeline.status === 'running' && (
          <p className="text-xs text-muted-foreground italic">{pipeline.stepProgress}</p>
        )}

        {/* Failure reason */}
        {pipeline.failureReason && (
          <p className="text-xs text-destructive">{pipeline.failureReason}</p>
        )}

        {/* Credits */}
        {pipeline.creditsRefunded && (
          <p className="text-xs text-muted-foreground">Credits refunded due to failure.</p>
        )}
      </CardContent>
    </Card>
  );
}
