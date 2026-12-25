// Writes a small archive laid out like Mojang's bedrock-server-<version>.zip.
import fs from 'node:fs';
import path from 'node:path';
import yazl from 'yazl';

const dir = import.meta.dirname;

/** @param {string} file @param {Record<string, string>} [extra] more files, or other contents */
export async function writeFakeArchive(file, extra = {}) {
  const files = {
    bedrock_server: 'not a real program',
    'server.properties': fs.readFileSync(path.join(dir, 'server.properties'), 'utf8'),
    'allowlist.json': '[]',
    'permissions.json': '[]',
    'config/default/permissions.json': '{"allowed_modules":["@minecraft/server"]}',
    'behavior_packs/vanilla/manifest.json': '{}',
    'resource_packs/vanilla/manifest.json': '{}',
    'definitions/a.json': '{}',
    ...extra,
  };
  const zip = new yazl.ZipFile();
  for (const [name, content] of Object.entries(files)) zip.addBuffer(Buffer.from(content), name);
  zip.end();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  await new Promise((resolve, reject) => zip.outputStream.pipe(fs.createWriteStream(file)).on('close', resolve).on('error', reject));
}
