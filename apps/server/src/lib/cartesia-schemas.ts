import { z } from 'zod';
import { CARTESIA_EMOTIONS, CARTESIA_SPEED, CARTESIA_VOLUME } from '../services/cartesia';

export const cartesiaVoiceIdSchema = z
  .string()
  .regex(/^[A-Za-z0-9_-]{8,64}$/, 'Not a Cartesia voice id');

export const cartesiaDeliverySchema = z.object({
  emotion: z.enum(CARTESIA_EMOTIONS).optional(),
  speed: z.number().min(CARTESIA_SPEED.min).max(CARTESIA_SPEED.max).optional(),
  volume: z.number().min(CARTESIA_VOLUME.min).max(CARTESIA_VOLUME.max).optional(),
});
