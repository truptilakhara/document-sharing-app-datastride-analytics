import { pipeline } from 'node:stream/promises';
import type { Response } from 'express';
import type { FileType } from '../shared/types.ts';
import type { VersionRecord } from './db.ts';
import { AppError } from './errors.ts';
import type { Storage } from './storage.ts';

const MIME: Record<FileType, string> = {
  pdf: 'application/pdf', csv: 'text/csv; charset=utf-8', txt: 'text/plain; charset=utf-8',
};

const encodeName = (name: string) =>
  encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

export async function sendFile(
  res: Response, storage: Storage, version: VersionRecord, type: FileType, filename: string,
  disposition: 'attachment' | 'inline',
) {
  const stream = await storage.read(version.storageKey).catch((error) => {
    console.error('Stored file is unreadable', version.storageKey, error);
    throw new AppError(500, 'FILE_UNAVAILABLE', 'The stored file is unavailable.');
  });
  const ascii = filename.replace(/[^\x20-\x7e]|["\\]/g, '_');
  res.setHeader('Content-Type', MIME[type]);
  res.setHeader('Content-Length', version.size);
  res.setHeader('Content-Disposition', `${disposition}; filename="${ascii}"; filename*=UTF-8''${encodeName(filename)}`);
  res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
  await pipeline(stream, res).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ERR_STREAM_PREMATURE_CLOSE') throw error;
  });
}
