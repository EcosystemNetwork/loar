/**
 * The same line from our hosted model and from a small one on the caller's own
 * GPU, given the same prompt. Shows what a game would get if it ran the
 * character on the player's computer.
 *
 * Deciding what the character knows, and removing off-limits topics, happens on
 * our side for both: that is what LOAR would do before handing a game anything.
 */
import { TEXT_WORKFLOW } from '../gpu-agent';
import { askJson, SHOWRUNNER_MODEL_ID, type AskOptions } from './ask';
import { talkTo, type Turn } from './characters';
import { askOwnGpu } from './own-gpu';

interface Written {
  reply: string;
  mood: string;
}

export interface Take {
  model: string;
  /** What the model wrote, before the secrets check. */
  raw: Written | null;
  /** What a player would have heard after it. */
  said: string | null;
  /** The check replaced the reply. Always false for a character with no off-limits topics. */
  gaveAway: boolean;
  action: { name: string; args: Array<{ name: string; value: string }> } | null;
  /** Answers thrown away because they weren't the JSON asked for. */
  malformed: number;
  /** The start of each one, to see what was wrong with it. */
  rejected: string[];
  /** Time the model took to write. For the GPU, without loading or the queue. */
  ms: number;
  /** Tokens, where the model reports them. */
  promptTokens?: number;
  tokens?: number;
  error: string | null;
}

export async function compareLine(
  opts: Omit<Parameters<typeof talkTo>[0], 'ask' | 'player' | 'message'> & {
    message: string;
    localHistory?: Turn[];
  }
): Promise<{ hosted: Take; local: Take }> {
  const { localHistory, ...line } = opts;

  async function take(
    model: string,
    history: Turn[],
    ask: (take: Take) => typeof askJson
  ): Promise<Take> {
    const result: Take = {
      model,
      raw: null,
      said: null,
      gaveAway: false,
      action: null,
      malformed: 0,
      rejected: [],
      ms: 0,
      error: null,
    };
    const inner = ask(result);
    try {
      const said = await talkTo({
        ...line,
        history,
        ask: async (o) => {
          const answer = await inner(o);
          const { reply, mood } = answer as Written;
          result.raw = { reply, mood };
          return answer;
        },
      });
      result.said = said.reply;
      result.action = said.action;
      result.gaveAway = said.reply !== result.raw?.reply;
    } catch (err) {
      result.error = (err as Error).message;
    }
    return result;
  }

  // One after the other: the first works out what the character knows for both.
  const hosted = await take(SHOWRUNNER_MODEL_ID, opts.history, (t) => async (o) => {
    const started = Date.now();
    try {
      return await askJson(o);
    } finally {
      t.ms = Date.now() - started;
    }
  });
  const local = await take(
    TEXT_WORKFLOW,
    localHistory ?? opts.history,
    (t) =>
      <T>(o: AskOptions<T>) =>
        askOwnGpu(o, {
          onAnswer: (answer) => {
            t.ms += answer.ms;
            t.promptTokens = answer.promptTokens;
            t.tokens = answer.tokens;
          },
          onMalformed: (text) => {
            t.malformed++;
            t.rejected.push(text.slice(0, 500));
          },
        })
  );
  return { hosted, local };
}
