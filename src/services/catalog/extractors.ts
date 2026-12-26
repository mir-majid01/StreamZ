/**
 * Multi-hop link extractors for the catalog providers.
 *
 * Most of these sites do not serve video directly: a movie page links to an
 * archive/intermediate page, which links to a "cloud" landing page, which
 * finally exposes signed R2 / PixelDrain / worker URLs. This module follows
 * that chain with a bounded, cycle-safe recursive resolver and returns direct
 * playable candidates (with quality/language/size carried along the hops).
 */
import {
  CATALOG_USER_AGENT,
  originOf,
  catalogFetchText,
  resolveUrl,
  type CatalogCookieJar,
  type CatalogFetchOptions,
} from './http';
import {
  base64Decode,
  collapse,
  decodeEntities,
  extractAnchors,
  matchesEpisode,
  parseLanguages,
  parseResolution,
  qualityLabelFor,
  rot13,
} from './text';

export interface MediaCandidate {
  url: string;
  quality?: string;
  resolution?: number;
  language?: string;
  size?: string;
  label?: string;
  headers?: Record<string, string>;
  /** Host priority used when ordering candidates (higher = faster). */
  hostScore?: number;
}

export interface ChainContext {
  signal?: AbortSignal;
  jar?: CatalogCookieJar;
  quality?: string;
  resolution?: number;
  language?: string;
  size?: string;
  label?: string;
  season?: number;
  episode?: number;
  visited?: Set<string>;
  depth?: number;
  /** Per-request timeout; short on purpose so one dead mirror cannot stall. */
  timeoutMs?: number;
}

const DEFAULT_CHAIN_TIMEOUT_MS = 3200;
const MAX_DEPTH = 10;

const cleanText = (value: string): string =>
  String(value ?? '')
    .replace(/\\u0026/gi, '&')
    .replace(/\\\//g, '/')
    .replace(/&amp;/gi, '&');

const hostOf = (url: string): string => {
  try {
    return new URL(url).host.toLowerCase();
  } catch {
    return '';
  }
};

const stripHash = (url: string): string => {
  const idx = url.indexOf('#');
  return idx >= 0 ? url.slice(0, idx) : url;
};

const trimUrlPunctuation = (url: string): string =>
  url.replace(/[),.;\]}'"]+$/g, '');

