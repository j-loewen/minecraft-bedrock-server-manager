// `npm run dev`: the API with the fake Minecraft server, so everything can be tried on any machine.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { writeFakeArchive } from './fake-archive.mjs';

const dir = import.meta.dirname;
const archive = path.join(dir, '../data/fake/bedrock-server-1.26.71.1.zip');
if (!fs.existsSync(archive)) await writeFakeArchive(archive);
const child = spawn(process.execPath, [path.join(dir, '../../../node_modules/tsx/dist/cli.mjs'), 'watch', '--clear-screen=false', 'src/index.ts'], {
  cwd: path.join(dir, '..'),
  stdio: 'inherit',
  env: {
    PORT: '3000',
    BDS_DOWNLOAD_URL: archive,
    BDS_COMMAND: JSON.stringify([process.execPath, path.join(dir, 'fake-bds.mjs')]),
    FAKE_START_MS: '1500',
    ...process.env,
  },
});
child.on('exit', (code) => process.exit(code ?? 0));
