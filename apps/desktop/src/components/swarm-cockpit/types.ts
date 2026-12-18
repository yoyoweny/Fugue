import type { SwarmSessionSnapshot } from '@fugue/protocol';
import type { EffectiveLocale } from '../../i18n';
import type { ChatTurnMessage } from '../../state/workbench-types';

export type SwarmCockpitTab = 'overview' | 'board' | 'members' | 'graph';

export interface SwarmCockpitProps {
  locale: EffectiveLocale;
  swarmSession?: SwarmSessionSnapshot;
  workerMessagesByAgent: Record<string, ChatTurnMessage[]>;
  onRefreshSwarm: () => void | Promise<void>;
  onStopSwarm: () => void | Promise<void>;
  onLoadWorkerMessages: (workerAgentId: string, projectId?: string) => Promise<ChatTurnMessage[]>;
  onOpenCitation: (docId: string, startLine: number, endLine: number) => void;
}
