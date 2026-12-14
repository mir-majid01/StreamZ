import { getFirestoreDoc, patchFirestoreDoc } from './firestoreRest.js';
import { getGoogleAccessToken } from './googleAuth.js';
import type { Env } from './types.js';

export const RELEASE_POLICY_DOC_PATH = 'releasePolicy/latest';
const NOTIFICATION_STATE_DOC_PATH = 'config/notificationState';
const GITHUB_LATEST_RELEASE_URL = 'https://api.github.com/repos/mir-majid01/StreamZ/releases/latest';
const ALLOWED_ASSET_PREFIX = 'https://github.com/mir-majid01/StreamZ/releases/download/';
const SEMVER_RE = /^\d+\.\d+\.\d+$/;
const SHA256_RE = /^[0-9a-f]{64}$/;

export interface ReleasePolicyDoc {
  latestVersion: string;
  latestVersionCode: number;
  minimumSupportedVersion: string;
  minimumSupportedVersionCode: number;
  apkUrl: string;
  apkSha256: string;
  apkSizeBytes: number;
  signingCertSha256: string;
  releaseNotes: string;
  publishedAt: string;
}

export interface ReleasePolicyAdminState {
  policy: Partial<ReleasePolicyDoc> | null;
  lastAnnouncedVersion: string | null;
}

interface GitHubAsset {
  name?: unknown;
  browser_download_url?: unknown;
  size?: unknown;
}

interface GitHubReleasePayload {
  tag_name?: unknown;
  body?: unknown;
  published_at?: unknown;
  assets?: unknown;
}

export function versionToCode(version: string): number {
  const [major = 0, minor = 0, patch = 0] = version.split('.').map(Number);
  return major * 10000 + minor * 100 + patch;
}

export function formatReleaseNotesSummary(rawBody: string): string {
  const lines = rawBody
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'))
    .map((l) => l.replace(/^[-*•]\s*/, '').replace(/\*\*/g, '').trim())
    .filter(Boolean);
  return lines.join(' ').slice(0, 600) || 'Bug fixes and improvements.';
}

export async function readReleasePolicyAdminState(
  env: Env,
  fetchFn: typeof fetch = fetch,
): Promise<ReleasePolicyAdminState> {
  const accessToken = await getGoogleAccessToken(env, fetchFn);
  const [policyRaw, stateRaw] = await Promise.all([
    getFirestoreDoc(env.FIREBASE_PROJECT_ID, accessToken, RELEASE_POLICY_DOC_PATH, fetchFn),
    getFirestoreDoc(env.FIREBASE_PROJECT_ID, accessToken, NOTIFICATION_STATE_DOC_PATH, fetchFn),
  ]);
  return {
    policy: (policyRaw as Partial<ReleasePolicyDoc> | null) ?? null,
    lastAnnouncedVersion:
      typeof stateRaw?.lastAnnouncedVersion === 'string' && stateRaw.lastAnnouncedVersion.trim()
        ? stateRaw.lastAnnouncedVersion.trim()
        : null,
  };
}

