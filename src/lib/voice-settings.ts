import type { I18n } from "./i18n.js";
import type { VoiceProviderId } from "./voice-providers.js";
export type VoiceDestination = "search" | "chatgpt-review" | "chatgpt-send" | "copy";
export type VoiceShortcut = "none" | "alt-shift-v";
export interface VoicePreferences {
  enabled: boolean;
  showMic: boolean;
  engine: VoiceProviderId;
  language: string;
  destination: VoiceDestination;
  silenceMs: number | null;
  autoAction: boolean;
  shortcut: VoiceShortcut;
  newTab: boolean;
  fallback: VoiceProviderId[];
}
export type VoiceOverrides = Partial<VoicePreferences>;
export const DEFAULT_VOICE: Readonly<VoicePreferences> = {
  enabled:false, showMic:true, engine:"native", language:"browser",
  destination:"chatgpt-review", silenceMs:null, autoAction:false,
  shortcut:"none", newTab:true, fallback:[],
};
export const VOICE_ENGINES = ["native","whisper-local","openai-compatible"] as const;
export const VOICE_DESTINATIONS = ["search","chatgpt-review","chatgpt-send","copy"] as const;
export const VOICE_SHORTCUTS = ["none","alt-shift-v"] as const;
function record(value: unknown): Record<string,unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string,unknown> : {};
}
function choice<T extends string>(value: unknown, options: readonly T[]): value is T {
  return typeof value === "string" && (options as readonly string[]).includes(value);
}
export function normalizeVoiceOverrides(value: unknown): VoiceOverrides {
  const raw = record(value);
  const out: VoiceOverrides = {};
  if (typeof raw.enabled === "boolean") out.enabled = raw.enabled;
  if (typeof raw.showMic === "boolean") out.showMic = raw.showMic;
  if (choice(raw.engine,VOICE_ENGINES)) out.engine = raw.engine;
  if (typeof raw.language === "string" && /^(?:browser|auto|[a-z]{2,3}(?:-[a-zA-Z0-9]{2,8}){0,3})$/.test(raw.language)) out.language = raw.language;
  if (choice(raw.destination,VOICE_DESTINATIONS)) out.destination = raw.destination;
  if (raw.silenceMs === null) out.silenceMs = null;
  else if (typeof raw.silenceMs === "number" && Number.isFinite(raw.silenceMs)) out.silenceMs = Math.max(1000,Math.min(15000,Math.round(raw.silenceMs)));
  if (typeof raw.autoAction === "boolean") out.autoAction = raw.autoAction;
  if (choice(raw.shortcut,VOICE_SHORTCUTS)) out.shortcut = raw.shortcut;
  if (typeof raw.newTab === "boolean") out.newTab = raw.newTab;
  if (Array.isArray(raw.fallback)) out.fallback = [...new Set(raw.fallback.filter((entry): entry is VoiceProviderId => choice(entry,VOICE_ENGINES)))];
  return out;
}
export function normalizeVoicePreferences(value: unknown): VoicePreferences {
  return {...DEFAULT_VOICE,fallback:[],...normalizeVoiceOverrides(value)};
}
export function resolveVoicePreferences(global: unknown, overrides: unknown): VoicePreferences {
  const master = normalizeVoicePreferences(global);
  const effective = {...master,...normalizeVoiceOverrides(overrides)};
  // A widget can opt out but cannot override the master switch.
  effective.enabled = master.enabled && effective.enabled;
  if (effective.engine === "native" && effective.language === "auto") effective.language = "browser";
  if(!effective.showMic && effective.shortcut==="none")effective.showMic=true;
  effective.fallback = effective.fallback.filter(id=>id!==effective.engine);
  return effective;
}

/** Explicit catalog keys keep all destination labels statically verifiable. */
export function voiceDestinationLabel(i18n: I18n, destination: VoiceDestination): string {
  return {
    search: i18n.t("voiceDestination_search"),
    "chatgpt-review": i18n.t("voiceDestination_chatgpt_review"),
    "chatgpt-send": i18n.t("voiceDestination_chatgpt_send"),
    copy: i18n.t("voiceDestination_copy"),
  }[destination];
}
