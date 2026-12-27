/**
 * Batch 18: TMDB title-clash disambiguation UI.
 *
 * Covers:
 * - Pure title normalization, year extraction, metadata formatting, sorting,
 *   and clash grouping in src/utils/titleDisambiguation.ts
 * - TitleClashModal render/selection/dismiss behavior
 * - SearchScreen wiring (subtitleMeta, clash detection, modal mount)
 */
import * as React from 'react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { MediaItem } from '@/src/types';
import {
  findTitleClashes,
  formatDisambiguationMeta,
  hasLanguageSpread,
  itemClashKey,
  normalizeClashTitle,
  sortClashCandidates,
} from '@/src/utils/titleDisambiguation';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer: any = require('react-test-renderer');
const act: (fn: () => void | Promise<void>) => Promise<void> =
  TestRenderer.act ?? (React as any).act;
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const mockFocusableProps: any[] = [];
const mockUiStub = (name: string) => () => {
  const R = require('react');
  return (props: any) => R.createElement(name, props, props?.children);
};

jest.mock('react-native/Libraries/Modal/Modal', () => {
  const R = require('react');
  const Modal = (props: any) =>
    props?.visible === false
      ? null
      : R.createElement('MockModal', props, props?.children);
  return { __esModule: true, default: Modal };
});

jest.mock('lucide-react-native', () => {
  const R = require('react');
  return { X: (props: any) => R.createElement('MockXIcon', props) };
});
jest.mock('@/components/ui/box', () => ({ Box: mockUiStub('MockBox')() }));
jest.mock('@/components/ui/center', () => ({ Center: mockUiStub('MockCenter')() }));
jest.mock('@/components/ui/heading', () => ({ Heading: mockUiStub('MockHeading')() }));
jest.mock('@/components/ui/hstack', () => ({ HStack: mockUiStub('MockHStack')() }));
jest.mock('@/components/ui/icon', () => ({ Icon: mockUiStub('MockIcon')() }));
jest.mock('@/components/ui/image', () => ({ Image: mockUiStub('MockImage')() }));
jest.mock('@/components/ui/text', () => ({ Text: mockUiStub('MockText')() }));
jest.mock('@/components/ui/vstack', () => ({ VStack: mockUiStub('MockVStack')() }));
jest.mock('@/src/components/Focusable', () => {
  const R = require('react');
  return {
    Focusable: (props: any) => {
      mockFocusableProps.push(props);
      return R.createElement('MockFocusable', props, props?.children);
    },
  };
});
jest.mock('@/src/services/TMDBService', () => ({
  TMDBService: {
    getImageUrl: (path: string | null) =>
      path ? `https://image.tmdb.org/t/p/w185${path}` : '',
  },
}));

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { TitleClashModal } = require('@/src/components/TitleClashModal') as {
  TitleClashModal: React.ComponentType<any>;
};

const movie = (overrides: Record<string, unknown> = {}): MediaItem => ({
  id: 1,
  title: 'Dune',
  overview: 'Desert planet epic.',
  poster_path: '/dune.jpg',
  backdrop_path: null,
  release_date: '2021-10-22',
  vote_average: 7.8,
  popularity: 80,
  original_language: 'en',
  media_type: 'movie',
  ...overrides,
});

const tv = (overrides: Record<string, unknown> = {}): MediaItem => ({
  id: 2,
  name: 'Dune',
  overview: 'Miniseries adaptation.',
  poster_path: null,
  backdrop_path: null,
  first_air_date: '2000-12-03',
  vote_average: 7.1,
  popularity: 20,
  original_language: 'en',
  media_type: 'tv',
  ...overrides,
});

const extractText = (node: any): string => {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(extractText).join('');
  return extractText(node.props?.children ?? node.children);
};

