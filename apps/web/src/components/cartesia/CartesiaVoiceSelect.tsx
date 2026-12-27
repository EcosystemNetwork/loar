import { useQuery } from '@tanstack/react-query';
import { trpcClient } from '@/utils/trpc';

export interface CartesiaVoice {
  id: string;
  name: string;
  gender?: 'male' | 'female' | 'neutral' | null;
  isOwner?: boolean;
}

export const CARTESIA_VOICES_KEY = ['cartesia', 'voices'] as const;

export function useCartesiaVoices() {
  return useQuery({
    queryKey: CARTESIA_VOICES_KEY,
    queryFn: async () =>
      (await trpcClient.voice.listVoices.query({ tier: 'cartesia' })) as CartesiaVoice[],
    staleTime: 5 * 60 * 1000,
  });
}

export function CartesiaVoiceSelect({
  value,
  onChange,
  label,
  emptyLabel = 'Pick a voice…',
}: {
  value: string;
  onChange: (id: string, voice?: CartesiaVoice) => void;
  label: string;
  emptyLabel?: string;
}) {
  const { data: voices, isLoading } = useCartesiaVoices();
  if (!isLoading && !voices?.length) {
    return (
      <p className="text-xs text-muted-foreground">
        Add a Cartesia key in{' '}
        <a href="/settings/api-keys" className="text-primary underline">
          Settings → API keys
        </a>{' '}
        to see its voices.
      </p>
    );
  }
  const mine = voices?.filter((v) => v.isOwner) ?? [];
  const stock = voices?.filter((v) => !v.isOwner) ?? [];
  const options = (list: CartesiaVoice[]) =>
    list.map((v) => (
      <option key={v.id} value={v.id}>
        {v.name}
      </option>
    ));
  return (
    <select
      aria-label={label}
      value={value}
      onChange={(e) =>
        onChange(
          e.target.value,
          voices?.find((v) => v.id === e.target.value)
        )
      }
      className="h-9 w-full rounded-md border bg-background px-2 text-sm"
    >
      <option value="">{isLoading ? 'Loading voices…' : emptyLabel}</option>
      {mine.length > 0 && <optgroup label="Your voices">{options(mine)}</optgroup>}
      {stock.length > 0 && <optgroup label="Cartesia voices">{options(stock)}</optgroup>}
    </select>
  );
}
