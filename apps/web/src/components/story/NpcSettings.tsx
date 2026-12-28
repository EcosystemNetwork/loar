/**
 * For a universe's team: which characters games may use, and how each one
 * behaves, next to a chat to try them in. The chat uses what is saved.
 */
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { cn } from '@/lib/utils';
import { trpcClient } from '@/utils/trpc';
import type { Cast } from './CharacterChat';
import { Conversation, field, SpeechSelect, voiceProvider } from './Conversation';
import { StoryPointSelect } from './StoryPointSelect';
import { canUseDeviceVoice, type SpeechMode } from './useSpeech';

type Character = Cast['characters'][number];

interface Form {
  enabled: boolean;
  style: string;
  background: string;
  /** One topic per line. */
  offLimits: string;
  greeting: string;
  search: boolean;
  /** `[modelId, voiceId]` as JSON, or empty. */
  voice: string;
}

const MAX_TOPICS = 20;
const topicsOf = (text: string) =>
  text
    .split('\n')
    .map((t) => t.trim())
    .filter(Boolean);

const box = cn(field, 'mt-1 block w-full px-3 py-2');
const label = 'block text-sm font-medium';
const hint = 'mt-1 text-xs font-normal text-muted-foreground';

const DOCS =
  'https://github.com/EcosystemNetwork/loar/blob/main/docs/universe-api.md#put-a-character-in-your-game';

/** What a game developer needs, ready to copy. */
function ConnectGame({ universeId, character }: { universeId: string; character: Character }) {
  const [copied, setCopied] = useState<string | null>(null);
  const items = [
    [
      'Add LOAR to an AI assistant',
      'claude mcp add --transport http loar https://mcp.loar.fun/mcp',
    ],
    [
      'Then ask it',
      `Put ${character.name} (${character.id}) from LOAR universe ${universeId} into my game as a talking NPC.`,
    ],
  ];
  return (
    <section className="space-y-3 rounded-lg border border-border p-4">
      <h2 className="text-sm font-medium">Connect a game to {character.name}</h2>
      {items.map(([title, text]) => (
        <div key={title}>
          <p className="text-xs text-muted-foreground">{title}</p>
          <div className="mt-1 flex items-start gap-2">
            <code className="min-w-0 flex-1 rounded [overflow-wrap:anywhere] bg-muted px-2 py-1.5 text-xs">
              {text}
            </code>
            <Button
              type="button"
              size="sm"
              variant="outline"
              aria-label={`Copy: ${title}`}
              onClick={() =>
                navigator.clipboard.writeText(text).then(
                  () => setCopied(title),
                  () => setCopied(null)
                )
              }
            >
              {copied === title ? 'Copied' : 'Copy'}
            </Button>
          </div>
        </div>
      ))}
      <p className="text-xs text-muted-foreground">
        Without an assistant, follow{' '}
        <a href={DOCS} target="_blank" rel="noreferrer" className="text-violet-500 underline">
          the guide for web, Unity, Unreal and Godot
        </a>
        . Developers outside your team also need access to your universe.
      </p>
    </section>
  );
}

