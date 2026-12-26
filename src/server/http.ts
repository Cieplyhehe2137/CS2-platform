import type { Request } from 'express';

export class HttpError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function readCookie(req: Request, name: string): string | null {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const [key, value] = part.trim().split('=', 2);
    if (key === name && value) return value;
  }
  return null;
}

export function idParam(req: Request, name: string): number {
  const value = req.params[name];
  const id = typeof value === 'string' && /^[1-9]\d{0,8}$/.test(value) ? Number(value) : null;
  if (id === null) throw new HttpError(404, 'NOT_FOUND', 'Nie ma takiej strony.');
  return id;
}

/** Nazwa widoczna publicznie: bez znaków niewidocznych i podwójnych spacji. */
export function titleField(req: Request, name: string, max: number): string {
  const value = textField(req, name).replace(/\s+/g, ' ');
  if (!/^[\p{L}\p{N}\p{P}\p{S} ]{2,}$/u.test(value) || value.length > max) {
    throw new HttpError(400, 'INVALID_INPUT', `Nazwa musi mieć od 2 do ${max} znaków.`);
  }
  return value;
}

export function textField(req: Request, name: string): string {
  const value: unknown = req.body?.[name];
  if (typeof value !== 'string') throw new HttpError(400, 'INVALID_INPUT', `Brakuje pola ${name}.`);
  return value.normalize('NFC').trim();
}

/** Link do transmisji albo null. Tylko https, żeby `javascript:` nie trafił do odnośnika. */
export function streamField(req: Request): string | null {
  const value = textField(req, 'streamUrl');
  if (value === '') return null;
  const url = URL.canParse(value) ? new URL(value) : null;
  if (url?.protocol !== 'https:' || url.href.length > 200) {
    throw new HttpError(400, 'INVALID_INPUT', 'Link do transmisji musi zaczynać się od https:// i mieć najwyżej 200 znaków.');
  }
  return url.href;
}

/** Data w ISO 8601, koniecznie w UTC. */
export function dateValue(value: unknown): Date {
  const date = typeof value === 'string' && /^\d{4}-\d\d-\d\dT.+Z$/.test(value) ? new Date(value) : null;
  if (!date || Number.isNaN(date.getTime())) throw new HttpError(400, 'INVALID_INPUT', 'Podaj poprawną datę.');
  return date;
}
