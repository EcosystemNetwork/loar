/**
 * Adds a character to one of the viewer's universes and sets it up as an NPC in
 * one go, then opens its settings to try it out and pick a voice.
 */
import { useState } from 'react';
import { Link, useNavigate } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  attachableUniverses,
  type AttachableUniverse,
} from '@/components/wiki/EntityUniverseField';
import { uploadFile } from '@/lib/upload-file';
import { cn } from '@/lib/utils';
import { useWalletAuth } from '@/lib/wallet-auth';
import { trpcClient } from '@/utils/trpc';
import { field } from './Conversation';

type Universe = AttachableUniverse & { creator?: string | null };

const box = cn(field, 'mt-1 block w-full px-3 py-2');
const label = 'block text-sm font-medium';
const hint = 'mt-1 text-xs font-normal text-muted-foreground';

export function CreateNpc() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { address } = useWalletAuth();
  const { data, error } = useQuery({
    queryKey: ['universes', 'editable-by-me'],
    queryFn: () => trpcClient.universes.getEditableByMe.query(),
  });

  const [chosen, setChosen] = useState('');
  const [name, setName] = useState('');
  const [about, setAbout] = useState('');
  const [picture, setPicture] = useState<File | null>(null);
  const [style, setStyle] = useState('');
  const [greeting, setGreeting] = useState('');
  const [enabled, setEnabled] = useState(true);
  /** Set once the character exists, so trying again doesn't add a second one. */
  const [createdId, setCreatedId] = useState<string | null>(null);

  // Platform admins can edit every universe, so the viewer's own come first.
  const isOwn = (u: Universe) => !!address && u.creator?.toLowerCase() === address.toLowerCase();
  const universes = attachableUniverses((data?.data ?? []) as Universe[]).sort(
    (a, b) => Number(isOwn(b)) - Number(isOwn(a))
  );
  const universeId = chosen || universes[0]?.id;

  const create = useMutation({
    mutationFn: async (universeId: string) => {
      let characterId = createdId;
      if (!characterId) {
        const imageUrl = picture ? (await uploadFile(picture)).uploads[0]?.url : undefined;
        if (picture && !imageUrl) throw new Error("The picture didn't upload. Try again.");
        const { id } = await trpcClient.entities.create.mutate({
          kind: 'person',
          name: name.trim(),
          description: about.trim(),
          universeAddress: universeId,
          imageUrl,
        });
        characterId = id;
        setCreatedId(id);
      }
      await trpcClient.showrunner.setNpc.mutate({
        universeId,
        characterId,
        enabled,
        style,
        greeting,
      });
      return characterId;
    },
    onSuccess: async (character, universeId) => {
      // Removed, not refreshed: the settings page picks its character from the first data it gets.
      queryClient.removeQueries({ queryKey: ['showrunner-cast', universeId] });
      queryClient.removeQueries({ queryKey: ['npc-settings', universeId] });
      void queryClient.invalidateQueries({ queryKey: ['npc-directory'] });
      await navigate({
        to: '/story/$universeId',
        params: { universeId },
        search: { character, tab: 'npcs' },
      });
    },
  });

  if (error) return <p className="py-16 text-center text-sm text-destructive">{error.message}</p>;
  if (!data) {
    return <Loader2 className="mx-auto my-16 h-5 w-5 animate-spin" aria-label="Loading" />;
  }
  if (!universeId) {
    return (
      <p className="py-16 text-center text-sm text-muted-foreground">
        An NPC lives in a universe.{' '}
        <Link to="/cinematicUniverseCreate" className="text-violet-500 underline">
          Create a universe
        </Link>{' '}
        first.
      </p>
    );
  }

  const ready = name.trim() !== '' && about.trim() !== '';
  const added = createdId !== null;

  return (
    <form
      className="max-w-xl space-y-5"
      onSubmit={(e) => {
        e.preventDefault();
        if (ready && !create.isPending) create.mutate(universeId);
      }}
    >
      {/* Already saved to the wiki once the character exists, so only the rest can change. */}
      <fieldset disabled={create.isPending || added} className="space-y-5">
        <div>
          <label className={label}>
            Universe
            <select
              className={cn(field, 'mt-1 block h-10 w-full')}
              value={universeId}
              onChange={(e) => setChosen(e.target.value)}
            >
              {universes.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.name?.trim() || `${u.id.slice(0, 10)}…`}
                </option>
              ))}
            </select>
          </label>
          <p className={hint}>
            Already have the character in this universe's wiki?{' '}
            <Link
              to="/story/$universeId"
              params={{ universeId }}
              search={{ tab: 'npcs' }}
              className="text-violet-500 underline"
            >
              Set them up instead
            </Link>
          </p>
        </div>
        <label className={label}>
          Name
          <input
            className={cn(box, 'h-10')}
            required
            maxLength={200}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <label className={label}>
          Who they are
          <textarea
            className={box}
            required
            rows={5}
            maxLength={5000}
            placeholder="The harbor's night watch. Lost her brother at sea and doesn't trust sailors."
            value={about}
            onChange={(e) => setAbout(e.target.value)}
          />
          <span className={cn(hint, 'block')}>
            Goes in the universe's wiki, where anyone who can see the universe can read it.
          </span>
        </label>
        <label className={label}>
          Picture (optional)
          <input
            type="file"
            accept="image/jpeg,image/png,image/webp"
            className={cn(box, 'text-xs')}
            onChange={(e) => setPicture(e.target.files?.[0] ?? null)}
          />
          <span className={cn(hint, 'block')}>
            Without one, LOAR tries to make one from the description.
          </span>
        </label>
      </fieldset>
      <fieldset disabled={create.isPending} className="space-y-5">
        <label className={label}>
          How they speak (optional)
          <textarea
            className={box}
            rows={3}
            maxLength={600}
            placeholder="Short, dry sentences. Never says please."
            value={style}
            onChange={(e) => setStyle(e.target.value)}
          />
        </label>
        <label className={label}>
          Greeting (optional)
          <textarea
            className={box}
            rows={2}
            maxLength={500}
            placeholder="You're a long way from the harbor, friend."
            value={greeting}
            onChange={(e) => setGreeting(e.target.value)}
          />
        </label>
        <label className="flex items-start gap-3 rounded-lg border border-violet-500/30 bg-violet-500/5 p-3">
          <Checkbox
            className="mt-0.5"
            checked={enabled}
            onCheckedChange={(v) => setEnabled(v === true)}
          />
          <span className="text-sm font-medium">
            Publish now
            <span className={cn(hint, 'block')}>
              Shows them on the NPCs page and lets games use them, for developers who have access to
              your universe's assets and accepted your terms. You can change this later.
            </span>
          </span>
        </label>
      </fieldset>
      {create.error && (
        <p role="alert" className="text-sm text-destructive">
          {added && `${name.trim()} is in your wiki, but the NPC settings weren't saved. `}
          {create.error.message}
        </p>
      )}
      <div>
        <Button
          type="submit"
          disabled={!ready || create.isPending}
          className="bg-violet-600 text-white hover:bg-violet-500"
        >
          {create.isPending ? 'Creating…' : added ? 'Try again' : 'Create NPC'}
        </Button>
        <p className={hint}>Next you can talk to them, pick a voice and set off-limits topics.</p>
      </div>
    </form>
  );
}
