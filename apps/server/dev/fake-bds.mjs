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
process.stdout.write('NO LOG FILE! - setting up server logging...\n');
log('Starting Server');
log('Version: 1.26.71.1');
log(`Level Name: ${props['level-name']}`);
if (fs.existsSync('fail-start')) {
  log('Something is broken', 'ERROR');
  process.exit(1);
}
fs.mkdirSync(`worlds/${props['level-name']}/db`, { recursive: true });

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
  else if (cmd === 'changesetting') process.stdout.write(`${args[0]} has been changed\n`);
  else if (cmd === 'allowlist' || cmd === 'permission') process.stdout.write(`${cmd} ${args.join(' ')} done\n`);
  else if (cmd === 'serveridentity') {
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
