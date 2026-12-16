/**
 * Chronik — the photo timeline. Second tab: Füttern (the true start screen,
 * used many times a day) took the first slot and the "index" route name that
 * comes with it — see components/app-tabs.tsx.
 *
 * Photos are grouped by the day they were TAKEN (not imported) and labelled
 * with the child's age, which is the whole point: "Tag 4" means more to a
 * parent than a date does.
 *
 * Tiles prefer the local staged file while it is still on the device and fall
 * back to the signed preview URL afterwards, so a freshly imported photo appears
 * instantly instead of waiting for a round trip.
 */

import { usePowerSync } from '@powersync/react-native';
import { Image } from 'expo-image';
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Pressable,
  SectionList,
  StyleSheet,
  useWindowDimensions,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { BottomTabInset, Spacing } from '@/constants/theme';
import { useAuth } from '@/core/auth/session-store';
import { ageInDays, formatDayLabel, nowUtcIso } from '@/core/time';
import { deviceTimeZone } from '@/core/time/device';
import { useActiveChild } from '@/features/household/repository';
import {
  canScrollToGridRow,
  chunkPhotos,
  decideScrollRetry,
  formatDayAndWeekLabel,
  locatePhotoInSections,
  type PhotoGridPosition,
} from '@/features/photos/identity';
import { PickCancelledError, describeImport, importPhotos } from '@/features/photos/import';
import { useSharePhotos, useSignedUrls } from '@/features/photos/hooks';
import { takeLastViewedPhotoId } from '@/features/photos/lastViewed';
import { softDeletePhoto, usePendingUploadCount, usePhotoSections } from '@/features/photos/repository';
import {
  formatDeleteConfirmationMessage,
  formatSelectionCountLabel,
  toggleSelected,
} from '@/features/photos/selection';
import type { ShareVariant } from '@/features/photos/original-store';
import { SHARE_CHOICE, formatShareFailureSummary, formatShareProgressLabel } from '@/features/photos/sharing';
import { runUploadQueue } from '@/features/photos/storage';
import { UpdatePendingNotice } from '@/components/app-update/update-pending-notice';
import { formatUploadRunMessage } from '@/features/photos/upload-retry';
import type { PhotoRow } from '@/features/photos/types';
import { BigButton, Button, useUiColors, withAlpha } from '@/ui';

const COLUMNS = 3;
const GRID_GAP = Spacing.half;

