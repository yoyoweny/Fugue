import { DEFAULT_VENDOR_BASE_URLS } from '../core/direct';
import type {
  DirectVendorSlotId,
  MobileDirectModelSpec,
  SyncedMemoryItemPayload,
  SyncedPreferenceItemPayload,
  SyncedProviderItemPayload,
  SyncedSkillEntry
} from '../core/mobile-types';
import { extractValidGeneralPreferences } from './sync-state-plan';
import type {
  LwwItemTimestampEntry,
  MobileNotificationPreferences,
  MobileStoreInternals,
  MobileStoreSnapshot
} from './types';

export function applyProviderModelSkillMemoryPrefLwwItem(
  store: MobileStoreInternals,
  record: {
    itemKind: 'provider' | 'model' | 'skill' | 'memory' | 'preference';
    itemKey: string;
    calibratedTsMs: number;
    deleted?: boolean;
  },
  rawPayload: unknown,
  nextTimestamps: Record<string, LwwItemTimestampEntry>
): void {
  if (record.itemKind === 'provider') {
    const nextCreds = { ...store.snapshot.directCredentials };
    const slotId = record.itemKey as DirectVendorSlotId;
    const payload = rawPayload as Partial<SyncedProviderItemPayload> | undefined;
    if (record.deleted || payload?.deleted || !payload?.apiKey) {
      delete nextCreds[slotId];
    } else {
      nextCreds[slotId] = {
        slotId,
        provider: payload.provider ?? 'openai-compat',
        dialect: payload.dialect ?? 'openai-standard',
        apiKey: payload.apiKey,
        baseUrl: payload.baseUrl || DEFAULT_VENDOR_BASE_URLS[slotId],
        updatedAt: record.calibratedTsMs
      };
    }
    store.updateSnapshot(
      {
        onboardingDismissed:
          store.snapshot.onboardingDismissed || Object.keys(nextCreds).length > 0,
        itemTimestamps: nextTimestamps,
        directCredentials: nextCreds
      },
      false
    );
    return;
  }

  if (record.itemKind === 'model') {
    const payload = rawPayload as MobileDirectModelSpec | undefined;
    let nextModels = [...store.snapshot.directModels];
    if (record.deleted) nextModels = nextModels.filter((m) => m.modelId !== record.itemKey);
    else if (payload?.modelId) {
      const idx = nextModels.findIndex((m) => m.modelId === payload.modelId);
      if (idx >= 0) nextModels[idx] = payload;
      else nextModels.unshift(payload);
    }
    store.updateSnapshot({ itemTimestamps: nextTimestamps, directModels: nextModels }, false);
    return;
  }

  if (record.itemKind === 'skill') {
    const payload = rawPayload as SyncedSkillEntry | undefined;
    let nextSkills = [...store.snapshot.globalSkills];
    if (record.deleted) {
      nextSkills = nextSkills.filter((sk) => sk.slug !== record.itemKey && sk.id !== record.itemKey);
    } else if (payload?.name && typeof payload.content === 'string') {
      const slug = payload.slug || record.itemKey;
      const entry: SyncedSkillEntry = {
        id: payload.id ?? `global:${slug}`,
        slug,
        name: payload.name,
        description: payload.description ?? '',
        enabled: payload.enabled ?? true,
        content: payload.content,
        updatedAt: record.calibratedTsMs
      };
      const idx = nextSkills.findIndex((sk) => sk.slug === slug || sk.id === entry.id);
      if (idx >= 0) nextSkills[idx] = entry;
      else nextSkills.unshift(entry);
    }
    store.updateSnapshot({ itemTimestamps: nextTimestamps, globalSkills: nextSkills }, false);
    return;
  }

  if (record.itemKind === 'memory') {
    const payload = rawPayload as Partial<SyncedMemoryItemPayload> | undefined;
    const content = record.deleted ? '' : (payload?.content ?? '');
    store.updateSnapshot(
      { itemTimestamps: nextTimestamps, globalMemory: content, globalMemoryUpdatedAt: record.calibratedTsMs },
      false
    );
    return;
  }

  if (record.itemKey === 'general') {
    const generalPatch = extractValidGeneralPreferences(rawPayload);
    if (!generalPatch) return;
    const nextGeneral = { ...store.snapshot.syncedGeneralPreferences, ...generalPatch };
    store.updateSnapshot(
      {
        itemTimestamps: nextTimestamps,
        syncedGeneralPreferences: nextGeneral,
        ...(typeof generalPatch.shareCrossEngineMemory === 'boolean'
          ? { shareCrossEngineMemory: generalPatch.shareCrossEngineMemory }
          : {}),
        ...(typeof generalPatch.allowPeerAgentCollaboration === 'boolean'
          ? { allowPeerAgentCollaboration: generalPatch.allowPeerAgentCollaboration }
          : {})
      },
      false
    );
    return;
  }

  const payload = rawPayload as Partial<SyncedPreferenceItemPayload> | undefined;
  const key = payload?.key ?? record.itemKey;
  const val = payload?.value;
  const prefPatch: Partial<MobileStoreSnapshot> = { itemTimestamps: nextTimestamps };
  if ((key === 'themePreference' || key === 'theme') && (val === 'system' || val === 'dark' || val === 'light')) prefPatch.themePreference = val;
  else if (key === 'themeTint' && (val === 'graphite' || val === 'mist' || val === 'paper' || val === 'oled')) prefPatch.themeTint = val;
  else if (key === 'fontScalePreset' && (val === 'normal' || val === 'large')) prefPatch.fontScalePreset = val;
  else if (key === 'compactMode' && typeof val === 'boolean') prefPatch.compactMode = val;
  else if ((key === 'localePreference' || key === 'locale') && (val === 'system' || val === 'zh-CN' || val === 'en')) prefPatch.localePreference = val;
  else if (key === 'hapticsEnabled' && typeof val === 'boolean') {
    prefPatch.hapticsEnabled = val;
    if (!val) prefPatch.hapticsIntensity = 'off';
    else if (store.snapshot.hapticsIntensity === 'off') prefPatch.hapticsIntensity = 'medium';
  } else if (key === 'hapticsIntensity' && (val === 'off' || val === 'light' || val === 'medium' || val === 'strong')) {
    prefPatch.hapticsIntensity = val;
    prefPatch.hapticsEnabled = val !== 'off';
  } else if (key === 'voiceEngine' && (val === 'auto' || val === 'system' || val === 'cloud')) prefPatch.voiceEngine = val;
  else if (key === 'voiceLanguage' && (val === 'system' || val === 'zh-CN' || val === 'en' || val === 'auto')) prefPatch.voiceLanguage = val;
  else if (key === 'voiceTriggerMode' && (val === 'hold' || val === 'tap')) prefPatch.voiceTriggerMode = val;
  else if (key === 'pushNotifications' && val && typeof val === 'object') {
    prefPatch.pushNotifications = { ...store.snapshot.pushNotifications, ...(val as Partial<MobileNotificationPreferences>) };
  }
  store.updateSnapshot(prefPatch, false);
}
