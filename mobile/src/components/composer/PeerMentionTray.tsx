import type { PeerCollabCapability } from '@fugue/protocol';
import React from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { formatEngineBadgeLabel } from '../../core';
import type { MobileStrings } from '../../i18n/mobile-i18n';
import { STUDIO_METRICS, STUDIO_SPACING, type StudioPalette } from '../../theme/monochrome-studio';
import { triggerSelectionHaptic } from '../../utils/native-bridge';
import { CloseIcon, EngineBrandIcon } from '../MobileIcons';
import type { PeerReferenceCandidate } from './peer-mention-model';

export interface PeerMentionTrayProps {
  visible: boolean;
  candidates: readonly PeerReferenceCandidate[];
  activeCapability: PeerCollabCapability;
  palette: StudioPalette;
  t: MobileStrings;
  hapticsEnabled: boolean;
  onSelectCandidate: (candidate: PeerReferenceCandidate) => void;
  onClose: () => void;
}

/**
 * Anchored `@` peer autocomplete tray above composer (`maxHeight: 180pt`, `14pt` radius, `1px specularTopEdge`, §1.2).
 */
export function PeerMentionTray({
  visible,
  candidates,
  activeCapability,
  palette,
  t,
  hapticsEnabled,
  onSelectCandidate,
  onClose
}: PeerMentionTrayProps) {
  if (!visible) return null;
  const maxMult = STUDIO_METRICS.maxChromeFontMultiplier;
  const isReadOnly = activeCapability === 'context_only';

  return (
    <View
      style={[
        styles.tray,
        {
          backgroundColor: palette.rail,
          borderColor: palette.hairlineStrong,
          borderTopColor: palette.specularTopEdge
        }
      ]}
    >
      <View style={[styles.headerRow, { borderBottomColor: palette.hairline }]}>
        <Text maxFontSizeMultiplier={maxMult} style={[styles.headerTitle, { color: palette.inkMuted }]}>
          {t.peerMentionStripTitle}
        </Text>
        <Pressable
          onPress={() => {
            triggerSelectionHaptic(hapticsEnabled);
            onClose();
          }}
          hitSlop={8}
          accessibilityRole="button"
          style={styles.closeBtn}
        >
          <CloseIcon size={13} color={palette.inkMuted} />
        </Pressable>
      </View>

      {candidates.length === 0 ? (
        <View style={styles.emptyBox}>
          <Text maxFontSizeMultiplier={maxMult} style={[styles.emptyText, { color: palette.inkMuted }]}>
            {t.peerMentionEmpty}
          </Text>
        </View>
      ) : (
        <ScrollView style={styles.scroll} keyboardShouldPersistTaps="handled">
          {candidates.map((cand, idx) => {
            const dotColor =
              cand.lifecycleState === 'WORKING'
                ? palette.emerald
                : cand.lifecycleState === 'AWAITING_APPROVAL'
                  ? palette.amber
                  : palette.inkMuted;
            return (
              <Pressable
                key={`${cand.deviceId}:${cand.agentId}`}
                onPress={() => {
                  triggerSelectionHaptic(hapticsEnabled);
                  onSelectCandidate(cand);
                }}
                accessibilityRole="button"
                style={({ pressed }) => [
                  styles.row,
                  idx > 0
                    ? { borderTopWidth: STUDIO_METRICS.hairlineWidth, borderTopColor: palette.hairline }
                    : null,
                  { backgroundColor: pressed ? palette.field : 'transparent' }
                ]}
              >
                <EngineBrandIcon engineType={cand.engineType} size={15} color={palette.inkSecondary} />
                <View style={[styles.statusDot, { backgroundColor: dotColor }]} />
                <Text
                  numberOfLines={1}
                  maxFontSizeMultiplier={maxMult}
                  style={[styles.nameText, { color: palette.inkPrimary }]}
                >
                  @{cand.displayName}
                </Text>
                <Text
                  numberOfLines={1}
                  maxFontSizeMultiplier={maxMult}
                  style={[styles.metaText, { color: palette.inkMuted }]}
                >
                  {formatEngineBadgeLabel(cand.engineType)} · {cand.projectName}
                </Text>
                {isReadOnly ? (
                  <View style={[styles.readOnlyBadge, { backgroundColor: palette.field }]}>
                    <Text
                      maxFontSizeMultiplier={maxMult}
                      style={[styles.readOnlyBadgeText, { color: palette.inkMuted }]}
                    >
                      {t.peerMentionReadOnlySuffix}
                    </Text>
                  </View>
                ) : null}
              </Pressable>
            );
          })}
        </ScrollView>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  tray: {
    marginHorizontal: STUDIO_SPACING.lg,
    marginBottom: STUDIO_SPACING.sm,
    maxHeight: 180,
    borderRadius: 14,
    borderWidth: STUDIO_METRICS.hairlineWidth,
    overflow: 'hidden'
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    height: 30,
    paddingHorizontal: STUDIO_SPACING.md,
    borderBottomWidth: STUDIO_METRICS.hairlineWidth
  },
  headerTitle: { fontSize: 11.5, fontWeight: '600' },
  closeBtn: { padding: 4 },
  emptyBox: { paddingVertical: 14, paddingHorizontal: STUDIO_SPACING.lg },
  emptyText: { fontSize: 12.5 },
  scroll: { maxHeight: 146 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 40,
    paddingHorizontal: STUDIO_SPACING.md,
    gap: 8
  },
  statusDot: { width: 6, height: 6, borderRadius: 3 },
  nameText: { fontSize: 13.5, fontWeight: '600', maxWidth: 150 },
  metaText: { flex: 1, fontSize: 12 },
  readOnlyBadge: {
    borderRadius: 999,
    paddingHorizontal: 7,
    paddingVertical: 2
  },
  readOnlyBadgeText: { fontSize: 10.5, fontWeight: '500' }
});
