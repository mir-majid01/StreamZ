/**
 * Regression cover for the toast-title crash.
 *
 * Release build 2.3.19 crashed twice on the test device with
 *
 *   JavascriptException: Error: Exception in HostFunction: Expected argument 0
 *   of method "announceForAccessibility" to be a string, but got an object
 *
 * Gluestack v5's `ToastTitle` announces the raw React children, so a title
 * built from more than one child (an array, an element) reaches Android's
 * `announceForAccessibility` as a non-string and kills the app. The app now
 * renders its own title wrapper that announces a flattened string, and the
 * source guards below keep call sites from reintroducing the crash.
 */

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  announceToastTitle,
  toastAnnouncementText,
} from '@/components/ui/toast/announcement';

const ROOT = resolve(__dirname, '..');
const read = (rel: string) => readFileSync(resolve(ROOT, rel), 'utf8');

const walk = (dir: string): string[] => {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...walk(full));
    else if (/\.tsx?$/.test(full)) out.push(full);
  }
  return out;
};

describe('toast title announcement', () => {
  it('keeps a plain string as-is', () => {
    expect(toastAnnouncementText('Playing downloaded copy')).toBe(
      'Playing downloaded copy',
    );
  });

  it('flattens an array of children into one announceable string', () => {
    // `{claimedLanguage} audio unavailable on this title` is an array child.
    expect(toastAnnouncementText(['Hindi', ' audio unavailable on this title'])).toBe(
      'Hindi audio unavailable on this title',
    );
  });

  it('flattens nested arrays and elements', () => {
    expect(
      toastAnnouncementText([
        'Hindi',
        { props: { children: ['audio', { props: { children: 'unavailable' } }] } },
      ]),
    ).toBe('Hindi audio unavailable');
  });

  it('ignores values that cannot be announced', () => {
    expect(toastAnnouncementText(undefined)).toBe('');
    expect(toastAnnouncementText(null)).toBe('');
    expect(toastAnnouncementText(false)).toBe('');
    expect(toastAnnouncementText({})).toBe('');
  });

  it('announces a string and never a non-string', () => {
    const announce = jest.fn();
    expect(announceToastTitle(['Hindi', ' audio unavailable'], announce)).toBe(true);
    expect(announce).toHaveBeenCalledTimes(1);
    expect(typeof announce.mock.calls[0][0]).toBe('string');
    expect(announce.mock.calls[0][0]).toBe('Hindi audio unavailable');
  });

  it('does not announce an empty title', () => {
    const announce = jest.fn();
    expect(announceToastTitle(undefined, announce)).toBe(false);
    expect(announce).not.toHaveBeenCalled();
  });

  it('never throws when the platform announcement fails', () => {
    const announce = jest.fn(() => {
      throw new Error('Expected argument 0 of method "announceForAccessibility" to be a string');
    });
    expect(announceToastTitle('Hello', announce)).toBe(false);
  });
});

describe('toast title call sites', () => {
  it('the toast module announces through the safe helper, not raw children', () => {
    const source = read('components/ui/toast/index.tsx');
    expect(source).toContain("from './announcement'");
    expect(source).toContain('announceToastTitle(announcement)');
    // The raw Gluestack title must not be handed back to call sites.
    expect(source).not.toMatch(/const ToastTitle = ToastBase\.Title;/);
    expect(source).toMatch(/ToastBase\.Title = ToastTitle/);
  });

  it('every toast title in the app passes a string-shaped child', () => {
    // Gluestack announced the raw children, so a title with more than one
    // child crashed Android. The app's own wrapper tolerates it, but the
    // announcement is only useful when the child is text, so call sites stay
    // string-only.
    const offenders: string[] = [];
    // A title child must be a template literal, or a ternary whose branches
    // are template literals (`text`, `a ? `x` : `y``).
    const stringExpression = /^\s*(?:[^`?]*\?\s*`[^`]*`\s*:\s*`[^`]*`|`[^`]*`)\s*$/;

    for (const file of walk(resolve(ROOT, 'src'))) {
      const source = readFileSync(file, 'utf8');
      const pattern = /<ToastTitle[^>]*>([\s\S]*?)<\/ToastTitle>/g;
      let match: RegExpExecArray | null;
      while ((match = pattern.exec(source)) !== null) {
        const body = match[1];
        // Collect balanced `{...}` expression containers.
        let depth = 0;
        let start = -1;
        for (let i = 0; i < body.length; i += 1) {
          const ch = body[i];
          if (ch === '{') {
            if (depth === 0) start = i;
            depth += 1;
          } else if (ch === '}') {
            depth -= 1;
            if (depth === 0 && start >= 0) {
              const expression = body.slice(start + 1, i);
              if (!stringExpression.test(expression)) {
                offenders.push(
                  `${file.replace(`${ROOT}/`, '')}: ${expression.trim().replace(/\s+/g, ' ')}`,
                );
              }
              start = -1;
            }
          }
        }
      }
    }

    expect(offenders).toEqual([]);
  });
});
