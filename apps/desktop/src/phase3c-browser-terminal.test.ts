import { createElement, isValidElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ILink } from '@xterm/xterm';
import {
  BrowserPane,
  extractBrowserTabTitle,
  normalizeBrowserUrl,
  type BrowserAnnotationPayload,
  type BrowserAnnotationRect,
  type BrowserPaneProps
} from './components/BrowserPane';
import { TerminalPane, type TerminalPaneProps } from './components/TerminalPane';
import { BrowserAnnotationOverlay } from './components/browser/BrowserAnnotationOverlay';
import {
  FALLBACK_ANNOTATION_PNG_BASE64,
  FALLBACK_ANNOTATION_PNG_DATA_URL,
  buildBrowserAnnotationPayload,
  cropImageDataUrlToPng,
  formatBrowserAnnotationText,
  isValidAnnotationRect,
  normalizeAnnotationRect
} from './components/browser/annotation-helpers';
import { buildAnnotationFileName } from './components/browser/url-helpers';
import {
  clearCachedFreezeFrame,
  setCachedFreezeFrame
} from './components/browser/useFreezeFrame';
import {
  TerminalFallbackLineRow,
  TerminalFallbackView,
  type TerminalFallbackLine
} from './components/terminal/TerminalFallbackView';
import { TerminalHeaderBar } from './components/terminal/TerminalHeaderBar';
import {
  createTerminalPathLinkProvider,
  extractFileLineMatches,
  normalizeTerminalFilePath,
  splitTerminalLineIntoSegments
} from './components/terminal/path-link-parser';
import { formatCwdShort } from './components/terminal/theme';

const SAMPLE_FREEZE_DATA_URL = FALLBACK_ANNOTATION_PNG_DATA_URL;
const FORBIDDEN_ENGINEERING_TERMS = ['Daemon', 'Harness', 'Worktree', 'Bridge'];
const FORBIDDEN_BLACKOUT_PHRASES = [
  '临时隐藏原生视图',
  'Native view temporarily hidden',
  'bg-black'
];

function findElementsByTestId(node: ReactNode, testId: string): ReactElement<Record<string, unknown>>[] {
  const results: ReactElement<Record<string, unknown>>[] = [];
  const visit = (current: ReactNode): void => {
    if (Array.isArray(current)) {
      for (const child of current) {
        visit(child);
      }
      return;
    }
    if (!isValidElement(current)) {
      return;
    }
    const props = current.props as Record<string, unknown>;
    if (props['data-testid'] === testId) {
      results.push(current as ReactElement<Record<string, unknown>>);
    }
    if ('children' in props) {
      visit(props.children as ReactNode);
    }
  };
  visit(node);
  return results;
}

afterEach(() => {
  clearCachedFreezeFrame();
});

