import { z } from 'zod';

export const restartScheduleSchema = z.object({
  enabled: z.boolean(),
  /** "04:00", in the container's time zone. */
  time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  /** 0 is Sunday. */
  days: z.array(z.number().int().min(0).max(6)).min(1).max(7).transform((d) => [...new Set(d)].sort()),
  /** When someone is playing: warn them in the chat and restart, or skip this time. */
  whenPlaying: z.enum(['warn', 'skip']),
});
export type RestartSchedule = z.infer<typeof restartScheduleSchema>;
export const DEFAULT_RESTART_SCHEDULE: RestartSchedule = { enabled: false, time: '04:00', days: [0, 1, 2, 3, 4, 5, 6], whenPlaying: 'warn' };

export interface RestartScheduleDto extends RestartSchedule {
  next: string | null;
  /** Name of the server's time zone; null: unknown. */
  timeZone: string | null;
  /** What the server's clock shows, "23:05": tells whether its time zone is right. */
  clock: string;
}
