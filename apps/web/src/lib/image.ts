import { PICTURE_MAX_SIDE } from '@bedrock/shared';
import { ApiError } from '../api';

/**
 * Makes a picture ready for the game: upright, not too large, and without what cameras hide in
 * photos (e.g. where they were taken), because every player's device downloads it.
 */
export async function preparePicture(file: File): Promise<Blob> {
  const invalid = () => new ApiError(400, 'picture_invalid', 'This is not a PNG or JPEG image');
  if (file.type !== 'image/png' && file.type !== 'image/jpeg') throw invalid();
  const image = await createImageBitmap(file, { imageOrientation: 'from-image' }).catch(() => {
    throw invalid();
  });
  const scale = Math.min(1, PICTURE_MAX_SIDE / Math.max(image.width, image.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(image.width * scale));
  canvas.height = Math.max(1, Math.round(image.height * scale));
  const context = canvas.getContext('2d')!;
  context.imageSmoothingQuality = 'high';
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  image.close();
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, file.type, 0.9));
  if (!blob) throw invalid();
  return blob;
}

/** What a picture is called at first: its file's name, as far as the server takes it. */
export const pictureName = (file: File) => file.name.replace(/\.[^.]*$/, '').replace(/\p{Cc}/gu, ' ').trim().slice(0, 64).trim() || 'Picture';
