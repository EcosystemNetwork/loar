/** Emotion, speed and volume for a line spoken by a Cartesia voice. */
import type { trpcClient } from '@/utils/trpc';

export type CartesiaDelivery = NonNullable<
  Parameters<
    typeof trpcClient.sceneAudio.generateDialogue.mutate
  >[0]['dialogue'][number]['delivery']
>;
type Emotion = NonNullable<CartesiaDelivery['emotion']>;

/** A short list of the emotions Cartesia supports. */
const EMOTIONS: Emotion[] = [
  'neutral',
  'happy',
  'excited',
  'calm',
  'curious',
  'confident',
  'determined',
  'sarcastic',
  'mysterious',
  'surprised',
  'sad',
  'nostalgic',
  'hesitant',
  'anxious',
  'scared',
  'angry',
];

export function DeliveryControls({
  value,
  onChange,
}: {
  value: CartesiaDelivery;
  onChange: (next: CartesiaDelivery) => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-muted-foreground">
      <label className="flex items-center gap-2">
        Emotion
        <select
          value={value.emotion ?? ''}
          onChange={(e) =>
            onChange({ ...value, emotion: (e.target.value || undefined) as Emotion | undefined })
          }
          title="Works in English only"
          className="h-8 rounded-md border bg-background px-2 capitalize text-foreground"
        >
          <option value="">Auto</option>
          {EMOTIONS.map((e) => (
            <option key={e} value={e}>
              {e}
            </option>
          ))}
        </select>
      </label>
      <Range
        label="Speed"
        min={0.6}
        max={1.5}
        value={value.speed ?? 1}
        onChange={(speed) => onChange({ ...value, speed })}
      />
      <Range
        label="Volume"
        min={0.5}
        max={2}
        value={value.volume ?? 1}
        onChange={(volume) => onChange({ ...value, volume })}
      />
    </div>
  );
}

function Range(props: {
  label: string;
  min: number;
  max: number;
  value: number;
  onChange: (v: number) => void;
}) {
  return (
    <label className="flex items-center gap-2">
      {props.label}
      <input
        type="range"
        min={props.min}
        max={props.max}
        step={0.1}
        value={props.value}
        onChange={(e) => props.onChange(Number(e.target.value))}
        className="w-24 accent-primary"
      />
      <span className="w-8 tabular-nums">{props.value.toFixed(1)}×</span>
    </label>
  );
}
