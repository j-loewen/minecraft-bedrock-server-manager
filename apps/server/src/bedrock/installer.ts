import fs from 'node:fs';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { AppConfig } from '../config';
import { readText, writeFileAtomic } from '../lib/files';
import { HttpError } from '../lib/errors';
import { extractZip } from '../lib/zip';

const LINKS_URL = 'https://net.web.minecraft-services.net/api/v1.0/download/links';
/** Community-kept list of Mojang's addresses, for when Mojang's lookup is down. */
const FALLBACK_URL = 'https://raw.githubusercontent.com/kittizz/bedrock-server-downloads/refs/heads/main/bedrock-server-downloads.json';
const USER_AGENT = 'minecraft-bedrock-server-manager';

/** Users' files: put there by the first installation, never touched by later ones. */
const KEEP = new Set(['server.properties', 'allowlist.json', 'permissions.json', 'packetlimitconfig.json', 'profanity_filter.wlist']);
/** Folders where Mojang's things sit next to the users': only Mojang's subfolders are replaced. */
const MIXED = new Set(['behavior_packs', 'resource_packs']);
/** Not Mojang's at all; an archive must not bring them. */
const FOREIGN = new Set(['worlds', 'keys', 'backups']);

const MARKER = '.installed.json';
/** The server.properties of the installed version as shipped: its defaults and explanations. */
export const DEFAULT_PROPERTIES = '.server.properties.default';

interface Marker {
  version: string;
  /** Subfolders of MIXED that came with this version. */
  packs: string[];
}

export interface Release {
  version: string;
  /** http(s) address or file path. */
  url: string;
}

const versionOf = (url: string) => /bedrock-server-(\d+(?:\.\d+)+)\.zip/.exec(url)?.[1];

/** The program we download gets run: only from Mojang, whoever told us the address. */
function mojangRelease(url: unknown): Release {
  const version = typeof url === 'string' ? versionOf(url) : undefined;
  if (typeof url !== 'string' || !version || !/^https:\/\/(www\.)?minecraft\.net\//.test(url)) throw new Error(`Unexpected download address: ${String(url)}`);
  return { version, url };
}

async function getJson(url: string, signal: AbortSignal): Promise<unknown> {
  const res = await fetch(url, { headers: { 'user-agent': USER_AGENT }, signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]) });
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${new URL(url).host}`);
  return res.json();
}

/** A certain version, from the place where Mojang keeps them all. */
export const releaseOf = (version: string): Release => mojangRelease(`https://www.minecraft.net/bedrockdedicatedserver/bin-linux/bedrock-server-${version}.zip`);

export const compareVersions = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true });

export async function latestRelease(config: AppConfig, signal: AbortSignal): Promise<Release> {
  const own = config.bdsDownloadUrl;
  if (own) return { version: versionOf(own) ?? 'custom', url: own };
  try {
    const body = (await getJson(LINKS_URL, signal)) as { result?: { links?: { downloadType: string; downloadUrl: string }[] } };
    return mojangRelease(body.result?.links?.find((l) => l.downloadType === 'serverBedrockLinux')?.downloadUrl);
  } catch (first) {
    signal.throwIfAborted();
    try {
      const body = (await getJson(FALLBACK_URL, signal)) as { release?: Record<string, { linux?: { url?: string } }> };
      const newest = Object.keys(body.release ?? {}).sort(compareVersions).at(-1);
      return mojangRelease(newest && body.release![newest]!.linux?.url);
    } catch {
      signal.throwIfAborted();
      const reason = first instanceof Error ? first.message : String(first);
      throw new HttpError(502, 'version_lookup_failed', `Could not find the current Minecraft server version: ${reason}`, { params: { reason } });
    }
  }
}

const readMarker = (dir: string): Marker | null => {
  try {
    return JSON.parse(readText(path.join(dir, MARKER)) ?? 'null') as Marker | null;
  } catch {
    return null;
  }
};

/** Installed version, or null when there is none (or an installation was interrupted). */
export const installedVersion = (serverDir: string) => readMarker(serverDir)?.version ?? null;

async function download(release: Release, file: string, signal: AbortSignal, onProgress: (share: number | null) => void) {
  if (!/^https?:/.test(release.url)) {
    fs.copyFileSync(release.url, file);
    return;
  }
  // Ends when nothing arrives for a minute, not after a fixed time: connections can be slow.
  const stalled = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const alive = () => {
    clearTimeout(timer);
    timer = setTimeout(() => stalled.abort(new Error('The download stalled')), 60_000);
  };
  alive();
  try {
    const both = AbortSignal.any([signal, stalled.signal]);
    const res = await fetch(release.url, { headers: { 'user-agent': USER_AGENT }, signal: both });
    if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
    const total = Number(res.headers.get('content-length')) || 0;
    let done = 0;
    const progress = new Transform({
      transform(chunk: Buffer, _enc, next) {
        alive();
        done += chunk.length;
        onProgress(total ? Math.min(1, done / total) : null);
        next(null, chunk);
      },
    });
    await pipeline(Readable.fromWeb(res.body as import('node:stream/web').ReadableStream), progress, fs.createWriteStream(file), { signal: both });
  } finally {
    clearTimeout(timer);
  }
}

