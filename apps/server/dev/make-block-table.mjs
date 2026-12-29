// Makes features/structures/blocks.json.gz: what Java's blocks are called in Bedrock, and the shape of each block.
// Run it for a new Minecraft version, with
//   1. the report of the Java server of the version named in the README of GeyserMC/mappings:
//      java -DbundlerMainClass=net.minecraft.data.Main -jar server.jar --reports  (generated/reports/blocks.json)
//   2. a folder with blocks.nbt and block_shapes.nbt from https://github.com/GeyserMC/mappings
// node dev/make-block-table.mjs <blocks.json> <folder>
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const [report, geyser] = process.argv.slice(2);
if (!report || !geyser) throw new Error('Usage: node dev/make-block-table.mjs <blocks.json> <folder>');

/** Big-endian NBT. A byte is a truth value in block states, so it becomes one. */
function readNbt(file) {
  const d = zlib.gunzipSync(fs.readFileSync(file));
  let at = 0;
  const skip = (n) => (at += n) - n;
  const string = () => {
    const n = d.readUInt16BE(skip(2));
    return d.toString('utf8', skip(n), at);
  };
  const list = (read) => Array.from({ length: d.readInt32BE(skip(4)) }, read);
  const payload = (type) => {
    if (type === 1) return d.readInt8(skip(1)) !== 0;
    if (type === 2) return d.readInt16BE(skip(2));
    if (type === 3) return d.readInt32BE(skip(4));
    if (type === 5) return d.readFloatBE(skip(4));
    if (type === 6) return d.readDoubleBE(skip(8));
    if (type === 8) return string();
    if (type === 9) {
      const of = d[skip(1)];
      return list(() => payload(of));
    }
    if (type === 10) {
      const out = {};
      for (let t = d[skip(1)]; t; t = d[skip(1)]) {
        const name = string();
        out[name] = payload(t);
      }
      return out;
    }
    if (type === 11) return list(() => d.readInt32BE(skip(4)));
    throw new Error(`NBT tag ${type}`);
  };
  skip(1);
  string();
  return payload(10);
}

const permutations = (list) => (list.length < 2 ? [list] : list.flatMap((one, i) => permutations(list.filter((_, j) => j !== i)).map((rest) => [one, ...rest])));

const blocks = JSON.parse(fs.readFileSync(report, 'utf8'));
const { bedrock_mappings: mappings } = readNbt(path.join(geyser, 'blocks.nbt'));
const { indices, shapes } = readNbt(path.join(geyser, 'block_shapes.nbt'));

const java = {};
const nameOf = [];
for (const [name, { properties = {}, states }] of Object.entries(blocks)) {
  const first = states[0].id;
  const idOf = (order, values) => first + order.reduce((id, [key, all]) => id * all.length + all.indexOf(values[key]), 0);
  // The numbers count through the properties, for some blocks in another order than the report lists them.
  const order = permutations(Object.entries(properties)).find((o) => states.every((s) => idOf(o, s.properties ?? {}) === s.id));
  if (!order) throw new Error(`The states of ${name} are in no known order`);
  java[name.replace('minecraft:', '')] = [first, states.find((s) => s.default).id, order];
  for (const s of states) nameOf[s.id] = name;
}
// A shift by one would mix up all blocks.
if (nameOf.length !== mappings.length || nameOf.length !== indices.length) throw new Error(`Different versions: ${nameOf.length} Java states, ${mappings.length} mappings, ${indices.length} shapes`);

const round = (n) => Math.round(n * 10_000) / 10_000;
const bedrock = [];
const known = new Map();
const map = mappings.map(({ bedrock_identifier: id, state = {} }, i) => {
  const name = (id ?? nameOf[i]).replace('minecraft:', '');
  const states = Object.fromEntries(Object.entries(state).sort(([a], [b]) => (a < b ? -1 : 1)));
  const key = name + JSON.stringify(states);
  if (!known.has(key)) known.set(key, bedrock.push([name, states, indices[i]]) - 1);
  return known.get(key);
});
const table = {
  java,
  /** Number of a Java state → position in `bedrock`. */
  map,
  bedrock,
  /** Boxes as [x, y, z, x, y, z], the lowest and the highest corner. */
  shapes: shapes.map((boxes) => boxes.map(([x, y, z, w, h, d]) => [x - w / 2, y - h / 2, z - d / 2, x + w / 2, y + h / 2, z + d / 2].map(round))),
};
const file = path.join(import.meta.dirname, '../features/structures/blocks.json.gz');
fs.writeFileSync(file, zlib.gzipSync(JSON.stringify(table), { level: 9 }));
console.log(`${map.length} Java states, ${bedrock.length} Bedrock states, ${table.shapes.length} shapes, ${fs.statSync(file).size} bytes`);
