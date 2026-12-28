export interface ImageInfo {
  type: 'png' | 'jpeg';
  width: number;
  height: number;
}

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** What an image is, by its content; null: neither PNG nor JPEG, or cut off at the start. */
export function imageInfo(data: Buffer): ImageInfo | null {
  if (data.length >= 24 && data.subarray(0, 8).equals(PNG) && data.toString('latin1', 12, 16) === 'IHDR') return sized('png', data.readUInt32BE(16), data.readUInt32BE(20));
  if (data.length < 4 || data.readUInt16BE(0) !== 0xffd8) return null;
  // JPEG: segments with a marker and a length, one of which (SOF) has the size.
  for (let at = 2; at + 9 <= data.length; ) {
    if (data[at] !== 0xff) return null;
    const marker = data[at + 1]!;
    if (marker === 0xff) {
      at++;
      continue;
    }
    // The image itself starts, or the file ends.
    if (marker === 0xda || marker === 0xd9) return null;
    // SOF0–SOF15; C4, C8 and CC are something else.
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return sized('jpeg', data.readUInt16BE(at + 7), data.readUInt16BE(at + 5));
    at += 2 + data.readUInt16BE(at + 2);
  }
  return null;
}

const sized = (type: ImageInfo['type'], width: number, height: number) => (width > 0 && height > 0 ? { type, width, height } : null);
