/**
 * Quests a player has taken from a character, and how far they got. Kept with
 * what the character remembers about them (players.ts). The game reports
 * progress; the character only knows it, so nobody can talk a quest finished.
 */
import { z } from 'zod';

export const OBJECTIVE_TYPES = ['talk', 'go', 'find', 'deliver', 'defeat', 'other'] as const;
const MAX_ACTIVE_QUESTS = 10;
const MAX_KEPT = 40;
/** Finished and failed quests a character still brings up. */
const MAX_ENDED_TOLD = 10;
/** How much a kept or broken promise changes a character's trust. */
export const QUEST_TRUST = 10;

export const questIdSchema = z
  .string()
  .min(1)
  .max(100)
  .describe('Your own id for this quest. The same id is never given to a player twice.');

/** A quest from the quests endpoint fits, once you give it an id. */
export const questInput = z.object({
  id: questIdSchema,
  title: z.string().trim().min(1).max(120),
  summary: z.string().trim().min(1).max(600),
  completeLine: z.string().max(600).optional().describe('Returned when the quest is finished'),
  reward: z.string().max(200).optional(),
  objectives: z
    .array(
      z.object({
        type: z.enum(OBJECTIVE_TYPES).optional(),
        description: z.string().trim().min(1).max(300),
        target: z
          .object({ id: z.string().max(200), name: z.string().max(200) })
          .nullable()
          .optional(),
        count: z.number().int().min(1).max(100).optional().describe('Default 1'),
      })
    )
    .min(1)
    .max(6),
});
export type QuestInput = z.infer<typeof questInput>;

const playerQuestSchema = z.object({
  id: z.string(),
  title: z.string(),
  summary: z.string(),
  completeLine: z.string(),
  reward: z.string(),
  status: z.enum(['active', 'done', 'failed']),
  objectives: z.array(
    z.object({
      type: z.enum(OBJECTIVE_TYPES),
      description: z.string(),
      target: z.object({ id: z.string(), name: z.string() }).nullable(),
      count: z.number(),
      /** How many of `count` so far. */
      done: z.number(),
    })
  ),
  startedAt: z.string(),
  endedAt: z.string().nullable(),
});
export type PlayerQuest = z.infer<typeof playerQuestSchema>;
export const questLogSchema = z.array(playerQuestSchema).catch([]);

export const isFull = (log: PlayerQuest[]) =>
  log.filter((q) => q.status === 'active').length >= MAX_ACTIVE_QUESTS;

/** The log with a quest added. Unchanged if they had it already, or have too many. */
export function withQuest(log: PlayerQuest[], quest: QuestInput): PlayerQuest[] {
  if (log.some((q) => q.id === quest.id) || isFull(log)) return log;
  const started = {
    id: quest.id,
    title: quest.title,
    summary: quest.summary,
    completeLine: quest.completeLine ?? '',
    reward: quest.reward ?? '',
    status: 'active' as const,
    objectives: quest.objectives.map((o) => ({
      type: o.type ?? 'other',
      description: o.description,
      target: o.target ?? null,
      count: o.count ?? 1,
      done: 0,
    })),
    startedAt: new Date().toISOString(),
    endedAt: null,
  };
  const all = [...log, started];
  // Room is made by dropping the oldest ended quest, never an active one.
  const drop = all.length > MAX_KEPT ? all.findIndex((q) => q.status !== 'active') : -1;
  return all.filter((_, i) => i !== drop);
}

export interface QuestChange {
  /** How many of each objective are done now, in order. */
  progress?: number[];
  failed?: boolean;
}

/** A quest after the game's report. One that has ended stays as it was. */
export function progressed(quest: PlayerQuest, { progress, failed }: QuestChange): PlayerQuest {
  if (quest.status !== 'active') return quest;
  const objectives = quest.objectives.map((o, i) => ({
    ...o,
    done: Math.max(0, Math.min(o.count, progress?.[i] ?? o.done)),
  }));
  const status = failed ? 'failed' : objectives.every((o) => o.done >= o.count) ? 'done' : 'active';
  return {
    ...quest,
    objectives,
    status,
    endedAt: status === 'active' ? null : new Date().toISOString(),
  };
}

// ── For a prompt ───────────────────────────────────────────────────────

const goals = (objectives: Array<{ description: string; count?: number; done?: number }>) =>
  objectives
    .map((o) => `  - ${o.description}${o.done === undefined ? '' : ` (${o.done} of ${o.count})`}`)
    .join('\n');

/** What the visitor has taken on, as entries for a section. */
export function describeLog(log: PlayerQuest[]): string[] {
  return [
    ...log
      .filter((q) => q.status !== 'active')
      .slice(-MAX_ENDED_TOLD)
      .map((q) => `${q.title}: ${q.status === 'done' ? 'finished' : 'failed'}.`),
    ...log
      .filter((q) => q.status === 'active')
      .map((q) => `${q.title}: not finished yet. ${q.summary}\n${goals(q.objectives)}`),
  ];
}

export const describeOffer = (q: QuestInput) =>
  `[${q.id}] ${q.title}. ${q.summary}${q.reward ? ` Reward: ${q.reward}` : ''}\n${goals(
    q.objectives.map(({ description }) => ({ description }))
  )}`;
