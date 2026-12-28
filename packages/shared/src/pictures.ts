import { z } from 'zod';
import { rule } from './errors';

/** The web app shrinks images to this; the server refuses larger ones. */
export const PICTURE_MAX_SIDE = 1024;
export const PICTURE_MAX_BYTES = 10 * 1024 * 1024;
/** Of all pictures of a world together: devices hold them in memory, with 4 bytes per pixel. */
export const PICTURES_MAX_PIXELS = 64 * 1024 * 1024;
/** Players choose from a list. */
export const PICTURES_MAX_COUNT = 300;

/** Shown in the game's menu. */
export const pictureNameSchema = z.object({
  name: z.string().trim().min(1).max(64).refine((v) => !/\p{Cc}/u.test(v), rule('A name is a single line', 'single_line')),
});
export type PictureNameInput = z.infer<typeof pictureNameSchema>;

export const setPicturesSchema = z.object({ on: z.boolean() });
export type SetPicturesInput = z.infer<typeof setPicturesSchema>;

export interface PictureDto {
  /** Hung pictures refer to it, so it is never used again. */
  id: number;
  name: string;
  width: number;
  height: number;
}

export interface PicturesDto {
  /** The world has picture frames. */
  on: boolean;
  pictures: PictureDto[];
}
