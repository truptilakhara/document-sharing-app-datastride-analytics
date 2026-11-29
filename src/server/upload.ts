import { readFile } from 'node:fs/promises';
import type { Request, Response } from 'express';
import multer from 'multer';
import { MAX_FILE_BYTES, type FileType } from '../shared/types.ts';
import { AppError, badRequest } from './errors.ts';

const TYPE_MESSAGE = 'Only PDF, CSV and TXT files are allowed.';

export interface ValidUpload { path: string; filename: string; type: FileType; size: number }

export function receiveFile(tmpDir: string, req: Request, res: Response): Promise<void> {
  const parse = multer({
    dest: tmpDir,
    defParamCharset: 'utf8',
    limits: { fileSize: MAX_FILE_BYTES, files: 1, fields: 0, parts: 1 },
  }).single('file');

  return new Promise((resolve, reject) => {
    parse(req, res, (error: unknown) => {
      if (!error) return resolve();
      if (error instanceof multer.MulterError && error.code === 'LIMIT_FILE_SIZE') {
        return reject(new AppError(413, 'FILE_TOO_LARGE', 'The file is larger than the 5 MB limit.'));
      }
      reject(badRequest('The upload could not be read. Send exactly one file in the "file" field.', 'BAD_UPLOAD'));
    });
  });
}

export function cleanFilename(raw: string): string {
  const base = raw.split(/[\\/]/).pop() ?? '';
  // Control characters and bidirectional overrides can disguise a file's real name.
  return base.replace(/[\u0000-\u001f\u007f‪-‮⁦-⁩]/g, '').trim();
}

/** The extension picks the type; the bytes must agree. The client's Content-Type is ignored. */
export async function validateUpload(file: Express.Multer.File | undefined): Promise<ValidUpload> {
  if (!file) throw badRequest('Choose a file to upload.', 'NO_FILE');
  const filename = cleanFilename(file.originalname);
  if (!filename || filename.length > 200) throw badRequest('The filename must be 1 to 200 characters.', 'BAD_NAME');
  const extension = filename.toLowerCase().match(/\.(pdf|csv|txt)$/)?.[1] as FileType | undefined;
  if (!extension) throw new AppError(415, 'UNSUPPORTED_TYPE', TYPE_MESSAGE);
  if (file.size === 0) throw badRequest('The file is empty.', 'EMPTY_FILE');

  const bytes = await readFile(file.path);
  if (extension === 'pdf') {
    if (bytes.subarray(0, 5).toString('latin1') !== '%PDF-') {
      throw new AppError(415, 'UNSUPPORTED_TYPE', `This file is not a real PDF. ${TYPE_MESSAGE}`);
    }
  } else {
    let isText = !bytes.includes(0);
    try {
      new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      isText = false;
    }
    if (!isText) {
      throw new AppError(415, 'UNSUPPORTED_TYPE', `This file is not UTF-8 text. ${TYPE_MESSAGE}`);
    }
  }
  return { path: file.path, filename, type: extension, size: file.size };
}
