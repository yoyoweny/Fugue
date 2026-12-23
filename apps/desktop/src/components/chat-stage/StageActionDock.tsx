import type {
  AgentInstanceSummary,
  AgentPlanSnapshot,
  ExecutionMode,
  ExecutionPermissionPolicy,
  ProjectWorkspace,
  UserChoiceAnswer
} from '@fugue/protocol';
import type { EffectiveLocale } from '../../i18n';
import type {
  PendingToolApproval,
  PendingUserChoice,
  QueuedFollowupItem
} from '../../state/workbench-types';
import { ApprovalCardsList, PendingChoicesList } from '../chat/ApprovalChoiceCards';
import { MidRunQueueBar } from './MidRunQueueBar';
import { PlanActionBar } from './PlanActionBar';

export interface StageActionDockProps {
  locale: EffectiveLocale;
  isDraftMode: boolean;
  activeAgent: AgentInstanceSummary | null;
  allAgents: readonly AgentInstanceSummary[];
  projectAgents: readonly AgentInstanceSummary[];
  projects: readonly ProjectWorkspace[];
  activePlan: AgentPlanSnapshot | null;
  executionMode: ExecutionMode;
  pendingChoices: readonly PendingUserChoice[];
  pendingApprovals: readonly PendingToolApproval[];
  queuedFollowups?: readonly QueuedFollowupItem[];
  onSteerQueuedFollowup?: (itemId: string) => void;
  onEditQueuedFollowup?: (itemId: string) => void;
  resolvedPolicy: ExecutionPermissionPolicy;
  defaultDirectoryScope?: string;
  onApprovePlan?: () => void | Promise<void>;
  onChangeExecutionMode?: (mode: ExecutionMode) => void;
  onRevisePlan: () => void;
  onDismissPlan?: () => void;
  onSubmitChoice?: (callIdOrScopedKey: string, answer: UserChoiceAnswer) => void | Promise<void>;
  onSelectAgent: (agentId: string) => void;
  onResolveApproval: (
    callIdOrScopedKey: string,
    approved: boolean,
    feedback?: string,
    rememberForSession?: boolean,
    allowDirectoryScope?: string
  ) => void;
}

/**
 * Sticky Composer Action Dock anchored 8px above Composer:
 * hosts PlanActionBar, PendingChoicesList, and ApprovalCardsList outside scrollContainerRef.
 */
export function StageActionDock({
  locale,
  isDraftMode,
  activeAgent,
  allAgents,
  projectAgents,
  projects,
  activePlan,
  executionMode,
  pendingChoices,
  pendingApprovals,
  queuedFollowups = [],
  onSteerQueuedFollowup,
  onEditQueuedFollowup,
  resolvedPolicy,
  defaultDirectoryScope,
  onApprovePlan,
  onChangeExecutionMode,
  onRevisePlan,
  onDismissPlan,
  onSubmitChoice,
  onSelectAgent,
  onResolveApproval
}: StageActionDockProps) {
  const showPlan = Boolean(!isDraftMode && activePlan && activePlan.steps.length > 0);
  const showChoices = Boolean(!isDraftMode && pendingChoices.length > 0 && onSubmitChoice);
  const showApprovals = pendingApprovals.length > 0;
  const showQueue = Boolean(
    !isDraftMode &&
      queuedFollowups.length > 0 &&
      onSteerQueuedFollowup &&
      onEditQueuedFollowup
  );

  if (!showPlan && !showChoices && !showApprovals && !showQueue) {
    return null;
  }

  return (
    <div data-testid="composer-action-dock" className="shrink-0 px-6 pt-1 pb-0">
      <div className="mx-auto flex max-w-[680px] flex-col gap-2">
        {showPlan && (
          <PlanActionBar
            locale={locale}
            plan={activePlan}
            executionMode={executionMode}
            onApprovePlan={onApprovePlan}
            onChangeExecutionMode={onChangeExecutionMode}
            onRevisePlan={onRevisePlan}
            onDismiss={onDismissPlan}
          />
        )}
        {showChoices && onSubmitChoice && (
          <PendingChoicesList
            locale={locale}
            choices={pendingChoices}
            onSubmitChoice={onSubmitChoice}
          />
        )}
        {showApprovals && (
          <ApprovalCardsList
            locale={locale}
            approvals={pendingApprovals}
            activeAgent={activeAgent}
            allAgents={allAgents}
            projectAgents={projectAgents}
            projects={projects}
            resolvedPolicy={resolvedPolicy}
            defaultDirectoryScope={defaultDirectoryScope}
            onSelectAgent={onSelectAgent}
            onResolveApproval={onResolveApproval}
          />
        )}
        {showQueue && onSteerQueuedFollowup && onEditQueuedFollowup && (
          <MidRunQueueBar
            locale={locale}
            items={queuedFollowups}
            isWorking={activeAgent?.lifecycleState === 'WORKING'}
            onSteerNow={onSteerQueuedFollowup}
            onEditQueued={onEditQueuedFollowup}
          />
        )}
      </div>
    </div>
  );
}
