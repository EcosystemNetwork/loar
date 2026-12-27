/** Picks a moment in a universe's story. */
interface StoryPointSelectProps {
  label: string;
  points: Array<{ id: string; title: string }>;
  value: string;
  onChange: (id: string) => void;
  disabled?: boolean;
}

export function StoryPointSelect({
  label,
  points,
  value,
  onChange,
  disabled,
}: StoryPointSelectProps) {
  return (
    <label className="block text-xs text-muted-foreground">
      {label}
      <select
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
        className="mt-1 block h-10 w-full rounded-md border border-border bg-muted px-2 text-sm text-foreground"
      >
        {points.map((p, i) => (
          <option key={p.id} value={p.id}>
            {i === 0 ? p.title : `After ${p.title}`}
          </option>
        ))}
      </select>
    </label>
  );
}