export default function ChronikScreen() {
  const db = usePowerSync();
  const { session } = useAuth();
  const { child, isLoading: childLoading } = useActiveChild();
  const { sections, isLoading: photosLoading } = usePhotoSections(child?.childId);
  const pendingCount = usePendingUploadCount(session?.user.id);
  const { width } = useWindowDimensions();
  const { progress: shareProgress, share, cancel: cancelShare } = useSharePhotos();
  const { accent, dangerText } = useUiColors();
  const sectionListRef = useRef<SectionList<PhotoRow[]>>(null);
  // Guards onScrollToIndexFailed's single retry (see decideScrollRetry) —
  // reset at the start of every fresh scroll attempt below, so a later,
  // unrelated return to Chronik gets its own retry budget again.
  const scrollRetriedRef = useRef(false);
  // What the LAST scrollToLocation call actually targeted. SectionList's own
  // onScrollToIndexFailed only reports a flat VirtualizedList `index` (headers
  // and rows counted together across every section) — not the sectionIndex /
  // itemIndex pair scrollToLocation takes, so there is no way to recover the
  // intended target from the failure callback's own argument. Remembering it
  // here instead is what handleScrollToIndexFailed retries.
  const lastScrollTargetRef = useRef<PhotoGridPosition | null>(null);

  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);

  const tileSize = Math.floor(
    (width - Spacing.three * 2 - GRID_GAP * (COLUMNS - 1)) / COLUMNS,
  );

  const thumbKeys = useMemo(
    () => sections.flatMap((section) => section.photos.map((photo) => photo.thumb_key)),
    [sections],
  );
  const signedUrls = useSignedUrls(thumbKeys);

  const allPhotos = useMemo(() => sections.flatMap((section) => section.photos), [sections]);
  const selectedPhotos = useMemo(
    () => allPhotos.filter((photo) => selectedIds.includes(photo.id)),
    [allPhotos, selectedIds],
  );

  // The exact shape handed to <SectionList sections={...}>, below — computed
  // once here so the scroll guards (canScrollToGridRow, decideScrollRetry)
  // check bounds against precisely what the list itself renders, not a
  // second, possibly-diverging chunkPhotos call.
  const gridSections = useMemo(
    () =>
      sections.map((section) => ({
        title: section.localDate,
        // Computed live from the child's current birth_at/birth_tz, not
        // trusted from any photo's stored age_days — see
        // features/photos/identity.ts#groupPhotosByDay's doc comment.
        ageDays: child ? ageInDays(section.photos[0].occurred_at, child.birthAtUtcIso, child.birthTz) : null,
        data: chunkPhotos(section.photos, COLUMNS),
      })),
    [sections, child],
  );

  // Fehler 1, 2026-08-14: on returning from the fullscreen viewer, scroll to
  // whichever photo was actually last shown there — which, after swiping,
  // can differ from the one originally tapped (photos/lastViewed.ts). A
  // no-op whenever the viewer was never opened (nothing recorded) or the
  // photo since got deleted (locatePhotoInSections returns null).
  //
  // Fehler 2, 2026-09-20: SectionList#scrollToLocation throws the RN
  // invariant "scrollToIndex should be used in conjunction with
  // getItemLayout or onScrollToIndexFailed" for ANY off-screen target when
  // neither prop is set — even a perfectly in-bounds one, since RN simply
  // has no way to know an unmeasured row's offset. Section headers here
  // scale with the device's accessibility text size (no allowFontScaling
  // override anywhere in this app) and grid rows sit under headers of that
  // variable height, so getItemLayout's cumulative per-section offsets
  // aren't reliably precomputable — onScrollToIndexFailed below, plus
  // pre-call guards here, is the safe choice instead.
  useFocusEffect(
    useCallback(() => {
      const photoId = takeLastViewedPhotoId();
      if (!photoId) {
        return;
      }
      const position = locatePhotoInSections(sections, photoId, COLUMNS);
      scrollRetriedRef.current = false;
      if (!canScrollToGridRow(gridSections, position)) {
        return;
      }
      lastScrollTargetRef.current = position;
      requestAnimationFrame(() => {
        if (!sectionListRef.current || !canScrollToGridRow(gridSections, position)) {
          return;
        }
        sectionListRef.current.scrollToLocation({
          sectionIndex: position.sectionIndex,
          itemIndex: position.itemIndex,
          animated: false,
          viewPosition: 0.3,
        });
      });
    }, [sections, gridSections]),
  );

  // Companion to the effect above: if RN still can't measure the target row
  // in time (e.g. a very long day's grid, or a slow device), retry exactly
  // once after a short delay, then give up silently — never throws, never
  // shows anything to the user either way (identity.ts#decideScrollRetry).
  // Retries against lastScrollTargetRef, not `info` — see that ref's own
  // comment for why SectionList's failure callback can't supply the target.
  const handleScrollToIndexFailed = useCallback(() => {
    const target = lastScrollTargetRef.current;
    const decision = decideScrollRetry(target, gridSections, scrollRetriedRef.current);
    if (!decision.attempt) {
      return;
    }
    scrollRetriedRef.current = true;
    setTimeout(() => {
      if (!sectionListRef.current || !canScrollToGridRow(gridSections, target)) {
        return;
      }
      sectionListRef.current.scrollToLocation({
        sectionIndex: target.sectionIndex,
        itemIndex: target.itemIndex,
        animated: false,
        viewPosition: 0.3,
      });
    }, 300);
  }, [gridSections]);

  const handleExitSelection = useCallback(() => {
    setSelectionMode(false);
    setSelectedIds([]);
  }, []);

  const handleLongPressTile = useCallback((photoId: string) => {
    setSelectionMode(true);
    setSelectedIds((current) => toggleSelected(current, photoId));
  }, []);

  const handleTapTile = useCallback(
    (photo: PhotoRow) => {
      if (selectionMode) {
        setSelectedIds((current) => toggleSelected(current, photo.id));
        return;
      }
      router.push(`/foto/${photo.id}`);
    },
    [selectionMode],
  );

  const runShare = useCallback(async (variant: ShareVariant) => {
    if (selectedPhotos.length === 0) {
      return;
    }
    setMessage(null);

    const outcome = await share(selectedPhotos, variant);
    switch (outcome.status) {
      case 'rejected':
        setMessage(outcome.message);
        break;
      case 'cancelled':
        break;
      case 'error':
        setMessage(outcome.message);
        break;
      case 'done': {
        const failureNote = formatShareFailureSummary(outcome.failedCount, selectedPhotos.length);
        const parts = [outcome.wifiWarning, failureNote].filter((part): part is string => Boolean(part));
        setMessage(parts.length > 0 ? parts.join(' ') : null);
        handleExitSelection();
        break;
      }
    }
  }, [selectedPhotos, share, handleExitSelection]);

  // PR 2 (2026-11-26): "Teilen" sends the medium without location data; the
  // original only through the explicit second button (sharing.ts#SHARE_CHOICE).
  const handleShareSelected = useCallback(() => {
    if (selectedPhotos.length === 0) {
      return;
    }
    Alert.alert(SHARE_CHOICE.title(selectedPhotos.length), SHARE_CHOICE.message, [
      { text: SHARE_CHOICE.cancel, style: 'cancel' },
      { text: SHARE_CHOICE.original, onPress: () => void runShare('original') },
      { text: SHARE_CHOICE.medium, onPress: () => void runShare('medium') },
    ]);
  }, [selectedPhotos.length, runShare]);

  const handleDeleteSelected = useCallback(() => {
    if (selectedPhotos.length === 0) {
      return;
    }
    const count = selectedPhotos.length;

    Alert.alert(count === 1 ? 'Foto löschen?' : 'Fotos löschen?', formatDeleteConfirmationMessage(count), [
      { text: 'Abbrechen', style: 'cancel' },
      {
        text: 'In den Papierkorb',
        style: 'destructive',
        onPress: async () => {
          setBusy(true);
          let failed = 0;

          // Nur die Zeile wird weich gelöscht — die Dateien im Speicher
          // bleiben liegen, bis der Papierkorb sie nach 30 Tagen (oder auf
          // Wunsch früher) endgültig entfernt (src/app/papierkorb.tsx,
          // features/photos/storage.ts#permanentlyDeletePhoto).
          for (const photo of selectedPhotos) {
            try {
              await softDeletePhoto(db, photo.id);
            } catch (error) {
              failed += 1;
              console.error('[LifeBook] Foto konnte nicht gelöscht werden', error);
            }
          }

          setBusy(false);
          setMessage(
            failed === 0
              ? null
              : failed === 1
                ? '1 Foto konnte nicht gelöscht werden.'
                : `${failed} Fotos konnten nicht gelöscht werden.`,
          );
          handleExitSelection();
        },
      },
    ]);
  }, [selectedPhotos, db, handleExitSelection]);

  const handleImport = useCallback(async () => {
    if (!child || !session?.user.id) {
      return;
    }

    setBusy(true);
    setMessage(null);
    try {
      const summary = await importPhotos(db, {
        householdId: child.householdId,
        childId: child.childId,
        userId: session.user.id,
        tz: deviceTimeZone(),
        birthAtUtcIso: child.birthAtUtcIso,
      });
      setMessage(describeImport(summary));
    } catch (error) {
      if (error instanceof PickCancelledError) {
        return;
      }
      console.error('[LifeBook] Foto-Import fehlgeschlagen', error);
      setMessage('Import fehlgeschlagen. Details stehen im Protokoll.');
    } finally {
      setBusy(false);
    }
  }, [child, db, session?.user.id]);

  const handleForceUpload = useCallback(async () => {
    setBusy(true);
    setMessage(null);
    try {
      // force: a manual tap also retries photos still in their retry pause.
      const result = await runUploadQueue(db, { wifiOnly: false, force: true });
      setMessage(formatUploadRunMessage(result));
    } finally {
      setBusy(false);
    }
  }, [db]);

  if (childLoading || photosLoading) {
    return (
      <ThemedView style={styles.centered}>
        <ActivityIndicator />
      </ThemedView>
    );
  }

  const todayAge = child
    ? formatDayAndWeekLabel(ageInDays(nowUtcIso(), child.birthAtUtcIso, child.birthTz))
    : '';

  return (
    <ThemedView style={styles.container}>
      <SafeAreaView style={styles.safeArea}>
        <ThemedView style={styles.header}>
          {selectionMode ? (
            <ThemedView style={styles.selectionHeader}>
              <ThemedText type="title">{formatSelectionCountLabel(selectedPhotos.length)}</ThemedText>
              <Pressable onPress={handleExitSelection} hitSlop={8}>
                <ThemedText type="linkPrimary">Abbrechen</ThemedText>
              </Pressable>
            </ThemedView>
          ) : (
            <View style={styles.titleRow}>
              <View>
                <ThemedText type="title">{child ? child.firstName : 'Chronik'}</ThemedText>
                {todayAge ? (
                  <ThemedText type="small" themeColor="textSecondary">
                    Heute · {todayAge}
                  </ThemedText>
                ) : null}
              </View>
              {/*
                Zweiter Weg zu den Einstellungen, unabhängig vom Zahnrad auf
                der Startseite (Reiter 1) — siehe src/app/einstellungen.tsx'
                Dateikopf für den Grund, warum ein einzelner kaputter Knopf
                den Bildschirm sonst unerreichbar machen kann.
              */}
              <Pressable
                onPress={() => router.push('/einstellungen')}
                style={styles.settingsButton}
                hitSlop={12}
                accessibilityLabel="Einstellungen">
                <ThemedText style={styles.gearIcon}>⚙</ThemedText>
              </Pressable>
            </View>
          )}
        </ThemedView>

        {!selectionMode ? (
          <ThemedView style={styles.actions}>
            {/* 2026-12-16: a downloaded Funkupdate waits for a restart —
                discreet here, prominent in Einstellungen. */}
            <UpdatePendingNotice variant="compact" />
            <Button
              label="Fotos hinzufügen"
              onPress={handleImport}
              loading={busy}
              disabled={!child}
            />
            {pendingCount > 0 ? (
              <ThemedView type="backgroundElement" style={styles.pendingRow}>
                <ThemedText type="small" themeColor="textSecondary">
                  {/* 2026-11-09: was "wartet auf WLAN" — also shown on WLAN for a
                      photo whose upload had failed, which is exactly how the
                      stuck photo of 29.10. went unnoticed. */}
                  {pendingCount === 1
                    ? '1 Foto noch nicht hochgeladen'
                    : `${pendingCount} Fotos noch nicht hochgeladen`}
                </ThemedText>
                <Pressable onPress={handleForceUpload} disabled={busy} hitSlop={8}>
                  <ThemedText type="linkPrimary">Jetzt übertragen</ThemedText>
                </Pressable>
              </ThemedView>
            ) : null}
          </ThemedView>
        ) : null}

        {message ? (
          <ThemedText type="small" themeColor="textSecondary" style={styles.message}>
            {message}
          </ThemedText>
        ) : null}

        {shareProgress ? (
          <ThemedView type="backgroundElement" style={styles.progressRow}>
            <ActivityIndicator />
            <ThemedText type="small" style={styles.progressText}>
              {formatShareProgressLabel(shareProgress.current, shareProgress.total)}
            </ThemedText>
            <Pressable onPress={cancelShare} hitSlop={8}>
              <ThemedText type="linkPrimary">Abbrechen</ThemedText>
            </Pressable>
          </ThemedView>
        ) : null}

        <SectionList
          ref={sectionListRef}
          sections={gridSections}
          keyExtractor={(row, index) => row[0]?.id ?? String(index)}
          stickySectionHeadersEnabled={false}
          contentContainerStyle={styles.listContent}
          onScrollToIndexFailed={handleScrollToIndexFailed}
          ListEmptyComponent={
            <ThemedView style={styles.empty}>
              <ThemedText type="subtitle">Noch keine Fotos</ThemedText>
              <ThemedText type="small" themeColor="textSecondary" style={styles.emptyHint}>
                Füge die ersten Bilder hinzu. Sie werden nach Aufnahmedatum sortiert
                und mit dem Alter beschriftet — doppelte Bilder erkennt LifeBook
                automatisch.
              </ThemedText>
            </ThemedView>
          }
          renderSectionHeader={({ section }) => (
            <ThemedView style={styles.sectionHeader}>
              {/*
                flexShrink auf dem Datum, numberOfLines auf beiden: das
                rechte Label ("Tag N · Woche M") ist jetzt länger als das
                frühere "Woche M" allein und darf nicht umbrechen — das
                Datum links weicht stattdessen zurück (Task 2026-09-10).
              */}
              <ThemedText type="smallBold" style={styles.sectionDate} numberOfLines={1}>
                {formatDayLabel(section.title)}
              </ThemedText>
              {section.ageDays !== null ? (
                <ThemedText
                  type="small"
                  themeColor="textSecondary"
                  numberOfLines={1}>
                  {formatDayAndWeekLabel(section.ageDays)}
                </ThemedText>
              ) : null}
            </ThemedView>
          )}
          renderItem={({ item: row }) => (
            <ThemedView style={styles.gridRow}>
              {row.map((photo) => (
                <PhotoTile
                  key={photo.id}
                  photo={photo}
                  size={tileSize}
                  signedUrl={photo.thumb_key ? signedUrls.get(photo.thumb_key) : undefined}
                  selectionMode={selectionMode}
                  selected={selectedIds.includes(photo.id)}
                  onPress={() => handleTapTile(photo)}
                  onLongPress={() => handleLongPressTile(photo.id)}
                />
              ))}
            </ThemedView>
          )}
        />

        {selectionMode ? (
          <ThemedView style={styles.selectionBar}>
            <BigButton
              label="Teilen"
              color={accent}
              variant="secondary"
              onPress={handleShareSelected}
              disabled={selectedPhotos.length === 0 || busy || shareProgress !== null}
            />
            <BigButton
              label="Löschen"
              color={dangerText}
              variant="secondary"
              onPress={handleDeleteSelected}
              disabled={selectedPhotos.length === 0 || busy}
            />
          </ThemedView>
        ) : null}
      </SafeAreaView>
    </ThemedView>
  );
}

