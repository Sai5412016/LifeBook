import { describe, expect, it } from 'vitest';

import {
  UPDATE_CHECK_MIN_INTERVAL_SECONDS,
  UPDATE_PENDING_TEXT,
  formatUpdateStatusLabel,
  shouldCheckForUpdate,
  type UpdateStatusInfo,
} from './logic';

/** Fields added on 2026-12-16 — neutral defaults so the older cases below keep their exact label. */
const NO_EXTRAS = { channel: null, runtimeVersion: null, isEmbeddedLaunch: false, isEmergencyLaunch: false };

const TZ = 'Europe/Berlin';

describe('formatUpdateStatusLabel', () => {
  it('shows "Entwicklungsversion" regardless of any update fields when it is a dev build', () => {
    expect(
      formatUpdateStatusLabel(
        { version: '1.0.0', updateId: 'a1b2c3d4-e5f6-7890-abcd-ef1234567890', createdAtUtcIso: '2026-09-23T12:12:00.000Z', isDevelopmentBuild: true, ...NO_EXTRAS },
        TZ,
      ),
    ).toBe('Entwicklungsversion');
  });

  it('shows version, a 7-character update id, and the local date/time', () => {
    expect(
      formatUpdateStatusLabel(
        { version: '1.0.0', updateId: 'a1b2c3d4-e5f6-7890-abcd-ef1234567890', createdAtUtcIso: '2026-09-23T12:12:00.000Z', isDevelopmentBuild: false, ...NO_EXTRAS },
        TZ,
      ),
    ).toBe('Version 1.0.0 · Update a1b2c3d · 23.09.2026 14:12');
  });

  it('omits the update part entirely when there is no update info (expo-updates disabled)', () => {
    expect(
      formatUpdateStatusLabel({ version: '1.0.0', updateId: null, createdAtUtcIso: null, isDevelopmentBuild: false, ...NO_EXTRAS }, TZ),
    ).toBe('Version 1.0.0');
  });

  it('shows the id even without a createdAt, and vice versa', () => {
    expect(
      formatUpdateStatusLabel(
        { version: '1.0.0', updateId: 'a1b2c3d4-e5f6-7890-abcd-ef1234567890', createdAtUtcIso: null, isDevelopmentBuild: false, ...NO_EXTRAS },
        TZ,
      ),
    ).toBe('Version 1.0.0 · Update a1b2c3d');

    expect(
      formatUpdateStatusLabel(
        { version: '1.0.0', updateId: null, createdAtUtcIso: '2026-09-23T12:12:00.000Z', isDevelopmentBuild: false, ...NO_EXTRAS },
        TZ,
      ),
    ).toBe('Version 1.0.0 · 23.09.2026 14:12');
  });
});

const BASE: UpdateStatusInfo = {
  version: '1.0.0',
  updateId: 'a1b2c3d4-e5f6-7890-abcd-ef1234567890',
  createdAtUtcIso: '2026-11-30T10:43:00.000Z',
  isDevelopmentBuild: false,
  channel: 'preview',
  runtimeVersion: '3744d79b01ddc53f53096039d6e9ea490d034e17',
  isEmbeddedLaunch: false,
  isEmergencyLaunch: false,
};

describe('formatUpdateStatusLabel — channel, runtime, launch kind (2026-12-16)', () => {
  it('shows channel and the first 8 characters of the runtime', () => {
    expect(formatUpdateStatusLabel(BASE, TZ)).toBe(
      'Version 1.0.0 · Update a1b2c3d · 30.11.2026 11:43 · Kanal preview · Runtime 3744d79b',
    );
  });

  it('marks a launch of the APK\'s own bundle with "(eingebaut)"', () => {
    expect(formatUpdateStatusLabel({ ...BASE, isEmbeddedLaunch: true }, TZ)).toBe(
      'Version 1.0.0 · Update a1b2c3d · 30.11.2026 11:43 · Kanal preview · Runtime 3744d79b (eingebaut)',
    );
  });

  it('marks a fallback after a failed update launch with "(Notstart nach Fehler)"', () => {
    expect(formatUpdateStatusLabel({ ...BASE, isEmergencyLaunch: true }, TZ)).toBe(
      'Version 1.0.0 · Update a1b2c3d · 30.11.2026 11:43 · Kanal preview · Runtime 3744d79b (Notstart nach Fehler)',
    );
    expect(formatUpdateStatusLabel({ ...BASE, isEmbeddedLaunch: true, isEmergencyLaunch: true }, TZ)).toMatch(
      / \(eingebaut\) \(Notstart nach Fehler\)$/,
    );
  });

  it('leaves channel/runtime out when expo-updates gives none, and a short runtime unchanged', () => {
    expect(formatUpdateStatusLabel({ ...BASE, channel: null, runtimeVersion: null }, TZ)).toBe(
      'Version 1.0.0 · Update a1b2c3d · 30.11.2026 11:43',
    );
    expect(formatUpdateStatusLabel({ ...BASE, runtimeVersion: '1.0.0' }, TZ)).toContain('Runtime 1.0.0');
  });

  it('development builds still show only "Entwicklungsversion"', () => {
    expect(formatUpdateStatusLabel({ ...BASE, isDevelopmentBuild: true, isEmergencyLaunch: true }, TZ)).toBe('Entwicklungsversion');
  });
});

describe('shouldCheckForUpdate — at most every 30 minutes', () => {
  const T0 = '2026-12-16T10:00:00.000Z';
  it('is 30 minutes', () => {
    expect(UPDATE_CHECK_MIN_INTERVAL_SECONDS).toBe(1800);
  });
  it('checks when nothing was checked yet in this run', () => {
    expect(shouldCheckForUpdate(null, T0)).toBe(true);
  });
  it('does not check again within 30 minutes', () => {
    expect(shouldCheckForUpdate(T0, '2026-12-16T10:00:01.000Z')).toBe(false);
    expect(shouldCheckForUpdate(T0, '2026-12-16T10:29:59.000Z')).toBe(false);
  });
  it('checks again from exactly 30 minutes on', () => {
    expect(shouldCheckForUpdate(T0, '2026-12-16T10:30:00.000Z')).toBe(true);
    expect(shouldCheckForUpdate(T0, '2026-12-17T08:00:00.000Z')).toBe(true);
  });
  it('a clock set back does not block checks', () => {
    expect(shouldCheckForUpdate(T0, '2026-12-16T09:00:00.000Z')).toBe(true);
  });
});

describe('UPDATE_PENDING_TEXT', () => {
  it('has the agreed wording', () => {
    expect(UPDATE_PENDING_TEXT.title).toBe('Neue Version geladen');
    expect(UPDATE_PENDING_TEXT.button).toBe('Jetzt neu starten');
    expect(UPDATE_PENDING_TEXT.body).toContain('Neustart');
  });
});
