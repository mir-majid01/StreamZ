import {
  downloadRetryDelayMs,
  isTransientDownloadError,
  DOWNLOAD_RETRY_MAX_MS,
} from '@/src/utils/downloadRetry';

describe('downloadRetryDelayMs', () => {
  const mid = () => 0.5; // jitter factor exactly 1.0

  it('backs off exponentially from 800ms', () => {
    expect(downloadRetryDelayMs(1, mid)).toBe(800);
    expect(downloadRetryDelayMs(2, mid)).toBe(1600);
    expect(downloadRetryDelayMs(3, mid)).toBe(3200);
    expect(downloadRetryDelayMs(4, mid)).toBe(6400);
  });

  it('caps at the maximum (before jitter)', () => {
    expect(downloadRetryDelayMs(20, mid)).toBe(DOWNLOAD_RETRY_MAX_MS);
  });

  it('jitter stays within +/-25%', () => {
    expect(downloadRetryDelayMs(1, () => 0)).toBe(600);
    expect(downloadRetryDelayMs(1, () => 1)).toBe(1000);
  });

  it('clamps invalid attempts to the first retry', () => {
    expect(downloadRetryDelayMs(0, mid)).toBe(800);
    expect(downloadRetryDelayMs(Number.NaN, mid)).toBe(800);
  });
});

describe('isTransientDownloadError', () => {
  it.each([
    'Network request failed',
    'java.net.ConnectException: Failed to connect',
    'Request timed out',
    'fetch failed',
    'HTTP 503',
    '429 Too Many Requests',
  ])('treats %s as transient', (message) => {
    expect(isTransientDownloadError(new Error(message))).toBe(true);
  });

  it.each([
    'HLS encryption is not supported',
    'No segments found in playlist',
    'Server returned an error page',
    'HTTP 403',
    'HTTP 404',
    'Invalid playlist',
  ])('treats %s as terminal', (message) => {
    expect(isTransientDownloadError(new Error(message))).toBe(false);
  });

  it('terminal markers win over transient wording', () => {
    expect(
      isTransientDownloadError(new Error('Network error: HTTP 403')),
    ).toBe(false);
  });

  it('unknown/empty errors are retryable (bounded retries)', () => {
    expect(isTransientDownloadError(new Error('boom'))).toBe(true);
    expect(isTransientDownloadError(undefined)).toBe(true);
    expect(isTransientDownloadError('')).toBe(true);
  });
});
