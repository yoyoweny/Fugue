import { useId, useRef, useState, type FormEvent } from 'react';
import { ArrowRight } from '@phosphor-icons/react';
import { getMessages } from '../../i18n';
import { AttachmentStrip } from './composer/AttachmentStrip';
import {
  EMPTY_COMPOSER_CHIPS,
  hasAnyComposerChips
} from './composer/composer-chips-types';
import { ComposerChipStrip } from './composer/ComposerChipStrip';
import { ComposerPopovers } from './composer/ComposerPopovers';
import { ComposerToolbar } from './composer/ComposerToolbar';
import {
  COMPOSER_FILE_ACCEPT,
  MAX_FILE_ATTACHMENTS,
  MAX_IMAGE_ATTACHMENTS
} from './composer/constants';
import { DraftContextBar } from './composer/DraftContextBar';
import type { ChatComposerProps } from './composer/types';
import { useAttachmentIngest } from './composer/useAttachmentIngest';
import { useComposerPopovers } from './composer/useComposerPopovers';
import { useVoiceDictation } from './composer/useVoiceDictation';

export {
  MAX_FILE_ATTACHMENTS,
  MAX_FILE_ATTACHMENT_BYTES,
  MAX_IMAGE_ATTACHMENTS,
  MAX_IMAGE_ATTACHMENT_BYTES,
  MAX_TEXT_FILE_EXTRACT_CHARS,
  SUPPORTED_IMAGE_MIME_TYPES,
  classifyAttachmentFile,
  filterSlashCommands,
  validateImageFile,
  type SlashCommandId,
  type SlashCommandItem
} from './composer/constants';
export {
  applyAtMentionSelection,
  buildUnifiedMentionCandidates,
  extractAtMentionContext,
  filterWorkspaceMentionCandidates,
  flattenWorkspaceTreeEntries,
  type AtMentionContext,
  type FlattenedWorkspaceEntry,
  type UnifiedMentionCandidate
} from './composer/mentions';
export type { ChatComposerProps } from './composer/types';

