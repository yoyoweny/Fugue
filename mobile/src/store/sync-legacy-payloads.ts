import type {
  CloudSyncDomain,
  ProviderDialect,
  ProviderFamily,
  ProviderModelConfigItem
} from '@fugue/protocol';
import { DEFAULT_VENDOR_BASE_URLS } from '../core/direct';
import type {
  MobileDirectModelSpec,
  StandaloneMobileSession,
  SyncedPreferencesPayload,
  SyncedProvidersAndModelsPayload,
  SyncedSkillEntry,
  SyncedSkillsAndMemoryPayload,
  SyncedStandaloneSessionsPayload
} from '../core/mobile-types';
import {
  desktopRecordToMobileSession,
  inferVendorSlotFromKey,
  mobileSessionToDesktopRecord
} from './selectors';
import type { MobileStoreInternals } from './types';

export function mergeIncomingDomainPayload(
  store: MobileStoreInternals,
  domain: CloudSyncDomain,
  rawPayload: unknown
): void {
  if (!rawPayload || typeof rawPayload !== 'object') return;

  if (domain === 'providers_and_models') {
    const payload = rawPayload as SyncedProvidersAndModelsPayload;
    const mergedCreds = { ...store.snapshot.directCredentials };

    if (Array.isArray(payload.credentials)) {
      for (const cred of payload.credentials) {
        if (!cred?.slotId || !cred.apiKey) continue;
        const local = mergedCreds[cred.slotId];
        if (!local || (cred.updatedAt ?? 0) >= local.updatedAt) mergedCreds[cred.slotId] = cred;
      }
    } else if (
      payload.credentials &&
      typeof payload.credentials === 'object' &&
      payload.credentials.accounts
    ) {
      for (const [accountId, acc] of Object.entries(payload.credentials.accounts)) {
        if (!acc?.apiKey) continue;
        const inferred = inferVendorSlotFromKey(accountId, acc.provider, acc.baseUrl);
        if (!mergedCreds[inferred.slotId]) {
          mergedCreds[inferred.slotId] = {
            slotId: inferred.slotId,
            provider: acc.provider,
            dialect: acc.dialect ?? inferred.dialect,
            apiKey: acc.apiKey,
            baseUrl: acc.baseUrl || DEFAULT_VENDOR_BASE_URLS[inferred.slotId],
            updatedAt: store.nowFn()
          };
        }
      }
    }

    if (payload.providerKeys) {
      for (const [accountId, entry] of Object.entries(payload.providerKeys)) {
        if (!entry?.apiKey) continue;
        const inferred = inferVendorSlotFromKey(
          accountId,
          entry.provider ?? 'openai-compat',
          entry.baseUrl
        );
        const local = mergedCreds[inferred.slotId];
        if (!local || (entry.updatedAt ?? store.nowFn()) >= local.updatedAt) {
          mergedCreds[inferred.slotId] = {
            slotId: inferred.slotId,
            provider: entry.provider ?? 'openai-compat',
            dialect: entry.dialect ?? inferred.dialect,
            apiKey: entry.apiKey,
            baseUrl: entry.baseUrl || DEFAULT_VENDOR_BASE_URLS[inferred.slotId],
            updatedAt: entry.updatedAt ?? store.nowFn()
          };
        }
      }
    }

    const modelMap = new Map<string, MobileDirectModelSpec>();
    for (const m of store.snapshot.directModels) modelMap.set(m.modelId, m);
    if (Array.isArray(payload.models)) {
      for (const m of payload.models) if (m?.modelId) modelMap.set(m.modelId, m);
    }
    if (Array.isArray(payload.configuredModels)) {
      for (const cm of payload.configuredModels) {
        if (!cm?.modelId || cm.enabled === false) continue;
        const inferred = inferVendorSlotFromKey(cm.providerId ?? cm.provider, cm.provider, cm.baseUrl);
        modelMap.set(cm.modelId, {
          modelId: cm.modelId,
          displayName: cm.displayName || cm.modelId,
          slotId: inferred.slotId,
          provider: cm.provider,
          dialect: cm.dialect,
          baseUrl: cm.baseUrl || DEFAULT_VENDOR_BASE_URLS[inferred.slotId],
          supportsThinking: cm.thinkingSupport !== 'none' && cm.thinkingSupport !== undefined,
          supportsVision: true,
          enabled: cm.enabled
        });
      }
    }

    store.updateSnapshot(
      {
        onboardingDismissed:
          store.snapshot.onboardingDismissed || Object.keys(mergedCreds).length > 0,
        directCredentials: mergedCreds,
        directModels: Array.from(modelMap.values())
      },
      false
    );
    return;
  }

  if (domain === 'skills_and_memory') {
    const payload = rawPayload as Partial<SyncedSkillsAndMemoryPayload>;
    const skillMap = new Map<string, SyncedSkillEntry>();
    for (const sk of store.snapshot.globalSkills) skillMap.set(sk.slug, sk);
    if (Array.isArray(payload.skills)) {
      for (const sk of payload.skills) {
        if (!sk?.name || typeof sk.content !== 'string') continue;
        const slug =
          sk.slug ||
          sk.name
            .trim()
            .toLowerCase()
            .replace(/[^a-z0-9_-]+/g, '-');
        const existing = skillMap.get(slug);
        if (!existing || (sk.updatedAt ?? store.nowFn()) >= existing.updatedAt) {
          skillMap.set(slug, {
            id: sk.id ?? `global:${slug}`,
            slug,
            name: sk.name,
            description: sk.description ?? '',
            enabled: sk.enabled ?? true,
            content: sk.content,
            updatedAt: sk.updatedAt ?? store.nowFn()
          });
        }
      }
    }

    const incomingMemory = typeof payload.globalMemory === 'string' ? payload.globalMemory : '';
    const incomingMemTs = payload.globalMemoryUpdatedAt ?? store.nowFn();
    const shouldAdoptMemory =
      incomingMemory.trim().length > 0 &&
      (!store.snapshot.globalMemory.trim() || incomingMemTs >= store.snapshot.globalMemoryUpdatedAt);

    store.updateSnapshot(
      {
        globalSkills: Array.from(skillMap.values()),
        ...(shouldAdoptMemory
          ? { globalMemory: incomingMemory, globalMemoryUpdatedAt: incomingMemTs }
          : {})
      },
      false
    );
    return;
  }

  if (domain === 'preferences') {
    const payload = rawPayload as SyncedPreferencesPayload;
    const resolvedIntensity =
      payload.hapticsIntensity ??
      (typeof payload.hapticsEnabled === 'boolean'
        ? payload.hapticsEnabled
          ? store.snapshot.hapticsIntensity === 'off'
            ? 'medium'
            : store.snapshot.hapticsIntensity
          : 'off'
        : undefined);
    const resolvedHapticsEnabled =
      payload.hapticsIntensity !== undefined
        ? payload.hapticsIntensity !== 'off'
        : payload.hapticsEnabled;

    store.updateSnapshot(
      {
        ...(payload.theme ? { themePreference: payload.theme } : {}),
        ...(payload.themeTint ? { themeTint: payload.themeTint } : {}),
        ...(payload.fontScalePreset ? { fontScalePreset: payload.fontScalePreset } : {}),
        ...(typeof payload.compactMode === 'boolean' ? { compactMode: payload.compactMode } : {}),
        ...(payload.locale ? { localePreference: payload.locale } : {}),
        ...(typeof resolvedHapticsEnabled === 'boolean'
          ? { hapticsEnabled: resolvedHapticsEnabled }
          : {}),
        ...(resolvedIntensity ? { hapticsIntensity: resolvedIntensity } : {}),
        ...(payload.voiceEngine ? { voiceEngine: payload.voiceEngine } : {}),
        ...(payload.voiceLanguage ? { voiceLanguage: payload.voiceLanguage } : {}),
        ...(payload.voiceTriggerMode ? { voiceTriggerMode: payload.voiceTriggerMode } : {}),
        ...(payload.pushNotifications ? { pushNotifications: payload.pushNotifications } : {})
      },
      false
    );
    return;
  }

  if (domain === 'standalone_sessions') {
    const payload = rawPayload as SyncedStandaloneSessionsPayload;
    const byId = new Map<string, StandaloneMobileSession>();

    for (const local of store.snapshot.standaloneSessions) {
      if (store.deletedConversationIds.has(local.sessionId)) continue;
      if (
        local.transcriptLoaded === false ||
        (local.messageCount ?? 0) > 0 ||
        local.messages.length > 0 ||
        store.snapshot.standaloneSessions.length === 1
      ) {
        byId.set(local.sessionId, local);
      }
    }

    const incomingList: StandaloneMobileSession[] = [];
    if (Array.isArray(payload.mobileSessions)) incomingList.push(...payload.mobileSessions);
    if (Array.isArray(payload.sessions)) {
      for (const item of payload.sessions) {
        if ('agent' in item && item.agent && Array.isArray(item.messages)) {
          incomingList.push(desktopRecordToMobileSession(item));
        } else if ('sessionId' in item && typeof item.sessionId === 'string') {
          incomingList.push(item);
        }
      }
    }

    for (const remote of incomingList) {
      if (store.deletedConversationIds.has(remote.sessionId)) continue;
      const local = byId.get(remote.sessionId);
      const localCount = local ? Math.max(local.messages.length, local.messageCount ?? 0) : 0;
      if (
        !local ||
        remote.messages.length > localCount ||
        (remote.messages.length === localCount && remote.updatedAt > local.updatedAt)
      ) {
        byId.set(remote.sessionId, {
          ...remote,
          transcriptLoaded: true,
          messageCount: remote.messages.length
        });
        store.markConversationDirty(remote.sessionId);
      }
    }

    const mergedSessions = Array.from(byId.values()).sort((a, b) => b.updatedAt - a.updatedAt);
    if (mergedSessions.length > 0) {
      const activeStillExists = mergedSessions.some(
        (s) => s.sessionId === store.snapshot.activeStandaloneSessionId
      );
      store.updateSnapshot(
        {
          standaloneSessions: mergedSessions,
          activeStandaloneSessionId: activeStillExists
            ? store.snapshot.activeStandaloneSessionId
            : mergedSessions[0]!.sessionId
        },
        false
      );
    }
  }
}