describe('titleDisambiguation utils', () => {
  it('normalizes casing, diacritics, and punctuation identically across movie/TV', () => {
    expect(normalizeClashTitle(movie({ title: 'Amélie: Part I!' }))).toBe(
      'amelie part i',
    );
    expect(normalizeClashTitle(tv({ name: 'Amelie  Part I' }))).toBe(
      'amelie part i',
    );
  });

  it('formats metadata with year, type, optional language, and rating', () => {
    expect(formatDisambiguationMeta(movie())).toBe('2021 · Movie · ★ 7.8');
    expect(
      formatDisambiguationMeta(movie({ original_language: 'ja' }), {
        includeLanguage: true,
      }),
    ).toBe('2021 · Movie · JA · ★ 7.8');
    expect(
      formatDisambiguationMeta(tv({ first_air_date: undefined, vote_average: 0 })),
    ).toBe('TV');
  });

  it('detects clashes only for groups with 2+ items and sorts newest year first', () => {
    const dune2021 = movie({ id: 438631, release_date: '2021-10-22' });
    const dune1984 = movie({ id: 841, release_date: '1984-12-14' });
    const duneTv = tv({ id: 876, first_air_date: '2000-12-03' });
    const unique = movie({ id: 99, title: 'Unique Film' });

    const clashes = findTitleClashes([dune1984, unique, duneTv, dune2021]);
    expect(clashes.size).toBe(1);
    expect(clashes.get('dune')?.map((i) => i.id)).toEqual([438631, 876, 841]);
    expect(sortClashCandidates([dune1984, dune2021])[0].id).toBe(438631);
  });

  it('detects language spread within a clash group', () => {
    expect(hasLanguageSpread([movie({ original_language: 'en' }), tv({ original_language: 'ja' })])).toBe(true);
    expect(hasLanguageSpread([movie({ original_language: 'en' }), tv({ original_language: 'en' })])).toBe(false);
  });
});

describe('TitleClashModal', () => {
  beforeEach(() => {
    mockFocusableProps.length = 0;
  });

  it('renders all candidates, invokes onSelect with chosen item, and calls onClose', async () => {
    const dune2021 = movie({ id: 438631, release_date: '2021-10-22', overview: 'Denis Villeneuve version.' });
    const dune1984 = movie({ id: 841, release_date: '1984-12-14', overview: 'David Lynch version.' });
    const onSelect = jest.fn();
    const onClose = jest.fn();
    let renderer: any;

    await act(async () => {
      renderer = TestRenderer.create(
        React.createElement(TitleClashModal, {
          visible: true,
          title: 'Dune',
          selectedKey: itemClashKey(dune2021),
          candidates: [dune2021, dune1984],
          onSelect,
          onClose,
        }),
      );
    });

    const text = extractText(renderer.toJSON());
    expect(text).toContain('Which “Dune” did you mean?');
    expect(text).toContain('2021 · Movie');
    expect(text).toContain('1984 · Movie');
    expect(text).toContain('Selected');
    expect(text).toContain('David Lynch version.');

    const row1984 = mockFocusableProps.find((p) =>
      String(p.accessibilityLabel ?? '').includes('1984'),
    );
    expect(row1984).toBeDefined();
    row1984.onPress();
    expect(onSelect).toHaveBeenCalledWith(dune1984);

    const closeBtn = mockFocusableProps.find(
      (p) => p.accessibilityLabel === 'Close version picker',
    );
    expect(closeBtn).toBeDefined();
    closeBtn.onPress();
    expect(onClose).toHaveBeenCalledTimes(1);

    await act(async () => {
      renderer.unmount();
    });
  });

  it('returns null when hidden or empty', async () => {
    let renderer: any;
    await act(async () => {
      renderer = TestRenderer.create(
        React.createElement(TitleClashModal, {
          visible: false,
          title: 'Dune',
          selectedKey: null,
          candidates: [movie()],
          onSelect: jest.fn(),
          onClose: jest.fn(),
        }),
      );
    });
    expect(renderer.toJSON()).toBeNull();
  });
});

describe('SearchScreen disambiguation wiring', () => {
  const screen = readFileSync(
    resolve(__dirname, '..', 'src', 'screens', 'SearchScreen.tsx'),
    'utf8',
  );

  it('shows metadata on search cards and mounts TitleClashModal for clashing titles', () => {
    expect(screen).toContain('findTitleClashes(data)');
    expect(screen).toContain('subtitleMeta={formatDisambiguationMeta(');
    expect(screen).toContain('<TitleClashModal');
    expect(screen).toContain('onSelect={navigateToDetail}');
  });
});
