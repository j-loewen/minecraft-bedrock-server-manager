import zlib from 'node:zlib';

/** Values for `nbt`: booleans are bytes, buffers arrays of bytes, whole numbers ints, Int32Array lists of ints, bigint[] arrays of longs. */
export type Value = boolean | number | string | Int32Array | Buffer | bigint[] | { list: Value[] } | { [key: string]: Value };

/** Writes NBT files for tests. */
export function nbt(root: { [key: string]: Value }, little: boolean): Buffer {
  const out: Buffer[] = [];
  const int = (n: number) => {
    const b = Buffer.alloc(4);
    if (little) b.writeInt32LE(n);
    else b.writeInt32BE(n);
    out.push(b);
  };
  const string = (text: string) => {
    const [length, bytes] = [Buffer.alloc(2), Buffer.from(text)];
    if (little) length.writeUInt16LE(bytes.length);
    else length.writeUInt16BE(bytes.length);
    out.push(length, bytes);
  };
  const isList = (v: Value): v is { list: Value[] } => typeof v === 'object' && 'list' in v && Array.isArray(v.list);
  const typeOf = (v: Value) => {
    if (typeof v === 'boolean') return 1;
    if (typeof v === 'number') return 3;
    if (typeof v === 'string') return 8;
    if (Buffer.isBuffer(v)) return 7;
    if (Array.isArray(v)) return 12;
    return v instanceof Int32Array || isList(v) ? 9 : 10;
  };
  const payload = (v: Value): void => {
    if (typeof v === 'boolean') out.push(Buffer.from([v ? 1 : 0]));
    else if (typeof v === 'number') int(v);
    else if (typeof v === 'string') string(v);
    else if (Buffer.isBuffer(v)) {
      int(v.length);
      out.push(v);
    } else if (Array.isArray(v)) {
      int(v.length);
      for (const n of v) {
        const b = Buffer.alloc(8);
        if (little) b.writeBigUInt64LE(n);
        else b.writeBigUInt64BE(n);
        out.push(b);
      }
    } else if (v instanceof Int32Array) {
      out.push(Buffer.from([3]));
      int(v.length);
      v.forEach(int);
    } else if (isList(v)) {
      out.push(Buffer.from([v.list.length ? typeOf(v.list[0]!) : 0]));
      int(v.list.length);
      v.list.forEach(payload);
    } else {
      for (const [key, value] of Object.entries(v)) {
        out.push(Buffer.from([typeOf(value)]));
        string(key);
        payload(value);
      }
      out.push(Buffer.from([0]));
    }
  };
  out.push(Buffer.from([10]));
  string('');
  payload(root);
  return Buffer.concat(out);
}

type Size = [number, number, number];
type States = Record<string, boolean | number | string>;

/** `at` gives the position in the palette for each block, or -1. */
export function mcstructure(size: Size, palette: [string, States][], at: (x: number, y: number, z: number) => number): Buffer {
  const indices: number[] = [];
  for (let x = 0; x < size[0]; x++) for (let y = 0; y < size[1]; y++) for (let z = 0; z < size[2]; z++) indices.push(at(x, y, z));
  return nbt(
    {
      format_version: 1,
      size: Int32Array.from(size),
      structure: {
        block_indices: { list: [Int32Array.from(indices), Int32Array.from(indices, () => -1)] },
        entities: { list: [] },
        palette: { default: { block_palette: { list: palette.map(([name, states]) => ({ name: `minecraft:${name}`, states, version: 18_163_713 })) }, block_position_data: {} } },
      },
      structure_world_origin: Int32Array.from([1, 2, 3]),
    },
    true,
  );
}

/** Numbers as in .schem files: seven bits per byte. */
export function varints(values: number[]): Buffer {
  const out: number[] = [];
  for (let value of values) {
    for (; value > 127; value >>= 7) out.push((value & 127) | 128);
    out.push(value);
  }
  return Buffer.from(out);
}

interface Region {
  position: Size;
  /** Negative: from the position backwards. */
  size: Size;
  palette: [string, Record<string, string>][];
  at: (x: number, y: number, z: number) => number;
}

export function litematic(regions: Region[]): Buffer {
  const xyz = ([x, y, z]: Size) => ({ x, y, z });
  return zlib.gzipSync(
    nbt(
      {
        Version: 6,
        Regions: Object.fromEntries(
          regions.map(({ position, size, palette, at }, i) => {
            const [w, h, d] = size.map(Math.abs) as Size;
            const bits = Math.max(2, Math.ceil(Math.log2(palette.length)));
            const longs = new Array<bigint>(Math.ceil((w * h * d * bits) / 64)).fill(0n);
            let n = 0;
            for (let y = 0; y < h; y++) {
              for (let z = 0; z < d; z++) {
                for (let x = 0; x < w; x++, n += bits) {
                  const value = BigInt(at(x, y, z)) << BigInt(n % 64);
                  longs[Math.floor(n / 64)]! |= value & 0xffff_ffff_ffff_ffffn;
                  if ((n % 64) + bits > 64) longs[Math.floor(n / 64) + 1]! |= value >> 64n;
                }
              }
            }
            const list = palette.map(([name, properties]) => ({ Name: `minecraft:${name}`, ...(Object.keys(properties).length ? { Properties: properties } : {}) }));
            return [`part ${i}`, { Position: xyz(position), Size: xyz(size), BlockStatePalette: { list }, BlockStates: longs }];
          }),
        ),
      },
      false,
    ),
  );
}
