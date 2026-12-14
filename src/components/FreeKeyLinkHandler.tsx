import { useEffect } from 'react';
import { Linking } from 'react-native';
import { useSession } from '@/src/firebase/auth/SessionProvider';
import {
  consumePendingFreeKey,
  parseActivationDeepLink,
  setPendingFreeKey,
} from '@/src/firebase/subscriptions/freeKey';

/**
 * Listens for `streamz://activate?key=...` deep links returned from the Link$terr free-key
 * page. Never bypasses auth or the session gate: it only queues the parsed canonical key
 * for `SubscriptionScreen` / `BlockedScreen` to submit through `activate()`.
 */
export const FreeKeyLinkHandler = () => {
  const { decision } = useSession();

  useEffect(() => {
    const handle = (url: string | null) => {
      const key = parseActivationDeepLink(url);
      if (!key) return;
      // Ignore stray activation links while already authorized so playback is never disrupted.
      if (decision === 'ready' || decision === 'offlineCached') return;
      setPendingFreeKey(key);
    };

    void Linking.getInitialURL().then(handle).catch(() => undefined);
    const sub = Linking.addEventListener('url', (event) => handle(event.url));
    return () => sub.remove();
  }, [decision]);

  useEffect(() => {
    // Discard any queued activation link if the user becomes authorized through another path.
    if (decision === 'ready' || decision === 'offlineCached') {
      consumePendingFreeKey();
    }
  }, [decision]);

  return null;
};
