import zlib from 'node:zlib';

/** An image as red, green, blue, alpha per pixel, from the top left. */
export interface Pixels {
  width: number;
  height: number;
  rgba: Buffer;
}

const SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
/** Values per pixel for each colour type: grey, colour, palette, grey + alpha, colour + alpha. */
const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
const MAX_SIDE = 4096;

function empty(width: number, height: number): Pixels {
  if (width < 1 || height < 1 || width > MAX_SIDE || height > MAX_SIDE) throw new Error('Image with a bad size');
  return { width, height, rgba: Buffer.alloc(width * height * 4) };
}

/** PNG as block textures are made: not interlaced. */
export function decodePng(data: Buffer): Pixels {
  if (!data.subarray(0, 8).equals(SIGNATURE)) throw new Error('Not a PNG image');
  let header: Buffer | undefined;
  let palette: Buffer = Buffer.alloc(0);
  let clear: Buffer = Buffer.alloc(0);
  const parts: Buffer[] = [];
  for (let at = 8; at + 12 <= data.length; ) {
    const length = data.readUInt32BE(at);
    const type = data.toString('latin1', at + 4, at + 8);
    const body = data.subarray(at + 8, at + 8 + length);
    if (type === 'IHDR') header = body;
    if (type === 'PLTE') palette = body;
    if (type === 'tRNS') clear = body;
    if (type === 'IDAT') parts.push(body);
    at += length + 12;
  }
  if (!header || header.length < 13) throw new Error('PNG without a header');
  const [depth, type] = [header[8]!, header[9]!];
  const channels = CHANNELS[type];
  if (!channels || header[12] !== 0 || ![1, 2, 4, 8, 16].includes(depth)) throw new Error('Unsupported kind of PNG');
  const out = empty(header.readUInt32BE(0), header.readUInt32BE(4));
  const { width, height, rgba } = out;
  const row = Math.ceil((width * channels * depth) / 8);
  const step = Math.max(1, (channels * depth) / 8);
  const raw = zlib.inflateSync(Buffer.concat(parts), { maxOutputLength: (row + 1) * height + 1024 });
  if (raw.length < (row + 1) * height) throw new Error('PNG ends too early');
  const lines = Buffer.alloc(row * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (row + 1)]!;
    for (let i = 0; i < row; i++) {
      const at = y * row + i;
      const left = i >= step ? lines[at - step]! : 0;
      const up = y ? lines[at - row]! : 0;
      const corner = y && i >= step ? lines[at - row - step]! : 0;
      let guess = 0;
      if (filter === 1) guess = left;
      else if (filter === 2) guess = up;
      else if (filter === 3) guess = (left + up) >> 1;
      else if (filter === 4) {
        const p = left + up - corner;
        const [a, b, c] = [Math.abs(p - left), Math.abs(p - up), Math.abs(p - corner)];
        guess = a <= b && a <= c ? left : b <= c ? up : corner;
      }
      lines[at] = raw[y * (row + 1) + 1 + i]! + guess;
    }
  }
  /** Value number `i` of a line; of 16 bits, the upper 8. */
  const value = (y: number, i: number) => {
    if (depth >= 8) return lines[y * row + (i * depth) / 8]!;
    return (lines[y * row + ((i * depth) >> 3)]! >> (8 - depth - ((i * depth) & 7))) & (2 ** depth - 1);
  };
  const full = 2 ** Math.min(depth, 8) - 1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const v = Array.from({ length: channels }, (_, c) => value(y, x * channels + c)) as [number, number, number, number];
      const at = (y * width + x) * 4;
      if (type === 3) rgba.set([palette[v[0] * 3] ?? 0, palette[v[0] * 3 + 1] ?? 0, palette[v[0] * 3 + 2] ?? 0, clear[v[0]] ?? 255], at);
      else if (channels >= 3) rgba.set([v[0], v[1], v[2], channels === 4 ? v[3] : 255], at);
      else {
        const grey = Math.round((v[0] * 255) / full);
        rgba.set([grey, grey, grey, channels === 2 ? v[1] : 255], at);
      }
    }
  }
  return out;
}

/** Colour images of the kind Truevision TGA, also packed ones. */
export function decodeTga(data: Buffer): Pixels {
  if (data.length < 18) throw new Error('TGA ends too early');
  const [type, bits] = [data[2]!, data[16]!];
  if (![2, 10].includes(type) || ![24, 32].includes(bits)) throw new Error('Unsupported kind of TGA');
  const out = empty(data.readUInt16LE(12), data.readUInt16LE(14));
  const { width, height, rgba } = out;
  const fromTop = (data[17]! & 0x20) !== 0;
  let at = 18 + data[0]!;
  let pixel = 0;
  const put = (from: number) => {
    if (from + bits / 8 > data.length) throw new Error('TGA ends too early');
    const y = Math.floor(pixel / width);
    rgba.set([data[from + 2]!, data[from + 1]!, data[from]!, bits === 32 ? data[from + 3]! : 255], ((fromTop ? y : height - 1 - y) * width + (pixel % width)) * 4);
    pixel++;
  };
  while (pixel < width * height) {
    const packet = type === 10 ? data[at++]! : 0;
    const count = Math.min((packet & 0x7f) + 1, width * height - pixel);
    for (let i = 0; i < count; i++) put(packet & 0x80 ? at : at + (i * bits) / 8);
    at += ((packet & 0x80 ? 1 : count) * bits) / 8;
    if (at > data.length) throw new Error('TGA ends too early');
  }
  return out;
}

export function encodePng({ width, height, rgba }: Pixels): Buffer {
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) rgba.copy(raw, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
  const chunk = (type: string, body: Buffer) => {
    const data = Buffer.concat([Buffer.from(type, 'latin1'), body]);
    const ends = Buffer.alloc(8);
    ends.writeUInt32BE(body.length, 0);
    ends.writeUInt32BE(zlib.crc32(data), 4);
    return Buffer.concat([ends.subarray(0, 4), data, ends.subarray(4)]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 6], 8);
  return Buffer.concat([SIGNATURE, chunk('IHDR', header), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}
