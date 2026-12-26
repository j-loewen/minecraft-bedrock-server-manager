import fs from 'node:fs';
import path from 'node:path';
import { Transform, type Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import yauzl, { type Entry, type ZipFile } from 'yauzl';
import yazl from 'yazl';

export interface ExtractOptions {
  /** Refuse archives that unpack to more than this, whatever they claim (zip bombs). */
  maxBytes: number;
  maxEntries: number;
  signal?: AbortSignal;
}

const open = (file: string) =>
  new Promise<ZipFile>((resolve, reject) => {
    // yauzl refuses absolute names, ".." and backslashes, and checks the sizes of what it unpacks.
    yauzl.open(file, { lazyEntries: true, autoClose: true }, (err, zip) => (err ? reject(err) : resolve(zip!)));
  });

const openEntry = (zip: ZipFile, entry: Entry) =>
  new Promise<Readable>((resolve, reject) => {
    zip.openReadStream(entry, (err, stream) => (err ? reject(err) : resolve(stream!)));
  });

/** Unpacks an archive into an existing folder, streaming. Throws on anything suspicious. */
export async function extractZip(file: string, dest: string, { maxBytes, maxEntries, signal }: ExtractOptions): Promise<void> {
  const zip = await open(file);
  const root = path.resolve(dest);
  let bytes = 0;
  let entries = 0;
  const count = () =>
    new Transform({
      transform(chunk: Buffer, _enc, done) {
        bytes += chunk.length;
        done(bytes > maxBytes ? new Error('The archive unpacks to too much data') : null, chunk);
      },
    });
  await new Promise<void>((resolve, reject) => {
    const fail = (err: unknown) => {
      zip.close();
      reject(err);
    };
    const extract = async (entry: Entry) => {
      signal?.throwIfAborted();
      if (++entries > maxEntries) throw new Error('The archive has too many files');
      const target = path.resolve(root, entry.fileName);
      if (target !== root && !target.startsWith(root + path.sep)) throw new Error(`Unsafe name in archive: ${entry.fileName}`);
      if (entry.fileName.endsWith('/')) {
        fs.mkdirSync(target, { recursive: true });
        return;
      }
      fs.mkdirSync(path.dirname(target), { recursive: true });
      // wx: two entries with one name are refused.
      await pipeline(await openEntry(zip, entry), count(), fs.createWriteStream(target, { flags: 'wx' }), { signal });
    };
    zip.on('error', fail);
    zip.on('end', () => resolve());
    zip.on('entry', (entry: Entry) => {
      extract(entry).then(() => zip.readEntry(), fail);
    });
    zip.readEntry();
  });
}

/** Writes files into a new archive. `length`: how much of the file to take; it may have grown. */
export async function createZip(target: string, files: { name: string; file: string; length: number }[]): Promise<void> {
  const zip = new yazl.ZipFile();
  const done = new AbortController();
  zip.on('error', (err: unknown) => done.abort(err));
  for (const { name, file, length } of files) {
    // Minecraft's database files are compressed already.
    const options = { size: length, compress: !name.endsWith('.ldb') };
    if (length === 0) zip.addBuffer(Buffer.alloc(0), name);
    else zip.addReadStreamLazy(name, options, (open) => open(null, fs.createReadStream(file, { end: length - 1 })));
  }
  zip.end();
  try {
    await pipeline(zip.outputStream, fs.createWriteStream(target), { signal: done.signal });
  } catch (err) {
    throw done.signal.aborted ? done.signal.reason : err;
  }
}
