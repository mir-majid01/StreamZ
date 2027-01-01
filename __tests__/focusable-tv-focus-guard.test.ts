/**
 * Behavioral regression tests for the Android Home scroll-to-top jump caused by
 * `hasTVPreferredFocus` firing on phone/tablet mounts.
 *
 * In React Native 0.86 (`ReactViewManager.kt:setTVPreferredFocus`), any view
 * mounted with `hasTVPreferredFocus={true}` calls `view.requestFocus()` and
 * sets `isFocusableInTouchMode = true`. Inside `HeroCarousel`'s 6-second
 * auto-advance inside `HomeScreen`'s `ListHeaderComponent`, each newly mounted
 * slide's Play button pulled Android's vertical `FlatList` back to y = 0.
 */
import * as React from 'react';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer: any = require('react-test-renderer');
const act: (fn: () => void | Promise<void>) => Promise<void> =
  TestRenderer.act ?? (React as any).act;

let mockIsTV = false;
const capturedPressableProps: any[] = [];

jest.mock('@/src/utils/tv', () => ({
  get isTV() {
    return mockIsTV;
  },
  TV_FOCUS_BORDER_CLASSNAME: 'border-2 border-primary',
}));

jest.mock('@/components/ui/pressable', () => {
  const R = require('react');
  return {
    Pressable: R.forwardRef((props: any, ref: any) => {
      capturedPressableProps.push(props);
      return R.createElement('MockPressable', { ...props, ref }, props.children);
    }),
  };
});

const stub = (name: string) => {
  const R = require('react');
  return (props: any) => R.createElement(name, props, props.children);
};

jest.mock('react-native/Libraries/Image/ImageBackground', () => {
  const R = require('react');
  return {
    __esModule: true,
    default: (props: any) => R.createElement('MockImageBackground', props, props.children),
  };
});
jest.mock('expo-linear-gradient', () => ({ LinearGradient: stub('LinearGradient') }));
jest.mock('lucide-react-native', () => ({
  CalendarClock: stub('CalendarClock'),
  Play: stub('Play'),
  Plus: stub('Plus'),
  Check: stub('Check'),
}));
jest.mock('@/components/ui/box', () => ({ Box: stub('Box') }));
jest.mock('@/components/ui/vstack', () => ({ VStack: stub('VStack') }));
jest.mock('@/components/ui/hstack', () => ({ HStack: stub('HStack') }));
jest.mock('@/components/ui/heading', () => ({ Heading: stub('Heading') }));
jest.mock('@/components/ui/image', () => ({ Image: stub('Image') }));
jest.mock('@/components/ui/text', () => ({ Text: stub('Text') }));
jest.mock('@/components/ui/icon', () => ({ Icon: stub('Icon') }));
jest.mock('@/src/services/TMDBService', () => ({
  TMDBService: { getImageUrl: (p: string | null) => (p ? `https://img.example.com${p}` : '') },
}));
jest.mock('@/src/hooks/useTitleLogo', () => ({ useTitleLogo: () => null }));

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { Focusable } = require('@/src/components/Focusable') as {
  Focusable: React.ComponentType<any>;
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { HeroBanner } = require('@/src/components/HeroBanner') as {
  HeroBanner: React.ComponentType<any>;
};

const sampleMovie = {
  id: 101,
  media_type: 'movie',
  title: 'Sample Movie',
  overview: 'Overview',
  backdrop_path: '/b.jpg',
  poster_path: '/p.jpg',
};

describe('hasTVPreferredFocus Android touch-device guard', () => {
  beforeEach(() => {
    capturedPressableProps.length = 0;
  });

  it('suppresses hasTVPreferredFocus on phones/tablets in Focusable so Android never calls requestFocus()', () => {
    mockIsTV = false;
    act(() => {
      TestRenderer.create(
        React.createElement(Focusable, { hasTVPreferredFocus: true, onPress: jest.fn() }, 'Play'),
      );
    });
    expect(capturedPressableProps).toHaveLength(1);
    expect(capturedPressableProps[0].hasTVPreferredFocus).toBeUndefined();
  });

  it('preserves hasTVPreferredFocus on Android TV', () => {
    mockIsTV = true;
    act(() => {
      TestRenderer.create(
        React.createElement(Focusable, { hasTVPreferredFocus: true, onPress: jest.fn() }, 'Play'),
      );
    });
    expect(capturedPressableProps).toHaveLength(1);
    expect(capturedPressableProps[0].hasTVPreferredFocus).toBe(true);
  });

  it('never passes hasTVPreferredFocus on phone HeroBanner slides (HeroCarousel auto-advance)', () => {
    mockIsTV = false;
    act(() => {
      TestRenderer.create(
        React.createElement(HeroBanner, {
          item: sampleMovie,
          deviceKind: 'phone',
          height: 500,
          inMyList: false,
          onPlay: jest.fn(),
          onToggleList: jest.fn(),
          onPress: jest.fn(),
        }),
      );
    });
    expect(capturedPressableProps.length).toBeGreaterThanOrEqual(2);
    expect(capturedPressableProps.every((p) => p.hasTVPreferredFocus !== true)).toBe(true);
  });
});
