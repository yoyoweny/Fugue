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
  canResolvePeer?: (agentId: string, projectId?: string) => boolean;
}

/**
 * Renders either a standard right-aligned human bubble (with optional sent peer reference pills above)
 * OR a calm peer-origin turn (`§2`) styled with `palette.rail` + `2px` left terracotta stripe.
 */
export function UserTurnView({
  item,
  palette,
  typography,
  t,
  hapticsEnabled,
  onPreviewImage,
  onOpenPeerAgent,
  canResolvePeer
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

  const referencedPeers = item.referencedPeers ?? [];
  const trimmedText = item.text.trim();
  const isPeerOnlyDuplicateText =
    referencedPeers.length > 0 &&
    (trimmedText.length === 0 ||
      trimmedText === referencedPeers.map((peer) => `@${peer.displayName}`).join(' ').trim());
  const showTextBubble = trimmedText.length > 0 && !isPeerOnlyDuplicateText;
  const hasBubbleBody =
    showTextBubble || imageAttachments.length > 0 || docAttachments.length > 0;

  return (
    <View style={styles.userTurnRow}>
      {referencedPeers.length > 0 ? (
        <View
          style={[
            originStyles.sentPeersRow,
            { marginBottom: hasBubbleBody ? 6 : 0 }
          ]}
        >
          {referencedPeers.map((peer) => {
            const peerExists = canResolvePeer
              ? canResolvePeer(peer.agentId, peer.projectId)
              : Boolean(onOpenPeerAgent);
            const isDisabled = !peerExists || !onOpenPeerAgent;
            return (
              <Pressable
                key={`ref-${peer.agentId}`}
                onPress={() => {
                  triggerSelectionHaptic(hapticsEnabled);
                  onOpenPeerAgent?.(peer.agentId, peer.projectId);
                }}
                disabled={isDisabled}
                hitSlop={6}
                accessibilityRole="button"
                style={({ pressed }) => [
                  originStyles.sentPeerChip,
                  {
                    backgroundColor: palette.rail,
                    borderColor: palette.hairline,
                    opacity: isDisabled ? 0.65 : pressed ? 0.72 : 1
                  }
                ]}
              >
                <EngineBrandIcon
                  engineType={peer.engineType}
                  size={12}
                  color={palette.inkSecondary}
                />
                <Text
                  numberOfLines={1}
                  maxFontSizeMultiplier={maxMult}
                  style={[originStyles.sentPeerChipLabel, { color: palette.inkPrimary }]}
                >
                  {`@${peer.displayName}`}
                </Text>
                {peer.readOnly ? (
                  <Text
                    numberOfLines={1}
                    maxFontSizeMultiplier={maxMult}
                    style={[originStyles.sentPeerReadOnly, { color: palette.inkMuted }]}
                  >
                    {t.peerMentionReadOnlySuffix}
                  </Text>
                ) : null}
              </Pressable>
            );
          })}
        </View>
      ) : null}

      {hasBubbleBody ? (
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

          {showTextBubble ? (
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
      ) : null}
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
  },
  sentPeersRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'flex-end',
    gap: 6
  },
  sentPeerChip: {
    height: 26,
    borderRadius: 999,
    borderWidth: STUDIO_METRICS.hairlineWidth,
    paddingHorizontal: 9,
    maxWidth: 220,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5
  },
  sentPeerChipLabel: {
    fontSize: 12,
    fontWeight: '500',
    flexShrink: 1
  },
  sentPeerReadOnly: {
    fontSize: 10.5,
    fontWeight: '400'
  }
});
