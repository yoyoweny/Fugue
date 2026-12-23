import { createRequire } from 'node:module';
import { describe, expect, it, vi } from 'vitest';
import {
  applySnapshotScenarioToStore,
  MobileStore,
  POCKET_DIRECT_NODE_ID,
  resolveSnapshotScenario,
  resolveSnapshotThemeOverride
} from './index';
import { resolveTopBarActionVisibility } from '../components/top-bar-model';
import { resolveWideComposerToolbarModel } from '../components/composer/wide-composer-model';
import {
  pickDefaultWorkbenchTab,
  resolveRightWorkbenchOpen
} from '../hooks/useAdaptiveWorkbenchState';
import { dispatchHardwareShortcutAction } from '../hooks/hardware-shortcut-model';
import {
  resolveAdaptiveDialogMetrics,
  resolveAdaptiveLayout
} from '../theme/adaptive-layout';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const withIosHardwareShortcuts = require('../../plugins/withIosHardwareShortcuts');
const requireMobile = createRequire(import.meta.url);
const xcode = requireMobile('xcode');

describe('v0.8.5 adaptive desktop workbench', () => {
  it('resolves phone (<768), medium split (768-1023), and wide 3-column breakpoints (>=1024)', () => {
    const phone = resolveAdaptiveLayout(390, 844);
    expect(phone.tier).toBe('phone');
    expect(phone.isSplitView).toBe(false);
    expect(phone.isWideWorkbench).toBe(false);
    expect(phone.rightWorkbenchMode).toBe('sheet');
    expect(phone.readingMaxWidth).toBe(740);
    expect(phone.showDesktopShortcutHints).toBe(false);

    const tier2 = resolveAdaptiveLayout(834, 1194, { leftSidebarOpen: true, rightWorkbenchOpen: false });
    expect(tier2.tier).toBe('medium_split');
    expect(tier2.isSplitView).toBe(true);
    expect(tier2.isWideWorkbench).toBe(false);
    expect(tier2.leftRailWidth).toBe(256);
    expect(tier2.rightWorkbenchMode).toBe('overlay');
    expect(tier2.rightWorkbenchWidth).toBe(420); // Math.round(834*0.52)=434 clamped to 420
    expect(tier2.readingMaxWidth).toBe(688);
    expect(tier2.stageHorizontalPadding).toBe(24);
    expect(tier2.showDesktopShortcutHints).toBe(false);

    // Narrow 3-col protection at 1032pt (13" iPad Portrait): 236 + 456 + 340 = 1032
    const narrow3Col = resolveAdaptiveLayout(1032, 1376, {
      leftSidebarOpen: true,
      rightWorkbenchOpen: true
    });
    expect(narrow3Col.tier).toBe('wide_workbench');
    expect(narrow3Col.leftRailWidth).toBe(236);
    expect(narrow3Col.rightWorkbenchWidth).toBe(340);
    expect(narrow3Col.centerStageWidth).toBe(456);
    expect(narrow3Col.rightWorkbenchMode).toBe('inline');
    expect(narrow3Col.showDesktopShortcutHints).toBe(true);

    // When right workbench is collapsed on 1024-1079pt, left rail uses 244pt
    const narrow2Col = resolveAdaptiveLayout(1032, 1376, {
      leftSidebarOpen: true,
      rightWorkbenchOpen: false
    });
    expect(narrow2Col.leftRailWidth).toBe(244);
    expect(narrow2Col.centerStageWidth).toBe(788);

    const tablet11Land = resolveAdaptiveLayout(1210, 834, {
      leftSidebarOpen: true,
      rightWorkbenchOpen: true
    });
    expect(tablet11Land.leftRailWidth).toBe(260);
    expect(tablet11Land.rightWorkbenchWidth).toBe(380);

    // 13" iPad Landscape (1376x1032): 260 + 696 + 420
    const tablet13Land = resolveAdaptiveLayout(1376, 1032, {
      leftSidebarOpen: true,
      rightWorkbenchOpen: true
    });
    expect(tablet13Land.leftRailWidth).toBe(260);
    expect(tablet13Land.rightWorkbenchWidth).toBe(420);
    expect(tablet13Land.centerStageWidth).toBe(696);
  });

  it('resolves Phone bottom sheet vs centered floating dialog sizes on >=768pt', () => {
    const phoneSheet = resolveAdaptiveDialogMetrics(390, 844, 'engine');
    expect(phoneSheet.isCenteredDialog).toBe(false);

    const engineDialog = resolveAdaptiveDialogMetrics(1376, 1032, 'engine');
    expect(engineDialog).toEqual({
      isCenteredDialog: true,
      maxWidth: 560,
      maxHeight: 680,
      borderRadius: 20
    });

    const settingsDialog = resolveAdaptiveDialogMetrics(1032, 1376, 'settings');
    expect(settingsDialog).toEqual({
      isCenteredDialog: true,
      maxWidth: 720,
      maxHeight: 760,
      borderRadius: 20
    });

    const compactDialog = resolveAdaptiveDialogMetrics(780, 620, 'settings');
    expect(compactDialog.maxWidth).toBe(716); // 780 - 64
    expect(compactDialog.maxHeight).toBe(540); // 620 - 80
  });

  it('enforces workbench visibility state machine across empty, deliverable, and manual close states', () => {
    // Cold empty auto-collapse in Tier 3
    expect(
      resolveRightWorkbenchOpen({
        isSplitView: true,
        isWideWorkbench: true,
        workbenchPref: 'auto',
        hasWorkbenchContent: false
      })
    ).toBe(false);

    // Tier 3 auto-opens when deliverables exist
    expect(
      resolveRightWorkbenchOpen({
        isSplitView: true,
        isWideWorkbench: true,
        workbenchPref: 'auto',
        hasWorkbenchContent: true
      })
    ).toBe(true);

    // Manual close stays closed even with deliverables until user re-opens
    expect(
      resolveRightWorkbenchOpen({
        isSplitView: true,
        isWideWorkbench: true,
        workbenchPref: 'closed',
        hasWorkbenchContent: true
      })
    ).toBe(false);

    // Tier 2 never auto-opens, opens only on explicit open preference
    expect(
      resolveRightWorkbenchOpen({
        isSplitView: true,
        isWideWorkbench: false,
        workbenchPref: 'auto',
        hasWorkbenchContent: true
      })
    ).toBe(false);
    expect(
      resolveRightWorkbenchOpen({
        isSplitView: true,
        isWideWorkbench: false,
        workbenchPref: 'open',
        hasWorkbenchContent: false
      })
    ).toBe(true);

    expect(pickDefaultWorkbenchTab({ diffsCount: 2, artifactsCount: 1, activityCount: 3 })).toBe('changes');
    expect(pickDefaultWorkbenchTab({ diffsCount: 0, artifactsCount: 1, activityCount: 3 })).toBe('canvas');
    expect(pickDefaultWorkbenchTab({ diffsCount: 0, artifactsCount: 0, activityCount: 3 })).toBe('activity');
  });

  it('deduplicates NewChatIcon strictly between LeftDrawer and TopBar on split views', () => {
    expect(resolveTopBarActionVisibility({ isSplitView: false, leftSidebarOpen: false })).toEqual({
      showMobileDrawerButton: true,
      showLeftSidebarToggle: false,
      showLeftNewChatButton: false,
      showRightNewChatButton: true,
      showRightWorkbenchToggle: false
    });

    // When left rail is open on iPad, TopBar must show ZERO NewChatIcon anywhere
    expect(resolveTopBarActionVisibility({ isSplitView: true, leftSidebarOpen: true })).toEqual({
      showMobileDrawerButton: false,
      showLeftSidebarToggle: true,
      showLeftNewChatButton: false,
      showRightNewChatButton: false,
      showRightWorkbenchToggle: true
    });

    // Only when left rail is collapsed does Left slot surface NewChatIcon; Right remains PanelRightIcon only
    expect(resolveTopBarActionVisibility({ isSplitView: true, leftSidebarOpen: false })).toEqual({
      showMobileDrawerButton: false,
      showLeftSidebarToggle: true,
      showLeftNewChatButton: true,
      showRightNewChatButton: false,
      showRightWorkbenchToggle: true
    });
  });

  it('gates WideComposerBar Reasoning Effort strictly on model supportsThinking and hides host chip if unpaired', () => {
    const store = new MobileStore({ platform: 'ios', autoReconnectRelay: false });
    // Default builtin direct model is deepseek-chat (supportsThinking: false)
    store.setActiveDirectModel('deepseek-chat');
    const nonThinkingModel = resolveWideComposerToolbarModel({
      store,
      snapshot: store.getSnapshot(),
      locale: 'en',
      viewportWidth: 1210
    });
    expect(nonThinkingModel.supportsThinking).toBe(false);
    expect(nonThinkingModel.pairedHostChip).toBeNull();
    expect(nonThinkingModel.showShortcutHint).toBe(true);

    // Switch to deepseek-reasoner (supportsThinking: true)
    store.setActiveDirectModel('deepseek-reasoner');
    const thinkingModel = resolveWideComposerToolbarModel({
      store,
      snapshot: store.getSnapshot(),
      locale: 'zh-CN',
      viewportWidth: 834
    });
    expect(thinkingModel.supportsThinking).toBe(true);
    expect(thinkingModel.showShortcutHint).toBe(false);
  });

  it('dispatches hardware keyboard shortcuts safely and never captures bare Enter', () => {
    const handlers = {
      onNewChat: vi.fn(),
      onToggleLeftSidebar: vi.fn(),
      onToggleRightWorkbench: vi.fn(),
      onOpenSettings: vi.fn(),
      onDismissTopModal: vi.fn(),
      onSendMessage: vi.fn()
    };

    expect(dispatchHardwareShortcutAction('new_chat', handlers)).toBe(true);
    expect(dispatchHardwareShortcutAction('toggle_left_sidebar', handlers)).toBe(true);
    expect(dispatchHardwareShortcutAction('toggle_right_workbench', handlers)).toBe(true);
    expect(dispatchHardwareShortcutAction('open_settings', handlers)).toBe(true);
    expect(dispatchHardwareShortcutAction('dismiss_top_modal', handlers)).toBe(true);
    expect(dispatchHardwareShortcutAction('send_message', handlers)).toBe(true);
    expect(dispatchHardwareShortcutAction('bare_enter', handlers)).toBe(false);
    expect(handlers.onNewChat).toHaveBeenCalledTimes(1);
    expect(handlers.onSendMessage).toHaveBeenCalledTimes(1);

    const objcSrc = withIosHardwareShortcuts.renderFugueKeyCommandsSource();
    expect(objcSrc).toContain('RCT_EXPORT_MODULE(FugueKeyCommands)');
    expect(objcSrc).toContain('"new_chat"');
    expect(objcSrc).toContain('"toggle_left_sidebar"');
    expect(objcSrc).toContain('"toggle_right_workbench"');
    expect(objcSrc).toContain('"open_settings"');
    expect(objcSrc).toContain('"dismiss_top_modal"');
    expect(objcSrc).toContain('"send_message"');
    // Uses non-deprecated iOS 13+ initializer when available
    expect(objcSrc).toContain('[UIKeyCommand commandWithTitle:');
    // Command+Return is registered; bare Return with flags 0 must never be present
    expect(objcSrc).toContain('@"input": @"\\r", @"flags": @(UIKeyModifierCommand)');
    expect(objcSrc).not.toContain('@"input": @"\\r", @"flags": @(0)');

    const headerSrc = withIosHardwareShortcuts.renderFugueKeyCommandsHeader();
    expect(headerSrc).toContain('@interface FugueKeyCommands : RCTEventEmitter');

    // Verify against a real xcode.project instance without PBXVariantGroup (reproduces Expo prebuild pbxproj)
    const proj = xcode.project('/dev/null');
    proj.hash = {
      project: {
        archiveVersion: '1',
        classes: {},
        objectVersion: '46',
        rootObject: '244000070000000000000001',
        objects: {
          PBXFileReference: {
            '244000010000000000000001': {
              isa: 'PBXFileReference',
              fileEncoding: 4,
              lastKnownFileType: 'sourcecode.c.objc',
              path: 'main.m',
              sourceTree: '"<group>"'
            },
            '244000010000000000000001_comment': 'main.m'
          },
          PBXBuildFile: {
            '244000020000000000000001': {
              isa: 'PBXBuildFile',
              fileRef: '244000010000000000000001'
            },
            '244000020000000000000001_comment': 'main.m in Sources'
          },
          PBXGroup: {
            '244000030000000000000001': {
              isa: 'PBXGroup',
              children: [{ value: '244000010000000000000001', comment: 'main.m' }],
              name: 'FugueGo',
              sourceTree: '"<group>"'
            },
            '244000030000000000000001_comment': 'FugueGo',
            '244000040000000000000001': {
              isa: 'PBXGroup',
              children: [{ value: '244000030000000000000001', comment: 'FugueGo' }],
              sourceTree: '"<group>"'
            }
          },
          PBXSourcesBuildPhase: {
            '244000050000000000000001': {
              isa: 'PBXSourcesBuildPhase',
              buildActionMask: 2147483647,
              files: [{ value: '244000020000000000000001', comment: 'main.m in Sources' }],
              runOnlyForDeploymentPostprocessing: 0
            },
            '244000050000000000000001_comment': 'Sources'
          },
          PBXNativeTarget: {
            '244000060000000000000001': {
              isa: 'PBXNativeTarget',
              buildPhases: [{ value: '244000050000000000000001', comment: 'Sources' }],
              buildRules: [],
              dependencies: [],
              name: 'FugueGo',
              productName: 'FugueGo',
              productType: '"com.apple.product-type.application"'
            },
            '244000060000000000000001_comment': 'FugueGo'
          },
          PBXProject: {
            '244000070000000000000001': {
              isa: 'PBXProject',
              attributes: {},
              compatibilityVersion: '"Xcode 12.0"',
              mainGroup: '244000040000000000000001',
              targets: [{ value: '244000060000000000000001', comment: 'FugueGo' }]
            },
            '244000070000000000000001_comment': 'Project object'
          }
        }
      }
    };
    expect(proj.hash.project.objects.PBXVariantGroup).toBeUndefined();

    withIosHardwareShortcuts.applyIosHardwareShortcutsXcodeProject(proj, 'FugueGo');
    const writtenOnce = proj.writeSync();
    expect(writtenOnce).toContain('FugueKeyCommands.h');
    expect(writtenOnce).toContain('FugueKeyCommands.m');

    const sourcesAfterFirst = proj.pbxSourcesBuildPhaseObj('244000060000000000000001').files.length;
    withIosHardwareShortcuts.applyIosHardwareShortcutsXcodeProject(proj, 'FugueGo');
    const sourcesAfterSecond = proj.pbxSourcesBuildPhaseObj('244000060000000000000001').files.length;
    expect(sourcesAfterSecond).toBe(sourcesAfterFirst);
  });

  it('gates snapshot scenarios strictly behind EXPO_PUBLIC_FUGUE_SNAPSHOT_SCENARIO and seeds clean offline fixtures', () => {
    expect(resolveSnapshotScenario({})).toBeNull();
    expect(resolveSnapshotScenario(undefined)).toBeNull();
    expect(resolveSnapshotScenario({ EXPO_PUBLIC_FUGUE_SNAPSHOT_SCENARIO: 'unknown' })).toBeNull();
    expect(resolveSnapshotThemeOverride({ EXPO_PUBLIC_FUGUE_SNAPSHOT_THEME: 'light' })).toBeNull();

    expect(resolveSnapshotScenario({ EXPO_PUBLIC_FUGUE_SNAPSHOT_SCENARIO: 'active_workbench' })).toBe(
      'active_workbench'
    );
    expect(resolveSnapshotScenario({ EXPO_PUBLIC_FUGUE_SNAPSHOT_SCENARIO: 'portrait_collapsed' })).toBe(
      'portrait_collapsed'
    );
    expect(
      resolveSnapshotThemeOverride({
        EXPO_PUBLIC_FUGUE_SNAPSHOT_SCENARIO: 'active_workbench',
        EXPO_PUBLIC_FUGUE_SNAPSHOT_THEME: 'light'
      })
    ).toBe('light');

    const store = new MobileStore({ platform: 'ios', autoReconnectRelay: false });
    const result = applySnapshotScenarioToStore(store, 'active_workbench', {
      EXPO_PUBLIC_FUGUE_SNAPSHOT_SCENARIO: 'active_workbench',
      EXPO_PUBLIC_FUGUE_SNAPSHOT_THEME: 'dark'
    });
    expect(result.initialWorkbenchTab).toBe('changes');
    const snap = store.getSnapshot();
    expect(snap.selectedNodeId).not.toBe(POCKET_DIRECT_NODE_ID);
    expect(snap.hostDevices[0]?.online).toBe(true);
    expect(snap.themePreference).toBe('dark');
    expect(Object.keys(snap.directCredentials)).toHaveLength(0);
    const cache = snap.hostWorkspaces[snap.selectedNodeId];
    expect(cache).toBeDefined();
    if (!cache || !cache.selectedAgentId) return;
    expect(cache.diffsByAgent[cache.selectedAgentId]?.length).toBeGreaterThan(0);
    expect(cache.artifactsByAgent[cache.selectedAgentId]?.length).toBeGreaterThan(0);

    // Seeded diff additions/deletions match rendered `+` / `-` lines 1:1 (+36 / -3)
    const seededDiffs = cache.diffsByAgent[cache.selectedAgentId] ?? [];
    const totalAdds = seededDiffs.reduce((sum, d) => sum + d.additions, 0);
    const totalDels = seededDiffs.reduce((sum, d) => sum + d.deletions, 0);
    const renderedAdds = seededDiffs.reduce(
      (sum, d) =>
        sum + d.diffPreview.split('\n').filter((l) => l.startsWith('+') && !l.startsWith('+++')).length,
      0
    );
    const renderedDels = seededDiffs.reduce(
      (sum, d) =>
        sum + d.diffPreview.split('\n').filter((l) => l.startsWith('-') && !l.startsWith('---')).length,
      0
    );
    expect(totalAdds).toBe(36);
    expect(totalDels).toBe(3);
    expect(renderedAdds).toBe(totalAdds);
    expect(renderedDels).toBe(totalDels);

    const portraitStore = new MobileStore({ platform: 'ios', autoReconnectRelay: false });
    const portraitUi = applySnapshotScenarioToStore(portraitStore, 'portrait_collapsed', {
      EXPO_PUBLIC_FUGUE_SNAPSHOT_SCENARIO: 'portrait_collapsed',
      EXPO_PUBLIC_FUGUE_SNAPSHOT_THEME: 'light'
    });
    expect(portraitUi.initialLeftSidebarOpen).toBe(false);
    expect(portraitUi.initialWorkbenchPref).toBe('closed');
    expect(portraitUi.forceWorkbenchOpen).toBe(false);
    expect(portraitStore.getSnapshot().themePreference).toBe('light');
  });
});
