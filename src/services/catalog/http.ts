/**
 * Small HTTP layer for the catalog providers.
 *
 * Every request is abortable and carries a hard wall-clock deadline that stays
 * armed until the body has been read (the same rule StreamflixService learned
 * the hard way). A tiny cookie jar covers the landing-page protectors
 * (thenaukriadda / driveseed) that hand out a session cookie on the first hop.
 */

export const CATALOG_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
export const CATALOG_MOBILE_USER_AGENT =
  'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Mobile Safari/537.36';

export interface CatalogFetchOptions {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  redirect?: 'follow' | 'manual';
}

export interface CatalogFetchResult {
  ok: boolean;
  status: number;
  text: string;
  finalUrl: string;
  headers: Headers;
}

const DEFAULT_TIMEOUT_MS = 4500;

export const isAbortError = (error: unknown): boolean =>
  error instanceof Error && error.name === 'AbortError';

export class CatalogCookieJar {
  private byHost = new Map<string, Map<string, string>>();

  absorb(url: string, headers: Headers): void {
    try {
      const host = new URL(url).host.toLowerCase();
      const rawList: string[] =
        typeof (headers as unknown as { getSetCookie?: () => string[] })
          .getSetCookie === 'function'
          ? (headers as unknown as { getSetCookie: () => string[] }).getSetCookie()
          : [];
      const single = headers.get?.('set-cookie');
      if (single) rawList.push(single);
      if (!rawList.length) return;
      const jar = this.byHost.get(host) ?? new Map<string, string>();
      for (const raw of rawList) {
        const pair = raw.split(';')[0]?.trim();
        if (!pair) continue;
        const eq = pair.indexOf('=');
        if (eq <= 0) continue;
        jar.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
      }
      this.byHost.set(host, jar);
    } catch {
      // Cookie capture is best-effort.
    }
  }

  set(host: string, name: string, value: string): void {
    const key = host.toLowerCase();
    const jar = this.byHost.get(key) ?? new Map<string, string>();
    jar.set(name, value);
    this.byHost.set(key, jar);
  }

  headerFor(url: string): string {
    try {
      const host = new URL(url).host.toLowerCase();
      const jar = this.byHost.get(host);
      if (!jar?.size) return '';
      return [...jar.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
    } catch {
      return '';
    }
  }
}

export async function catalogFetchText(
  url: string,
  options: CatalogFetchOptions = {},
  jar?: CatalogCookieJar,
): Promise<CatalogFetchResult | null> {
  const signal = options.signal;
  if (signal?.aborted) {
    const err = new Error('Aborted');
    err.name = 'AbortError';
    throw err;
  }
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  signal?.addEventListener('abort', onAbort, { once: true });
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const headers: Record<string, string> = {
    'User-Agent': CATALOG_USER_AGENT,
    Accept:
      'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8',
    'Accept-Language': 'en-US,en;q=0.9,hi;q=0.8',
    ...(options.headers ?? {}),
  };
  const cookie = jar?.headerFor(url);
  if (cookie && !headers.Cookie) headers.Cookie = cookie;
  try {
    const res = await fetch(url, {
      method: options.method ?? 'GET',
      headers,
      body: options.body,
      redirect: options.redirect ?? 'follow',
      signal: controller.signal,
    });
    const finalUrl = res.url || url;
    jar?.absorb(finalUrl, res.headers);
    const text = await res.text();
    return {
      ok: res.ok,
      status: res.status,
      text,
      finalUrl,
      headers: res.headers,
    };
  } catch (error) {
    if (signal?.aborted || isAbortError(error)) {
      // Caller cancellation propagates; a local deadline timeout is a miss.
      if (signal?.aborted) throw error;
      return null;
    }
    return null;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

export async function catalogFetchJson<T>(
  url: string,
  options: CatalogFetchOptions = {},
  jar?: CatalogCookieJar,
): Promise<T | null> {
  const res = await catalogFetchText(
    url,
    {
      ...options,
      headers: {
        Accept: 'application/json, text/plain, */*',
        ...(options.headers ?? {}),
      },
    },
    jar,
  );
  if (!res || !res.ok) return null;
  try {
    return JSON.parse(res.text) as T;
  } catch {
    return null;
  }
}

export const originOf = (url: string): string => {
  try {
    return new URL(url).origin;
  } catch {
    return '';
  }
};

export const resolveUrl = (href: string, base: string): string => {
  try {
    return new URL(href, base).toString();
  } catch {
    return href;
  }
};
