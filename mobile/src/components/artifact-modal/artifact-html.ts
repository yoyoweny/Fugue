import { StyleSheet } from 'react-native';
import type { MobileArtifactItem } from '../../core';
import { STUDIO_METRICS, STUDIO_SPACING, type StudioPalette } from '../../theme/monochrome-studio';

export function buildStandaloneCanvasHtml(
  artifact: MobileArtifactItem,
  palette: StudioPalette
): string {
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

export const artifactModalStyles = StyleSheet.create({
  modalRoot: { flex: 1 },
  topBar: {
    paddingHorizontal: STUDIO_SPACING.lg,
    paddingVertical: STUDIO_SPACING.md,
    borderBottomWidth: STUDIO_METRICS.hairlineWidth,
    gap: STUDIO_SPACING.md
  },
  topHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: STUDIO_SPACING.md
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.sm,
    flex: 1,
    minWidth: 0
  },
  title: { fontSize: 14.5, fontWeight: '600', flexShrink: 1 },
  controlsGroup: { flexDirection: 'row', alignItems: 'center', gap: STUDIO_SPACING.md },
  segmented: {
    width: '100%',
    flexDirection: 'row',
    borderRadius: STUDIO_METRICS.radiusSm,
    padding: STUDIO_SPACING.xs
  },
  segItem: {
    flex: 1,
    paddingHorizontal: STUDIO_SPACING.md,
    height: 32,
    borderRadius: STUDIO_METRICS.radiusXs,
    alignItems: 'center',
    justifyContent: 'center'
  },
  segLabel: { fontSize: 12.5, fontWeight: '600' },
  iconActionBtn: {
    width: 36,
    height: 36,
    borderRadius: STUDIO_METRICS.radiusSm,
    borderWidth: STUDIO_METRICS.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center'
  },
  closeBtn: {
    width: 36,
    height: 36,
    borderRadius: STUDIO_METRICS.radiusSm,
    alignItems: 'center',
    justifyContent: 'center'
  },
  previewWrap: { flex: 1 },
  webview: { flex: 1 },
  sourceScroll: { flex: 1 },
  sourceVerticalContent: { paddingVertical: STUDIO_SPACING.xl },
  sourceHorizontalContent: { paddingHorizontal: STUDIO_SPACING.xl },
  sourceLineRow: { flexDirection: 'row', alignItems: 'flex-start' },
  sourceLineNo: {
    minWidth: 36,
    paddingRight: STUDIO_SPACING.lg,
    textAlign: 'right',
    fontSize: 12,
    lineHeight: 19,
    fontVariant: ['tabular-nums']
  },
  sourceCode: { fontSize: 12.5, lineHeight: 19 }
});