export function buildOutboundDomainPayload(
  store: MobileStoreInternals,
  domain: CloudSyncDomain
): unknown {
  const s = store.snapshot;
  if (domain === 'providers_and_models') {
    const accounts: Record<
      string,
      { provider: ProviderFamily; dialect: ProviderDialect; apiKey: string; baseUrl?: string }
    > = {};
    for (const [slotId, cred] of Object.entries(s.directCredentials)) {
      if (!cred?.apiKey) continue;
      accounts[slotId] = {
        provider: cred.provider,
        dialect: cred.dialect,
        apiKey: cred.apiKey,
        ...(cred.baseUrl ? { baseUrl: cred.baseUrl } : {})
      };
    }

    const configuredModels: ProviderModelConfigItem[] = s.directModels.map((m) => ({
      modelId: m.modelId,
      displayName: m.displayName,
      provider: m.provider,
      providerId: m.slotId,
      dialect: m.dialect,
      enabled: m.enabled,
      maxContextWindow: 128_000,
      effectiveContextLimit: 128_000,
      maxOutputTokens: 8_192,
      trustDomain: 'public_cloud',
      ...(m.baseUrl ? { baseUrl: m.baseUrl } : {})
    }));

    return {
      credentials: { accounts },
      models: s.directModels,
      configuredModels,
      updatedAt: store.calibratedNowMs()
    };
  }

  if (domain === 'skills_and_memory') {
    return {
      skills: s.globalSkills.map((sk) => ({
        id: sk.id,
        slug: sk.slug,
        name: sk.name,
        description: sk.description,
        enabled: sk.enabled,
        content: sk.content,
        updatedAt: sk.updatedAt
      })),
      globalMemory: s.globalMemory,
      globalMemoryUpdatedAt: s.globalMemoryUpdatedAt
    };
  }

  if (domain === 'preferences') {
    return {
      theme: s.themePreference,
      themeTint: s.themeTint,
      fontScalePreset: s.fontScalePreset,
      compactMode: s.compactMode,
      locale: s.localePreference,
      hapticsEnabled: s.hapticsEnabled,
      hapticsIntensity: s.hapticsIntensity,
      voiceEngine: s.voiceEngine,
      voiceLanguage: s.voiceLanguage,
      voiceTriggerMode: s.voiceTriggerMode,
      pushNotifications: s.pushNotifications,
      updatedAt: store.calibratedNowMs()
    };
  }

  const nonEmptySessions = s.standaloneSessions.filter(
    (sess) => !store.deletedConversationIds.has(sess.sessionId) && sess.messages.length > 0
  );
  return {
    sessions: nonEmptySessions.map(mobileSessionToDesktopRecord),
    mobileSessions: nonEmptySessions.map((sess) => ({
      ...sess,
      messages: sess.messages.map((m) => {
        const { thinking: _thinking, toolSteps: _toolSteps, ...cleanMsg } = m;
        return cleanMsg;
      })
    })),
    updatedAt: store.calibratedNowMs()
  };
}
