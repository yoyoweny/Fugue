import type { ModelUpdateConfigRpcParams, ProviderModelConfigItem } from '@fugue/protocol';
import { getMessages, type EffectiveLocale } from '../i18n';
import { formatCompactTokens } from './model-config/helpers';
import {
  ModelConfigFormBody,
  ModelConfigPanel,
  type ModelConfigPanelProps
} from './model-config/ModelConfigPanel';
import { DialogShell } from './ui/DialogShell';

export { formatCompactTokens, ModelConfigPanel, type ModelConfigPanelProps };

export interface ModelConfigModalProps {
  locale: EffectiveLocale;
  model: ProviderModelConfigItem | null;
  onClose: () => void;
  onSave: (params: ModelUpdateConfigRpcParams) => Promise<void>;
}

/**
 * Legacy modal wrapper preserved for any standalone callers outside Settings.
 */
export function ModelConfigModal({ locale, model, onClose, onSave }: ModelConfigModalProps) {
  const m = getMessages(locale);

  return (
    <DialogShell
      open={Boolean(model)}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) {
          onClose();
        }
      }}
      title={model ? m.settings.modelSettingsTitle(model.displayName) : ''}
      description={
        model
          ? `${model.modelId} · ${m.settings.contextSpecShort(formatCompactTokens(model.maxContextWindow))}`
          : undefined
      }
      closeLabel={m.common.close}
      size="sm"
      layer="nested"
    >
      {model && (
        <ModelConfigFormBody
          locale={locale}
          model={model}
          layout="modal"
          onCancel={onClose}
          onSave={onSave}
        />
      )}
    </DialogShell>
  );
}
