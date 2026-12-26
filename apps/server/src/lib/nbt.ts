/**
 * NBT as Bedrock stores it (little endian). Only what the app looks at is turned into values;
 * everything else is kept as the bytes it was, so that writing gives back exactly what was read.
 */
export type Tag =
  | { type: 'byte' | 'int'; value: number }
  | { type: 'string'; bytes: Buffer }
  | { type: 'compound'; entries: Map<string, Tag> }
  | { type: 'list'; of: number; items: Tag[] }
  | { type: 'raw'; id: number; bytes: Buffer };
export type Compound = Extract<Tag, { type: 'compound' }>;

const [BYTE, INT, STRING, LIST, COMPOUND] = [1, 3, 8, 9, 10];
/** Short, long, float, double. */
const FIXED: Record<number, number> = { 2: 2, 4: 8, 5: 4, 6: 8 };
/** Arrays of bytes, ints, longs: size of an item. */
const ARRAYS: Record<number, number> = { 7: 1, 11: 4, 12: 8 };
const MAX_DEPTH = 64;

const idOf = (tag: Tag): number => ({ byte: BYTE, int: INT, string: STRING, compound: COMPOUND, list: LIST, raw: tag.type === 'raw' ? tag.id : 0 })[tag.type];

/** Reads a named root compound. Throws if the data is anything else, or something follows it. */
export function readNbt(data: Buffer): { name: string; root: Compound } {
  let at = 0;
  const take = (n: number) => {
    if (n < 0 || at + n > data.length) throw new Error('NBT data ends too early');
    return data.subarray(at, (at += n));
  };
  const id = () => take(1)[0]!;
  // latin1 keeps every byte; names the app looks for are ASCII.
  const name = () => take(take(2).readUInt16LE()).toString('latin1');
  const payload = (type: number, depth: number): Tag => {
    if (depth > MAX_DEPTH) throw new Error('NBT data is nested too deeply');
    if (type === BYTE) return { type: 'byte', value: take(1).readInt8() };
    if (type === INT) return { type: 'int', value: take(4).readInt32LE() };
    if (type === STRING) return { type: 'string', bytes: take(take(2).readUInt16LE()) };
    if (type === COMPOUND) {
      const entries = new Map<string, Tag>();
      for (let t = id(); t !== 0; t = id()) entries.set(name(), payload(t, depth + 1));
      return { type: 'compound', entries };
    }
    if (type === LIST) {
      const of = id();
      const count = take(4).readInt32LE();
      if (count < 0 || (of === 0 && count > 0)) throw new Error('NBT list with a bad length');
      const items: Tag[] = [];
      for (let i = 0; i < count; i++) items.push(payload(of, depth + 1));
      return { type: 'list', of, items };
    }
    if (FIXED[type]) return { type: 'raw', id: type, bytes: take(FIXED[type]) };
    if (ARRAYS[type]) {
      const start = at;
      const count = take(4).readInt32LE();
      if (count < 0) throw new Error('NBT array with a bad length');
      take(count * ARRAYS[type]);
      return { type: 'raw', id: type, bytes: data.subarray(start, at) };
    }
    throw new Error(`Unknown NBT tag ${type}`);
  };
  if (id() !== COMPOUND) throw new Error('NBT data does not start with a compound');
  const rootName = name();
  const root = payload(COMPOUND, 0) as Compound;
  if (at !== data.length) throw new Error('Something follows the NBT data');
  return { name: rootName, root };
}

export function writeNbt(name: string, root: Compound): Buffer {
  const out: Buffer[] = [];
  const int = (n: number) => {
    const b = Buffer.alloc(4);
    b.writeInt32LE(n);
    out.push(b);
  };
  const string = (bytes: Buffer) => {
    const length = Buffer.alloc(2);
    length.writeUInt16LE(bytes.length);
    out.push(length, bytes);
  };
  const payload = (tag: Tag) => {
    switch (tag.type) {
      case 'byte':
        return out.push(Buffer.from([tag.value & 0xff]));
      case 'int':
        return int(tag.value);
      case 'string':
        return string(tag.bytes);
      case 'raw':
        return out.push(tag.bytes);
      case 'list':
        out.push(Buffer.from([tag.of]));
        int(tag.items.length);
        return tag.items.forEach(payload);
      case 'compound':
        for (const [key, value] of tag.entries) {
          out.push(Buffer.from([idOf(value)]));
          string(Buffer.from(key, 'latin1'));
          payload(value);
        }
        return out.push(Buffer.from([0]));
    }
  };
  out.push(Buffer.from([COMPOUND]));
  string(Buffer.from(name, 'latin1'));
  payload(root);
  return Buffer.concat(out);
}
