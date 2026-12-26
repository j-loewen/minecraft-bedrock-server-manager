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

function toApiError(res: { status: number; statusText: string }, body: unknown): ApiError {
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

/** Sends a file as it is. Not with fetch, which can't tell how far it is. */
export function upload<T>(path: string, file: File, onProgress: (share: number) => void): Promise<T> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', path);
    xhr.setRequestHeader(CSRF_HEADER, CSRF_HEADER_VALUE);
    xhr.setRequestHeader(TAB_HEADER, TAB_ID);
    xhr.setRequestHeader('content-type', 'application/octet-stream');
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    xhr.onload = () => {
      let body: unknown = null;
      try {
        body = JSON.parse(xhr.responseText);
      } catch {
        // Not from the app, e.g. a proxy's error page.
      }
      if (xhr.status >= 200 && xhr.status < 300) resolve(body as T);
      else reject(toApiError(xhr, body));
    };
    // The same as fetch() when the server can't be reached.
    xhr.onerror = () => reject(new TypeError('Network error'));
    xhr.send(file);
  });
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
