export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
  }
}

/** The app listens for these to sign out (401) or refresh the current role (403). */
export const authEvents = new EventTarget();

async function send(path: string, init: RequestInit = {}): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(`/api${path}`, {
      ...init, headers: { 'x-requested-with': 'workspace', ...init.headers },
    });
  } catch {
    throw new ApiError(0, 'NETWORK', 'Cannot reach the server. Check your connection and try again.');
  }
  if (response.ok) return response;
  const body = await response.json().catch(() => null);
  const error = new ApiError(response.status, body?.error?.code ?? 'ERROR',
    body?.error?.message ?? `Request failed (${response.status}).`);
  if (response.status === 401 && error.code === 'UNAUTHENTICATED') authEvents.dispatchEvent(new Event('signed-out'));
  if (response.status === 403) authEvents.dispatchEvent(new Event('forbidden'));
  throw error;
}

export async function api<T = void>(method: string, path: string, body?: unknown): Promise<T> {
  const isForm = body instanceof FormData;
  const response = await send(path, {
    method,
    headers: body && !isForm ? { 'Content-Type': 'application/json' } : {},
    body: isForm ? body : body ? JSON.stringify(body) : undefined,
  });
  return (response.status === 204 ? undefined : await response.json()) as T;
}

export const fetchShared = (token: string, part = '') =>
  send(`/public/link${part}`, { headers: { 'x-share-token': token } });

/** Fetch first, so a refusal shows as a message instead of a downloaded error file. */
export async function download(path: string) {
  const response = await send(path);
  const encoded = response.headers.get('content-disposition')?.match(/filename\*=UTF-8''([^;]+)/)?.[1];
  const url = URL.createObjectURL(await response.blob());
  const anchor = Object.assign(document.createElement('a'), {
    href: url, download: encoded ? decodeURIComponent(encoded) : 'download',
  });
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
