import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, Linking } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';

import { BRAND } from '@/src/config/brand';
import {
  TELEGRAM_PROMPT_DISMISS_KEY,
  shouldShowTelegramPrompt,
  telegramPromptDayKey,
} from '@/src/utils/telegramPrompt';

/**
 * Shows the "join our Telegram" prompt each time the app is opened, and lets
 * the cross button dismiss it for the rest of the calendar day.
 *
 * The dismissal is stored as a local-day key rather than a boolean, so the
 * prompt returns the next day without anyone having to clear app data. A
 * storage failure is swallowed on purpose: a prompt that cannot be remembered
 * must never block the screen it is asking about.
 */
export const useTelegramPrompt = (url: string = BRAND.telegramChannelUrl) => {
  const [visible, setVisible] = useState(false);
  // Guard against two AppState 'active' events racing the same storage read.
  const checkingRef = useRef(false);

  useEffect(() => {
    let cancelled = false;

    const evaluate = async () => {
      if (checkingRef.current) return;
      checkingRef.current = true;
      try {
        const dismissed = await AsyncStorage.getItem(TELEGRAM_PROMPT_DISMISS_KEY);
        if (cancelled) return;
        if (shouldShowTelegramPrompt(dismissed, new Date())) setVisible(true);
      } catch {
        // A prompt we cannot evaluate is a prompt we skip.
      } finally {
        checkingRef.current = false;
      }
    };

    void evaluate();

    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') void evaluate();
    });
    return () => {
      cancelled = true;
      sub.remove();
    };
  }, []);

  const dismiss = useCallback(async () => {
    setVisible(false);
    try {
      await AsyncStorage.setItem(
        TELEGRAM_PROMPT_DISMISS_KEY,
        telegramPromptDayKey(new Date()),
      );
    } catch {
      // Ignored: worst case the prompt shows again later today.
    }
  }, []);

  const join = useCallback(async () => {
    await dismiss();
    try {
      await Linking.openURL(url);
    } catch {
      // Nothing useful to do if the device cannot open the link.
    }
  }, [dismiss, url]);

  return { visible, dismiss, join };
};