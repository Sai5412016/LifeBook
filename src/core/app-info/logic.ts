/**
 * core/app-info/logic — pure formatting for the update-status line at the
 * bottom of Einstellungen ("Version 1.0.0 · Update a1b2c3d · 23.09.2026
 * 14:12", task 2026-09-24): lets the user see for themselves whether a
 * Funkupdate has actually arrived, instead of hunting for a new feature in
 * the app. Device-facing reads (expo-updates, expo-constants) live in
 * ./device.ts — this module only formats what it's given
 * (Architekturregel 3).
 */

import { formatShortGermanDate } from '@/features/events/logic';
import { formatTimeLabel, secondsBetween, toLocalDate } from '@/core/time';

export type UpdateStatusInfo = {
  version: string;
  /** `expo-updates`' own `Updates.updateId` — a UUID, or `null` (dev mode, or expo-updates disabled). */
  updateId: string | null;
  /** `expo-updates`' `Updates.createdAt`, already converted to ISO-UTC, or `null` (same cases as `updateId`). */
  createdAtUtcIso: string | null;
  isDevelopmentBuild: boolean;
  /**
   * 2026-12-16 (Tamara's phone got no Funkupdate after 11.11.2026, and
   * nothing on screen could say why): the update CHANNEL this build listens
   * on, its RUNTIME (fingerprint), and how this launch came about. With these
   * four, a wrong channel, a wrong runtime, "still the APK's own bundle" and
   * "an update crashed and Expo fell back" are all readable off the screen.
   */
  channel: string | null;
  runtimeVersion: string | null;
  /** Running the bundle built into the APK, not a downloaded Funkupdate. */
  isEmbeddedLaunch: boolean;
  /** expo-updates fell back after a failed launch of a newer update. */
  isEmergencyLaunch: boolean;
};

/**
 * "Version 1.0.0 · Update a1b2c3d · 23.09.2026 14:12" — `updateId` cut to 7
 * characters (enough to eyeball-match against an `eas update` log line,
 * task requirement). `updateId`/`createdAtUtcIso` are populated for the
 * EMBEDDED build too, not only a downloaded Funkupdate (see
 * ./device.ts's doc comment) — so a fresh install with no Funkupdate yet
 * still shows its own build identity here, which is exactly what lets the
 * user notice when it changes.
 */
export function formatUpdateStatusLabel(info: UpdateStatusInfo, tz: string): string {
  if (info.isDevelopmentBuild) {
    return 'Entwicklungsversion';
  }

  const parts = [`Version ${info.version}`];
  if (info.updateId) {
    parts.push(`Update ${info.updateId.slice(0, 7)}`);
  }
  if (info.createdAtUtcIso) {
    const dateLabel = formatShortGermanDate(toLocalDate(info.createdAtUtcIso, tz));
    const timeLabel = formatTimeLabel(info.createdAtUtcIso, tz);
    parts.push(`${dateLabel} ${timeLabel}`);
  }
  if (info.channel) {
    parts.push(`Kanal ${info.channel}`);
  }
  if (info.runtimeVersion) {
    // 8 characters: enough to compare with the fingerprint in an
    // `eas update:list` line (3744d79b…), short enough for one line.
    parts.push(`Runtime ${info.runtimeVersion.slice(0, 8)}`);
  }
  const flags = [
    info.isEmbeddedLaunch ? '(eingebaut)' : null,
    info.isEmergencyLaunch ? '(Notstart nach Fehler)' : null,
  ].filter((flag): flag is string => flag !== null);
  return [parts.join(' · '), ...flags].join(' ');
}

/* ── Update check on returning to the foreground (2026-12-16) ──
 * expo-updates checks only at a COLD start and applies a download only at the
 * NEXT cold start (app.json: fallbackToCacheTimeout 0, default
 * checkOnLaunch ALWAYS). A phone whose app is mostly resumed from the
 * background therefore never moves on — Tamara's stayed on 11.11. for weeks.
 * The app now also checks when it comes back to the foreground, and shows
 * "Neue Version geladen" with a button; it never reloads on its own. */

/** At most one foreground check per 30 minutes. */
export const UPDATE_CHECK_MIN_INTERVAL_SECONDS = 30 * 60;

/**
 * Whether a foreground return may check for an update now. `lastCheckUtcIso`
 * null = no check in this app run yet. A last check that lies in the future
 * (the phone's clock was set back) counts as due rather than blocking checks
 * until the clock catches up.
 */
export function shouldCheckForUpdate(
  lastCheckUtcIso: string | null,
  nowUtcIso: string,
  minIntervalSeconds: number = UPDATE_CHECK_MIN_INTERVAL_SECONDS,
): boolean {
  if (!lastCheckUtcIso) return true;
  const elapsed = secondsBetween(lastCheckUtcIso, nowUtcIso);
  return elapsed < 0 || elapsed >= minIntervalSeconds;
}

/** Texts of the "new version loaded" notice (Einstellungen and Chronik). */
export const UPDATE_PENDING_TEXT = {
  title: 'Neue Version geladen',
  body: 'Ein Funkupdate ist heruntergeladen. Es wird nach einem Neustart der App aktiv.',
  button: 'Jetzt neu starten',
  restarting: 'Wird neu gestartet …',
} as const;