export function ChatComposer(props: ChatComposerProps) {
  const {
    locale,
    composerRef,
    draft,
    onDraftChange,
    attachments,
    onAttachmentsChange,
    fileAttachments = [],
    onFileAttachmentsChange,
    onExtractFileAttachment,
    onPickNativeAttachments,
    onCompactSession,
    peerAgents = [],
    activeAgent,
    newChatDraft,
    isDraftMode,
    isInProject,
    hasAnyActiveModel,
    activeModelVisionSupported,
    projects,
    workspaceTree,
    onRequestWorkspaceTree,
    sendShortcut,
    isWorking,
    isAwaitingApproval,
    activeAgentPendingApprovalsCount,
    pendingChoicesCount,
    isSendBlocked,
    submitError,
    onSubmitErrorChange,
    latestGauge,
    executionMode = 'build',
    onChangeExecutionMode,
    labsSwarmEnabled = false,
    developerDiagnosticsEnabled = false,
    onSubmit,
    onOpenSettings,
    onNewStandaloneChat
  } = props;

  const m = getMessages(locale);
  const composerId = useId();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [switcherOpen, setSwitcherOpen] = useState(false);

  const { speechSupported, isRecordingVoice, toggleVoiceDictation } = useVoiceDictation(
    locale,
    draft,
    onDraftChange
  );

  const ingest = useAttachmentIngest({
    locale,
    m,
    attachmentsCount: attachments.length,
    fileAttachmentsCount: fileAttachments.length,
    onAttachmentsChange,
    onFileAttachmentsChange,
    onExtractFileAttachment,
    onAddPeerChip: props.onAddPeerChip,
    onAddFilePathChip: props.onAddFilePathChip,
    onAddPastedSnippet: props.onAddPastedSnippet,
    onSubmitErrorChange
  });

  const activeChips = props.chips ?? EMPTY_COMPOSER_CHIPS;
  const hasAnyChips = hasAnyComposerChips(activeChips);

  const popovers = useComposerPopovers({
    locale,
    composerRef,
    draft,
    onDraftChange,
    onSubmitErrorChange,
    onChangeExecutionMode,
    onCompactSession,
    onNewStandaloneChat,
    onSubmit,
    onAddPeerChip: props.onAddPeerChip,
    onBackspaceEmpty: hasAnyChips ? props.onRemoveLastChip : undefined,
    isWorking,
    sendShortcut,
    isSendBlocked,
    isDraftMode,
    isInProject,
    activeAgent,
    newChatDraft,
    peerAgents,
    projects,
    workspaceTree,
    onRequestWorkspaceTree
  });

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    onSubmit();
  };

  const fillPct = latestGauge ? Math.min(100, Math.round(latestGauge.fillPercent)) : 0;
  const horizonColor =
    latestGauge?.status === 'compacting'
      ? 'var(--tone-rose)'
      : latestGauge?.status === 'approaching'
        ? 'var(--tone-amber)'
        : 'var(--accent-ink)';
  const canSendPayload =
    draft.trim().length > 0 ||
    attachments.length > 0 ||
    fileAttachments.length > 0 ||
    hasAnyChips;
  const hasAnyAttachment = attachments.length > 0 || fileAttachments.length > 0 || hasAnyChips;
  const isAttachmentLimitReached =
    attachments.length >= MAX_IMAGE_ATTACHMENTS && fileAttachments.length >= MAX_FILE_ATTACHMENTS;
  const showVisionWarning = attachments.length > 0 && activeModelVisionSupported === false;

  const placeholder =
    pendingChoicesCount > 0
      ? m.composer.choiceBlockedPlaceholder
      : isAwaitingApproval || activeAgentPendingApprovalsCount > 0
        ? m.approval.composerBlockedPlaceholder
        : isWorking && activeAgent
          ? m.composer.workingSteerPlaceholder
          : isDraftMode
            ? sendShortcut === 'enter'
              ? m.composer.draftPlaceholderEnter
              : m.composer.draftPlaceholderModEnter
            : sendShortcut === 'enter'
              ? m.composer.placeholderEnter
              : m.composer.placeholderModEnter;

  return (
    <div className="shrink-0 px-6 pt-2 pb-5">
      <div className="mx-auto max-w-[680px]">
        <DraftContextBar
          locale={locale}
          m={m}
          isDraftMode={isDraftMode}
          newChatDraft={newChatDraft}
          hasAnyActiveModel={hasAnyActiveModel}
          projects={projects}
          draftProjectGit={props.draftProjectGit}
          draftProjectGitLoading={props.draftProjectGitLoading}
          previousDraft={props.previousDraft}
          onRestorePreviousDraft={props.onRestorePreviousDraft}
          onDismissPreviousDraft={props.onDismissPreviousDraft}
          engineSwitchNotice={props.engineSwitchNotice}
          summaryHandoffNotice={props.summaryHandoffNotice}
          onDismissSummaryHandoffNotice={props.onDismissSummaryHandoffNotice}
          showProjectionHint={props.showProjectionHint}
          dimmed={switcherOpen}
          submitError={submitError}
          onDraftProjectChange={props.onDraftProjectChange}
          onDraftAddProject={props.onDraftAddProject}
          onDraftBranchChange={props.onDraftBranchChange}
          onDraftIsolationChange={props.onDraftIsolationChange}
        />

        {!hasAnyActiveModel ? (
          <div className="flex items-center justify-between gap-4 rounded-[24px] bg-[var(--surface-elevated)] px-5 py-3.5 ring-1 ring-inset ring-[var(--edge-whisper)] shadow-[var(--shadow-composer)]">
            <span className="text-[13px] text-[var(--ink-secondary)]">
              {m.composer.noModelsHint}
            </span>
            <button
              type="button"
              onClick={onOpenSettings}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-[var(--accent)] px-3.5 py-1.5 text-[12.5px] font-medium text-[var(--accent-contrast)] hover:bg-[var(--accent-hover)] transition-colors cursor-pointer"
            >
              <span>{m.composer.goToSettings}</span>
              <ArrowRight size={13} weight="regular" aria-hidden="true" />
            </button>
          </div>
        ) : (
          <div className="relative">
            <ComposerPopovers
              locale={locale}
              m={m}
              showSlashPopover={popovers.showSlashPopover}
              slashCommands={popovers.slashCommands}
              slashActiveIdx={popovers.slashActiveIdx}
              onSlashHover={popovers.setSlashActiveIdx}
              onSelectSlashCommand={popovers.handleSelectSlashCommand}
              showMentionPopover={popovers.showMentionPopover}
              mentionCandidates={popovers.mentionCandidates}
              mentionActiveIdx={popovers.mentionActiveIdx}
              onMentionHover={popovers.setMentionActiveIdx}
              onSelectMention={popovers.handleSelectMention}
            />

            <form
              data-testid="chat-composer-form"
              onSubmit={handleSubmit}
              onDragOver={ingest.handleDragOver}
              onDragLeave={ingest.handleDragLeave}
              onDrop={ingest.handleDrop}
              className={`relative rounded-[24px] bg-[var(--surface-elevated)] pb-2.5 ring-1 ring-inset shadow-[var(--shadow-composer)] transition-[box-shadow,ring-color] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] ${
                ingest.isDraggingImage
                  ? 'ring-[var(--accent-ink)] shadow-[0_0_0_3px_var(--accent-focus-ring)]'
                  : 'ring-[var(--edge-whisper)] focus-within:ring-[var(--accent-focus-ring)]'
              }`}
            >
              {ingest.isDraggingImage && ingest.dragHint && (
                <div
                  data-testid="composer-drop-hint"
                  className="pointer-events-none flex items-center gap-1.5 px-4 pt-2.5 text-[12px] font-medium text-[var(--accent-ink)]"
                >
                  <span className="inline-block h-1.5 w-1.5 rounded-full bg-[var(--accent-ink)]" aria-hidden="true" />
                  <span className="truncate">{ingest.dragHint}</span>
                </div>
              )}

              <ComposerChipStrip
                locale={locale}
                chips={activeChips}
                activeEngineType={props.effectiveEngineType}
                highlightedPeerId={props.highlightedPeerId}
                onRemovePeer={(id) => props.onRemovePeerChip?.(id)}
                onRemoveFilePath={(path) => props.onRemoveFilePathChip?.(path)}
                onRemoveQuote={(id) => props.onRemoveQuoteChip?.(id)}
                onRemovePastedSnippet={(id) => props.onRemovePastedSnippet?.(id)}
                onExpandPastedSnippet={(snippet) => props.onExpandPastedSnippet?.(snippet)}
              />
              {latestGauge && (
                <div
                  aria-hidden="true"
                  data-testid="composer-context-horizon-bar"
                  className="pointer-events-none absolute inset-x-6 top-0 h-[2px] overflow-hidden rounded-full bg-[var(--surface-hover)]"
                >
                  <div
                    className="h-full rounded-full transition-[width] duration-200"
                    style={{ width: `${fillPct}%`, backgroundColor: horizonColor }}
                  />
                </div>
              )}

              <AttachmentStrip
                m={m}
                attachments={attachments}
                fileAttachments={fileAttachments}
                showVisionWarning={showVisionWarning}
                onRemoveImage={(idx) =>
                  onAttachmentsChange((prev) => prev.filter((_, i) => i !== idx))
                }
                onRemoveFile={
                  onFileAttachmentsChange
                    ? (idx) => onFileAttachmentsChange((prev) => prev.filter((_, i) => i !== idx))
                    : undefined
                }
              />

              <div className={hasAnyAttachment ? 'px-4 pt-1' : 'px-4 pt-3.5'}>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept={COMPOSER_FILE_ACCEPT}
                  multiple
                  tabIndex={-1}
                  aria-hidden="true"
                  className="hidden"
                  onChange={(e) => {
                    const picked = Array.from(e.target.files ?? []);
                    e.target.value = '';
                    if (picked.length > 0) {
                      void ingest.addPickedOrDroppedFiles(picked);
                    }
                  }}
                />

                <label htmlFor={composerId} className="sr-only">
                  {m.composer.placeholderEnter}
                </label>
                <textarea
                  ref={composerRef}
                  id={composerId}
                  rows={1}
                  value={draft}
                  onChange={(e) => {
                    const nextVal = e.target.value;
                    onDraftChange(nextVal);
                    popovers.syncMentionState(nextVal, e.target.selectionStart ?? nextVal.length);
                    if (submitError) {
                      onSubmitErrorChange(null);
                    }
                  }}
                  onClick={(e) => {
                    const el = e.currentTarget;
                    popovers.syncMentionState(el.value, el.selectionStart ?? el.value.length);
                  }}
                  onKeyUp={(e) => {
                    if (
                      e.key === 'ArrowLeft' ||
                      e.key === 'ArrowRight' ||
                      e.key === 'Home' ||
                      e.key === 'End'
                    ) {
                      const el = e.currentTarget;
                      popovers.syncMentionState(el.value, el.selectionStart ?? el.value.length);
                    }
                  }}
                  onPaste={ingest.handlePaste}
                  onCompositionStart={() => {
                    popovers.isComposingRef.current = true;
                  }}
                  onCompositionEnd={() => {
                    popovers.isComposingRef.current = false;
                  }}
                  onKeyDown={popovers.handleKeyDown}
                  placeholder={placeholder}
                  className="w-full max-h-[180px] min-h-[44px] resize-none overflow-y-auto bg-transparent text-[14.5px] leading-[1.65] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:outline-none"
                />

                <ComposerToolbar
                  locale={locale}
                  m={m}
                  onSwitcherOpenChange={setSwitcherOpen}
                  activeAgent={activeAgent}
                  draft={draft}
                  executionMode={executionMode}
                  onChangeExecutionMode={onChangeExecutionMode}
                  isAttachmentLimitReached={isAttachmentLimitReached}
                  onTriggerAttach={() => {
                    if (onPickNativeAttachments) {
                      void Promise.resolve(onPickNativeAttachments()).then((handled) => {
                        if (!handled) {
                          fileInputRef.current?.click();
                        }
                      });
                    } else {
                      fileInputRef.current?.click();
                    }
                  }}
                  effectiveEngineType={props.effectiveEngineType}
                  effectiveModelId={props.effectiveModelId}
                  acpAgents={props.acpAgents}
                  acpHealthById={props.acpHealthById}
                  acpHandleState={props.acpHandleState}
                  draftAcpConfigOptions={
                    props.isDraftMode && props.newChatDraft?.engineType === props.effectiveEngineType
                      ? props.newChatDraft.acpConfigOptions
                      : undefined
                  }
                  enabledBridges={props.enabledBridges}
                  enabledModels={props.enabledModels}
                  models={props.models}
                  cloudStatus={props.cloudStatus}
                  activeRemoteTarget={props.activeRemoteTarget}
                  currentSelectorValue={props.currentSelectorValue}
                  modelSelectorOptions={props.modelSelectorOptions}
                  onModelSelectionChange={props.onModelSelectionChange}
                  onSelectEngineModel={props.onSelectEngineModel}
                  onSelectAcpConfigOption={props.onSelectAcpConfigOption}
                  onOpenSettings={props.onOpenSettings}
                  thinkingCapability={props.thinkingCapability}
                  validEffortValue={props.validEffortValue}
                  availableEffortOptions={props.availableEffortOptions}
                  effortSelectorOptions={props.effortSelectorOptions}
                  onEffortChange={props.onEffortChange}
                  effectivePermissionMode={props.effectivePermissionMode}
                  defaultPolicyMode={props.resolvedPolicy?.mode}
                  onPermissionModeChange={props.onPermissionModeChange}
                  onOpenPermissionSettings={props.onOpenPermissionSettings}
                  swarmMode={props.swarmMode}
                  labsSwarmEnabled={labsSwarmEnabled}
                  onToggleSwarmMode={props.onToggleSwarmMode}
                  developerDiagnosticsEnabled={developerDiagnosticsEnabled}
                  latestGauge={latestGauge}
                  fillPct={fillPct}
                  horizonColor={horizonColor}
                  onOpenInspector={props.onOpenInspector}
                  speechSupported={speechSupported}
                  isRecordingVoice={isRecordingVoice}
                  onToggleVoiceDictation={toggleVoiceDictation}
                  isWorking={isWorking}
                  isAwaitingApproval={isAwaitingApproval}
                  activeAgentPendingApprovalsCount={activeAgentPendingApprovalsCount}
                  pendingChoicesCount={pendingChoicesCount}
                  canSendPayload={canSendPayload}
                  isSendBlocked={isSendBlocked}
                  onAbortRun={props.onAbortRun}
                />
              </div>
            </form>
          </div>
        )}
      </div>
    </div>
  );
}
