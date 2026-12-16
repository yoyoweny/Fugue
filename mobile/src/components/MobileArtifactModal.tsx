import React, { useMemo, useState } from 'react';
import {
  Modal,
  Pressable,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  View
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { WebView } from 'react-native-webview';
import type { MobileArtifactItem } from '../core';
import type { MobileStrings } from '../i18n/mobile-i18n';
import { STUDIO_METRICS, type StudioPalette } from '../theme/monochrome-studio';
import { triggerSelectionHaptic } from '../utils/native-bridge';
import { CanvasSparkleIcon, CloseIcon } from './MobileIcons';

export interface MobileArtifactModalProps {
  visible: boolean;
  artifact: MobileArtifactItem | null;
  palette: StudioPalette;
  t: MobileStrings;
  hapticsEnabled: boolean;
  onClose: () => void;
}

function buildStandaloneCanvasHtml(artifact: MobileArtifactItem, palette: StudioPalette): string {
  if (artifact.language === 'html') {
    return artifact.code;
  }
  const bg = palette.canvas;
  const fg = palette.inkPrimary;

  if (artifact.language === 'svg') {
    return `<!doctype html>
<html>
<head>
  <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=3" />
  <style>
    html, body {
      margin: 0; padding: 16px; min-height: 100vh;
      background: ${bg}; color: ${fg};
      display: flex; align-items: center; justify-content: center;
      box-sizing: border-box;
      font-family: -apple-system, BlinkMacSystemFont, sans-serif;
    }
    svg { max-width: 100%; height: auto; }
  </style>
</head>
<body>${artifact.code}</body>
</html>`;
  }

  // Mermaid interactive render document
  const escapedMermaid = artifact.code
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  const mermaidTheme = palette.isDark ? 'dark' : 'neutral';

  return `<!doctype html>
<html>
<head>
  <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=3" />
  <style>
    html, body {
      margin: 0; padding: 16px; background: ${bg}; color: ${fg};
      font-family: -apple-system, BlinkMacSystemFont, sans-serif;
    }
    .mermaid { display: flex; justify-content: center; }
  </style>
  <script src="https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.min.js"></script>
  <script>
    document.addEventListener('DOMContentLoaded', function () {
      if (window.mermaid) {
        window.mermaid.initialize({ startOnLoad: true, theme: '${mermaidTheme}' });
      }
    });
  </script>
</head>
<body>
  <pre class="mermaid">${escapedMermaid}</pre>
</body>
</html>`;
}

export function MobileArtifactModal({
  visible,
  artifact,
  palette,
  t,
  hapticsEnabled,
  onClose
}: MobileArtifactModalProps) {
  const [mode, setMode] = useState<'preview' | 'source'>('preview');

  const htmlSource = useMemo(() => {
    if (!artifact) return '';
    return buildStandaloneCanvasHtml(artifact, palette);
  }, [artifact, palette]);

  if (!artifact) {
    return null;
  }

  return (
    <Modal
      visible={visible}
      animationType="slide"
      presentationStyle="fullScreen"
      onRequestClose={onClose}
    >
      <SafeAreaView style={[styles.root, { backgroundColor: palette.canvas }]}>
        <View
          style={[
            styles.topBar,
            {
              backgroundColor: palette.rail,
              borderBottomColor: palette.hairline
            }
          ]}
        >
          <View style={styles.titleRow}>
            <CanvasSparkleIcon size={15} color={palette.inkPrimary} />
            <Text
              numberOfLines={1}
              style={[styles.title, { color: palette.inkPrimary }]}
            >
              {artifact.title}
            </Text>
          </View>

          <View style={styles.controlsGroup}>
            <View style={[styles.segmented, { backgroundColor: palette.elevated }]}>
              <Pressable
                onPress={() => {
                  triggerSelectionHaptic(hapticsEnabled);
                  setMode('preview');
                }}
                style={[
                  styles.segItem,
                  mode === 'preview' ? { backgroundColor: palette.field } : null
                ]}
              >
                <Text
                  style={[
                    styles.segLabel,
                    { color: mode === 'preview' ? palette.inkPrimary : palette.inkSecondary }
                  ]}
                >
                  {t.artifactPreviewTab}
                </Text>
              </Pressable>
              <Pressable
                onPress={() => {
                  triggerSelectionHaptic(hapticsEnabled);
                  setMode('source');
                }}
                style={[
                  styles.segItem,
                  mode === 'source' ? { backgroundColor: palette.field } : null
                ]}
              >
                <Text
                  style={[
                    styles.segLabel,
                    { color: mode === 'source' ? palette.inkPrimary : palette.inkSecondary }
                  ]}
                >
                  {t.artifactSourceTab}
                </Text>
              </Pressable>
            </View>

            <Pressable
              onPress={() => {
                triggerSelectionHaptic(hapticsEnabled);
                void Share.share({
                  title: artifact.title,
                  message: artifact.code
                }).catch(() => undefined);
              }}
              hitSlop={8}
              style={[styles.shareBtn, { backgroundColor: palette.elevated }]}
            >
              <Text style={[styles.shareLabel, { color: palette.inkPrimary }]}>
                {t.copyCode}
              </Text>
            </Pressable>

            <Pressable onPress={onClose} hitSlop={10} style={styles.closeBtn}>
              <CloseIcon size={19} color={palette.inkPrimary} />
            </Pressable>
          </View>
        </View>

        {mode === 'preview' ? (
          <WebView
            originWhitelist={['*']}
            source={{ html: htmlSource }}
            style={[styles.webview, { backgroundColor: palette.canvas }]}
            javaScriptEnabled
            domStorageEnabled
          />
        ) : (
          <ScrollView
            style={[styles.sourceScroll, { backgroundColor: palette.codeSurface }]}
            contentContainerStyle={styles.sourceContent}
          >
            <Text
              selectable
              style={[
                styles.sourceCode,
                {
                  color: palette.inkPrimary,
                  fontFamily: STUDIO_METRICS.monoFont
                }
              ]}
            >
              {artifact.code}
            </Text>
          </ScrollView>
        )}
      </SafeAreaView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1
  },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderBottomWidth: STUDIO_METRICS.hairlineWidth,
    gap: 10
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    flex: 1
  },
  title: {
    fontSize: 14.5,
    fontWeight: '600',
    flexShrink: 1
  },
  controlsGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8
  },
  segmented: {
    flexDirection: 'row',
    borderRadius: STUDIO_METRICS.radiusSm,
    padding: 2
  },
  segItem: {
    paddingHorizontal: 10,
    height: 30,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center'
  },
  segLabel: {
    fontSize: 12,
    fontWeight: '600'
  },
  shareBtn: {
    height: 32,
    paddingHorizontal: 10,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center'
  },
  shareLabel: {
    fontSize: 12,
    fontWeight: '500'
  },
  closeBtn: {
    width: 36,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center'
  },
  webview: {
    flex: 1
  },
  sourceScroll: {
    flex: 1
  },
  sourceContent: {
    padding: 16
  },
  sourceCode: {
    fontSize: 12.5,
    lineHeight: 19
  }
});