/** Folders of Mojang's packs, as "behavior_packs/vanilla". */
export const shippedPacks = (serverDir: string) => readMarker(serverDir)?.packs ?? [];

/**
 * Puts the unpacked archive in place. The server must be stopped. Worlds and users' files stay.
 * Everything that is replaced moves to `oldDir`, so that the returned function can put it back.
 */
export function applyRelease(staging: string, serverDir: string, version: string, oldDir: string): () => void {
  const before = readMarker(serverDir);
  const changed: string[] = [];
  const putAway = (rel: string) => {
    changed.push(rel);
    if (!fs.existsSync(path.join(serverDir, rel))) return;
    fs.mkdirSync(path.dirname(path.join(oldDir, rel)), { recursive: true });
    fs.renameSync(path.join(serverDir, rel), path.join(oldDir, rel));
  };
  const undo = () => {
    for (const rel of changed.reverse()) {
      fs.rmSync(path.join(serverDir, rel), { recursive: true, force: true, maxRetries: 5 });
      if (fs.existsSync(path.join(oldDir, rel))) fs.renameSync(path.join(oldDir, rel), path.join(serverDir, rel));
    }
  };
  const replace = (rel: string) => {
    putAway(rel);
    fs.mkdirSync(path.dirname(path.join(serverDir, rel)), { recursive: true });
    fs.renameSync(path.join(staging, rel), path.join(serverDir, rel));
  };
  const addMissing = (rel: string) => {
    if (fs.statSync(path.join(staging, rel)).isDirectory()) {
      for (const name of fs.readdirSync(path.join(staging, rel))) addMissing(path.join(rel, name));
    } else if (!fs.existsSync(path.join(serverDir, rel))) replace(rel);
  };

  try {
    // From here until the new marker is written, the installation counts as missing and is done again.
    putAway(MARKER);
    const packs: string[] = [];
    const shipped = readText(path.join(staging, 'server.properties'));
    if (shipped !== null) {
      putAway(DEFAULT_PROPERTIES);
      writeFileAtomic(path.join(serverDir, DEFAULT_PROPERTIES), shipped);
    }
    for (const name of fs.readdirSync(staging)) {
      if (FOREIGN.has(name)) continue;
      if (KEEP.has(name) || name === 'config') addMissing(name);
      else if (MIXED.has(name)) {
        fs.mkdirSync(path.join(serverDir, name), { recursive: true });
        for (const pack of fs.readdirSync(path.join(staging, name))) {
          replace(path.join(name, pack));
          packs.push(`${name}/${pack}`);
        }
      } else replace(name);
    }
    // Packs of the old version that the new one no longer has.
    for (const pack of before?.packs ?? []) if (!packs.includes(pack)) putAway(pack);
    const program = path.join(serverDir, 'bedrock_server');
    if (fs.existsSync(program)) fs.chmodSync(program, 0o755);
    writeFileAtomic(path.join(serverDir, MARKER), JSON.stringify({ version, packs } satisfies Marker, null, 2));
  } catch (err) {
    undo();
    throw err;
  }
  return undo;
}

/** Downloads a release and unpacks it below `work`; returns the folder for `applyRelease`. */
export async function prepareRelease(release: Release, work: string, signal: AbortSignal, onProgress: (share: number | null) => void): Promise<string> {
  const staging = path.join(work, 'files');
  fs.mkdirSync(staging, { recursive: true });
  const archive = path.join(work, 'server.zip');
  try {
    await download(release, archive, signal, onProgress);
  } catch (err) {
    signal.throwIfAborted();
    const reason = err instanceof Error ? err.message : String(err);
    throw new HttpError(502, 'download_failed', `Downloading Minecraft server ${release.version} failed: ${reason}`, { params: { version: release.version, reason } });
  }
  onProgress(null);
  try {
    await extractZip(archive, staging, { maxBytes: 4 * 1024 ** 3, maxEntries: 200_000, signal });
    if (!fs.existsSync(path.join(staging, 'bedrock_server'))) throw new Error('bedrock_server is missing');
  } catch (err) {
    signal.throwIfAborted();
    const reason = err instanceof Error ? err.message : String(err);
    throw new HttpError(502, 'archive_invalid', `The downloaded server archive cannot be used: ${reason}`, { params: { reason } });
  }
  fs.rmSync(archive);
  return staging;
}

/** The first installation, or the repair of an interrupted one. The server must be stopped. */
export async function install(config: AppConfig, release: Release, signal: AbortSignal, onProgress: (share: number | null) => void) {
  // Next to the server's folder, so that moving into place is a rename on the same file system.
  const work = path.join(config.dataDir, '.install');
  fs.rmSync(work, { recursive: true, force: true });
  fs.mkdirSync(config.serverDir, { recursive: true });
  try {
    applyRelease(await prepareRelease(release, work, signal, onProgress), config.serverDir, release.version, path.join(work, 'old'));
  } finally {
    fs.rmSync(work, { recursive: true, force: true, maxRetries: 5 });
  }
}
