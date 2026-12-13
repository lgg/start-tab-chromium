import { batchEndpoint, VoiceError } from "./voice-providers.js";
import type { BatchConfig, BatchProviderId, EndpointCredential, EndpointGrant } from "./voice-providers.js";

export interface DeviceVoiceConfig {
  endpoint: string;
  model: string;
  protocol: BatchConfig["protocol"];
  apiKey: string;
}
export interface AuthorizedBatchConfig {
  config: BatchConfig;
  grant: EndpointGrant;
  credential?: EndpointCredential;
}
export const VOICE_DEVICE_KEY_PREFIX = "startTabVoiceDevice:";
export function voiceDeviceKey(provider: BatchProviderId): string {
  return VOICE_DEVICE_KEY_PREFIX + provider;
}
export function normalizeDeviceVoiceConfig(provider: BatchProviderId, value: unknown): DeviceVoiceConfig {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new VoiceError("invalid-endpoint");
  const raw = value as Record<string,unknown>;
  if (typeof raw.endpoint !== "string" || raw.endpoint.length > 2048) throw new VoiceError("invalid-endpoint");
  const endpoint = batchEndpoint(provider,raw.endpoint).href;
  const protocol = raw.protocol === "whisper-cpp" && provider === "whisper-local" ? "whisper-cpp" : "openai";
  const model = typeof raw.model === "string" ? raw.model.trim() : "";
  if (model.length > 200 || (protocol === "openai" && !model)) throw new VoiceError("invalid-endpoint");
  const apiKey = typeof raw.apiKey === "string" ? raw.apiKey.trim() : "";
  if (apiKey.length > 8192 || /[\r\n]/.test(apiKey)) throw new VoiceError("authentication");
  return {endpoint,model,protocol,apiKey};
}
export async function readDeviceVoiceConfig(provider: BatchProviderId): Promise<DeviceVoiceConfig | null> {
  const key = voiceDeviceKey(provider);
  const items = await chrome.storage.local.get(key);
  if (!Object.hasOwn(items,key)) return null;
  return normalizeDeviceVoiceConfig(provider,items[key]);
}
export function voiceHostPattern(endpoint:string):string {
  const url=new URL(endpoint);
  return `${url.protocol}//${url.hostname}/*`;
}
export async function hasVoiceHostPermission(endpoint: string): Promise<boolean> {
  const origin = voiceHostPattern(endpoint);
  return chrome.permissions.contains({origins:[origin]});
}
/** Only call from an explicit Options save action. Storage keys are not in the backup allowlist. */
export async function saveDeviceVoiceConfig(provider: BatchProviderId, value: unknown): Promise<void> {
  const config = normalizeDeviceVoiceConfig(provider,value);
  if (!await hasVoiceHostPermission(config.endpoint)) throw new VoiceError("permission");
  await chrome.storage.local.set({[voiceDeviceKey(provider)]:config});
}
export async function forgetDeviceVoiceConfig(provider: BatchProviderId): Promise<void> {
  await chrome.storage.local.remove(voiceDeviceKey(provider));
}
export async function authorizedBatchConfig(provider: BatchProviderId, language: string): Promise<AuthorizedBatchConfig> {
  const value = await readDeviceVoiceConfig(provider);
  if (!value) throw new VoiceError("not-authorized");
  if (!await hasVoiceHostPermission(value.endpoint)) throw new VoiceError("permission");
  const grant = {provider,endpoint:value.endpoint};
  return {
    config:{...grant,model:value.model,protocol:value.protocol,language},
    grant,
    ...(value.apiKey ? {credential:{...grant,apiKey:value.apiKey}} : {}),
  };
}
