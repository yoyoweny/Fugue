import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AndroidSafeModal } from '../AndroidSafeModal';
import type { MobileStrings } from '../../i18n/mobile-i18n';
import {
  STUDIO_METRICS,
  STUDIO_SPACING,
  type StudioPalette,
  type StudioTypographyScale
} from '../../theme/monochrome-studio';
import type { MarkdownTableNode } from '../../utils/markdown-ast';
import { copyTextToClipboard, triggerSelectionHaptic } from '../../utils/native-bridge';
import { CheckIcon, CloseIcon, CopyIcon, ExpandIcon } from '../MobileIcons';
import { TableGridContent } from './TableGridContent';
import {
  computeTableColumnWidths,
  formatTableAsMarkdownText,
  markdownStyles as styles
} from './markdown-styles';

export interface MarkdownInlineTableProps {
  node: MarkdownTableNode;
  blockKey: string;
  baseInk: string;
  palette: StudioPalette;
  typography: StudioTypographyScale;
  t: MobileStrings;
  hapticsEnabled: boolean;
  marginBottom: number;
  onExpandTable: (node: MarkdownTableNode) => void;
}

function MarkdownInlineTableInner({
  node,
  blockKey,
  baseInk,
  palette,
  typography,
  t,
  hapticsEnabled,
  marginBottom,
  onExpandTable
}: MarkdownInlineTableProps) {
  const colWidths = useMemo(
    () => computeTableColumnWidths(node, typography.scaleFactor, 248),
    [node, typography.scaleFactor]
  );
  const isZh = t.close === '关闭';
  const summaryLabel = isZh
    ? `${node.headers.length} 列 · ${node.rows.length} 行`
    : `${node.headers.length} cols · ${node.rows.length} rows`;

  return (
    <View
      style={[
        styles.tableWrapper,
        {
          borderColor: palette.hairline,
          marginBottom
        }
      ]}
    >
      <View
        style={[
          styles.tableToolbar,
          {
            backgroundColor: palette.codeSurface,
            borderBottomColor: palette.hairline
          }
        ]}
      >
        <Text
          maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
          style={[styles.tableToolbarMeta, { color: palette.inkMuted }]}
        >
          {summaryLabel}
        </Text>

        <Pressable
          onPress={() => {
            triggerSelectionHaptic(hapticsEnabled);
            onExpandTable(node);
          }}
          hitSlop={10}
          accessibilityRole="button"
          accessibilityLabel={t.codeBlockExpand}
          style={({ pressed }) => [
            styles.codeIconBtn,
            pressed ? { backgroundColor: palette.pressed } : null
          ]}
        >
          <ExpandIcon size={13} color={palette.inkSecondary} />
        </Pressable>
      </View>

      <ScrollView
        horizontal
        nestedScrollEnabled
        showsHorizontalScrollIndicator={false}
      >
        <TableGridContent
          node={node}
          colWidths={colWidths}
          blockKey={blockKey}
          baseInk={baseInk}
          palette={palette}
          typography={typography}
          hapticsEnabled={hapticsEnabled}
        />
      </ScrollView>
    </View>
  );
}

export const MarkdownInlineTable = React.memo(MarkdownInlineTableInner);

export interface MarkdownTableModalProps {
  tableNode: MarkdownTableNode | null;
  palette: StudioPalette;
  typography: StudioTypographyScale;
  t: MobileStrings;
  hapticsEnabled: boolean;
  onClose: () => void;
}

/**
 * Fullscreen Table Preview Modal (`statusBarTranslucent={true}`,
 * single-layer safe area via `useSafeAreaInsets` — never wrapped in `<SafeAreaView>`).
 */
export function MarkdownTableModal({
  tableNode,
  palette,
  typography,
  t,
  hapticsEnabled,
  onClose
}: MarkdownTableModalProps) {
  const insets = useSafeAreaInsets();
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    setCopied(false);
    return () => {
      if (copyTimerRef.current) {
        clearTimeout(copyTimerRef.current);
      }
    };
  }, [tableNode]);

  const colWidths = useMemo(
    () =>
      tableNode ? computeTableColumnWidths(tableNode, typography.scaleFactor, 340) : [],
    [tableNode, typography.scaleFactor]
  );

  if (!tableNode) {
    return null;
  }

  const isZh = t.close === '关闭';
  const modalTitle = isZh
    ? `表格预览 (${tableNode.headers.length}×${tableNode.rows.length})`
    : `Table (${tableNode.headers.length}×${tableNode.rows.length})`;

  const handleCopyTable = () => {
    triggerSelectionHaptic(hapticsEnabled);
    const mdText = formatTableAsMarkdownText(tableNode);
    void copyTextToClipboard(mdText).then((ok) => {
      if (!ok) return;
      setCopied(true);
      if (copyTimerRef.current) {
        clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = setTimeout(() => {
        setCopied(false);
      }, 1500);
    });
  };

  return (
    <AndroidSafeModal
      visible
      statusBarTranslucent={true}
      animationType="slide"
      presentationStyle="fullScreen"
      onRequestClose={onClose}
    >
      <View style={[styles.modalRoot, { backgroundColor: palette.canvas }]}>
        <View
          style={[
            styles.fullscreenTopBar,
            {
              backgroundColor: palette.rail,
              borderBottomColor: palette.hairline,
              paddingTop: Math.max(STUDIO_SPACING.md, insets.top + STUDIO_SPACING.sm)
            }
          ]}
        >
          <View style={styles.fullscreenTopRow}>
            <View style={styles.fullscreenTitleGroup}>
              <Text
                numberOfLines={1}
                maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                style={[styles.fullscreenLang, { color: palette.inkPrimary }]}
              >
                {modalTitle}
              </Text>
            </View>

            <View style={styles.fullscreenActions}>
              <Pressable
                onPress={handleCopyTable}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel={copied ? t.copied : t.copyCode}
                style={[
                  styles.fullscreenCopyBtn,
                  {
                    backgroundColor: palette.elevated,
                    borderColor: palette.hairline
                  }
                ]}
              >
                {copied ? (
                  <CheckIcon size={14} color={palette.emerald} />
                ) : (
                  <CopyIcon size={14} color={palette.inkPrimary} />
                )}
                <Text
                  maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                  style={[
                    styles.fullscreenCopyText,
                    { color: copied ? palette.emerald : palette.inkPrimary }
                  ]}
                >
                  {copied ? t.copied : t.copyCode}
                </Text>
              </Pressable>

              <Pressable
                onPress={onClose}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel={t.close}
                style={styles.fullscreenCloseBtn}
              >
                <CloseIcon size={19} color={palette.inkPrimary} />
              </Pressable>
            </View>
          </View>
        </View>

        <ScrollView
          style={styles.fullscreenVerticalScroll}
          contentContainerStyle={[
            styles.fullscreenVerticalContent,
            { paddingBottom: Math.max(STUDIO_SPACING.xl, insets.bottom) }
          ]}
        >
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator
            contentContainerStyle={styles.fullscreenHorizontalContent}
          >
            <View
              style={[
                styles.tableWrapper,
                { borderColor: palette.hairline }
              ]}
            >
              <TableGridContent
                node={tableNode}
                colWidths={colWidths}
                blockKey="modal-tbl"
                baseInk={palette.inkPrimary}
                palette={palette}
                typography={typography}
                hapticsEnabled={hapticsEnabled}
              />
            </View>
          </ScrollView>
        </ScrollView>
      </View>
    </AndroidSafeModal>
  );
}