describe('Phase 3C BrowserPane — Zero-Blackout Freeze-Frame & Toolbar', () => {
  it('normalizes URLs, extracts concise tab titles, and builds safe annotation filenames', () => {
    expect(normalizeBrowserUrl('3000')).toBe('http://localhost:3000/');
    expect(normalizeBrowserUrl('localhost:5173/dashboard')).toBe(
      'http://localhost:5173/dashboard'
    );
    expect(normalizeBrowserUrl('198.51.100.12:8080/preview')).toBe(
      'https://198.51.100.12:8080/preview'
    );
    expect(normalizeBrowserUrl('javascript:alert(1)')).toBeNull();
    expect(extractBrowserTabTitle('https://www.example.com:8443/docs')).toBe('example.com:8443');
    expect(buildAnnotationFileName('http://localhost:5173/settings')).toBe(
      'browser-annotation-localhost-5173.png'
    );
  });

  it('renders full-bleed freeze-frame image when occluded=true or resizing=true without black screen', () => {
    setCachedFreezeFrame('tab-occluded', SAMPLE_FREEZE_DATA_URL);

    const baseProps: BrowserPaneProps = {
      locale: 'zh-CN',
      tabId: 'tab-occluded',
      url: 'http://localhost:5173/workbench',
      active: true,
      occluded: true,
      resizing: false,
      onUrlChange: vi.fn(),
      onAttachAnnotation: vi.fn()
    };

    const occludedHtml = renderToStaticMarkup(createElement(BrowserPane, baseProps));
    expect(occludedHtml).toContain('data-testid="browser-freeze-frame"');
    expect(occludedHtml).toContain(SAMPLE_FREEZE_DATA_URL);
    expect(occludedHtml).toContain('data-testid="browser-annotate-btn"');
    expect(occludedHtml).toContain('框选批注');

    const resizingHtml = renderToStaticMarkup(
      createElement(BrowserPane, { ...baseProps, occluded: false, resizing: true })
    );
    expect(resizingHtml).toContain('data-testid="browser-freeze-frame"');
    expect(resizingHtml).toContain(SAMPLE_FREEZE_DATA_URL);

    for (const forbidden of [...FORBIDDEN_BLACKOUT_PHRASES, ...FORBIDDEN_ENGINEERING_TERMS]) {
      expect(occludedHtml).not.toContain(forbidden);
      expect(resizingHtml).not.toContain(forbidden);
    }
  });

  it('renders calm surface placeholder (never a black box or hidden-view copy) before first capture', () => {
    const html = renderToStaticMarkup(
      createElement(BrowserPane, {
        locale: 'en',
        tabId: 'tab-cold',
        url: 'http://198.51.100.25:3000',
        active: true,
        occluded: true,
        resizing: false,
        onUrlChange: vi.fn()
      })
    );

    expect(html).toContain('data-testid="browser-freeze-frame-placeholder"');
    expect(html).toContain('--surface-panel');
    expect(html).toContain('data-testid="browser-annotate-btn"');
    expect(html).toContain('Annotate');
    for (const forbidden of [...FORBIDDEN_BLACKOUT_PHRASES, ...FORBIDDEN_ENGINEERING_TERMS]) {
      expect(html).not.toContain(forbidden);
    }
  });
});

describe('Phase 3C Browser Region Annotation Helpers & Overlay', () => {
  it('normalizes reverse drags and clamps rects cleanly within viewport bounds', () => {
    const rect: BrowserAnnotationRect = normalizeAnnotationRect(420.6, 310.2, 80.4, 90.8, {
      width: 400,
      height: 300
    });
    expect(rect).toEqual({ x: 80, y: 91, width: 320, height: 209 });
    expect(isValidAnnotationRect(rect)).toBe(true);
    expect(isValidAnnotationRect(normalizeAnnotationRect(10, 10, 15, 14))).toBe(false);
  });

  it('builds structured ChatImageAttachment payload with URL, note, and valid PNG base64', async () => {
    const rect: BrowserAnnotationRect = { x: 48, y: 96, width: 320, height: 180 };
    const cropped = await cropImageDataUrlToPng(SAMPLE_FREEZE_DATA_URL, rect, {
      width: 1280,
      height: 800
    });
    expect(cropped.dataBase64).toBe(FALLBACK_ANNOTATION_PNG_BASE64);
    expect(cropped.width).toBe(320);
    expect(cropped.height).toBe(180);

    const payload: BrowserAnnotationPayload = buildBrowserAnnotationPayload({
      url: 'http://localhost:5173/billing',
      note: '按钮间距偏挤，需要对齐左侧基线',
      rect,
      locale: 'zh-CN',
      croppedImage: cropped,
      attachmentId: 'ann-fixed-1'
    });

    expect(payload.url).toBe('http://localhost:5173/billing');
    expect(payload.note).toBe('按钮间距偏挤，需要对齐左侧基线');
    expect(payload.rect).toEqual(rect);
    expect(payload.image).toEqual({
      id: 'ann-fixed-1',
      mimeType: 'image/png',
      dataBase64: FALLBACK_ANNOTATION_PNG_BASE64,
      fileName: 'browser-annotation-localhost-5173.png',
      width: 320,
      height: 180
    });
    expect(payload.formattedText).toContain('http://localhost:5173/billing');
    expect(payload.formattedText).toContain('按钮间距偏挤，需要对齐左侧基线');
    expect(payload.formattedText).toContain('320×180');

    const enText = formatBrowserAnnotationText({
      url: 'http://198.51.100.40:4173/settings',
      note: 'Align header icon',
      rect,
      locale: 'en'
    });
    expect(enText).toContain('http://198.51.100.40:4173/settings');
    expect(enText).toContain('Align header icon');
  });

  it('renders BrowserAnnotationOverlay with drag-hint, note input, Attach to Chat, and Cancel controls', () => {
    const zhHtml = renderToStaticMarkup(
      createElement(BrowserAnnotationOverlay, {
        locale: 'zh-CN',
        url: 'http://localhost:5173/app',
        snapshotDataUrl: SAMPLE_FREEZE_DATA_URL,
        initialRect: { x: 24, y: 36, width: 240, height: 140 },
        onCancel: vi.fn(),
        onAttach: vi.fn()
      })
    );

    expect(zhHtml).toContain('data-testid="browser-annotation-overlay"');
    expect(zhHtml).toContain('data-testid="browser-freeze-frame"');
    expect(zhHtml).toContain('data-testid="browser-annotation-hint"');
    expect(zhHtml).toContain('data-testid="browser-annotation-selection"');
    expect(zhHtml).toContain('240×140');
    expect(zhHtml).toContain('data-testid="browser-annotation-composer"');
    expect(zhHtml).toContain('data-testid="browser-annotation-note-input"');
    expect(zhHtml).toContain('data-action="attach-annotation"');
    expect(zhHtml).toContain('附到对话');
    expect(zhHtml).toContain('data-action="cancel-annotation"');
    expect(zhHtml).toContain('取消');

    const enHtml = renderToStaticMarkup(
      createElement(BrowserAnnotationOverlay, {
        locale: 'en',
        url: 'http://198.51.100.40:3000/',
        snapshotDataUrl: null,
        onCancel: vi.fn(),
        onAttach: vi.fn()
      })
    );
    expect(enHtml).toContain('Attach to Chat');
    expect(enHtml).toContain('Cancel');
    expect(enHtml).toContain('data-testid="browser-annotation-fallback-backdrop"');
    for (const forbidden of [...FORBIDDEN_BLACKOUT_PHRASES, ...FORBIDDEN_ENGINEERING_TERMS]) {
      expect(zhHtml).not.toContain(forbidden);
      expect(enHtml).not.toContain(forbidden);
    }
  });
});

