import { mark } from '@/src/utils/startupTiming';
import { registerRootComponent } from 'expo';
import { Appearance } from 'react-native';
import { enableFreeze } from 'react-native-screens';

import { installLogCapture } from '@/src/utils/logBuffer';
import App from './App';

installLogCapture();
mark('bundle-evaluated');

// StreamZ is dark-only. Pin the scheme here, at module evaluation, before the
// root component is registered — so useColorScheme()/Appearance report 'dark'
// on the very first frame instead of only after GluestackUIProvider's
// useEffect runs (which is after the first commit, i.e. too late).
Appearance.setColorScheme('dark');

// Freeze screens that are covered by another screen (Home behind Search, the
// inactive tabs, Home behind Detail). Without this the covered HomeScreen kept
// reconciling 19+ rows on every keyboard/inset/window tick while Search was open.
enableFreeze(true);

// registerRootComponent calls AppRegistry.registerComponent('main', () => App);
// It also ensures that whether you load the app in Expo Go or in a native build,
// the environment is set up appropriately
registerRootComponent(App);
