import type { ModelProfile } from '@fugue/protocol';
import type { EffectiveLocale } from '../../i18n';
import type {
  InspectorCompactionRecord,
  InspectorTurnTelemetry
} from '../../state/workbench-types';

export interface HarnessInspectorDrawerProps {
  locale: EffectiveLocale;
  turns: InspectorTurnTelemetry[];
  selectedTurnId?: string;
  compactions: InspectorCompactionRecord[];
  activeModel?: ModelProfile;
  onSelectTurn: (turnId: string) => void;
  onClose: () => void;
  /** When true, omits outer <aside> and 40px header so it embeds inside RightWorkbenchDrawer. */
  embedded?: boolean;
}

export type InspectorTab = 'memory' | 'request' | 'trace';

export const REQUEST_JSON_PREVIEW_MAX_CHARS = 64 * 1024;

export function formatTurnTime(timestamp: number): string {
  try {
    return new Date(timestamp).toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit'
    });
  } catch {
    return '';
  }
}
