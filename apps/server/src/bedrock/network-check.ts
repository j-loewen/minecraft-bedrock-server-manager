import fs from 'node:fs';
import os from 'node:os';
import type { ConnectionCheck, ConnectionReport } from '@bedrock/shared';

/** The port Minecraft looks for servers in the local network on. Fixed by Minecraft. */
export const LAN_PORT = 7551;

export interface Socket {
  port: number;
  state: string;
  inode: string;
}

/** /proc/net/tcp and udp: "sl local_address rem_address st … inode". */
export function parseProcNet(text: string): Socket[] {
  return text
    .split('\n')
    .slice(1)
    .flatMap((line) => {
      const f = line.trim().split(/\s+/);
      const port = f[1]?.split(':')[1];
      return port && f[9] ? [{ port: Number.parseInt(port, 16), state: f[3]!, inode: f[9] }] : [];
    });
}

function sockets(protocol: 'tcp' | 'udp'): Socket[] | null {
  if (process.platform !== 'linux') return null;
  const read = (file: string) => {
    try {
      return parseProcNet(fs.readFileSync(file, 'utf8'));
    } catch {
      return []; // No IPv6.
    }
  };
  return [...read(`/proc/net/${protocol}`), ...read(`/proc/net/${protocol}6`)];
}

/** Sockets a process holds, by inode. */
function inodesOf(pid: number): Set<string> {
  const inodes = new Set<string>();
  const dir = `/proc/${pid}/fd`;
  for (const fd of fs.readdirSync(dir)) {
    try {
      const m = /^socket:\[(\d+)\]$/.exec(fs.readlinkSync(`${dir}/${fd}`));
      if (m) inodes.add(m[1]!);
    } catch {
      // Closed meanwhile.
    }
  }
  return inodes;
}

/** Is any connection still using this TCP port? Always false where that cannot be told. */
export const tcpPortInUse = (port: number) => sockets('tcp')?.some((s) => s.port === port) ?? false;

/** The machine's own addresses, without those of Docker's networks. */
function lanAddresses(): string[] {
  return Object.entries(os.networkInterfaces())
    .filter(([name]) => !/^(docker|br-|veth|virbr|lo)/.test(name))
    .flatMap(([, list]) => list ?? [])
    .filter((a) => a.family === 'IPv4' && !a.internal)
    .map((a) => a.address);
}

/** In a container with a network of its own, the host name is the container's id. */
const ownContainerNetwork = () => process.platform === 'linux' && fs.existsSync('/.dockerenv') && /^[0-9a-f]{12}$/.test(os.hostname());

export interface CheckInput {
  running: boolean;
  pid: number | undefined;
  port: number;
  /** server-udp-ports; empty: the same as `port`. */
  udpPorts: string;
  lanVisible: boolean;
  allowList: boolean;
  allowListCount: number;
}

/** Can players find and join the server? Looks at this machine only, not at firewalls. */
export function connectionReport(input: CheckInput): ConnectionReport {
  const { port } = input;
  const checks: ConnectionCheck[] = [];
  const bridged = ownContainerNetwork();
  checks.push(bridged ? { id: 'network', status: 'error', result: 'bridge' } : { id: 'network', status: 'ok', result: 'host' });

  let mine: { tcp: Set<number>; udp: Set<number> } | null = null;
  if (input.running && input.pid !== undefined) {
    try {
      const inodes = inodesOf(input.pid);
      const ports = (protocol: 'tcp' | 'udp') => new Set((sockets(protocol) ?? []).filter((s) => inodes.has(s.inode)).map((s) => s.port));
      mine = { tcp: ports('tcp'), udp: ports('udp') };
    } catch {
      // Not on Linux, or it just ended.
    }
  }
  const unknown = input.running ? 'unknown' : 'stopped';

  if (!mine) checks.push({ id: 'join', status: 'unknown', result: unknown, params: { port } });
  else checks.push({ id: 'join', status: mine.tcp.has(port) ? 'ok' : 'error', result: mine.tcp.has(port) ? 'open' : 'closed', params: { port } });

  // "public:local" or "local", each a port or a range; the local side is what is opened here.
  const local = (input.udpPorts || String(port)).split(':').at(-1)!;
  const [from, to] = local.split('-').map(Number) as [number, number | undefined];
  if (!mine) checks.push({ id: 'game', status: 'unknown', result: unknown, params: { ports: local } });
  else if (to !== undefined) checks.push({ id: 'game', status: 'ok', result: 'range', params: { ports: local } });
  // The shared port may only be opened when the first player joins: not an error.
  else checks.push({ id: 'game', status: mine.udp.has(from) ? 'ok' : 'unknown', result: mine.udp.has(from) ? 'open' : 'closed', params: { ports: local } });

  if (!input.lanVisible) checks.push({ id: 'lan', status: 'warn', result: 'off' });
  else if (!mine) checks.push({ id: 'lan', status: 'unknown', result: unknown, params: { port: LAN_PORT } });
  else checks.push({ id: 'lan', status: mine.udp.has(LAN_PORT) ? 'ok' : 'error', result: mine.udp.has(LAN_PORT) ? 'open' : 'closed', params: { port: LAN_PORT } });

  if (!input.allowList) checks.push({ id: 'allowlist', status: 'ok', result: 'off' });
  else if (input.allowListCount === 0) checks.push({ id: 'allowlist', status: 'error', result: 'empty' });
  else checks.push({ id: 'allowlist', status: 'ok', result: 'on', params: { count: input.allowListCount } });

  return { addresses: bridged ? [] : lanAddresses(), port, checks };
}
