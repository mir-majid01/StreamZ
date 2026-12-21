/**
 * Download integrity (audit finding D1).
 *
 * On Android `File.downloadFileAsync` streams straight into the destination and
 * leaves a partially written file behind when a transfer is aborted. The old
 * resume path accepted any existing file that was >= 32 bytes and did not
 * start with HTML, so a pause mid-segment could permanently record a truncated
 * segment as complete — corrupting the offline copy with no way to notice.
 *
 * The fix stages every segment/key/init download as `<dest>.part`, validates
 * the body structurally against its real container signature, and only then
 * moves it onto the final path. These tests pin the predicates that decision
 * rests on, using byte bodies rather than mocks, and pin the service wiring.
 */

import {
  isCompleteMediaSegment,
  looksLikeErrorBody,
  looksLikeIsoBmff,
  looksLikeMpegTs,
} from '@/src/utils/downloadIntegrity';

const TS_PACKET = 188;

/** Builds a synthetic MPEG-TS body: `packets` sync bytes at 188-byte stride. */
const mpegTsBody = (packets: number): Uint8Array => {
  const bytes = new Uint8Array(TS_PACKET * packets).fill(0xaa);
  for (let i = 0; i < packets; i += 1) bytes[i * TS_PACKET] = 0x47;
  return bytes;
};

/** Builds an ISO-BMFF body starting with `boxType`. */
const isoBmffBody = (boxType: string, size = 64): Uint8Array => {
  const bytes = new Uint8Array(size).fill(0x00);
  bytes.set([0, 0, 0, 0x20], 0);
  bytes.set(
    Array.from(boxType).map((c) => c.charCodeAt(0)),
    4,
  );
  return bytes;
};

const asBytes = (s: string): Uint8Array =>
  Uint8Array.from(s, (c) => c.charCodeAt(0));

describe('isCompleteMediaSegment', () => {
  it('accepts a well-formed MPEG-TS segment', () => {
    expect(looksLikeMpegTs(mpegTsBody(4))).toBe(true);
    expect(isCompleteMediaSegment(mpegTsBody(4))).toBe(true);
  });

  it('accepts fMP4 segments beginning with styp / moof', () => {
    expect(isCompleteMediaSegment(isoBmffBody('styp'))).toBe(true);
    expect(isCompleteMediaSegment(isoBmffBody('moof'))).toBe(true);
  });

  it('accepts a segment that starts with an init box (ftyp)', () => {
    expect(looksLikeIsoBmff(isoBmffBody('ftyp'))).toBe(true);
    expect(isCompleteMediaSegment(isoBmffBody('ftyp'))).toBe(true);
  });

  it('rejects a truncated TS body that lost its trailing packets', () => {
    // An abort mid-transfer: the leading sync bytes survive but the 188-byte
    // stride no longer holds, which the old 32-byte size floor could not see.
    const truncated = mpegTsBody(2).subarray(0, TS_PACKET * 2 - 10);
    expect(looksLikeMpegTs(truncated)).toBe(false);
    expect(isCompleteMediaSegment(truncated)).toBe(false);
  });

  it('rejects a body too short to contain a full packet cadence', () => {
    expect(isCompleteMediaSegment(new Uint8Array(32).fill(0x47))).toBe(false);
  });

  it('rejects arbitrary binary that is merely larger than the old 32-byte floor', () => {
    const noise = new Uint8Array(4096);
    for (let i = 0; i < noise.length; i += 1) noise[i] = (i * 31 + 7) & 0xff;
    expect(noise.length).toBeGreaterThan(32);
    expect(looksLikeErrorBody(noise)).toBe(false);
    expect(isCompleteMediaSegment(noise)).toBe(false);
  });

  it('rejects CDN error pages served with a media-looking status', () => {
    expect(isCompleteMediaSegment(asBytes('<!DOCTYPE html><html>Access denied</html>'))).toBe(
      false,
    );
    expect(isCompleteMediaSegment(asBytes('{"error":"403 Forbidden"}'))).toBe(false);
    expect(isCompleteMediaSegment(asBytes('   \n  error: request rejected'))).toBe(false);
    expect(isCompleteMediaSegment(asBytes('[{"message":"limit"}]'))).toBe(false);
  });

  it('rejects an empty body', () => {
    expect(isCompleteMediaSegment(new Uint8Array(0))).toBe(false);
  });
});

describe('segment staging contract', () => {
  const fs = require('fs');
  const path = require('path');
  const source: string = fs.readFileSync(
    path.join(__dirname, '..', 'src', 'services', 'DownloadService.ts'),
    'utf8',
  );

  it('downloads segments to a .part file and only then promotes them', () => {
    expect(source).toContain('const partFile = new File(`${destUri}.part`)');
    expect(source).toContain('await File.downloadFileAsync(url, partFile, {');
    // The validated staged body is what moves onto the real path.
    expect(source).toContain('await assertPlausibleSegment(partFile, idx);');
    expect(source).toContain('partFile.move(destFile);');
    // Never stream straight into the destination again.
    expect(source).not.toMatch(/downloadFileAsync\(url, destFile/);
  });

  it('stages sidecars (init segments and HLS keys) the same way', () => {
    const sidecar = source.slice(
      source.indexOf('private async downloadSidecar('),
      source.indexOf('private async downloadOneSegment('),
    );
    expect(sidecar).toContain('await File.downloadFileAsync(url, partFile, {');
    expect(sidecar).toContain('partFile.move(destFile);');
    expect(sidecar).not.toMatch(/downloadFileAsync\(url, destFile/);
  });

  it('stages the whole-file (progressive MP4/MKV) download too', () => {
    const single = source.slice(
      source.indexOf('const destUri = `${job.localDir}/video.'),
      source.indexOf('private async downloadOneSegment('),
    );
    expect(single).toContain('await File.downloadFileAsync(url, partFile, {');
    expect(single).toContain('partFile.move(destFile);');
    expect(single).toContain("await assertPlausibleDownload(partFile, 'file');");
    expect(single).not.toMatch(/downloadFileAsync\(url, destFile/);
  });

  it('re-validates files left behind by resume instead of trusting size', () => {
    expect(source).toContain('await assertPlausibleSegment(destFile, idx);');
    expect(source).not.toContain("await assertPlausibleDownload(destFile, 'segment')");
  });

  it('drops any stale partial before starting a fresh attempt', () => {
    expect(source).toContain('if (partFile.exists) partFile.delete();');
  });
});