describe('Phase 3C Terminal path:line Link Parser & xterm Link Provider', () => {
  it('parses TS, Vite, Node, Python, and absolute paths while rejecting URLs and timestamps', () => {
    const tsMatches = extractFileLineMatches('error TS2322 at src/App.tsx:42:7');
    expect(tsMatches).toHaveLength(1);
    expect(tsMatches[0]).toMatchObject({
      rawText: 'src/App.tsx:42:7',
      rawPath: 'src/App.tsx',
      line: 42,
      column: 7
    });

    const parenMatches = extractFileLineMatches(
      'apps/desktop/src/Stage.tsx(143,68): error TS2345: Type mismatch'
    );
    expect(parenMatches).toHaveLength(1);
    expect(parenMatches[0]).toMatchObject({
      rawText: 'apps/desktop/src/Stage.tsx(143,68)',
      rawPath: 'apps/desktop/src/Stage.tsx',
      line: 143,
      column: 68
    });

    const absMatches = extractFileLineMatches(
      '    at bootstrap (/workspace/app/src/index.ts:19)'
    );
    expect(absMatches).toHaveLength(1);
    expect(absMatches[0]).toMatchObject({
      rawText: '/workspace/app/src/index.ts:19',
      rawPath: '/workspace/app/src/index.ts',
      line: 19
    });
    expect(normalizeTerminalFilePath(absMatches[0]!.rawPath, '/workspace/app')).toBe('src/index.ts');
    expect(normalizeTerminalFilePath('/workspace/app/src/index.ts', '/workspace/app/')).toBe(
      'src/index.ts'
    );
    expect(normalizeTerminalFilePath('./packages/core/src/index.ts', '/workspace/app')).toBe(
      'packages/core/src/index.ts'
    );
    expect(normalizeTerminalFilePath('file:///workspace/app/src/index.ts', '/workspace/app')).toBe(
      'src/index.ts'
    );

    const pyMatches = extractFileLineMatches('  File "src/main.py", line 88, in execute');
    expect(pyMatches).toHaveLength(1);
    expect(pyMatches[0]).toMatchObject({
      rawText: 'File "src/main.py", line 88',
      rawPath: 'src/main.py',
      line: 88
    });

    const multiMatches = extractFileLineMatches('Compare src/a.ts:10 with src/b.ts:20');
    expect(multiMatches.map((m) => `${m.rawPath}:${m.line}`)).toEqual([
      'src/a.ts:10',
      'src/b.ts:20'
    ]);

    // Must reject URLs, RFC-5737 host:port, timestamps, Node internals, and line 0.
    expect(extractFileLineMatches('Visit https://example.com:8080/path for docs')).toEqual([]);
    expect(extractFileLineMatches('Server listening at http://198.51.100.10:3000/api')).toEqual([]);
    expect(extractFileLineMatches('Dev server ready on http://localhost:5173')).toEqual([]);
    expect(extractFileLineMatches('Bind localhost:3000 and 198.51.100.12:8080')).toEqual([]);
    expect(extractFileLineMatches('[08:30:12] INFO completed at 12:34:56')).toEqual([]);
    expect(extractFileLineMatches('at node:internal/modules/cjs/loader:1143:15')).toEqual([]);
    expect(extractFileLineMatches('src/App.tsx:0')).toEqual([]);
  });

  it('requires Cmd/Ctrl+Click in xterm link provider and computes 1-based inclusive ranges', () => {
    const onOpen = vi.fn();
    const onHover = vi.fn();
    const lineText = '  FAIL /workspace/app/src/index.ts:19';

    const provider = createTerminalPathLinkProvider(
      {
        buffer: {
          active: {
            getLine(y: number) {
              return y === 4 ? { translateToString: () => lineText } : undefined;
            }
          }
        }
      },
      '/workspace/app',
      onOpen,
      onHover
    );

    let provided: ILink[] | undefined;
    provider.provideLinks(5, (links) => {
      provided = links;
    });

    expect(provided).toHaveLength(1);
    const link = provided![0]!;
    expect(link.text).toBe('/workspace/app/src/index.ts:19');
    expect(link.range).toEqual({
      start: { x: 8, y: 5 },
      end: { x: 37, y: 5 }
    });
    expect(link.decorations).toEqual({ pointerCursor: true, underline: true });

    // Plain click without Cmd/Ctrl must be ignored.
    const preventDefaultPlain = vi.fn();
    link.activate(
      { metaKey: false, ctrlKey: false, preventDefault: preventDefaultPlain } as unknown as MouseEvent,
      link.text
    );
    expect(onOpen).not.toHaveBeenCalled();
    expect(preventDefaultPlain).not.toHaveBeenCalled();

    // Cmd+Click opens normalized workspace-relative path at line 19.
    const preventDefaultMeta = vi.fn();
    link.activate(
      { metaKey: true, ctrlKey: false, preventDefault: preventDefaultMeta } as unknown as MouseEvent,
      link.text
    );
    expect(preventDefaultMeta).toHaveBeenCalledTimes(1);
    expect(onOpen).toHaveBeenCalledWith('src/index.ts', 19);

    // Ctrl+Click also opens file at line 19 (Windows / Linux).
    const preventDefaultCtrl = vi.fn();
    link.activate(
      { metaKey: false, ctrlKey: true, preventDefault: preventDefaultCtrl } as unknown as MouseEvent,
      link.text
    );
    expect(preventDefaultCtrl).toHaveBeenCalledTimes(1);
    expect(onOpen).toHaveBeenCalledTimes(2);

    link.hover?.({} as MouseEvent, link.text);
    expect(onHover).toHaveBeenCalledWith('src/index.ts:19');
    link.leave?.({} as MouseEvent, link.text);
    expect(onHover).toHaveBeenCalledWith(null);
  });
});