const DIRECT_FILE_RE =
  /\.(?:mkv|mp4|m4v|webm|mov|avi|ts|m3u8)(?:$|[?#])/i;

export const isDirectMediaUrl = (rawUrl: string): boolean => {
  const url = String(rawUrl ?? '').trim();
  if (!/^https?:\/\//i.test(url)) return false;
  const host = hostOf(url);
  if (!host) return false;
  if (/(?:^|\.)pixeldrain\.(?:dev|com)$/i.test(host)) return true;
  if (/\.r2\.dev$/i.test(host)) return true;
  if (/\.r2\.cloudflarestorage\.com$/i.test(host)) return true;
  if (/(?:^|\.)workers\.dev$/i.test(host)) return true;
  if (/(?:^|\.)instadl\.rest$/i.test(host) || host === 'fastserver.instadl.rest') return true;
  if (host === 'fastcdn-dl.pages.dev') return true;
  if (/\.(?:gdtotv2|gdflix)\.(?:site|dev|io|vip|org)$/i.test(host) && DIRECT_FILE_RE.test(url)) {
    return true;
  }
  try {
    const parsed = new URL(url);
    if (DIRECT_FILE_RE.test(parsed.pathname)) return true;
  } catch {
    // fall through
  }
  return false;
};

/**
 * Turn a share-page URL into a direct file URL where the host has a stable
 * API form (PixelDrain) or wraps an inner URL (`fastcdn-dl.pages.dev/?url=`).
 */
export const normalizeDirectUrl = (rawUrl: string, base?: string): string => {
  const absolute = resolveUrl(cleanText(rawUrl), base ?? rawUrl);
  try {
    const parsed = new URL(absolute);
    const host = parsed.host.toLowerCase();
    if (/(?:^|\.)pixeldrain\.(?:dev|com)$/.test(host)) {
      const fileMatch = /\/(?:u|file|api\/file)\/([A-Za-z0-9]+)/.exec(parsed.pathname);
      if (fileMatch) {
        return `https://pixeldrain.dev/api/file/${fileMatch[1]}?download`;
      }
    }
    if (host === 'fastcdn-dl.pages.dev' && parsed.searchParams.get('url')) {
      const inner = parsed.searchParams.get('url') ?? '';
      if (/^https?:\/\//i.test(inner)) return inner;
    }
    if (
      /(?:^|\.)(?:gdirect\.online|hcloud\.ink|gdshine\.org)$/.test(host) ||
      /redirect\.php$/i.test(parsed.pathname)
    ) {
      const encoded = parsed.searchParams.get('url');
      if (encoded) {
        const decoded = /^https?:\/\//i.test(encoded)
          ? encoded
          : base64Decode(encoded);
        if (decoded && /^https?:\/\//i.test(decoded)) {
          return normalizeDirectUrl(decoded);
        }
      }
    }
  } catch {
    // Not a URL we can normalise; return the cleaned absolute string.
  }
  return absolute;
};

const hostScoreFor = (url: string): number => {
  const host = hostOf(url);
  if (/\.r2\.cloudflarestorage\.com$|\.r2\.dev$/.test(host)) return 100;
  if (/pixeldrain\./.test(host)) return 92;
  if (/workers\.dev$/.test(host)) return 84;
  if (/instadl\.rest$/.test(host)) return 80;
  if (/fastcdn-dl\.pages\.dev$/.test(host)) return 78;
  if (/hubcloud|hubdrive|hubcdn|gamerxyt/.test(host)) return 70;
  if (/gdflix|gdtot|dotflix/.test(host)) return 66;
  return 50;
};

const headersForDirect = (url: string, referer?: string): Record<string, string> => {
  const host = hostOf(url);
  const headers: Record<string, string> = { 'User-Agent': CATALOG_USER_AGENT };
  if (referer && !/\.r2\.cloudflarestorage\.com$|pixeldrain\./.test(host)) {
    headers.Referer = referer;
  }
  return headers;
};

const withDirectCandidate = (
  rawUrl: string,
  base: string | undefined,
  ctx: ChainContext,
  referer?: string,
): MediaCandidate | null => {
  const url = normalizeDirectUrl(rawUrl, base);
  if (!isDirectMediaUrl(url)) return null;
  let resolution = ctx.resolution ?? parseResolution(url);
  let quality = ctx.quality ?? qualityLabelFor(resolution);
  let language = ctx.language ?? parseLanguages(decodeURIComponentSafe(url));
  if (!resolution && ctx.quality) resolution = parseResolution(ctx.quality);
  if (resolution && !quality) quality = qualityLabelFor(resolution);
  if (!language) language = ctx.language;
  return {
    url,
    quality,
    resolution,
    language,
    size: ctx.size,
    label: ctx.label,
    headers: headersForDirect(url, referer),
    hostScore: hostScoreFor(url),
  };
};

const decodeURIComponentSafe = (value: string): string => {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};

const candidateKey = (c: MediaCandidate): string => c.url;

export const dedupeCandidates = (candidates: MediaCandidate[]): MediaCandidate[] => {
  const seen = new Set<string>();
  const out: MediaCandidate[] = [];
  for (const c of candidates) {
    const key = candidateKey(c);
    if (!c.url || seen.has(key)) continue;
    seen.add(key);
    out.push(c);
  }
  return out;
};

/**
 * Byte estimate from a size label like "2.3GB" / "700MB". Null when the
 * candidate carries no size (the sort then treats it as full-size).
 */
export const sizeBytesOf = (size: string | undefined): number | null => {
  const m = /\b(\d+(?:\.\d+)?)\s*(GB|MB|KB)\b/i.exec(String(size ?? ''));
  if (!m) return null;
  const value = Number(m[1]);
  if (!Number.isFinite(value) || value <= 0) return null;
  const unit = m[2].toUpperCase();
  return Math.round(value * (unit === 'GB' ? 1024 ** 3 : unit === 'MB' ? 1024 ** 2 : 1024));
};

/** Sample/trailer markers that mark a candidate as NOT the full title. */
const SAMPLE_LABEL_RE =
  /\b(sample|trailer|teaser|preview|promo|clip)\b/i;

/**
 * Best-quality, fastest-host-first ordering. Higher resolution wins, then
 * direct-CDN host priority; ties keep discovery order.
 *
 * Two wrong-file guards ride on top (the Doomsday 20-minute bug):
 *  - a candidate explicitly labelled sample/trailer/teaser sinks below every
 *    full-size sibling, whatever its resolution — a 4K trailer must never
 *    outrank the 1080p full movie on the same page;
 *  - when the batch carries size labels and one candidate is less than a
 *    quarter of the largest sibling (and the largest is a plausible movie
 *    size), it is treated as a partial/sample and demoted too — resolution
 *    metadata on sample files is often copied from the real upload.
 */
export const rankMediaCandidates = (
  candidates: MediaCandidate[],
): MediaCandidate[] => {
  const indexed = dedupeCandidates(candidates).map((candidate, index) => ({
    candidate,
    index,
  }));
  let maxSizeBytes = 0;
  for (const { candidate } of indexed) {
    const bytes = sizeBytesOf(candidate.size) ?? 0;
    if (bytes > maxSizeBytes) maxSizeBytes = bytes;
  }
  const demotionOf = (candidate: MediaCandidate): number => {
    const haystack = `${candidate.label ?? ''} ${candidate.quality ?? ''} ${candidate.url}`;
    if (SAMPLE_LABEL_RE.test(haystack)) return 2;
    const bytes = sizeBytesOf(candidate.size);
    if (
      bytes != null &&
      maxSizeBytes >= 400 * 1024 * 1024 &&
      bytes < maxSizeBytes * 0.25
    ) {
      return 1;
    }
    return 0;
  };
  indexed.sort((a, b) => {
    const demA = demotionOf(a.candidate);
    const demB = demotionOf(b.candidate);
    if (demA !== demB) return demA - demB;
    const resA = a.candidate.resolution ?? parseResolution(a.candidate.url) ?? 0;
    const resB = b.candidate.resolution ?? parseResolution(b.candidate.url) ?? 0;
    if (resA !== resB) return resB - resA;
    const hostA = a.candidate.hostScore ?? hostScoreFor(a.candidate.url);
    const hostB = b.candidate.hostScore ?? hostScoreFor(b.candidate.url);
    if (hostA !== hostB) return hostB - hostA;
    return a.index - b.index;
  });
  return indexed.map((entry) => entry.candidate);
};

// ---------------------------------------------------------------------------
// Generic fetch helper
// ---------------------------------------------------------------------------

const fetchChainPage = async (
  url: string,
  ctx: ChainContext,
  extraHeaders: Record<string, string> = {},
  options: Partial<CatalogFetchOptions> = {},
) => {
  const headers: Record<string, string> = {
    'User-Agent': CATALOG_USER_AGENT,
    Referer: `${originOf(url)}/`,
    ...extraHeaders,
  };
  return catalogFetchText(
    url,
    {
      headers,
      timeoutMs: ctx.timeoutMs ?? DEFAULT_CHAIN_TIMEOUT_MS,
      signal: ctx.signal,
      ...options,
    },
    ctx.jar,
  );
};

// ---------------------------------------------------------------------------
// HubCloud / HubDrive family
// ---------------------------------------------------------------------------

const R2_SIGNED_RE =
  /https:\/\/[a-z0-9.-]+\.r2\.cloudflarestorage\.com\/[^\s"'<>\\]+/gi;
const R2_DEV_RE = /https:\/\/pub-[a-z0-9]+\.r2\.dev\/[^\s"'<>\\]+/gi;

/**
 * The "Generate Direct Download Link" page exposes signed R2 URLs in an
 * inline script, plus PixelDrain/T3 buttons. Collect them all.
 */
export const parseHubcloudGenerator = (
  html: string,
  pageUrl: string,
  ctx: ChainContext = {},
): MediaCandidate[] => {
  const text = cleanText(html);
  const out: MediaCandidate[] = [];
  const add = (raw: string) => {
    const candidate = withDirectCandidate(raw, pageUrl, ctx, `${originOf(pageUrl)}/`);
    if (candidate) out.push(candidate);
  };

  // Visible anchors first: PixelDrain, signed R2, worker/instant links.
  for (const anchor of extractAnchors(text)) {
    const href = anchor.href.trim();
    if (!/^https?:\/\//i.test(href)) continue;
    if (/t\.me|telegram|winexch|bonuscaf|ads/i.test(href)) continue;
    add(href);
  }

  // Signed R2 URLs embedded in the T3 script array (the fastest mirrors).
  const r2Matches = text.match(R2_SIGNED_RE) ?? [];
  for (const raw of r2Matches.slice(0, 6)) add(trimUrlPunctuation(raw));
  const r2DevMatches = text.match(R2_DEV_RE) ?? [];
  for (const raw of r2DevMatches.slice(0, 3)) add(trimUrlPunctuation(raw));

  // `var pxl = "https://pixeldrain.dev/u/..."` hidden alternate.
  const pxlRe = /var\s+pxl\s*=\s*["']([^"']+)["']/gi;
  let pxl: RegExpExecArray | null;
  while ((pxl = pxlRe.exec(text))) add(pxl[1]);

  // Regional R2 mirrors of the same object differ only by signed host; keep
  // the first two so lower-quality hosts (PixelDrain, etc.) are not crowded out.
  const perObject = new Map<string, number>();
  const limited = out.filter((candidate) => {
    if (!/\.r2\.cloudflarestorage\.com$|\.r2\.dev$/i.test(hostOf(candidate.url))) {
      return true;
    }
    let key = candidate.url;
    try {
      const parsed = new URL(candidate.url);
      key = parsed.pathname;
    } catch {
      // keep full URL as key
    }
    const count = perObject.get(key) ?? 0;
    if (count >= 2) return false;
    perObject.set(key, count + 1);
    return true;
  });

  return rankMediaCandidates(limited);
};

const findGeneratorUrl = (html: string): string => {
  const text = cleanText(html);
  const patterns = [
    /var\s+url\s*=\s*['"](https?:\/\/[^'"]+)['"]/i,
    /id=["']download["'][^>]*href=["'](https?:\/\/[^'"]+)['"]/i,
    /href=["'](https?:\/\/[^'"]*hubcloud\.php[^'"]*)['"]/i,
    /href=["'](https?:\/\/gamerxyt\.com\/[^'"]+)['"]/i,
  ];
  for (const re of patterns) {
    const m = re.exec(text);
    if (m?.[1]) return cleanText(m[1]);
  }
  return '';
};

const extractHubCloud = async (
  url: string,
  ctx: ChainContext,
): Promise<MediaCandidate[]> => {
  const res = await fetchChainPage(url, ctx, {
    Referer: 'https://hubcloud.mov/',
  });
  if (!res?.ok) return [];
  const html = cleanText(res.text);

  // A generator page (`gamerxyt.com/hubcloud.php?...`) or a T3 page.
  if (
    /gamerxyt\.com|hubcloud\.php/i.test(url) ||
    /var\s+url\s*=\s*['"]https?:\/\/[^'"]*hubcloud\.php/i.test(html) ||
    /r2\.cloudflarestorage\.com|var\s+pxl\s*=|id=["']t3dl["']/i.test(html)
  ) {
    const direct = parseHubcloudGenerator(html, res.finalUrl || url, ctx);
    if (direct.length) return direct;
  }

  // HubDrive / HubCloud landing pages link to the generator (or another hub).
  const next = findGeneratorUrl(html);
  if (next) {
    const cleaned = normalizeDirectUrl(next, res.finalUrl || url);
    if (isDirectMediaUrl(cleaned)) {
      const candidate = withDirectCandidate(cleaned, res.finalUrl || url, ctx);
      if (candidate) return [candidate];
    }
    const depth = (ctx.depth ?? 0) + 1;
    if (depth <= MAX_DEPTH) {
      return resolveCatalogChain(cleaned, {
        ...ctx,
        depth,
      });
    }
  }

  const anchors = extractAnchors(html)
    .map((a) => resolveUrl(a.href, res.finalUrl || url))
    .filter((href) =>
      /hubcloud|hubdrive|hubcdn|gamerxyt|r2\.cloudflarestorage|r2\.dev|pixeldrain|workers\.dev/i.test(
        href,
      ),
    );
  if (anchors.length) {
    const out: MediaCandidate[] = [];
    for (const href of anchors.slice(0, 4)) {
      out.push(...(await resolveCatalogChain(href, { ...ctx, depth: (ctx.depth ?? 0) + 1 })));
    }
    const direct = parseHubcloudGenerator(html, res.finalUrl || url, ctx);
    return rankMediaCandidates([...out, ...direct]);
  }

  return parseHubcloudGenerator(html, res.finalUrl || url, ctx);
};

// ---------------------------------------------------------------------------
// GreenMotors redirect obfuscation (4KHDHub / HDHub4u)
// ---------------------------------------------------------------------------

/**
 * `greenmotors.*` returns a redirect page carrying `s('o','<b64>')`.
 * Decode: b64 -> b64 -> rot13 -> b64 -> JSON.o -> b64 = target archive URL.
 */
export const decodeGreenMotors = (html: string): string => {
  const m =
    /'o'\s*,\s*'([A-Za-z0-9+/=_-]+)'/.exec(html) ??
    /"o"\s*,\s*"([A-Za-z0-9+/=_-]+)"/.exec(html);
  if (!m?.[1]) return '';
  try {
    const step1 = base64Decode(m[1]);
    if (!step1) return '';
    const step2 = base64Decode(step1);
    if (!step2) return '';
    const step3 = rot13(step2);
    const step4 = base64Decode(step3);
    if (!step4) return '';
    const parsed = JSON.parse(step4) as { o?: string };
    if (!parsed?.o) return '';
    const target = base64Decode(parsed.o);
    return target && /^https?:\/\//i.test(target) ? target : '';
  } catch {
    return '';
  }
};

const extractGreenMotors = async (
  url: string,
  ctx: ChainContext,
): Promise<MediaCandidate[]> => {
  const res = await fetchChainPage(url, ctx);
  if (!res?.ok) return [];
  const target = decodeGreenMotors(res.text);
  if (!target) return [];
  return resolveCatalogChain(target, { ...ctx, depth: (ctx.depth ?? 0) + 1 });
};

// ---------------------------------------------------------------------------
// vcloud.my (Vegamovies / NexDrive)
// ---------------------------------------------------------------------------

const extractVcloud = async (
  url: string,
  ctx: ChainContext,
): Promise<MediaCandidate[]> => {
  const landing = await fetchChainPage(url, ctx, { Cookie: 'xla=s4t' });
  if (!landing?.ok) return [];
  const html = cleanText(landing.text);
  const out: MediaCandidate[] = [];

  const obf = /atob\(atob\(['"]([^'"]+)['"]\)\)/.exec(html);
  if (obf?.[1]) {
    const first = base64Decode(obf[1]);
    const second = first ? base64Decode(first) : null;
    if (second && /^https?:\/\//i.test(second)) {
      const tokenPage = await fetchChainPage(second, ctx, {
        Referer: landing.finalUrl || url,
        Cookie: 'xla=s4t',
      });
      if (tokenPage?.ok) {
        const tokenHtml = cleanText(tokenPage.text);
        for (const anchor of extractAnchors(tokenHtml)) {
          const candidate = withDirectCandidate(
            anchor.href,
            tokenPage.finalUrl || second,
            ctx,
            tokenPage.finalUrl || second,
          );
          if (candidate) out.push(candidate);
        }
        const nested = /atob\(atob\(['"]([^'"]+)['"]\)\)/.exec(tokenHtml);
        if (!out.length && nested?.[1]) {
          const n1 = base64Decode(nested[1]);
          const n2 = n1 ? base64Decode(n1) : null;
          if (n2 && /^https?:\/\//i.test(n2)) {
            const finalRes = await fetchChainPage(n2, ctx, {
              Referer: tokenPage.finalUrl || second,
            });
            if (finalRes?.ok) {
              for (const anchor of extractAnchors(cleanText(finalRes.text))) {
                const candidate = withDirectCandidate(
                  anchor.href,
                  finalRes.finalUrl || n2,
                  ctx,
                  finalRes.finalUrl || n2,
                );
                if (candidate) out.push(candidate);
              }
            }
          }
        }
      }
    }
  }

  // Some vcloud pages expose direct links without the token hop.
  if (!out.length) {
    for (const anchor of extractAnchors(html)) {
      const candidate = withDirectCandidate(anchor.href, url, ctx, url);
      if (candidate) out.push(candidate);
    }
  }
  return rankMediaCandidates(out);
};

// ---------------------------------------------------------------------------
// GDFlix / GDTot family
// ---------------------------------------------------------------------------

const extractGdflix = async (
  url: string,
  ctx: ChainContext,
): Promise<MediaCandidate[]> => {
  const res = await fetchChainPage(url, ctx);
  if (!res?.ok) return [];
  const html = cleanText(res.text);
  const pageUrl = res.finalUrl || url;
  const out: MediaCandidate[] = [];
  for (const anchor of extractAnchors(html)) {
    const href = anchor.href.trim();
    if (!/^https?:\/\//i.test(href)) continue;
    const lower = `${href} ${anchor.text}`.toLowerCase();
    if (/telegram|filesgram|login|signup|t\.me/.test(lower)) continue;
    // fastcdn-dl wrapper: unwrap to the signed R2 URL.
    if (/fastcdn-dl\.pages\.dev/i.test(href)) {
      const inner = normalizeDirectUrl(href, pageUrl);
      const candidate = withDirectCandidate(inner, pageUrl, ctx, pageUrl);
      if (candidate) out.push(candidate);
      continue;
    }
    const candidate = withDirectCandidate(href, pageUrl, ctx, pageUrl);
    if (candidate) out.push(candidate);
  }
  // Some pages embed the R2/worker URL in a script rather than an anchor.
  for (const raw of html.match(R2_DEV_RE) ?? []) {
    const candidate = withDirectCandidate(trimUrlPunctuation(raw), pageUrl, ctx, pageUrl);
    if (candidate) out.push(candidate);
  }
  return rankMediaCandidates(out);
};

// ---------------------------------------------------------------------------
// Driveseed (MoviesMod / UHDMovies)
// ---------------------------------------------------------------------------

const findAnchorHrefByClass = (html: string, className: string): string => {
  const re = new RegExp(
    `<a\\b[^>]*class=["'][^"']*\\b${className}\\b[^"']*["'][^>]*>`,
    'gi',
  );
  let match: RegExpExecArray | null;
  while ((match = re.exec(html))) {
    const tag = match[0];
    const href = /\bhref\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1];
    if (href) return decodeEntities(href.trim());
  }
  // href may precede class
  const re2 = new RegExp(
    `<a\\b[^>]*href=["']([^"']+)["'][^>]*class=["'][^"']*\\b${className}\\b[^"']*["']`,
    'gi',
  );
  const m2 = re2.exec(html);
  return m2?.[1] ? decodeEntities(m2[1].trim()) : '';
};

const resolveInstantLink = async (
  href: string,
  baseUrl: string,
  ctx: ChainContext,
): Promise<string | null> => {
  const absolute = resolveUrl(href, baseUrl);
  const res = await fetchChainPage(absolute, ctx, { Referer: baseUrl });
  if (!res) return null;
  const finalUrl = res.finalUrl || absolute;
  try {
    const parsed = new URL(finalUrl);
    const inner = parsed.searchParams.get('url');
    if (inner && /^https?:\/\//i.test(inner)) return inner;
  } catch {
    // ignore
  }
  if (isDirectMediaUrl(finalUrl)) return finalUrl;
  const html = cleanText(res.text);
  const embedded =
    /(?:window\.location(?:\.href)?\s*=\s*|location\.replace\(\s*)['"](https?:\/\/[^'"]+)['"]/i.exec(
      html,
    )?.[1] ??
    /<meta[^>]+http-equiv=["']refresh["'][^>]+url=([^"'>\s]+)/i.exec(html)?.[1] ??
    /["']url["']\s*:\s*["'](https?:\/\/[^"']+)["']/i.exec(html)?.[1];
  if (embedded) {
    const cleaned = cleanText(embedded);
    if (isDirectMediaUrl(cleaned)) return cleaned;
  }
  return null;
};

const resolveResumeBot = async (
  href: string,
  baseUrl: string,
  ctx: ChainContext,
): Promise<string | null> => {
  const absolute = resolveUrl(href, baseUrl);
  const res = await fetchChainPage(absolute, ctx);
  if (!res?.ok) return null;
  const html = res.text;
  const token = /formData\.append\(\s*['"]token['"]\s*,\s*['"]([a-f0-9]+)['"]\s*\)/i.exec(
    html,
  )?.[1];
  const idMatch = /fetch\(\s*['"]\/download\?id=([a-zA-Z0-9/+]+)['"]/.exec(html);
  if (!token || !idMatch?.[1]) return null;
  const base = absolute.substring(0, absolute.indexOf('/download'));
  const cookie = ctx.jar?.headerFor(base) ?? '';
  const headers: Record<string, string> = {
    'Content-Type': 'application/x-www-form-urlencoded',
    Origin: originOf(base),
    Referer: absolute,
    Accept: '*/*',
  };
  if (cookie) headers.Cookie = cookie;
  const post = await fetchChainPage(
    `${base}/download?id=${idMatch[1]}`,
    ctx,
    headers,
    { method: 'POST', body: `token=${encodeURIComponent(token)}` },
  );
  if (!post?.ok) return null;
  try {
    const data = JSON.parse(post.text) as { url?: string };
    return data?.url && /^https?:\/\//i.test(data.url) ? data.url : null;
  } catch {
    return null;
  }
};

const resolveCloudLink = async (
  href: string,
  baseUrl: string,
  ctx: ChainContext,
): Promise<string | null> => {
  const absolute = resolveUrl(href, baseUrl);
  const res = await fetchChainPage(absolute, ctx);
  if (!res?.ok) return null;
  const html = cleanText(res.text);
  const key = /formData\.append\(\s*['"]key['"]\s*,\s*['"]([^'"]+)['"]\s*\)/i.exec(
    html,
  )?.[1];
  if (!key) {
    const direct = findAnchorHrefByClass(html, 'btn-success');
    if (direct && isDirectMediaUrl(resolveUrl(direct, absolute))) {
      return resolveUrl(direct, absolute);
    }
    return null;
  }
  const host = hostOf(absolute);
  const post = await fetchChainPage(
    absolute,
    ctx,
    {
      'Content-Type': 'application/x-www-form-urlencoded',
      'x-token': host,
      'X-Requested-With': 'XMLHttpRequest',
      Referer: absolute,
    },
    { method: 'POST', body: `action=cloud&key=${encodeURIComponent(key)}&action_token=` },
  );
  if (!post?.ok) return null;
  const body = cleanText(post.text);
  const urlMatch =
    /["']url["']\s*:\s*["'](https?:\/\/[^"']+)["']/i.exec(body)?.[1] ??
    /(https?:\/\/[^\s"'<>]+)/.exec(body)?.[1];
  if (urlMatch && isDirectMediaUrl(urlMatch)) return urlMatch;
  const anchor = findAnchorHrefByClass(body, 'btn-success');
  if (anchor && isDirectMediaUrl(anchor)) return anchor;
  return null;
};

const extractDriveseed = async (
  url: string,
  ctx: ChainContext,
): Promise<MediaCandidate[]> => {
  const res = await fetchChainPage(url, ctx);
  if (!res?.ok) return [];
  const html = cleanText(res.text);
  const pageUrl = res.finalUrl || url;
  const out: MediaCandidate[] = [];
  const add = (href: string) => {
    if (!href) return;
    const candidate = withDirectCandidate(href, pageUrl, ctx, pageUrl);
    if (candidate) out.push(candidate);
  };

  const instantHref = findAnchorHrefByClass(html, 'btn-danger');
  if (instantHref) add((await resolveInstantLink(instantHref, pageUrl, ctx)) ?? '');
  const botHref = findAnchorHrefByClass(html, 'btn-light');
  if (botHref) add((await resolveResumeBot(botHref, pageUrl, ctx)) ?? '');
  const cloudHref = findAnchorHrefByClass(html, 'btn-warning');
  if (cloudHref) add((await resolveCloudLink(cloudHref, pageUrl, ctx)) ?? '');

  // CF Type 1 alternate endpoint.
  if (/\/file\//.test(pageUrl)) {
    const cfUrl = `${pageUrl.replace('/file', '/wfile')}?type=1`;
    const cf = await fetchChainPage(cfUrl, ctx, { Referer: pageUrl });
    if (cf?.ok) {
      const cfHtml = cleanText(cf.text);
      const links = extractAnchors(cfHtml)
        .map((a) => a.href)
        .filter((href) => /^https?:\/\//i.test(href));
      for (const link of links.slice(0, 4)) add(link);
    }
  }

  for (const anchor of extractAnchors(html)) {
    if (!/^https?:\/\//i.test(anchor.href)) continue;
    if (/telegram|t\.me|login|signup/i.test(anchor.href)) continue;
    add(anchor.href);
  }
  return rankMediaCandidates(out);
};

// ---------------------------------------------------------------------------
// Landing-page form follower (thenaukriadda / uhdmovies-style protectors)
// ---------------------------------------------------------------------------

interface ParsedForm {
  id: string;
  action: string;
  method: string;
  fields: Array<[string, string]>;
}

const parseLandingForm = (html: string): ParsedForm | null => {
  const forms = html.match(/<form\b[^>]*>[\s\S]*?<\/form>/gi) ?? [];
  for (const formHtml of forms) {
    const open = /^<form\b[^>]*>/i.exec(formHtml)?.[0] ?? '';
    const id = /\bid=["']([^"']+)["']/i.exec(open)?.[1] ?? '';
    const action = /\baction=["']([^"']*)["']/i.exec(open)?.[1] ?? '';
    const method = (/\bmethod=["']([^"']+)["']/i.exec(open)?.[1] ?? 'GET').toUpperCase();
    const fields: Array<[string, string]> = [];
    const inputRe = /<input\b[^>]*>/gi;
    let input: RegExpExecArray | null;
    while ((input = inputRe.exec(formHtml))) {
      const tag = input[0];
      const name = /\bname=["']([^"']+)["']/i.exec(tag)?.[1];
      if (!name) continue;
      const value = /\bvalue=["']([^"']*)["']/i.exec(tag)?.[1] ?? '';
      const type = /\btype=["']([^"']+)["']/i.exec(tag)?.[1] ?? 'text';
      fields.push([name, decodeEntities(value)]);
      if (type === 'hidden' && !name) continue;
    }
    const looksLikeLanding =
      /lp-land|landing/i.test(id) ||
      (method === 'POST' &&
        fields.some(
          ([name]) => /^_lp_|^token$|^sid$|^key$|^action_token$/i.test(name),
        ));
    if (looksLikeLanding && fields.length) {
      return { id, action, method, fields };
    }
  }
  return null;
};

export const followLandingForms = async (
  html: string,
  pageUrl: string,
  ctx: ChainContext,
): Promise<{ html: string; url: string }> => {
  let currentHtml = html;
  let currentUrl = pageUrl;
  for (let step = 0; step < 4; step += 1) {
    const meta = /<meta[^>]+http-equiv=["']refresh["'][^>]+content=["'][^"']*url=([^"'>\s]+)/i.exec(
      currentHtml,
    );
    if (meta?.[1]) {
      const next = resolveUrl(decodeEntities(meta[1]), currentUrl);
      const res = await fetchChainPage(next, ctx, { Referer: currentUrl });
      if (!res?.ok) break;
      currentUrl = res.finalUrl || next;
      currentHtml = cleanText(res.text);
      continue;
    }
    const form = parseLandingForm(currentHtml);
    if (!form) break;
    const target = resolveUrl(form.action || currentUrl, currentUrl);
    const encoded = new URLSearchParams(form.fields).toString();
    const isPost = form.method === 'POST';
    const res = await fetchChainPage(
      isPost ? target : `${target}${target.includes('?') ? '&' : '?'}${encoded}`,
      ctx,
      {
        Referer: currentUrl,
        Origin: originOf(target),
        ...(isPost
          ? { 'Content-Type': 'application/x-www-form-urlencoded' }
          : {}),
      },
      isPost ? { method: 'POST', body: encoded } : {},
    );
    if (!res?.ok) break;
    const nextHtml = cleanText(res.text);
    const nextUrl = res.finalUrl || target;
    if (nextHtml === currentHtml && nextUrl === currentUrl) break;
    currentUrl = nextUrl;
    currentHtml = nextHtml;
    if (!/lp-land|landing|_lp_http|Please wait/i.test(currentHtml)) break;
  }
  return { html: currentHtml, url: currentUrl };
};

// ---------------------------------------------------------------------------
// Generic collector page
// ---------------------------------------------------------------------------

const INTERESTING_LINK_RE =
  /hubcloud|hubdrive|hubcdn|gamerxyt|greenmotors|hblinks|mdrive|file-dl|nexdrive|genxfm|fastdl|vcloud|gdflix|gdtot|dotflix|m4ulinks|mvlink|hshare|hdm\.im|thenaukriadda|modpro|driveseed|video-seed|video-leech|pixeldrain|r2\.dev|r2\.cloudflarestorage|workers\.dev|instadl\.rest|fastcdn-dl\.pages\.dev|gdirect\.online|gdshine\.org|hcloud\.ink|only-apis\.com\/file|techyboy/i;

const NON_LINK_RE =
  /telegram|t\.me|facebook|twitter|x\.com|instagram|whatsapp|youtube|bit\.ly|winexch|bonuscaf|googlesyndication|doubleclick|\.(?:css|js|png|jpe?g|gif|svg|ico|webp)(?:$|\?)/i;

const isInterestingLink = (href: string, baseUrl: string): boolean => {
  if (!href || href.startsWith('#') || /^javascript:/i.test(href)) return false;
  const absolute = resolveUrl(href, baseUrl);
  if (!/^https?:\/\//i.test(absolute)) return false;
  if (NON_LINK_RE.test(absolute)) return false;
  if (INTERESTING_LINK_RE.test(absolute)) return true;
  if (DIRECT_FILE_RE.test(absolute)) return true;
  return false;
};

const pageTitleOf = (html: string): string => {
  const og = /<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i.exec(html)?.[1];
  const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1];
  return collapse(decodeEntities(og || title || '')).slice(0, 240);
};

/** The quality nearest to an anchor is the one introduced just before it. */
const lastResolutionIn = (text: string): number | undefined => {
  const re = /\b(2160|1440|1080|720|576|480|360|240)p\b|\b(4k|uhd|2k)\b/gi;
  let resolution: number | undefined;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text))) {
    if (match[1]) resolution = Number(match[1]);
    else if (/^(?:4k|uhd)$/i.test(match[2] ?? '')) resolution = 2160;
    else resolution = 1440;
  }
  return resolution;
};

const lastSizeIn = (text: string): string | undefined => {
  const re = /\b\d+(?:\.\d+)?\s*(?:GB|MB)\b/gi;
  let size: string | undefined;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text))) size = match[0].replace(/\s+/g, ' ');
  return size;
};

const qualityFromAnchor = (
  anchor: { text: string; title: string; context: string },
): { quality?: string; resolution?: number; size?: string } => {
  const own = `${anchor.text} ${anchor.title}`;
  // Prefer a quality written on the anchor itself, otherwise the closest
  // heading before it (the tail of the context window).
  const resolution =
    lastResolutionIn(own) ?? lastResolutionIn(anchor.context);
  const quality = qualityLabelFor(resolution, own);
  const size = lastSizeIn(own) ?? lastSizeIn(anchor.context);
  return { quality, resolution, size };
};

const CONCURRENCY = 3;

const mapWithConcurrency = async <T, R>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> => {
  const out: R[] = [];
  for (let i = 0; i < items.length; i += limit) {
    const batch = items.slice(i, i + limit);
    const results = await Promise.all(batch.map(worker));
    out.push(...results);
  }
  return out;
};

const extractCollector = async (
  url: string,
  ctx: ChainContext,
): Promise<MediaCandidate[]> => {
  const res = await fetchChainPage(url, ctx);
  if (!res?.ok) return [];
  let html = cleanText(res.text);
  let pageUrl = res.finalUrl || url;

  // Landing-page protectors (thenaukriadda, uhdmovies landing form).
  if (/<form\b/i.test(html) && /lp-land|_lp_http|id=["']landing["']/i.test(html)) {
    const followed = await followLandingForms(html, pageUrl, ctx);
    html = followed.html;
    pageUrl = followed.url;
  }

  const anchors = extractAnchors(html, 900);
  const episodeScoped = ctx.season != null && ctx.episode != null;
  const pageIsEpisode =
    episodeScoped &&
    matchesEpisode(`${pageTitleOf(html)} ${pageUrl}`, ctx.season!, ctx.episode!);

  const interesting = anchors
    .map((anchor) => ({ anchor, href: resolveUrl(anchor.href, pageUrl) }))
    .filter(({ href }) => isInterestingLink(href, pageUrl));

  const filtered =
    episodeScoped && !pageIsEpisode
      ? interesting.filter(({ anchor, href }) =>
          matchesEpisode(
            `${anchor.text} ${anchor.title} ${anchor.context} ${decodeURIComponentSafe(href)}`,
            ctx.season!,
            ctx.episode!,
          ),
        )
      : interesting;

  // A series page that lists only other episodes must not fall through to a
  // season pack: returning nothing lets the next provider try.
  if (episodeScoped && !pageIsEpisode && interesting.length && !filtered.length) {
    return [];
  }

  const nextLinks: Array<{ url: string; ctx: ChainContext }> = [];
  const seenHref = new Set<string>();
  for (const { anchor, href } of filtered) {
    const key = stripHash(href);
    if (seenHref.has(key)) continue;
    seenHref.add(key);
    const meta = qualityFromAnchor(anchor);
    const nextCtx: ChainContext = {
      ...ctx,
      quality: meta.quality ?? ctx.quality,
      resolution: meta.resolution ?? ctx.resolution,
      size: meta.size ?? ctx.size,
      label: anchor.text || ctx.label,
    };
    nextLinks.push({ url: href, ctx: nextCtx });
    if (nextLinks.length >= 8) break;
  }

  // Some pages put the final URL in inline script instead of anchors.
  if (!nextLinks.length) {
    const directOut: MediaCandidate[] = [];
    for (const raw of html.match(R2_SIGNED_RE) ?? []) {
      const c = withDirectCandidate(trimUrlPunctuation(raw), pageUrl, ctx, pageUrl);
      if (c) directOut.push(c);
    }
    for (const raw of html.match(R2_DEV_RE) ?? []) {
      const c = withDirectCandidate(trimUrlPunctuation(raw), pageUrl, ctx, pageUrl);
      if (c) directOut.push(c);
    }
    return rankMediaCandidates(directOut);
  }

  const depth = (ctx.depth ?? 0) + 1;
  if (depth > MAX_DEPTH) return [];
  const visited = ctx.visited ?? new Set<string>();
  const results = await mapWithConcurrency(nextLinks, CONCURRENCY, async (link) => {
    if (ctx.signal?.aborted) return [] as MediaCandidate[];
    return resolveCatalogChain(link.url, {
      ...link.ctx,
      depth,
      visited,
    });
  });
  return rankMediaCandidates(results.flat());
};

// ---------------------------------------------------------------------------
// Recursive dispatcher
// ---------------------------------------------------------------------------

export const resolveCatalogChain = async (
  startUrl: string,
  ctx: ChainContext = {},
): Promise<MediaCandidate[]> => {
  if (ctx.signal?.aborted) {
    const err = new Error('Aborted');
    err.name = 'AbortError';
    throw err;
  }
  const cleanUrl = stripHash(cleanText(startUrl)).trim();
  if (!/^https?:\/\//i.test(cleanUrl)) return [];
  const visited = ctx.visited ?? new Set<string>();
  if (visited.has(cleanUrl)) return [];
  visited.add(cleanUrl);
  const depth = ctx.depth ?? 0;
  if (depth > MAX_DEPTH) return [];

  if (isDirectMediaUrl(cleanUrl)) {
    const candidate = withDirectCandidate(cleanUrl, cleanUrl, ctx);
    return candidate ? [candidate] : [];
  }

  const host = hostOf(cleanUrl);
  const lowerUrl = cleanUrl.toLowerCase();

  if (
    /greenmotors\./.test(host) ||
    /greenmotors\.(?:club|cc)\/\?id=/.test(lowerUrl)
  ) {
    return extractGreenMotors(cleanUrl, ctx);
  }

  if (
    /gamerxyt\.com|hubcloud\.php/.test(lowerUrl) ||
    /(?:^|\.)(?:hubcloud|hubdrive|hubcdn)\./.test(host)
  ) {
    return extractHubCloud(cleanUrl, ctx);
  }

  if (/(?:^|\.)vcloud\./.test(host)) {
    return extractVcloud(cleanUrl, ctx);
  }

  if (/(?:^|\.)(?:gdflix|gdtotv2|dotflix)\./.test(host)) {
    return extractGdflix(cleanUrl, ctx);
  }

  if (/driveseed|video-seed|video-leech/.test(host) || /\/download\?id=/.test(cleanUrl)) {
    return extractDriveseed(cleanUrl, ctx);
  }

  return extractCollector(cleanUrl, ctx);
};
