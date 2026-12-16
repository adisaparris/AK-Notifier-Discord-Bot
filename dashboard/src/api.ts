import type { Problem } from '../../src/web/api-types.js';

// Talks to the bot's own API. The browser adds our Origin to every change,
// which the server checks; Tailscale adds the login.

export class ApiError extends Error {
  readonly problems: Problem[];
  readonly status: number;

  constructor(status: number, problems: Problem[]) {
    super(problems.map((problem) => problem.message).join(' '));
    this.status = status;
    this.problems = problems;
  }

  /** The problem with one field, for the message beside it. */
  about(field: string): string | undefined {
    return this.problems.find((problem) => problem.field === field)?.message;
  }
}

async function request<T>(
  method: string,
  url: string,
  body?: unknown,
  raw?: Blob,
): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, {
      method,
      credentials: 'same-origin',
      headers:
        raw !== undefined
          ? { 'content-type': 'application/octet-stream' }
          : body !== undefined
            ? { 'content-type': 'application/json' }
            : {},
      ...(raw !== undefined
        ? { body: raw }
        : body !== undefined
          ? { body: JSON.stringify(body) }
          : {}),
    });
  } catch {
    throw new ApiError(0, [
      {
        message:
          'Can’t reach the bot. Is this device on your Tailscale network?',
      },
    ]);
  }
  if (!response.ok) {
    let problems: Problem[] = [];
    try {
      const answer = (await response.json()) as { problems?: Problem[] };
      problems = answer.problems ?? [];
    } catch {
      // Not JSON: use the status below.
    }
    if (problems.length === 0)
      problems = [{ message: `The bot answered ${response.status}.` }];
    throw new ApiError(response.status, problems);
  }
  return (await response.json()) as T;
}

export const api = {
  get: <T>(url: string) => request<T>('GET', url),
  post: <T>(url: string, body?: unknown) => request<T>('POST', url, body),
  patch: <T>(url: string, body: unknown) => request<T>('PATCH', url, body),
  put: <T>(url: string, body: unknown) => request<T>('PUT', url, body),
  delete: <T>(url: string) => request<T>('DELETE', url),
  upload: <T>(url: string, file: Blob) =>
    request<T>('POST', url, undefined, file),
};

export function messageOf(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  return error instanceof Error ? error.message : String(error);
}
