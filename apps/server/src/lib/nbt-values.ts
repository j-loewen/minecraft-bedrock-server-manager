/** NBT as plain values, for files that are only read. `nbt.ts` is for files that are written again. */
export type NbtValue = number | string | boolean | Buffer | Int32Array | NbtValue[] | { [key: string]: NbtValue };
export type NbtObject = { [key: string]: NbtValue };

const MAX_DEPTH = 64;
/** Things in lists and compounds; long arrays of numbers count as one. */
const MAX_VALUES = 4_000_000;

/**
 * Bytes become booleans (that is what they mean in block states), other whole numbers numbers.
 * Int arrays and lists of ints are Int32Array; arrays of bytes and longs stay bytes.
 */
export function readNbtValues(data: Buffer, order: 'little' | 'big'): NbtObject {
  const little = order === 'little';
  let at = 0;
  let values = 0;
  const take = (n: number) => {
    if (n < 0 || at + n > data.length) throw new Error('NBT data ends too early');
    return (at += n) - n;
  };
  const count = () => {
    const n = little ? data.readInt32LE(take(4)) : data.readInt32BE(take(4));
    if (n < 0) throw new Error('NBT list with a bad length');
    return n;
  };
  const string = () => {
    const n = little ? data.readUInt16LE(take(2)) : data.readUInt16BE(take(2));
    return data.toString('utf8', take(n), at);
  };
  const ints = (n: number) => {
    const start = take(n * 4);
    const out = new Int32Array(n);
    for (let i = 0; i < n; i++) out[i] = little ? data.readInt32LE(start + i * 4) : data.readInt32BE(start + i * 4);
    return out;
  };
  const payload = (type: number, depth: number): NbtValue => {
    if (depth > MAX_DEPTH) throw new Error('NBT data is nested too deeply');
    if (++values > MAX_VALUES) throw new Error('NBT data has too many values');
    switch (type) {
      case 1:
        return data[take(1)]! !== 0;
      case 2:
        return little ? data.readInt16LE(take(2)) : data.readInt16BE(take(2));
      case 3:
        return little ? data.readInt32LE(take(4)) : data.readInt32BE(take(4));
      case 4:
        return Number(little ? data.readBigInt64LE(take(8)) : data.readBigInt64BE(take(8)));
      case 5:
        return little ? data.readFloatLE(take(4)) : data.readFloatBE(take(4));
      case 6:
        return little ? data.readDoubleLE(take(8)) : data.readDoubleBE(take(8));
      case 7: {
        const n = count();
        return data.subarray(take(n), at);
      }
      case 8:
        return string();
      case 9: {
        const of = data[take(1)]!;
        const n = count();
        if (of === 3) return ints(n);
        if (of === 0 && n > 0) throw new Error('NBT list with a bad length');
        const out: NbtValue[] = [];
        for (let i = 0; i < n; i++) out.push(payload(of, depth + 1));
        return out;
      }
      case 10: {
        // Without a prototype: names come from the file.
        const out = Object.create(null) as NbtObject;
        for (let t = data[take(1)]!; t !== 0; t = data[take(1)]!) {
          const name = string();
          out[name] = payload(t, depth + 1);
        }
        return out;
      }
      case 11:
        return ints(count());
      case 12: {
        const n = count();
        return data.subarray(take(n * 8), at);
      }
      default:
        throw new Error(`Unknown NBT tag ${type}`);
    }
  };
  if (data[take(1)] !== 10) throw new Error('NBT data does not start with a compound');
  string();
  return payload(10, 0) as NbtObject;
}

export const isObject = (value: NbtValue | undefined): value is NbtObject =>
  typeof value === 'object' && !Array.isArray(value) && !Buffer.isBuffer(value) && !(value instanceof Int32Array);
