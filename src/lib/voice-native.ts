import { VoiceError, VOICE_CAPABILITIES, MAX_VOICE_RECORDING_MS } from "./voice-providers.js";
import type { VoiceAdapter, VoiceErrorCode, VoiceEvent, VoiceSession } from "./voice-providers.js";

interface SpeechResult {
  readonly isFinal: boolean;
  readonly 0: { readonly transcript: string };
}
interface SpeechResultList {
  readonly length: number;
  readonly [index: number]: SpeechResult;
}
interface BrowserRecognition {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onstart: (() => void) | null;
  onresult: ((event: { results: SpeechResultList }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}
type RecognitionConstructor = new () => BrowserRecognition;
type RecognitionHost = { SpeechRecognition?: RecognitionConstructor; webkitSpeechRecognition?: RecognitionConstructor };
export interface NativeVoiceConfig {
  language: string;
  silenceMs: number | null;
}
export function nativeRecognitionConstructor(host: RecognitionHost): RecognitionConstructor | undefined {
  return host.SpeechRecognition ?? host.webkitSpeechRecognition;
}
function recognitionError(code: string): VoiceErrorCode {
  switch (code) {
    case "not-allowed": case "service-not-allowed": case "audio-capture": return "permission";
    case "no-speech": return "no-speech";
    case "network": return "offline";
    case "aborted": return "cancelled";
    case "language-not-supported": return "unsupported";
    default: return "service";
  }
}
export function assembleSpeech(results: SpeechResultList): { final: string; interim: string } {
  const final: string[] = [], interim: string[] = [];
  for (let i = 0; i < results.length; i++) {
    const result = results[i]!;
    (result.isFinal ? final : interim).push(result[0].transcript.trim());
  }
  return { final: final.filter(Boolean).join(" "), interim: interim.filter(Boolean).join(" ") };
}
export function nativeVoiceAdapter(host: RecognitionHost, browserLanguage: () => string): VoiceAdapter<NativeVoiceConfig> {
  return {
    id: "native", capabilities: VOICE_CAPABILITIES.native,
    available: () => Boolean(nativeRecognitionConstructor(host)),
    start(config, emit): VoiceSession {
      const Constructor = nativeRecognitionConstructor(host);
      if (!Constructor) throw new VoiceError("unsupported");
      const recognition = new Constructor();
      recognition.lang = config.language === "browser" ? browserLanguage() : config.language;
      if (recognition.lang === "auto") throw new VoiceError("unsupported");
      recognition.continuous = true;
      recognition.interimResults = true;
      let done = false, stopping = false, started = false, final = "";
      let silence: ReturnType<typeof setTimeout> | undefined;
      let deadline: ReturnType<typeof setTimeout> | undefined;
      let stopDeadline: ReturnType<typeof setTimeout> | undefined;
      const finish = (event: VoiceEvent, abort: boolean) => {
        if (done) return;
        done = true;
        clearTimeout(silence); clearTimeout(deadline); clearTimeout(stopDeadline);
        recognition.onstart = recognition.onresult = recognition.onerror = recognition.onend = null;
        if (abort) {
          try { recognition.abort(); } catch { /* browser can already have ended the capture */ }
        }
        emit(event);
      };
      const stop = () => {
        if (done || stopping) return;
        if (!started) { finish({kind:"cancelled"},true); return; }
        stopping = true;
        clearTimeout(silence); clearTimeout(deadline);
        try {
          recognition.stop();
          if (!done) stopDeadline = setTimeout(() => finish({kind:"error",code:"timeout"}, true), 10_000);
        } catch { finish({kind:"error",code:"service"}, true); }
      };
      const resetSilence = () => {
        clearTimeout(silence);
        if (!stopping && config.silenceMs !== null) silence = setTimeout(stop, config.silenceMs);
      };
      recognition.onstart = () => { if (!done && !stopping) { started=true; emit({kind:"listening"}); resetSilence(); } };
      recognition.onresult = ({results}) => {
        if (done) return;
        const text = assembleSpeech(results);
        final = text.final;
        emit({kind:"interim",text:[text.final,text.interim].filter(Boolean).join(" ")});
        resetSilence();
      };
      recognition.onerror = ({error}) => {
        const code = recognitionError(error);
        finish(code === "cancelled" ? {kind:"cancelled"} : {kind:"error",code}, true);
      };
      recognition.onend = () => finish(final ? {kind:"final",text:final} : {kind:"error",code:"no-speech"}, false);
      try {
        emit({kind:"permission"});
        deadline = setTimeout(stop, MAX_VOICE_RECORDING_MS);
        recognition.start();
      } catch { finish({kind:"error",code:"service"}, true); }
      return {stop,cancel:()=>finish({kind:"cancelled"},true)};
    },
  };
}
