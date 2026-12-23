import { useMemo } from 'react';
import { getMessages } from '../i18n';
import { ArtifactPreviewPane } from './ArtifactPreviewPane';
import { BrowserPane, extractBrowserTabTitle } from './BrowserPane';
import { HarnessInspectorDrawer } from './HarnessInspectorDrawer';
import { SwarmCockpit } from './SwarmCockpit';
import { TerminalPane } from './TerminalPane';
import { DiffReviewPane } from './workbench/DiffReviewPane';
import { FileExplorerPane } from './workbench/FileExplorerPane';
import { WorkbenchHeaderBar } from './workbench/WorkbenchHeaderBar';
import { WorkbenchLauncherPane } from './workbench/WorkbenchLauncherPane';
import { WorkbenchSubChatPane } from './workbench/WorkbenchSubChatPane';
import { WorkbenchTabContextMenu } from './workbench/WorkbenchTabContextMenu';
import { useWorkbenchDrawerController } from './workbench/useWorkbenchDrawerController';
import { useWorkbenchResize } from './workbench/useWorkbenchResize';
import type {
  RightWorkbenchDrawerProps,
  RightWorkbenchSideChatTurn,
  RightWorkbenchTabId
} from './workbench/types';
import { MAX_PANEL_WIDTH, MIN_PANEL_WIDTH, computeDiffTotals } from './workbench/workbench-utils';

export type {
  RightWorkbenchDrawerProps,
  RightWorkbenchSideChatTurn,
  RightWorkbenchTabId
};

