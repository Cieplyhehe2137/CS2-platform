import type { ApiError } from '../../src/shared/api.ts';

export async function api<T = void>(method: string, path: string, body?: object | File): Promise<T> {
  const init: RequestInit = { method };
  if (body instanceof File) {
    init.body = body;
    init.headers = { 'Content-Type': body.type };
  } else if (body) {
    init.body = JSON.stringify(body);
    init.headers = { 'Content-Type': 'application/json' };
  }
  let response: Response;
  try {
    response = await fetch(`/api${path}`, init);
  } catch {
    throw new Error('Brak połączenia z serwerem.');
  }
  if (response.status === 204) return undefined as T;
  const data: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error((data as ApiError | null)?.error.message ?? 'Serwer nie odpowiada. Spróbuj ponownie.');
  }
  return data as T;
}

export const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
