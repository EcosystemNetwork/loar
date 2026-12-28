/**
 * Lets a character look something up on the web, when their team turned that
 * on. Every step can fail without losing the reply: they then answer from what
 * they know.
 *
 * What to search for is decided by a call of its own, which sees the
 * conversation and the names in the story but not the character's background or
 * off-limits topics, so those can't end up in a search.
 */
import { z } from 'zod';
import { redactSecrets } from '../../lib/redact-secrets';
import { recordProviderCost, withSpendHold } from '../cost-tracker';
import { askJson } from './ask';
import type { Turn } from './characters';
import type { CharacterView } from './knowledge';
import { toParts } from './parts';
import type { PlayerKey } from './players';
import { useQuota } from './quota';

const SEARCH_URL = 'https://api.nimbleway.com/v2/search';
/** "Lite" searches: titles and snippets. */
const COST_USD = 0.0011;
const MAX_RESULTS = 5;
/** Someone is waiting for the character to speak. */
const TIMEOUT_MS = 8_000;

export const canSearchWeb = () => Boolean(process.env.NIMBLE_API_KEY);

const resultsSchema = z.object({
  results: z.array(
    z.object({ title: z.string().catch(''), description: z.string().nullish().catch('') })
  ),
});

/** Without email addresses and phone numbers, whatever the model wrote. */
const withoutContacts = (query: string) =>
  query
    .replace(/\S+@\S+/g, ' ')
    .replace(/\+?(?:\d[\s().-]*){9,}/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200);

async function search(query: string): Promise<string[]> {
  return withSpendHold({ provider: 'nimble', estimatedUsd: COST_USD }, async () => {
    const res = await fetch(SEARCH_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${process.env.NIMBLE_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        query,
        search_depth: 'lite',
        max_results: MAX_RESULTS,
        safe_search: 'strict',
        // Our own pages could give away later parts of the story.
        exclude_domains: ['loar.fun'],
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      throw new Error(`Nimble ${res.status}: ${redactSecrets(detail).slice(0, 200)}`);
    }
    await recordProviderCost({
      provider: 'nimble',
      model: 'search-lite',
      kind: 'lookup',
      costUsd: COST_USD,
    }).catch((err) => console.warn('[showrunner] search cost not recorded:', err));
    const { results } = resultsSchema.parse(await res.json());
    return results
      .slice(0, MAX_RESULTS)
      .map((r) => `${r.title.slice(0, 200)}\n${(r.description ?? '').slice(0, 600)}`.trim())
      .filter(Boolean);
  });
}

/** What the web says about the visitor's last message, or null if there is no need or no luck. */
export async function lookUp(opts: {
  view: CharacterView;
  message: string;
  history: Turn[];
  player?: PlayerKey;
  userId: string;
}): Promise<string[] | null> {
  if (!canSearchWeb()) return null;
  const { title: name } = opts.view.character;
  try {
    const { query } = await askJson({
      schema: z.object({ query: z.string().nullable().catch(null) }),
      userId: opts.userId,
      maxTokens: 500,
      temperature: 0,
      think: false,
      system: `Decide whether to search the web before ${name}, a fictional character, answers the visitor's last message. Search only when it asks about something in the real world that needs facts or recent news. Today is ${new Date().toISOString().slice(0, 10)}. Don't search for small talk, for opinions, or for anything about ${name}, their world or the NAMES IN THE STORY, which the web knows nothing about. When unsure, don't.
"query" is what to type into a search engine, under 15 words, or null for no search. Never put in it who the visitor is or anything personal they said.
JSON shape: {"query": string | null}`,
      parts: [
        ...toParts(
          'NAMES IN THE STORY',
          opts.view.past.sources.map((s) => s.title.slice(0, 100))
        ).slice(0, 2),
        ...toParts('CONVERSATION', [
          ...opts.history
            .slice(-6)
            .map((t) => `${t.who === 'visitor' ? 'Visitor' : name}: ${t.text}`),
          `Visitor: ${opts.message}`,
        ]),
      ],
    });
    const wanted = query && withoutContacts(query);
    if (!wanted) return null;
    if (opts.player) await useQuota(`${opts.userId}:${opts.player.playerId}`, 'searchPlayer');
    await useQuota(opts.userId, 'search');
    const found = await search(wanted);
    return found.length > 0 ? found : null;
  } catch (err) {
    console.warn('[showrunner] nothing looked up:', (err as Error).message);
    return null;
  }
}
