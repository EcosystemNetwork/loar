/** `askJson` on the caller's own GPU: the same prompt and limits, a small model. */
import { sanitizePrompt } from '../../lib/prompt-sanitize';
import { runOwnGpuText } from '../gpu-agent';
import { extractJson, systemFor, type AskOptions } from './ask';

type Answer = Awaited<ReturnType<typeof runOwnGpuText>>[number];

/** Less than this isn't worth sending a job for. */
const MIN_MS = 2_000;

export async function askOwnGpu<T>(
  o: AskOptions<T>,
  opts: {
    /** For both tries together. */
    timeoutMs?: number;
    onAnswer?: (answer: Answer) => void;
    onMalformed?: (text: string) => void;
  } = {}
): Promise<T> {
  const giveUpAt = Date.now() + (opts.timeoutMs ?? 8 * 60_000);
  const request = {
    messages: [
      { role: 'system' as const, content: sanitizePrompt(systemFor(o.system)) },
      { role: 'user' as const, content: o.parts.map(sanitizePrompt).join('\n') },
    ],
    maxTokens: o.maxTokens ?? 2_000,
    temperature: o.temperature ?? 0.4,
    json: true,
    ...(o.jsonSchema && { schemaJson: JSON.stringify(o.jsonSchema) }),
  };
  for (let attempt = 0; attempt < 2; attempt++) {
    const left = giveUpAt - Date.now();
    if (left < MIN_MS) break;
    const [answer] = await runOwnGpuText(o.userId, [request], left);
    opts.onAnswer?.(answer);
    try {
      return o.schema.parse(extractJson(answer.text));
    } catch {
      opts.onMalformed?.(answer.text);
    }
  }
  throw new Error("The small model didn't give a usable answer in time, or in two tries.");
}
