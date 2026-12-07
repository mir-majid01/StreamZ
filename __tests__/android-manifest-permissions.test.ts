/**
 * Why this file exists: the release APK's permission list is part of what Play Protect
 * scores, and the two permissions that cost the most (camera, microphone) belong to a
 * feature this build does not ship. The removals live in a build-type manifest, which is
 * easy to lose in a refactor and easy to forget when the feature is switched back on, so
 * the coupling is asserted here rather than trusted to a comment.
 *
 * The same file guards the one removal that is unconditional: `SYSTEM_ALERT_WINDOW`. Nothing
 * in src/ or modules/ draws over other apps, and an installer that also asks to draw over
 * other apps is the pattern scanners treat as a dropper.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { FEATURES } from '@/src/config/features';

const ROOT = path.resolve(__dirname, '..');
const read = (rel: string): string => readFileSync(path.join(ROOT, rel), 'utf8');

const MAIN = 'android/app/src/main/AndroidManifest.xml';
const RELEASE = 'android/app/src/release/AndroidManifest.xml';

const declares = (manifest: string, permission: string): boolean =>
  new RegExp(`<uses-permission[^>]*android:name="android\\.permission\\.${permission}"`).test(
    manifest,
  );

const removes = (manifest: string, permission: string): boolean =>
  new RegExp(
    `<uses-permission[^>]*android:name="android\\.permission\\.${permission}"[^>]*tools:node="remove"`,
  ).test(manifest);

describe('release permission surface', () => {
  it('still declares camera and microphone in main, so the feature can be restored from one file', () => {
    const main = read(MAIN);
    expect(declares(main, 'CAMERA')).toBe(true);
    expect(declares(main, 'RECORD_AUDIO')).toBe(true);
  });

  it('drops camera and microphone from the release build while watch party is off', () => {
    // If this fails because watchParty was flipped back on, delete
    // android/app/src/release/AndroidManifest.xml: the release APK must request the
    // permissions its features actually use.
    expect(FEATURES.watchParty).toBe(false);
    const release = read(RELEASE);
    expect(removes(release, 'CAMERA')).toBe(true);
    expect(removes(release, 'RECORD_AUDIO')).toBe(true);
  });

  it('never ships SYSTEM_ALERT_WINDOW, in any variant', () => {
    const main = read(MAIN);
    expect(removes(main, 'SYSTEM_ALERT_WINDOW')).toBe(true);
  });

  it('keeps the release overlay namespaced, which manifest merging requires', () => {
    const release = read(RELEASE);
    expect(release).toMatch(/xmlns:android="http:\/\/schemas\.android\.com\/apk\/res\/android"/);
    expect(release).toMatch(/xmlns:tools="http:\/\/schemas\.android\.com\/tools"/);
  });
});
