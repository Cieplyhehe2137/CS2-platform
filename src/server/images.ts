import { createHash } from 'node:crypto';
import express from 'express';
import type { Request } from 'express';
import { HttpError } from './http.ts';

export interface Image {
  mime: string;
  /** Skrót zawartości: trafia do adresu, więc przeglądarka może trzymać obrazek bez końca. */
  version: string;
  data: Buffer;
}

/** Typ po zawartości pliku; nagłówek od klienta nic nie gwarantuje. */
function imageType(data: Buffer): string | null {
  if (data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (data.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return 'image/jpeg';
  if (data.toString('latin1', 0, 4) === 'RIFF' && data.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}

export const imageBody = (limit: number) =>
  express.raw({ type: ['image/png', 'image/jpeg', 'image/webp'], limit });

export function imageField(req: Request): Image {
  const data: unknown = req.body;
  const mime = Buffer.isBuffer(data) ? imageType(data) : null;
  if (!Buffer.isBuffer(data) || !mime) {
    throw new HttpError(400, 'INVALID_IMAGE', 'Obrazek musi być plikiem PNG, JPG lub WebP.');
  }
  return { mime, version: createHash('sha256').update(data).digest('hex').slice(0, 12), data };
}