export function RightWorkbenchDrawer(props: RightWorkbenchDrawerProps) {
  const {
    locale,
    agentId,
    isProjectAgent,
    projectName,
    workspaceRoot,
    tabs,
    onSelectTabId,
    onOpenTab,
    onUpdateTab,
    width,
    sidebarOpen,
    occluded = false,
    onPreviewWidthChange,
    onWidthChange,
    onResizingChange,
    onClose,
    swarmSession,
    swarmWorkerMessagesByAgent,
    onRefreshSwarm,
    onStopSwarm,
    onLoadSwarmWorkerMessages,
    gitDiff,
    onDiscardGitFile,
    onCommitGitChanges,
    onGenerateCommitMessage,
    onSendDiffCommentsToAgent,
    onRequestArtifactTweak,
    diffUndoToast,
    onRevertDiffHunk,
    onUndoLastDiffRevert,
    onDismissDiffUndoToast,
    onAttachBrowserAnnotation,
    developerDiagnosticsEnabled,
    labsSwarmEnabled,
    fileTree,
    onRunCommand,
    sideChatMessages,
    sideChatBusy,
    onSendSideChat,
    onClearSideChat,
    onInsertToMain,
    onOpenCitation,
    turns,
    selectedTurnId,
    compactions,
    activeModel,
    onSelectTurn
  } = props;

  const m = getMessages(locale);
  const zh = locale === 'zh-CN';

  const {
    dragging,
    drawerAnimating,
    handleResizePointerDown,
    handleResizeKeyDown,
    resetWidthToDefault
  } = useWorkbenchResize({
    width,
    sidebarOpen,
    onPreviewWidthChange,
    onWidthChange,
    onResizingChange
  });

  const ctrl = useWorkbenchDrawerController(props);
  const diffTotals = useMemo(() => computeDiffTotals(gitDiff), [gitDiff]);
  const terminalTabs = useMemo(() => tabs.filter((t) => t.kind === 'terminal'), [tabs]);
  const browserTabs = useMemo(() => tabs.filter((t) => t.kind === 'browser'), [tabs]);

  return (
    <>
      <div aria-hidden="true" onClick={onClose} className="fg-workbench-overlay-backdrop" />
      <aside
        aria-label={isProjectAgent ? m.rightPanel.workbenchToggle : m.rightPanel.panelToggle}
        className="fg-panel-reveal fg-workbench-contain fg-right-workbench relative flex h-full min-h-0 w-full flex-col overflow-hidden border-l border-[var(--edge-whisper)] bg-[var(--surface-workbench)]"
      >
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label={m.rightPanel.resizeHandleLabel}
          aria-valuemin={MIN_PANEL_WIDTH}
          aria-valuemax={MAX_PANEL_WIDTH}
          aria-valuenow={Math.round(width)}
          tabIndex={0}
          onPointerDown={handleResizePointerDown}
          onKeyDown={handleResizeKeyDown}
          onDoubleClick={resetWidthToDefault}
          className="group absolute inset-y-0 -left-[4px] z-20 flex w-[8px] cursor-col-resize items-stretch justify-center focus:outline-none"
        >
          <span
            aria-hidden="true"
            className={`w-[2px] transition-colors ${
              dragging
                ? 'bg-[var(--accent-ink)]'
                : 'bg-transparent group-hover:bg-[var(--edge-subtle)] group-focus-visible:bg-[var(--accent-ink)]'
            }`}
          />
        </div>

        <WorkbenchHeaderBar
          locale={locale}
          isProjectAgent={isProjectAgent}
          projectName={projectName}
          tabs={tabs}
          activeTab={ctrl.activeTab}
          activeKind={ctrl.activeKind}
          diffTotals={diffTotals}
          swarmSession={swarmSession}
          labsSwarmEnabled={labsSwarmEnabled}
          developerDiagnosticsEnabled={developerDiagnosticsEnabled}
          sideChatMessageCount={sideChatMessages.length}
          onSelectPrimaryKind={ctrl.handleSelectPrimaryKind}
          onSelectDynamicKind={ctrl.handleSelectDynamicKind}
          onSelectTabId={onSelectTabId}
          onCloseTabInstance={ctrl.handleCloseTabInstance}
          onTabContextMenu={ctrl.handleTabContextMenu}
          onCreateNewTabForContext={ctrl.handleCreateNewTabForContext}
          onClearSideChat={onClearSideChat}
          onCloseDrawer={onClose}
        />

        {ctrl.activeKind === 'new-tab' && (
          <WorkbenchLauncherPane
            locale={locale}
            agentId={agentId}
            isProjectAgent={isProjectAgent}
            projectName={projectName}
            fileTree={fileTree}
            omniboxQuery={ctrl.omniboxQuery}
            moreMenuOpen={ctrl.moreMenuOpen}
            swarmSession={swarmSession}
            labsSwarmEnabled={labsSwarmEnabled}
            developerDiagnosticsEnabled={developerDiagnosticsEnabled}
            onChangeOmniboxQuery={ctrl.setOmniboxQuery}
            onSetMoreMenuOpen={ctrl.setMoreMenuOpen}
            onMorphOrOpenTab={ctrl.morphOrOpenTab}
          />
        )}

        {ctrl.activeKind === 'files' && (
          <FileExplorerPane
            locale={locale}
            projectName={projectName}
            width={width}
            activeTabId={ctrl.activeTab?.id}
            activeFilePath={ctrl.activeFilePath}
            scrollLine={ctrl.activeTab?.scrollLine}
            activeFileEntry={ctrl.activeFileEntry}
            fileTree={fileTree}
            gitDiff={gitDiff}
            treeLoading={ctrl.treeLoading}
            copiedKey={ctrl.copiedKey}
            onCopyWithFeedback={ctrl.copyWithFeedback}
            onReloadFile={(relPath) => void ctrl.loadFileIntoCache(relPath, true)}
            onRefreshTree={() => void ctrl.handleRefreshTree()}
            onOpenFileFromTree={ctrl.handleOpenFileFromTree}
            onSendPathToChat={props.onSendFilePathToChat}
            onSaveScrollLine={(tabId, nextLine) => onUpdateTab(tabId, { scrollLine: nextLine })}
            onOpenCitation={onOpenCitation}
          />
        )}

        {/* Persistent Mounted PTY Terminal Panes (Hidden via CSS when Inactive) */}
        {terminalTabs.map((tab) => {
          const isCurrent = tab.id === ctrl.activeTab?.id;
          return (
            <div
              key={tab.id}
              className={isCurrent ? 'flex min-h-0 flex-1 flex-col overflow-hidden' : 'hidden'}
            >
              <TerminalPane
                locale={locale}
                sessionId={tab.ptySessionId ?? `pty-${tab.id}`}
                cwd={workspaceRoot ?? '.'}
                active={isCurrent}
                isResizing={dragging}
                onRunFallbackCommand={onRunCommand}
                onOpenFileAtLine={(filePath, line) => {
                  onOpenTab({ kind: 'files', filePath, scrollLine: line, reuseSingleton: false });
                  void ctrl.loadFileIntoCache(filePath);
                }}
              />
            </div>
          );
        })}

        {/* Persistent Mounted Native Browser Panes (Hidden via CSS when Inactive) */}
        {browserTabs.map((tab) => {
          const isCurrent = tab.id === ctrl.activeTab?.id;
          return (
            <div
              key={tab.id}
              className={isCurrent ? 'flex min-h-0 flex-1 flex-col overflow-hidden' : 'hidden'}
            >
              <BrowserPane
                locale={locale}
                tabId={tab.id}
                url={tab.url}
                active={isCurrent}
                occluded={Boolean(
                  occluded || ctrl.moreMenuOpen || ctrl.fallbackContextMenu || drawerAnimating
                )}
                resizing={dragging}
                reloadSignal={ctrl.browserReloadNonceById[tab.id]}
                onUrlChange={(nextUrl, nextTitle) => {
                  onUpdateTab(tab.id, {
                    url: nextUrl,
                    title: nextTitle ?? extractBrowserTabTitle(nextUrl)
                  });
                }}
                onAttachAnnotation={(payload) => {
                  if (onAttachBrowserAnnotation) {
                    onAttachBrowserAnnotation(payload);
                  } else {
                    onInsertToMain(payload.formattedText);
                  }
                }}
              />
            </div>
          );
        })}

        {ctrl.activeKind === 'artifact' && ctrl.activeTab && (
          <ArtifactPreviewPane
            locale={locale}
            title={ctrl.activeTab.title || (zh ? '画布预览' : 'Artifact')}
            lang={ctrl.activeTab.artifactLang ?? 'html'}
            code={ctrl.activeTab.artifactCode ?? ''}
            onRequestTweak={(instruction) => {
              const langLabel = ctrl.activeTab?.artifactLang ?? 'html';
              const formatted = zh
                ? `请基于当前画布预览「${ctrl.activeTab?.title || langLabel}」（${langLabel.toUpperCase()}）进行修改：${instruction}`
                : `Please revise the current "${ctrl.activeTab?.title || langLabel}" (${langLabel.toUpperCase()}) artifact: ${instruction}`;
              if (onRequestArtifactTweak) {
                void Promise.resolve(onRequestArtifactTweak(formatted)).catch(() => undefined);
              } else {
                onInsertToMain(formatted);
              }
            }}
          />
        )}

        {ctrl.activeKind === 'diff' && (
          <DiffReviewPane
            locale={locale}
            agentId={agentId}
            width={width}
            gitDiff={gitDiff}
            diffLoading={ctrl.diffLoading}
            diffUndoToast={diffUndoToast}
            onRefreshDiff={ctrl.handleRefreshDiff}
            onRevertDiffHunk={onRevertDiffHunk}
            onUndoLastDiffRevert={onUndoLastDiffRevert}
            onDismissDiffUndoToast={onDismissDiffUndoToast}
            onDiscardGitFile={onDiscardGitFile}
            onCommitGitChanges={onCommitGitChanges}
            onGenerateCommitMessage={onGenerateCommitMessage}
            onSendDiffCommentsToAgent={onSendDiffCommentsToAgent}
            onInsertToMain={onInsertToMain}
          />
        )}

        {ctrl.activeKind === 'subchat' && (
          <WorkbenchSubChatPane
            locale={locale}
            agentId={agentId}
            messages={sideChatMessages}
            busy={sideChatBusy}
            onSendSideChat={onSendSideChat}
            onInsertToMain={onInsertToMain}
            onOpenCitation={onOpenCitation}
          />
        )}

        {ctrl.activeKind === 'swarm' && (
          <SwarmCockpit
            locale={locale}
            swarmSession={swarmSession}
            workerMessagesByAgent={swarmWorkerMessagesByAgent ?? {}}
            onRefreshSwarm={onRefreshSwarm ?? (() => undefined)}
            onStopSwarm={onStopSwarm ?? (() => undefined)}
            onLoadWorkerMessages={onLoadSwarmWorkerMessages ?? (async () => [])}
            onOpenCitation={onOpenCitation}
          />
        )}

        {ctrl.activeKind === 'inspector' && (
          <HarnessInspectorDrawer
            embedded
            locale={locale}
            turns={turns}
            selectedTurnId={selectedTurnId}
            compactions={compactions}
            activeModel={activeModel}
            onSelectTurn={onSelectTurn}
            onClose={onClose}
          />
        )}
        {ctrl.fallbackContextMenu && (
          <WorkbenchTabContextMenu
            menu={ctrl.fallbackContextMenu}
            onSelect={ctrl.handleSelectFallbackContextMenu}
            onClose={ctrl.closeFallbackContextMenu}
          />
        )}
      </aside>
    </>
  );
}
