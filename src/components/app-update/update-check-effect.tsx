/**
 * components/app-update/update-check-effect — checks for a Funkupdate when the
 * app comes back to the foreground, at most every 30 minutes, and only
 * DOWNLOADS it (task 2026-12-16). Mounted once in the root layout.
 *
 * WHY: expo-updates on its own checks only at a cold start and applies the
 * download only at the next cold start (app.json fallbackToCacheTimeout 0,
 * default checkOnLaunch ALWAYS, see core/app-info/logic.ts). Tamara's phone,
 * mostly resumed from the background, stayed on the update of 11.11.2026 for
 * weeks. Applying is left to the person (UpdatePendingNotice) — reloading the
 * app on its own could throw someone out of an entry they are typing.
 *
 * The cold-start check expo-updates already does counts as this run's first
 * check, so a return to the app within 30 minutes of starting it asks nothing.
 */

import { useEffect, useRef } from 'react';
import { AppState } from 'react-native';

import { checkAndFetchUpdate } from '@/core/app-info/device';
import { shouldCheckForUpdate } from '@/core/app-info/logic';
import { nowUtcIso } from '@/core/time';

export function UpdateCheckEffect() {
  const lastCheckRef = useRef<string | null>(nowUtcIso());

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (next) => {
      if (next !== 'active') return;
      const now = nowUtcIso();
      if (!shouldCheckForUpdate(lastCheckRef.current, now)) return;
      lastCheckRef.current = now;
      // Never awaited, never throws: checkAndFetchUpdate logs failures itself.
      void checkAndFetchUpdate();
    });
    return () => subscription.remove();
  }, []);

  return null;
}
