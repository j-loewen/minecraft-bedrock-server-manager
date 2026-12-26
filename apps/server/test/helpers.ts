import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance, InjectOptions } from 'fastify';
import { CSRF_HEADER, CSRF_HEADER_VALUE, type ServerState, type ServerStatus } from '@bedrock/shared';
import { writeFakeArchive } from '../dev/fake-archive.mjs';
import { buildApp } from '../src/app';
import { loadConfig } from '../src/config';
import { openDb } from '../src/db';

const fake = path.join(import.meta.dirname, '../dev/fake-bds.mjs');

/** An app with its own data folder and the fake Minecraft server (not installed yet). */
export async function makeApp(env: Record<string, string> = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bedrock-test-'));
  const archive = path.join(dataDir, 'bedrock-server-1.0.0.1.zip');
  await writeFakeArchive(archive);
  const config = loadConfig({
    DATABASE_PATH: ':memory:',
    DATA_DIR: dataDir,
    LOG_LEVEL: 'silent',
    BDS_DOWNLOAD_URL: archive,
    BDS_COMMAND: JSON.stringify([process.execPath, fake]),
    RESTART_DELAY_MS: '50',
    STOP_TIMEOUT_MS: '1000',
    ...env,
  });
  const db = openDb(config.databasePath);
  const app = await buildApp(config, db);
  return { app, db, config, archive };
}

/** A browser-like client: keeps its session cookie and sends the CSRF header. */
export function client(app: FastifyInstance) {
  let cookie: string | undefined;
  async function request(method: InjectOptions['method'], url: string, payload?: unknown, headers: Record<string, string> = {}) {
    const res = await app.inject({
      method,
      url,
      payload: payload as InjectOptions['payload'],
      headers: { [CSRF_HEADER]: CSRF_HEADER_VALUE, ...(cookie && { cookie }), ...headers },
    });
    const set = res.cookies.find((c) => c.name === 'bedrock_sid');
    if (set) cookie = set.value ? `bedrock_sid=${set.value}` : undefined;
    return res;
  }
  return {
    /** The session cookie header (for real HTTP requests, e.g. the event stream). */
    cookie: () => cookie,
    request,
    get: (url: string) => request('GET', url),
    post: (url: string, body?: unknown) => request('POST', url, body),
    patch: (url: string, body?: unknown) => request('PATCH', url, body),
    put: (url: string, body?: unknown) => request('PUT', url, body),
    delete: (url: string) => request('DELETE', url),
    /** Sends a file as the web app does. */
    upload: (url: string, file: Buffer) => request('POST', url, file, { 'content-type': 'application/octet-stream' }),
    register: (username: string, password = 'password123') => request('POST', '/api/auth/register', { username, password }),
    login: (username: string, password = 'password123') => request('POST', '/api/auth/login', { username, password }),
  };
}

export async function waitFor<T>(what: () => T | Promise<T>, ok: (value: T) => boolean = Boolean, ms = 10_000): Promise<T> {
  const until = Date.now() + ms;
  for (;;) {
    const value = await what();
    if (ok(value)) return value;
    if (Date.now() > until) throw new Error(`Timed out; last value: ${JSON.stringify(value)}`);
    await new Promise((r) => setTimeout(r, 15));
  }
}

export const waitForState = (app: FastifyInstance, state: ServerState): Promise<ServerStatus> =>
  waitFor(() => app.bedrock.status(), (s) => s.state === state);

export const SETUP = { acceptEula: true, serverName: 'Test server', allowList: false };
