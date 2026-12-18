import type {
  SwarmBoardEntry,
  SwarmSessionSnapshot,
  SwarmWorkerState,
  SwarmWorkerStatus
} from '@fugue/protocol';
import type { EffectiveLocale } from '../../i18n';

export interface SwarmHiveNode {
  id: string;
  kind: 'coordinator' | 'worker';
  label: string;
  subLabel: string;
  state: SwarmWorkerState | 'coordinator';
  x: number;
  y: number;
  radius: number;
  worker?: SwarmWorkerStatus;
}

export interface SwarmHiveEdge {
  id: string;
  fromId: string;
  toId: string;
  kind: 'sent' | 'waiting';
}

export interface SwarmHiveStepSnapshot {
  stepIndex: number;
  totalSteps: number;
  isLive: boolean;
  activeEntry?: SwarmBoardEntry;
  nodes: SwarmHiveNode[];
  edges: SwarmHiveEdge[];
  doneWorkerCount: number;
  activeSenderId?: string;
  activeRecipientIds: string[];
}

export interface SwarmHiveGraphProps {
  session: SwarmSessionSnapshot;
  locale: EffectiveLocale;
  onSelectWorker: (worker: SwarmWorkerStatus) => void;
}
