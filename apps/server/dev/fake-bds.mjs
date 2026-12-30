// Stands in for the Minecraft server in development and tests: prints what the real one prints
// (formats taken from bedrock_server 1.26.71.1) and understands a few commands. Extra ones:
//   join <name> <xuid> · leave <name> <xuid> · crash · hang (ignore "stop" from now on)
import fs from 'node:fs';
import { createInterface } from 'node:readline';

const pad = (n, l = 2) => String(n).padStart(l, '0');
const stamp = () => {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}:${pad(d.getMilliseconds(), 3)}`;
};
const log = (text, level = 'INFO') => process.stdout.write(`[${stamp()} ${level}] ${text}\n`);

const props = Object.fromEntries(
  fs.readFileSync('server.properties', 'utf8').split(/\r?\n/).filter((l) => /^[a-z]/.test(l)).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]),
);
/** A small level.dat; the seed is in it as text, which the tests look for. */
function levelDat(note) {
  const tag = (type, name, payload) => Buffer.concat([Buffer.from([type]), str(name), payload]);
  const str = (text) => Buffer.concat([Buffer.from(Uint16Array.of(Buffer.byteLength(text)).buffer), Buffer.from(text)]);
  const int = (n) => Buffer.from(Int32Array.of(n).buffer);
  const byte = (n) => Buffer.from([n]);
  const body = Buffer.concat([
    byte(10), str(''),
    tag(8, 'Note', str(note)), tag(8, 'LevelName', str(props['level-name'])), tag(3, 'SpawnX', int(0)), tag(3, 'SpawnY', int(32767)), tag(3, 'SpawnZ', int(0)), tag(1, 'IsHardcore', byte(0)),
    tag(3, 'GameType', int(Math.max(0, ['survival', 'creative', 'adventure'].indexOf(props.gamemode)))), tag(1, 'hasBeenLoadedInCreative', byte(0)),
    tag(4, 'RandomSeed', Buffer.from(BigInt64Array.of(-4470602924717596816n).buffer)), tag(5, 'rainLevel', Buffer.from(Float32Array.of(0.5).buffer)),
    tag(9, 'lastOpenedWithVersion', Buffer.concat([byte(3), int(5), int(1), int(26), int(71), int(1), int(0)])),
    tag(10, 'experiments', Buffer.concat([tag(1, 'experiments_ever_used', byte(0)), tag(1, 'saved_with_toggled_experiments', byte(0)), byte(0)])),
    tag(1, 'pvp', byte(1)), tag(1, 'keepinventory', byte(0)), tag(3, 'spawnradius', int(10)),
    byte(0),
  ]);
  return Buffer.concat([int(10), int(body.length), body]);
}
process.stdout.write('NO LOG FILE! - setting up server logging...\n');
log('Starting Server');
log('Version: 1.26.71.1');
log(`Level Name: ${props['level-name']}`);
if (fs.existsSync('fail-start')) {
  log('Something is broken', 'ERROR');
  process.exit(1);
}
const world = `worlds/${props['level-name']}`;
if (fs.existsSync(`${world}/db/broken`)) {
  log('The world is broken', 'ERROR');
  process.exit(1);
}
fs.mkdirSync(`${world}/db`, { recursive: true });
fs.writeFileSync(`${world}/levelname.txt`, props['level-name']);
if (!fs.existsSync(`${world}/level.dat`)) fs.writeFileSync(`${world}/level.dat`, levelDat(`seed ${props['level-seed']}`));
if (!fs.existsSync(`${world}/db/CURRENT`)) fs.writeFileSync(`${world}/db/CURRENT`, 'MANIFEST-000001\n');
/** Queries until a save is ready. */
let saving = 0;

const rules = { commandblockoutput: true, dodaylightcycle: true, domobspawning: true, keepinventory: false, mobgriefing: true, pvp: true, showcoordinates: false, spawnradius: 10, somethingnew: true, playerwaypoints: 'everyone' };
const online = new Map();
let hang = false;
setTimeout(() => log('Server started.'), Number(process.env.FAKE_START_MS ?? 20));

createInterface({ input: process.stdin }).on('line', (line) => {
  const [cmd, ...args] = line.trim().split(' ');
  if (cmd === 'stop') {
    if (hang) return;
    log('Server stop requested.');
    log('Stopping server...');
    process.stdout.write('Quit correctly\n', () => process.exit(0));
  } else if (cmd === 'join') {
    const xuid = args.pop();
    const name = args.join(' ');
    online.set(xuid, name);
    log(`Player connected: ${name}, xuid: ${xuid}`);
    log(`Player Spawned: ${name} xuid: ${xuid}, pfid: abc`);
  } else if (cmd === 'leave') {
    const xuid = args.pop();
    log(`Player disconnected: ${args.join(' ')}, xuid: ${xuid}, pfid: abc`);
    online.delete(xuid);
  } else if (cmd === 'list') {
    process.stdout.write(`There are ${online.size}/${props['max-players']} players online:\n${[...online.values()].join(', ')}\n`);
  } else if (cmd === 'crash') process.exit(139);
  else if (cmd === 'hang') hang = true;
  else if (cmd === 'changesetting') {
    props[args[0]] = args[1];
    process.stdout.write(`${args[0]} has been changed\n`);
  }
  else if (cmd === 'allowlist' || cmd === 'permission') process.stdout.write(`${cmd} ${args.join(' ')} done\n`);
  else if (cmd === 'gamerule') {
    if (args.length === 0) process.stdout.write(`${Object.entries(rules).map(([k, v]) => `${k} = ${v}`).join(', ')}\n`);
    else {
      rules[args[0].toLowerCase()] = args[1];
      process.stdout.write(`Game rule ${args[0]} has been updated to ${args[1]}\n`);
    }
  } else if (cmd === 'time' || cmd === 'weather') {
    if (props['allow-cheats'] !== 'true') process.stdout.write("Cheats aren't enabled in this world.\n");
    else process.stdout.write(cmd === 'time' ? 'Set the time to 1000\n' : `Changing to ${args[0]} weather\n`);
  } else if (cmd === 'save') {
    if (args[0] === 'hold') {
      saving = 2;
      process.stdout.write('Saving...\n');
    } else if (args[0] === 'resume') process.stdout.write('Changes to the world are resumed.\n');
    else if (--saving > 0) process.stdout.write('A previous save has not been completed.\n');
    else {
      const files = fs.readdirSync(world, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => `${f.parentPath}/${f.name}`.replaceAll('\\', '/'))
        // It is not known whether the real one lists these: the app must not rely on it.
        .filter((f) => !/\/(pictures|bsm_pictures)\//.test(f));
      process.stdout.write(`Data saved. Files are now ready to be copied.\n${files.map((f) => `${f.slice('worlds/'.length)}:${fs.statSync(f).size}`).join(', ')}\n`);
      // The game goes on: files grow while they are copied.
      fs.appendFileSync(`${world}/db/CURRENT`, 'later');
    }
  } else if (cmd === 'serveridentity') {
    fs.mkdirSync('keys', { recursive: true });
    fs.writeFileSync('keys/server_identity_key.pem', 'fake');
    log('Saved server identity key to keys/server_identity_key.pem.');
  } else if (cmd === 'kick') {
    const name = online.get(args[0]);
    if (name) {
      online.delete(args[0]);
      log(`Player disconnected: ${name}, xuid: ${args[0]}, pfid: abc`);
      process.stdout.write(`Kicked ${name} from the game: '${args.slice(1).join(' ')}'\n`);
    } else process.stdout.write(`Could not find player ${args[0]}\n`);
  } else if (cmd === 'say') log(`[Server] ${args.join(' ')}`);
  else log(`Unknown command: ${cmd}. Please check that the command exists and that you have permission to use it.`, 'ERROR');
});
