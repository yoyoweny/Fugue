import React, { useMemo, useState } from 'react';
import { View } from 'react-native';
import type { MobileStrings } from '../i18n/mobile-i18n';
import type { StudioPalette, StudioTypographyScale } from '../theme/monochrome-studio';
import {
  parseMarkdownAst,
  parseMarkdownAstCached,
  type MarkdownTableNode
} from '../utils/markdown-ast';
import { MarkdownBlockList } from './markdown/MarkdownBlockList';
import { FullscreenCodeModal } from './markdown/FullscreenCodeModal';
import { MarkdownTableModal } from './markdown/MarkdownTableModal';
import {
  markdownStyles as styles,
  type ExpandedCodeModalState
} from './markdown/markdown-styles';

export interface RichMarkdownProps {
  text: string;
  palette: StudioPalette;
  typography: StudioTypographyScale;
  t: MobileStrings;
  hapticsEnabled: boolean;
  textColorOverride?: string;
}

function RichMarkdownComponent({
  text,
  palette,
  typography,
  t,
  hapticsEnabled,
  textColorOverride
}: RichMarkdownProps) {
  const [expandedCode, setExpandedCode] = useState<ExpandedCodeModalState | null>(null);
  const [expandedTable, setExpandedTable] = useState<MarkdownTableNode | null>(null);

  const { blocks, blockKeys } = useMemo(() => {
    if (typeof parseMarkdownAstCached === 'function') {
      return parseMarkdownAstCached(text);
    }
    const fallbackBlocks = parseMarkdownAst(text);
    return {
      blocks: fallbackBlocks,
      blockKeys: fallbackBlocks.map((b, i) => `${b.type}-${i}`)
    };
  }, [text]);

  if (blocks.length === 0) {
    return null;
  }

  const baseInk = textColorOverride ?? palette.inkPrimary;

  return (
    <View style={styles.container}>
      <MarkdownBlockList
        blocks={blocks}
        blockKeys={blockKeys}
        baseInk={baseInk}
        palette={palette}
        typography={typography}
        t={t}
        hapticsEnabled={hapticsEnabled}
        onExpandCode={setExpandedCode}
        onExpandTable={setExpandedTable}
      />
      <FullscreenCodeModal
        modalState={expandedCode}
        palette={palette}
        typography={typography}
        t={t}
        hapticsEnabled={hapticsEnabled}
        onClose={() => setExpandedCode(null)}
      />
      <MarkdownTableModal
        tableNode={expandedTable}
        palette={palette}
        typography={typography}
        t={t}
        hapticsEnabled={hapticsEnabled}
        onClose={() => setExpandedTable(null)}
      />
    </View>
  );
}

export const RichMarkdown = React.memo(RichMarkdownComponent);
