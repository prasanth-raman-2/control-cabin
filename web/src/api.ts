async function j<T>(res: Response): Promise<T> {
  if (!res.ok) throw new Error(`${res.status}: ${await res.text()}`);
  return res.json() as Promise<T>;
}

/**
 * Errors thrown above read `"<status>: <body>"` and the body is almost always
 * `{"error":"…"}` — unwrap it so the UI can show the server's own words.
 */
export function apiError(e: unknown): string {
  const raw = e instanceof Error ? e.message : String(e);
  const brace = raw.indexOf('{');
  if (brace >= 0) {
    try {
      const parsed = JSON.parse(raw.slice(brace)) as { error?: unknown };
      if (typeof parsed.error === 'string' && parsed.error) return parsed.error;
    } catch {}
  }
  return raw || 'request failed';
}

export const api = {
  get: <T>(url: string) => fetch(url, { credentials: 'same-origin' }).then((r) => j<T>(r)),
  send: <T>(method: string, url: string, body?: unknown) =>
    fetch(url, {
      method,
      credentials: 'same-origin',
      // Announcing JSON and then sending nothing makes Fastify reject the request
      // outright (FST_ERR_CTP_EMPTY_JSON_BODY) — bodyless calls send no header.
      headers: body === undefined ? undefined : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    }).then((r) => j<T>(r)),
};
