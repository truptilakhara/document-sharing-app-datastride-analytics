/** Local-disk file storage. This is the only module that knows where bytes live. */
import { randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, open, readdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';

const KEY = /^[0-9a-f-]{36}$/;

export function createStorage(root: string) {
  const filesDir = path.resolve(root, 'files');
  const tmpDir = path.resolve(root, 'tmp');
  const pathFor = (key: string) => {
    if (!KEY.test(key)) throw new Error('Invalid storage key');
    return path.join(filesDir, key);
  };
  const ignoreMissing = (error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
  };

  return {
    tmpDir,
    /** An id written inside the storage folder, used to pair it with one database. */
    async readId(): Promise<string | null> {
      return readFile(path.resolve(root, 'storage-id'), 'utf8').catch(() => null);
    },
    writeId: (id: string) => writeFile(path.resolve(root, 'storage-id'), id, { flag: 'wx' }),
    init: () => Promise.all([mkdir(filesDir, { recursive: true }), mkdir(tmpDir, { recursive: true })]),
    /** Moves a finished temp upload into permanent storage under a new random key. */
    async adopt(tmpPath: string): Promise<string> {
      const key = randomUUID();
      await rename(tmpPath, pathFor(key));
      return key;
    },
    /** Opens first, so a missing file fails before any response headers are sent. */
    async read(key: string) {
      const handle = await open(pathFor(key), 'r');
      return createReadStream('', { fd: handle, autoClose: true });
    },
    remove: (key: string) => unlink(pathFor(key)).catch(ignoreMissing),
    removeTmp: (file: string) => unlink(file).catch(ignoreMissing),
    async olderThan(dir: 'files' | 'tmp', cutoff: Date): Promise<string[]> {
      const base = dir === 'files' ? filesDir : tmpDir;
      const result: string[] = [];
      for (const name of await readdir(base)) {
        const info = await stat(path.join(base, name)).catch(() => null);
        if (info?.isFile() && info.mtime < cutoff) result.push(dir === 'files' ? name : path.join(base, name));
      }
      return result.filter((entry) => dir === 'tmp' || KEY.test(entry));
    },
  };
}

export type Storage = ReturnType<typeof createStorage>;
