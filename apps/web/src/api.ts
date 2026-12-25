import { CSRF_HEADER, CSRF_HEADER_VALUE, TAB_HEADER, type ApiError as ApiErrorBody, type ErrorParams } from '@bedrock/shared';
import i18n from './i18n';

/**
 * Identifies this browser tab, so live updates about its own changes are not sent back to it.
 * Not crypto.randomUUID(): browsers only offer that on HTTPS/localhost, and the app is often
 * opened over plain http://<server-ip>.
 */
export const TAB_ID = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly params?: ErrorParams,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

function toApiError(res: Response, body: unknown): ApiError {
  const err = body as Partial<ApiErrorBody> | null;
  return new ApiError(res.status, err?.error ?? 'error', err?.message ?? res.statusText, err?.params, err?.details);
}

type Method = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';

export async function api<T>(path: string, method: Method = 'GET', body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    credentials: 'same-origin',
    headers: {
      [CSRF_HEADER]: CSRF_HEADER_VALUE,
      [TAB_HEADER]: TAB_ID,
      ...(body !== undefined && { 'content-type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (res.status === 204) return undefined as T;
  const data = (await res.json().catch(() => null)) as unknown;
  if (!res.ok) throw toApiError(res, data);
  return data as T;
}

/** The text of an error in the user's language, or the fallback if its code has none. */
export function translateError(info: { code: string; params?: ErrorParams }, fallback = ''): string {
  const params = info.params ?? {};
  // `replace` keeps the values apart from i18next's own options; `count` picks the plural form.
  const options = { replace: params, ...(typeof params.count === 'number' && { count: params.count }) };
  const key = `errors.${info.code}`;
  return i18n.exists(key, options) ? i18n.t(key, options) : fallback;
}

/** A readable message in the user's language (the server's English one if its code has no translation). */
export function errorMessage(err: unknown): string {
  if (err instanceof ApiError) return translateError(err, err.message);
  // What fetch() throws when the server can't be reached.
  if (err instanceof TypeError) return i18n.t('errors.network');
  return err instanceof Error ? err.message : i18n.t('errors.unknown');
}
