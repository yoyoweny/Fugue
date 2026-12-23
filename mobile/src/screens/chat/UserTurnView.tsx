import React from 'react';
import { Image, Pressable, StyleSheet, Text, View } from 'react-native';
import { EngineBrandIcon, FileDocIcon } from '../../components/MobileIcons';
import {
  formatEngineBadgeLabel,
  type ChatImageAttachment,
  type MobileChatMessage
} from '../../core';
import type { MobileStrings } from '../../i18n/mobile-i18n';
import {
  STUDIO_METRICS,
  STUDIO_SPACING,
  type StudioPalette,
  type StudioTypographyScale
} from '../../theme/monochrome-studio';
import { triggerLightImpactHaptic, triggerSelectionHaptic } from '../../utils/native-bridge';
import { messageListStyles as styles } from './message-list-styles';

export interface UserTurnViewProps {
  item: MobileChatMessage;
  palette: StudioPalette;
  typography: StudioTypographyScale;
  t: MobileStrings;
  hapticsEnabled: boolean;
  onPreviewImage: (att: ChatImageAttachment) => void;
  onOpenPeerAgent?: (agentId: string, projectId?: string) => void;
}

/**
 * Renders either a standard right-aligned human bubble OR a calm peer-origin turn (`§2`)
 * styled with `palette.rail` + `2px` left terracotta stripe and `← From Name (Engine)` link.
 */
export function UserTurnView({
  item,
  palette,
  typography,
  t,
  hapticsEnabled,
  onPreviewImage,
  onOpenPeerAgent
}: UserTurnViewProps) {
  const imageAttachments = item.attachments ?? [];
  const docAttachments = item.fileAttachments ?? [];
  const origin = item.peerOrigin;
  const maxMult = STUDIO_METRICS.maxChromeFontMultiplier;

  if (origin) {
    return (
      <View
        style={[
          originStyles.originCard,
          { backgroundColor: palette.rail, borderLeftColor: palette.accentTint }
        ]}
      >
        <Pressable
          onPress={() => {
            triggerSelectionHaptic(hapticsEnabled);
            onOpenPeerAgent?.(origin.senderAgentId, origin.senderProjectId);
          }}
          disabled={!onOpenPeerAgent}
          hitSlop={6}
          accessibilityRole="button"
          style={originStyles.originHeaderRow}
        >
          <EngineBrandIcon
            engineType={origin.senderEngineType}
            size={13}
            color={palette.accentTint}
          />
          <Text
            numberOfLines={1}
            maxFontSizeMultiplier={maxMult}
            style={[originStyles.originHeaderLabel, { color: palette.accentTint }]}
          >
            {t.peerOriginFrom(origin.senderDisplayName, formatEngineBadgeLabel(origin.senderEngineType))}
          </Text>
        </Pressable>

        {item.text ? (
          <Text
            selectable
            style={{
              color: palette.inkPrimary,
              fontSize: typography.bodySize,
              lineHeight: typography.userBodyLineHeight
            }}
          >
            {item.text}
          </Text>
        ) : null}
      </View>
    );
  }

  return (
    <View style={styles.userTurnRow}>
      <View style={[styles.userBubble, { backgroundColor: palette.userBubble }]}>
        {imageAttachments.length > 0 ? (
          <View style={styles.userImageGrid}>
            {imageAttachments.map((att, imgIdx) => (
              <Pressable
                key={att.id ?? `uimg-${imgIdx}`}
                onPress={() => {
                  triggerLightImpactHaptic(hapticsEnabled);
                  onPreviewImage(att);
                }}
                accessibilityRole="imagebutton"
                accessibilityLabel={att.fileName ?? 'Image attachment'}
              >
                <Image
                  source={{ uri: `data:${att.mimeType};base64,${att.dataBase64}` }}
                  style={styles.userThumbnail}
                  resizeMode="cover"
                />
              </Pressable>
            ))}
          </View>
        ) : null}

        {docAttachments.length > 0 ? (
          <View style={styles.userDocRow}>
            {docAttachments.map((doc) => (
              <View
                key={doc.id}
                style={[styles.userDocChip, { backgroundColor: palette.field }]}
              >
                <FileDocIcon size={13} color={palette.inkSecondary} />
                <Text
                  numberOfLines={1}
                  style={[styles.userDocName, { color: palette.inkPrimary }]}
                >
                  {doc.fileName}
                </Text>
              </View>
            ))}
          </View>
        ) : null}

        {item.text ? (
          <Text
            selectable
            style={{
              color: palette.inkPrimary,
              fontSize: typography.bodySize,
              lineHeight: typography.userBodyLineHeight
            }}
          >
            {item.text}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

const originStyles = StyleSheet.create({
  originCard: {
    borderRadius: 12,
    borderLeftWidth: 2,
    paddingHorizontal: STUDIO_SPACING.lg,
    paddingVertical: STUDIO_SPACING.md,
    gap: 5
  },
  originHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6
  },
  originHeaderLabel: {
    fontSize: 12,
    fontWeight: '600'
  }
});
