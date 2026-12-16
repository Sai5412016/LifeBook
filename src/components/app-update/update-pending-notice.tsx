/**
 * components/app-update/update-pending-notice — "Neue Version geladen" with a
 * "Jetzt neu starten" button (task 2026-12-16), shown whenever expo-updates
 * has a downloaded update waiting (`useUpdates().isUpdatePending`) — whether it
 * came from the cold-start check or from UpdateCheckEffect. The restart only
 * happens on the tap, never on its own.
 *
 * `variant="card"`: prominent card at the top of Einstellungen.
 * `variant="compact"`: one discreet row at the top of the Chronik.
 * Renders nothing while no update is pending.
 */

import { useUpdates } from 'expo-updates';
import { useState } from 'react';
import { Pressable, StyleSheet } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Spacing } from '@/constants/theme';
import { restartIntoPendingUpdate } from '@/core/app-info/device';
import { UPDATE_PENDING_TEXT } from '@/core/app-info/logic';

export function UpdatePendingNotice({ variant }: { variant: 'card' | 'compact' }) {
  const { isUpdatePending } = useUpdates();
  const [restarting, setRestarting] = useState(false);

  if (!isUpdatePending) {
    return null;
  }

  const handleRestart = async () => {
    setRestarting(true);
    try {
      await restartIntoPendingUpdate();
    } catch (error) {
      // Quiet by design: the app keeps running on its current version, and
      // the next cold start applies the update anyway.
      console.warn('[LifeBook] Neustart ins Update fehlgeschlagen', error instanceof Error ? error.message : String(error));
      setRestarting(false);
    }
  };

  const button = (
    <Pressable onPress={handleRestart} disabled={restarting} hitSlop={8} accessibilityRole="button">
      <ThemedText type="linkPrimary">{restarting ? UPDATE_PENDING_TEXT.restarting : UPDATE_PENDING_TEXT.button}</ThemedText>
    </Pressable>
  );

  if (variant === 'compact') {
    return (
      <ThemedView type="backgroundElement" style={styles.compact}>
        <ThemedText type="small" themeColor="textSecondary">
          {UPDATE_PENDING_TEXT.title}
        </ThemedText>
        {button}
      </ThemedView>
    );
  }

  return (
    <ThemedView type="backgroundElement" style={styles.card}>
      <ThemedText type="smallBold">{UPDATE_PENDING_TEXT.title}</ThemedText>
      <ThemedText type="small" themeColor="textSecondary">
        {UPDATE_PENDING_TEXT.body}
      </ThemedText>
      {button}
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  card: {
    gap: Spacing.one,
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.three,
    borderRadius: Spacing.three,
  },
  compact: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.two,
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.two,
    borderRadius: Spacing.two,
  },
});
