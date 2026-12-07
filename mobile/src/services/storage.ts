import AsyncStorage from '@react-native-async-storage/async-storage';
import type { CloudConfig } from '../types';

const CLOUD_CONFIG_KEY = 'quick_chat_mobile_cloud_config';
const VISION_MODEL_KEY = 'quick_chat_mobile_vision_model_id';

export function normalizeBaseUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, '');
}

export async function loadCloudConfig(): Promise<CloudConfig> {
  try {
    const raw = await AsyncStorage.getItem(CLOUD_CONFIG_KEY);
    if (!raw) return { baseUrl: '', authToken: '' };
    const parsed = JSON.parse(raw) as Partial<CloudConfig>;
    return {
      baseUrl: normalizeBaseUrl(parsed.baseUrl ?? ''),
      authToken: (parsed.authToken ?? '').trim(),
    };
  } catch {
    return { baseUrl: '', authToken: '' };
  }
}

export async function saveCloudConfig(config: CloudConfig): Promise<CloudConfig> {
  const normalized: CloudConfig = {
    baseUrl: normalizeBaseUrl(config.baseUrl),
    authToken: config.authToken.trim(),
  };
  await AsyncStorage.setItem(CLOUD_CONFIG_KEY, JSON.stringify(normalized));
  return normalized;
}

export async function loadVisionModelId(): Promise<string | null> {
  try {
    const val = await AsyncStorage.getItem(VISION_MODEL_KEY);
    return val && val.trim() ? val.trim() : null;
  } catch {
    return null;
  }
}

export async function saveVisionModelId(id: string | null): Promise<void> {
  if (id) {
    await AsyncStorage.setItem(VISION_MODEL_KEY, id);
  } else {
    await AsyncStorage.removeItem(VISION_MODEL_KEY);
  }
}
