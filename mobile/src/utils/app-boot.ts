import { Platform } from 'react-native';
import {
  MobileStore,
  type DirectVendorSlotId,
  type MobileDirectCredential
} from '../core';
import {
  createFileSystemDocumentStore,
  createSecureMobileStorageAdapter,
  type VoiceSttCredentials
} from './native-bridge';

export function resolveDefaultMobileDeviceName(platform: 'ios' | 'android'): string {
  if (platform === 'android') {
    const model = (Platform.constants as { Model?: string } | undefined)?.Model?.trim();
    return model ? `Android (${model})` : 'Fugue Go Android';
  }
  const idiom = (Platform.constants as { interfaceIdiom?: string } | undefined)?.interfaceIdiom;
  if (idiom === 'pad') return 'iPad';
  if (idiom) return 'iPhone';
  return 'Fugue Go iPhone';
}

export function createProductionMobileStore(): MobileStore {
  const platform = Platform.OS === 'android' ? 'android' : 'ios';
  return new MobileStore({
    platform,
    deviceName: resolveDefaultMobileDeviceName(platform),
    encryptRelayRpc: true,
    storage: createSecureMobileStorageAdapter(),
    documentStore: createFileSystemDocumentStore()
  });
}

export function buildVoiceSttCredentials(
  directCredentials: Partial<Record<DirectVendorSlotId, MobileDirectCredential>>
): VoiceSttCredentials {
  const out: VoiceSttCredentials = {};
  const openAiCred = directCredentials.openai;
  if (openAiCred?.apiKey?.trim()) {
    out.openAi = {
      apiKey: openAiCred.apiKey,
      ...(openAiCred.baseUrl ? { baseUrl: openAiCred.baseUrl } : {})
    };
  }
  const geminiCred = directCredentials.gemini;
  if (geminiCred?.apiKey?.trim()) {
    out.gemini = {
      apiKey: geminiCred.apiKey,
      ...(geminiCred.baseUrl ? { baseUrl: geminiCred.baseUrl } : {})
    };
  }
  const customCred = directCredentials.custom;
  if (customCred?.apiKey?.trim()) {
    out.custom = {
      apiKey: customCred.apiKey,
      ...(customCred.baseUrl ? { baseUrl: customCred.baseUrl } : {})
    };
  }
  return out;
}