function PhotoTile({
  photo,
  size,
  signedUrl,
  selectionMode,
  selected,
  onPress,
  onLongPress,
}: {
  photo: PhotoRow;
  size: number;
  signedUrl: string | undefined;
  selectionMode: boolean;
  selected: boolean;
  onPress: () => void;
  onLongPress: () => void;
}) {
  // Local file first: it exists until the original is safely uploaded, and it
  // needs neither network nor a signed URL.
  const uri = photo.local_uri ?? signedUrl;
  // The thumbnail's own object key, so its cache entry survives both a
  // signed-URL renewal AND the local→remote handoff once the original
  // upload completes — see identity.ts#resolveFullscreenUri's doc comment
  // for the full reasoning (grid tiles apply the same idea, just simpler:
  // there is only ever one rendition to key on here).
  const cacheKey = photo.thumb_key ?? photo.id;
  const { accent } = useUiColors();

  return (
    <Pressable onPress={onPress} onLongPress={onLongPress}>
      <ThemedView type="backgroundElement" style={[styles.tile, { width: size, height: size }]}>
        {uri ? (
          <Image
            source={{ uri, cacheKey }}
            style={styles.tileImage}
            contentFit="cover"
            cachePolicy="memory-disk"
            transition={120}
          />
        ) : null}
        {selectionMode ? (
          <View style={[styles.selectionOverlay, selected && { backgroundColor: withAlpha(accent, 0.35) }]}>
            <View style={[styles.selectionCheck, selected && { backgroundColor: accent, borderColor: accent }]}>
              {selected ? <ThemedText style={styles.selectionCheckMark}>✓</ThemedText> : null}
            </View>
          </View>
        ) : null}
      </ThemedView>
    </Pressable>
  );
}