describe('Phase 3C TerminalPane, TerminalHeaderBar & Fallback Path Links', () => {
  it('renders TerminalPane and TerminalHeaderBar with Clear button, cwd, and status indicator', () => {
    expect(formatCwdShort('/workspace/fugue-app/')).toBe('fugue-app');

    const props: TerminalPaneProps = {
      locale: 'zh-CN',
      sessionId: 'pty-tab-1',
      cwd: '/workspace/fugue-app',
      active: true,
      isResizing: false,
      onOpenFileAtLine: vi.fn()
    };

    const html = renderToStaticMarkup(createElement(TerminalPane, props));
    expect(html).toContain('data-testid="terminal-header-bar"');
    expect(html).toContain('data-testid="terminal-status-dot"');
    expect(html).toContain('data-state="live"');
    expect(html).toContain('fugue-app');
    expect(html).toContain('data-testid="terminal-clear-btn"');
    expect(html).toContain('清空');
    expect(html).toContain('data-testid="terminal-restart-btn"');
    expect(html).toContain('data-testid="terminal-fallback-view"');

    for (const forbidden of FORBIDDEN_ENGINEERING_TERMS) {
      expect(html).not.toContain(forbidden);
    }

    const onClear = vi.fn();
    const onRestart = vi.fn();
    const headerTree = TerminalHeaderBar({
      locale: 'en',
      cwd: '/workspace/fugue-app',
      exitedCode: 1,
      onClear,
      onRestart
    });

    const clearButtons = findElementsByTestId(headerTree, 'terminal-clear-btn');
    const restartButtons = findElementsByTestId(headerTree, 'terminal-restart-btn');
    expect(clearButtons).toHaveLength(1);
    expect(restartButtons).toHaveLength(1);
    (clearButtons[0]!.props.onClick as () => void)();
    (restartButtons[0]!.props.onClick as () => void)();
    expect(onClear).toHaveBeenCalledTimes(1);
    expect(onRestart).toHaveBeenCalledTimes(1);

    const exitedHtml = renderToStaticMarkup(headerTree);
    expect(exitedHtml).toContain('data-state="error"');
    expect(exitedHtml).toContain('Clear');
    expect(exitedHtml).toContain('Restart');
  });

  it('renders clickable path:line tokens in TerminalFallbackView and invokes onOpenFileAtLine', () => {
    const diagnosticLine: TerminalFallbackLine = {
      id: 'err-1',
      tone: 'stderr',
      text: 'TypeError in /workspace/app/src/index.ts:19 and File "src/main.py", line 88'
    };

    const segments = splitTerminalLineIntoSegments(diagnosticLine.text, '/workspace/app');
    expect(segments.filter((s) => s.kind === 'link')).toEqual([
      {
        kind: 'link',
        text: '/workspace/app/src/index.ts:19',
        filePath: 'src/index.ts',
        rawPath: '/workspace/app/src/index.ts',
        line: 19
      },
      {
        kind: 'link',
        text: 'File "src/main.py", line 88',
        filePath: 'src/main.py',
        rawPath: 'src/main.py',
        line: 88
      }
    ]);

    const onOpenFileAtLine = vi.fn();
    const fallbackHtml = renderToStaticMarkup(
      createElement(TerminalFallbackView, {
        locale: 'en',
        cwd: '/workspace/app',
        clearNonce: 0,
        initialLines: [diagnosticLine],
        onOpenFileAtLine
      })
    );
    expect(fallbackHtml).toContain('data-testid="terminal-path-link"');
    expect(fallbackHtml).toContain('data-file-path="src/index.ts"');
    expect(fallbackHtml).toContain('data-file-line="19"');
    expect(fallbackHtml).toContain('data-file-path="src/main.py"');
    expect(fallbackHtml).toContain('data-file-line="88"');

    const rowTree = TerminalFallbackLineRow({
      entry: diagnosticLine,
      cwd: '/workspace/app',
      onOpenFileAtLine
    });
    const links = findElementsByTestId(rowTree, 'terminal-path-link');
    expect(links).toHaveLength(2);

    const stopPropagation = vi.fn();
    (links[0]!.props.onClick as (e: { stopPropagation: () => void }) => void)({ stopPropagation });
    (links[1]!.props.onClick as (e: { stopPropagation: () => void }) => void)({ stopPropagation });

    expect(stopPropagation).toHaveBeenCalledTimes(2);
    expect(onOpenFileAtLine).toHaveBeenNthCalledWith(1, 'src/index.ts', 19);
    expect(onOpenFileAtLine).toHaveBeenNthCalledWith(2, 'src/main.py', 88);
  });
});