export function NpcSettings({
  universeId,
  cast,
  initialCharacterId,
}: {
  universeId: string;
  cast: Cast;
  initialCharacterId?: string;
}) {
  const queryClient = useQueryClient();
  const settingsKey = ['npc-settings', universeId];
  const { data: settings, error } = useQuery({
    queryKey: settingsKey,
    queryFn: () => trpcClient.showrunner.npcSettings.query({ universeId }),
  });
  const { data: usage } = useQuery({
    queryKey: ['npc-usage', universeId],
    queryFn: () => trpcClient.showrunner.npcUsage.query({ universeId }),
  });
  const { data: voiceModels = [] } = useQuery({
    queryKey: ['tts-models'],
    queryFn: () => trpcClient.tts.listModels.query(),
  });
  const [characterId, setCharacterId] = useState(
    (cast.characters.find((c) => c.id === initialCharacterId) ?? cast.characters[0])?.id
  );
  /** Unsaved changes by character, so switching between them loses nothing. */
  const [drafts, setDrafts] = useState<Record<string, Form>>({});
  const [at, setAt] = useState(cast.storyPoints.at(-1)!.id);
  const [mode, setMode] = useState<SpeechMode>(canUseDeviceVoice() ? 'device' : 'off');
  const [saves, setSaves] = useState(0);

  const character = cast.characters.find((c) => c.id === characterId);
  const effectiveMode = mode === 'character' && !character?.voice ? 'device' : mode;
  const current = settings?.find((s) => s.characterId === characterId);
  const saved: Form | undefined = current &&
    character && {
      enabled: current.enabled,
      style: current.style,
      background: current.background,
      offLimits: current.offLimits.join('\n'),
      greeting: current.greeting,
      search: current.search,
      voice: character.voice
        ? JSON.stringify([character.voice.modelId, character.voice.voiceId])
        : '',
    };

  const save = useMutation({
    mutationFn: async ({ id, form, voice }: { id: string; form: Form; voice: boolean }) => {
      if (voice) {
        const [modelId, voiceId] = form.voice ? (JSON.parse(form.voice) as [string, string]) : [];
        await trpcClient.showrunner.setVoice.mutate({
          universeId,
          characterId: id,
          voice: modelId && voiceId ? { modelId, voiceId } : null,
        });
      }
      await trpcClient.showrunner.setNpc.mutate({
        universeId,
        characterId: id,
        enabled: form.enabled,
        style: form.style,
        background: form.background,
        offLimits: topicsOf(form.offLimits),
        greeting: form.greeting,
        search: form.search,
      });
    },
    onSuccess: async (_result, { id, form, voice }) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: settingsKey }),
        queryClient.invalidateQueries({ queryKey: ['showrunner-cast', universeId] }),
      ]);
      setDrafts(({ [id]: _saved, ...rest }) => rest);
      // They just picked this voice, so let them hear it.
      if (voice && form.voice) setMode('character');
      setSaves((n) => n + 1);
    },
  });

  if (error) return <p className="py-10 text-center text-sm text-destructive">{error.message}</p>;
  if (cast.characters.length === 0) {
    return (
      <p className="py-10 text-center text-sm text-muted-foreground">
        Add a character with a description to the wiki first.
      </p>
    );
  }
  if (!settings || !character || !saved) {
    return <Loader2 className="mx-auto my-10 h-5 w-5 animate-spin" aria-label="Loading" />;
  }

  const form = drafts[character.id] ?? saved;
  const change = (part: Partial<Form>) => {
    save.reset();
    setDrafts((d) => ({ ...d, [character.id]: { ...form, ...part } }));
  };
  const topics = topicsOf(form.offLimits);
  const topicProblem =
    topics.length > MAX_TOPICS
      ? `Use at most ${MAX_TOPICS} topics.`
      : topics.some((t) => t.length > 200)
        ? 'Keep each topic under 200 characters.'
        : null;
  const changed = JSON.stringify(form) !== JSON.stringify(saved);
  const on = new Set(settings.filter((s) => s.enabled).map((s) => s.characterId));

  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <form
        className="space-y-5"
        onSubmit={(e) => {
          e.preventDefault();
          if (topicProblem) return;
          save.mutate({ id: character.id, form, voice: form.voice !== saved.voice });
        }}
      >
        <label className={label}>
          Character to set up
          <select
            className={cn(field, 'mt-1 block h-10 w-full')}
            value={character.id}
            disabled={save.isPending}
            onChange={(e) => {
              save.reset();
              setCharacterId(e.target.value);
            }}
          >
            {cast.characters.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
                {on.has(c.id) ? ' (in games)' : ''}
              </option>
            ))}
          </select>
        </label>
        {/* Nothing changes while it is being saved, so no edit is lost. */}
        <fieldset disabled={save.isPending} className="space-y-5">
          <label className="flex items-start gap-3 rounded-lg border border-violet-500/30 bg-violet-500/5 p-3">
            <Checkbox
              className="mt-0.5"
              checked={form.enabled}
              onCheckedChange={(v) => change({ enabled: v === true })}
            />
            <span className="text-sm font-medium">
              Games can use {character.name}
              <span className={cn(hint, 'block')}>
                For developers who have access to your universe's assets and accepted your terms.
                Only characters with this on appear on the NPCs page.
              </span>
              {usage && (
                <span className={cn(hint, 'block')}>
                  Used {(usage.calls[character.id] ?? 0).toLocaleString()} times by games this
                  month. Across all your characters: {usage.developers}{' '}
                  {usage.developers === 1 ? 'developer' : 'developers'}.
                </span>
              )}
            </span>
          </label>
          <label className="flex items-start gap-3 rounded-lg border border-border p-3">
            <Checkbox
              className="mt-0.5"
              checked={form.search}
              // They can always turn it off.
              disabled={!current?.canSearch && !form.search}
              onCheckedChange={(v) => change({ search: v === true })}
            />
            <span className="text-sm font-medium">
              {character.name} can search the web
              <span className={cn(hint, 'block')}>
                {current?.canSearch
                  ? `When someone asks about the real world, ${character.name} looks it up first, which makes that reply slower. The search words go to Nimble, a search service. Best left off for characters who shouldn't know our world.`
                  : "Web search isn't available on LOAR right now."}
              </span>
            </span>
          </label>
          <label className={label}>
            How they speak
            <textarea
              className={box}
              rows={3}
              maxLength={600}
              placeholder="Short, dry sentences. Never says please."
              value={form.style}
              onChange={(e) => change({ style: e.target.value })}
            />
          </label>
          <label className={label}>
            Background
            <textarea
              className={box}
              rows={6}
              maxLength={4000}
              placeholder={
                'Grew up on the docks. Owes Tomas her life and hates it.\nThinks the king is a fool.'
              }
              value={form.background}
              onChange={(e) => change({ background: e.target.value })}
            />
            <p className={hint}>
              Their past, opinions and secrets. Only your team can read this, but {character.name}{' '}
              may tell a visitor parts of it. They know it at every point in the story, so keep
              later events out.
            </p>
          </label>
          <label className={label}>
            Off-limits topics, one per line
            <textarea
              className={box}
              rows={3}
              placeholder={'Who her father is\nReal-world politics'}
              value={form.offLimits}
              onChange={(e) => change({ offLimits: e.target.value })}
            />
            <p className={hint}>
              Only your team sees this list. {character.name} isn't told your story's facts about
              these topics, and every reply is checked before anyone sees it. That makes replies a
              little slower. No check is perfect, so try to make {character.name} talk about them.
            </p>
            {topicProblem && <p className="mt-1 text-xs text-destructive">{topicProblem}</p>}
          </label>
          <label className={label}>
            Greeting
            <textarea
              className={box}
              rows={2}
              maxLength={500}
              placeholder="You're a long way from the harbor, friend."
              value={form.greeting}
              onChange={(e) => change({ greeting: e.target.value })}
            />
            <p className={hint}>
              Said at every point in the story, so keep spoilers out. If empty, the AI writes one
              for games.
            </p>
          </label>
          <label className={label}>
            Character's voice
            <select
              className={cn(field, 'mt-1 block h-10 w-full')}
              value={form.voice}
              onChange={(e) => change({ voice: e.target.value })}
            >
              <option value="">None</option>
              {voiceModels
                .filter((m) => m.forNpcs && m.voices.length > 0)
                .sort((a, b) => Number(b.usableByMe) - Number(a.usableByMe))
                .map((m) => (
                  <optgroup
                    key={m.id}
                    label={m.usableByMe ? m.displayName : `${m.displayName} (add your key)`}
                  >
                    {m.voices.map((v) => (
                      <option key={v.id} value={JSON.stringify([m.id, v.id])}>
                        {v.name} · {voiceProvider(m.provider)}
                      </option>
                    ))}
                  </optgroup>
                ))}
            </select>
            <p className={hint}>
              Voices run on your key for that provider.{' '}
              <a href="/settings/api-keys" className="text-violet-500 underline">
                Add a key
              </a>
            </p>
          </label>
        </fieldset>
        <div className="flex flex-wrap items-center gap-3">
          <Button
            type="submit"
            disabled={!changed || !!topicProblem || save.isPending}
            className="bg-violet-600 text-white hover:bg-violet-500"
          >
            {save.isPending ? 'Saving…' : 'Save'}
          </Button>
          <p role="status" className="text-xs text-muted-foreground">
            {save.isSuccess && !changed && 'Saved.'}
          </p>
          {save.error && (
            <p role="alert" className="text-xs text-destructive">
              {save.error.message}
            </p>
          )}
        </div>
      </form>

      <section aria-label={`Try ${character.name}`} className="space-y-4">
        <div className="grid grid-cols-2 gap-3">
          <StoryPointSelect
            label="Try them at"
            points={cast.storyPoints}
            value={at}
            onChange={setAt}
          />
          <SpeechSelect character={character} mode={effectiveMode} onChange={setMode} />
        </div>
        {changed && (
          <p className="text-xs text-muted-foreground">Save to try your changes in this chat.</p>
        )}
        <Conversation
          key={`${character.id} ${at} ${saves}`}
          universeId={universeId}
          character={character}
          at={at}
          mode={effectiveMode}
        />
        {saved.enabled && <ConnectGame universeId={universeId} character={character} />}
      </section>
    </div>
  );
}
