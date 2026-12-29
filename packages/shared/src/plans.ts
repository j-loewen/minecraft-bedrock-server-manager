import { z } from 'zod';

export const PLAN_MAX_BYTES = 64 * 1024 * 1024;
/** Width, height and depth in blocks; and all of them multiplied. */
export const PLAN_MAX_SIZE = [256, 384, 256] as const;
export const PLAN_MAX_VOLUME = 8 * 1024 * 1024;
/** Visible sides of blocks, of all plans of a world together: every player downloads them (about 100 bytes each, unpacked). */
export const PLANS_MAX_SIDES = 400_000;
export const PLANS_MAX_COUNT = 50;

export const setPlansSchema = z.object({ on: z.boolean() });
export type SetPlansInput = z.infer<typeof setPlansSchema>;

export interface PlanDto {
  /** Previews in the world refer to it, so it is never used again. */
  id: number;
  name: string;
  format: 'mcstructure' | 'litematic' | 'schem' | 'schematic';
  size: [number, number, number];
  blocks: number;
  /** Visible sides of blocks. */
  sides: number;
}

export interface PlansDto {
  /** Players in this world can use the plans. */
  on: boolean;
  plans: PlanDto[];
}

/** What a plan consists of. */
export interface PlanContentsDto {
  /** Most first. Names as in "Oak stairs". */
  materials: { name: string; count: number }[];
  /** Blocks of the file that Bedrock doesn't have. */
  untranslated: { name: string; count: number }[];
}