const styles = StyleSheet.create({
  container: { flex: 1 },
  centered: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  safeArea: { flex: 1, paddingHorizontal: Spacing.three },
  header: { gap: Spacing.one, paddingTop: Spacing.three },
  selectionHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  titleRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  // Guarantees a >=44x44pt touch target regardless of the glyph's own
  // rendered box, same as the gear icon on the home screen.
  settingsButton: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  gearIcon: { fontSize: 24 },
  actions: { gap: Spacing.two, paddingVertical: Spacing.three },
  message: { paddingHorizontal: Spacing.one, paddingTop: Spacing.two },
  pendingRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.two,
    borderRadius: Spacing.three,
  },
  progressRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    marginTop: Spacing.two,
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.two,
    borderRadius: Spacing.three,
  },
  progressText: { flex: 1 },
  listContent: { paddingBottom: BottomTabInset + Spacing.four },
  sectionHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'baseline',
    paddingTop: Spacing.three,
    paddingBottom: Spacing.two,
  },
  // Weicht zurück, damit das rechte "Tag N · Woche M" nie umbricht — siehe
  // renderSectionHeader's eigener Kommentar.
  sectionDate: { flexShrink: 1 },
  gridRow: { flexDirection: 'row', gap: GRID_GAP, marginBottom: GRID_GAP },
  tile: { borderRadius: Spacing.two, overflow: 'hidden' },
  tileImage: { width: '100%', height: '100%' },
  selectionOverlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: 'flex-end',
    justifyContent: 'flex-start',
    padding: Spacing.one,
  },
  selectionCheck: {
    width: 24,
    height: 24,
    borderRadius: 12,
    borderWidth: 2,
    borderColor: '#ffffff',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(0, 0, 0, 0.25)',
  },
  selectionCheckMark: { color: '#ffffff', fontSize: 14, fontWeight: '700' },
  selectionBar: { flexDirection: 'row', gap: Spacing.two, paddingTop: Spacing.two, paddingBottom: Spacing.two },
  empty: { paddingTop: Spacing.five, gap: Spacing.two, alignItems: 'center' },
  emptyHint: { textAlign: 'center' },
});
