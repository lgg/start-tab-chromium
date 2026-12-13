/** Device-local authorization is deliberately separate from portable settings. */
export type VoiceProviderId = "native" | "whisper-local" | "openai-compatible";
export type BatchProviderId = Exclude<VoiceProviderId, "native">;
export type VoiceErrorCode = "unsupported" | "permission" | "no-speech" | "offline" | "service" | "cancelled" | "timeout" | "invalid-endpoint" | "not-authorized" | "invalid-audio" | "authentication" | "rate-limit" | "invalid-response";
export class VoiceError extends Error {
  constructor(readonly code: VoiceErrorCode) {
    super(code);
    this.name = "VoiceError";
  }
}
export interface VoiceCapabilities {
  interim: boolean;
  recognitionMode: "streaming" | "batch";
  permissions: readonly ("microphone"|"endpoint")[];
  languageMode: "explicit" | "explicit-or-automatic";
  automaticLanguage: boolean;
  transport: "browser-service" | "loopback-server" | "remote-server";
  authentication: "none" | "optional";
}
export const VOICE_CAPABILITIES: Readonly<Record<VoiceProviderId, VoiceCapabilities>> = {
  native: { interim: true, recognitionMode:"streaming",permissions:["microphone"],languageMode:"explicit",automaticLanguage: false, transport: "browser-service", authentication: "none" },
  "whisper-local": { interim: false, recognitionMode:"batch",permissions:["microphone","endpoint"],languageMode:"explicit-or-automatic",automaticLanguage: true, transport: "loopback-server", authentication: "optional" },
  "openai-compatible": { interim: false, recognitionMode:"batch",permissions:["microphone","endpoint"],languageMode:"explicit-or-automatic",automaticLanguage: true, transport: "remote-server", authentication: "optional" },
};
export type VoiceEvent =
  | { kind: "permission" }
  | { kind: "listening" }
  | { kind: "interim"; text: string }
  | { kind: "processing" }
  | { kind: "final"; text: string }
  | { kind: "error"; code: VoiceErrorCode }
  | { kind: "cancelled" };
export interface VoiceSession {
  stop(): void;
  cancel(): void;
}
export interface VoiceAdapter<Config> {
  readonly id: VoiceProviderId;
  readonly capabilities: VoiceCapabilities;
  available(): boolean;
  start(config: Config, emit: (event: VoiceEvent) => void): VoiceSession;
}
export interface BatchConfig {
  provider: BatchProviderId;
  endpoint: string;
  model: string;
  language: string;
  protocol: "openai" | "whisper-cpp";
}
export interface EndpointGrant {
  provider: BatchProviderId;
  endpoint: string;
}
export interface EndpointCredential extends EndpointGrant {
  apiKey: string;
}
export const MAX_VOICE_AUDIO_BYTES = 25_000_000;
export const MAX_VOICE_RECORDING_MS = 120_000;
export const VOICE_REQUEST_TIMEOUT_MS = 60_000;
const audioExtensions: Readonly<Record<string, string>> = {
  "audio/webm": "webm", "audio/ogg": "ogg", "audio/mp4": "m4a",
  "audio/mpeg": "mp3", "audio/wav": "wav", "audio/x-wav": "wav",
};
export function batchEndpoint(provider: BatchProviderId, endpoint: string): URL {
  let url: URL;
  try { url = new URL(endpoint); }
  catch { throw new VoiceError("invalid-endpoint"); }
  if (url.username || url.password || url.search || url.hash) throw new VoiceError("invalid-endpoint");
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (provider === "whisper-local") {
    if (!loopback || !["http:", "https:"].includes(url.protocol)) throw new VoiceError("invalid-endpoint");
  } else if (loopback || url.protocol !== "https:") {
    throw new VoiceError("invalid-endpoint");
  }
  return url;
}
function authorizedEndpoint(config: BatchConfig, grant: EndpointGrant): URL {
  const url = batchEndpoint(config.provider, config.endpoint);
  if (grant.provider !== config.provider || grant.endpoint !== url.href) throw new VoiceError("not-authorized");
  return url;
}
function authorizationHeaders(config: BatchConfig, url: URL, credential?: EndpointCredential): Headers {
  const headers = new Headers();
  if (credential) {
    if (credential.provider !== config.provider || credential.endpoint !== url.href) throw new VoiceError("not-authorized");
    if (credential.apiKey) headers.set("Authorization", "Bearer " + credential.apiKey);
  }
  return headers;
}
export function audioFilename(audio: Blob): string {
  const mime = audio.type.split(";")[0]!.toLowerCase();
  const extension = Object.hasOwn(audioExtensions, mime) ? audioExtensions[mime] : undefined;
  if (!extension || audio.size === 0 || audio.size > MAX_VOICE_AUDIO_BYTES) throw new VoiceError("invalid-audio");
  return "dictation." + extension;
}
function responseError(status: number): VoiceError {
  if (status === 401 || status === 403) return new VoiceError("authentication");
  if (status === 429) return new VoiceError("rate-limit");
  return new VoiceError("service");
}
/** One bounded, explicitly authorized request. Never retries or follows redirects. */
export async function transcribeBatch(
  config: BatchConfig, audio: Blob, grant: EndpointGrant, signal: AbortSignal,
  credential?: EndpointCredential, request: typeof fetch = fetch,
  timeoutMs = VOICE_REQUEST_TIMEOUT_MS,
): Promise<string> {
  const url = authorizedEndpoint(config, grant);
  const headers = authorizationHeaders(config, url, credential);
  const body = new FormData();
  body.append("file", audio, audioFilename(audio));
  if (config.protocol === "openai") {
    if (!config.model.trim()) throw new VoiceError("invalid-endpoint");
    body.append("model", config.model.trim());
    if (config.language !== "auto") body.append("language", config.language.split("-")[0]!);
  } else {
    body.append("language", config.language === "auto" ? "auto" : config.language.split("-")[0]!);
  }
  body.append("response_format", "json");
  if (signal.aborted) throw new VoiceError("cancelled");
  const controller = new AbortController();
  const cancel = () => controller.abort();
  signal.addEventListener("abort", cancel, { once: true });
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs);
  try {
    const response = await request(url.href, {
      method: "POST", body, headers, signal: controller.signal,
      redirect: "error", credentials: "omit", cache: "no-store", referrerPolicy: "no-referrer",
    });
    if (controller.signal.aborted) throw new VoiceError("cancelled");
    if (!response.ok) throw responseError(response.status);
    let result: unknown;
    try { result = await response.json(); }
    catch { throw new VoiceError("invalid-response"); }
    if (controller.signal.aborted) throw new VoiceError("cancelled");
    if (!result || typeof result !== "object" || !("text" in result) || typeof result.text !== "string") {
      throw new VoiceError("invalid-response");
    }
    const text = result.text.trim();
    if (!text) throw new VoiceError("no-speech");
    return text;
  } catch (error) {
    if (signal.aborted) throw new VoiceError("cancelled");
    if (timedOut) throw new VoiceError("timeout");
    if (error instanceof VoiceError) throw error;
    throw new VoiceError("service");
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", cancel);
  }
}