export async function syncReleasePolicyFromGitHub(
  env: Env,
  options: {
    makeMandatory?: boolean;
    markAnnounced?: boolean;
    minimumSupportedVersion?: string;
    signingCertSha256?: string;
    releaseNotes?: string;
  } = {},
  fetchFn: typeof fetch = fetch,
): Promise<{ policy: ReleasePolicyDoc; lastAnnouncedVersion: string | null }> {
  const ghRes = await fetchFn(GITHUB_LATEST_RELEASE_URL, {
    headers: {
      Accept: 'application/vnd.github.v3+json',
      'User-Agent': 'StreamZ',
    },
  });
  if (!ghRes.ok) {
    throw new Error(`GitHub releases API returned HTTP ${ghRes.status}`);
  }
  const release = (await ghRes.json()) as GitHubReleasePayload;
  const rawTag = typeof release.tag_name === 'string' ? release.tag_name.trim() : '';
  const latestVersion = rawTag.replace(/^v/i, '');
  if (!SEMVER_RE.test(latestVersion)) {
    throw new Error(`Latest GitHub tag "${rawTag}" is not valid MAJOR.MINOR.PATCH`);
  }

  const assets = Array.isArray(release.assets) ? (release.assets as GitHubAsset[]) : [];
  const apkAsset = assets.find(
    (a) =>
      typeof a.name === 'string' &&
      a.name.toLowerCase().endsWith('.apk') &&
      !a.name.toLowerCase().includes('debug') &&
      /(^|[-_.])(release|universal|app-release)([-_.]|$)/i.test(a.name),
  );
  const shaAsset = assets.find(
    (a) =>
      typeof a.name === 'string' &&
      apkAsset &&
      typeof apkAsset.name === 'string' &&
      a.name === `${apkAsset.name}.sha256`,
  );
  const apkUrl = typeof apkAsset?.browser_download_url === 'string' ? apkAsset.browser_download_url.trim() : '';
  const apkSizeBytes = typeof apkAsset?.size === 'number' && Number.isInteger(apkAsset.size) ? apkAsset.size : 0;
  const shaUrl = typeof shaAsset?.browser_download_url === 'string' ? shaAsset.browser_download_url.trim() : '';
  if (!apkUrl.startsWith(ALLOWED_ASSET_PREFIX) || apkSizeBytes <= 0) {
    throw new Error('Latest GitHub release is missing a valid signed APK asset');
  }
  if (!shaUrl.startsWith(ALLOWED_ASSET_PREFIX)) {
    throw new Error('Latest GitHub release is missing the matching .sha256 asset');
  }

  const shaRes = await fetchFn(shaUrl, { headers: { 'User-Agent': 'StreamZ' } });
  if (!shaRes.ok) {
    throw new Error(`Could not fetch APK checksum file (HTTP ${shaRes.status})`);
  }
  const shaText = (await shaRes.text()).trim();
  const shaMatch = shaText.match(/^([0-9a-fA-F]{64})\b/);
  if (!shaMatch) {
    throw new Error('Checksum asset did not contain a valid 64-char SHA-256 hex digest');
  }
  const apkSha256 = shaMatch[1].toLowerCase();

  const accessToken = await getGoogleAccessToken(env, fetchFn);
  const existing = (await getFirestoreDoc(
    env.FIREBASE_PROJECT_ID,
    accessToken,
    RELEASE_POLICY_DOC_PATH,
    fetchFn,
  )) as Record<string, unknown> | null;

  const certCandidate = (
    options.signingCertSha256?.trim() ||
    (typeof existing?.signingCertSha256 === 'string' ? existing.signingCertSha256.trim() : '')
  )
    .replace(/[:\s]/g, '')
    .toLowerCase();
  if (!SHA256_RE.test(certCandidate)) {
    throw new Error('Existing signingCertSha256 is missing or invalid; provide a 64-char hex digest');
  }

  const existingMin =
    typeof existing?.minimumSupportedVersion === 'string' && SEMVER_RE.test(existing.minimumSupportedVersion.trim())
      ? existing.minimumSupportedVersion.trim()
      : latestVersion;
  const requestedMin = options.minimumSupportedVersion?.trim();
  const minimumSupportedVersion = options.makeMandatory
    ? latestVersion
    : requestedMin && SEMVER_RE.test(requestedMin)
      ? requestedMin
      : existingMin;
  if (versionToCode(minimumSupportedVersion) > versionToCode(latestVersion)) {
    throw new Error('minimumSupportedVersion cannot be newer than latestVersion');
  }

  const existingMinCode =
    typeof existing?.minimumSupportedVersionCode === 'number' && Number.isInteger(existing.minimumSupportedVersionCode)
      ? existing.minimumSupportedVersionCode
      : 1;

  const policy: ReleasePolicyDoc = {
    latestVersion,
    latestVersionCode: versionToCode(latestVersion),
    minimumSupportedVersion,
    minimumSupportedVersionCode: options.makeMandatory ? versionToCode(latestVersion) : existingMinCode,
    apkUrl,
    apkSha256,
    apkSizeBytes,
    signingCertSha256: certCandidate,
    releaseNotes:
      options.releaseNotes?.trim() ||
      formatReleaseNotesSummary(typeof release.body === 'string' ? release.body : ''),
    publishedAt:
      typeof release.published_at === 'string' && release.published_at.trim()
        ? release.published_at.trim()
        : new Date().toISOString(),
  };

  await patchFirestoreDoc(
    env.FIREBASE_PROJECT_ID,
    accessToken,
    RELEASE_POLICY_DOC_PATH,
    policy as unknown as Record<string, unknown>,
    fetchFn,
  );

  let lastAnnouncedVersion: string | null = null;
  if (options.markAnnounced !== false) {
    await patchFirestoreDoc(
      env.FIREBASE_PROJECT_ID,
      accessToken,
      NOTIFICATION_STATE_DOC_PATH,
      { lastAnnouncedVersion: latestVersion },
      fetchFn,
    );
    lastAnnouncedVersion = latestVersion;
  } else {
    const stateDoc = await getFirestoreDoc(env.FIREBASE_PROJECT_ID, accessToken, NOTIFICATION_STATE_DOC_PATH, fetchFn);
    lastAnnouncedVersion = typeof stateDoc?.lastAnnouncedVersion === 'string' ? stateDoc.lastAnnouncedVersion : null;
  }

  const readBack = await getFirestoreDoc(env.FIREBASE_PROJECT_ID, accessToken, RELEASE_POLICY_DOC_PATH, fetchFn);
  if (readBack?.apkSha256 !== apkSha256) {
    throw new Error('Read-back verification failed for releasePolicy/latest');
  }

  return { policy, lastAnnouncedVersion };
}
