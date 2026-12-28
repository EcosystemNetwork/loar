/**
 * Requests in which a game's own server speaks for its players: talking,
 * listening, remembering, quests. They all come from one address, however many
 * people are playing, so the per-visitor caps don't fit them. Lines are counted
 * per account and per player instead (services/showrunner/quota.ts).
 */
import { rateLimiter } from './rate-limit';

const NPC_PATH = /^\/v1\/universes\/[^/]+\/(?:characters\/[^/]+\/.+|npcs|scenes|hear)$/;

export const isNpcTraffic = (path: string): boolean => NPC_PATH.test(path);

/** Only against floods: 20 a second from one address. */
export const npcTrafficLimiter = rateLimiter({ windowMs: 60_000, max: 1_200, name: 'npc' });
