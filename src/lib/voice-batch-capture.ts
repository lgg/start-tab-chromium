import { audioFilename, batchEndpoint, MAX_VOICE_AUDIO_BYTES, MAX_VOICE_RECORDING_MS, transcribeBatch, VoiceError, VOICE_CAPABILITIES } from "./voice-providers.js";
import type { BatchConfig, EndpointCredential, EndpointGrant, VoiceAdapter, VoiceErrorCode, VoiceEvent, VoiceSession } from "./voice-providers.js";
export interface BatchVoiceConfig extends BatchConfig {
  grant: EndpointGrant;
  credential?: EndpointCredential;
  silenceMs: number | null;
}
const recorderFormats = ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus", "audio/mp4"] as const;
interface CaptureEnvironment {
  mediaDevices?: Pick<MediaDevices, "getUserMedia">;
  Recorder?: typeof MediaRecorder;
  AudioContext?: typeof AudioContext;
  request?: typeof fetch;
}
function captureError(error: unknown): VoiceErrorCode {
  if (error instanceof VoiceError) return error.code;
  if (error instanceof DOMException && ["NotAllowedError","NotFoundError","NotReadableError","SecurityError"].includes(error.name)) return "permission";
  return "service";
}
export function batchVoiceAdapter(id: BatchConfig["provider"], env: CaptureEnvironment): VoiceAdapter<BatchVoiceConfig> {
  const format = () => recorderFormats.find(type => env.Recorder?.isTypeSupported(type));
  return {
    id, capabilities: VOICE_CAPABILITIES[id],
    available: () => Boolean(env.mediaDevices && env.Recorder && format()),
    start(config, emit): VoiceSession {
      const url = batchEndpoint(id, config.endpoint);
      if (config.provider !== id || config.grant.provider !== id || config.grant.endpoint !== url.href ||
          (config.credential && (config.credential.provider !== id || config.credential.endpoint !== url.href))) throw new VoiceError("not-authorized");
      const Recorder = env.Recorder, devices = env.mediaDevices, mimeType = format();
      if (!Recorder || !devices || !mimeType || (config.silenceMs !== null && !env.AudioContext)) throw new VoiceError("unsupported");
      const controller = new AbortController();
      let stream: MediaStream | undefined, recorder: MediaRecorder | undefined, audioContext: AudioContext | undefined;
      let deadline: ReturnType<typeof setTimeout> | undefined, poll: ReturnType<typeof setInterval> | undefined;
      let done = false, stopping = false, processing = false, bytes = 0;
      const chunks: Blob[] = [];
      const release = () => {
        clearTimeout(deadline); clearInterval(poll);
        stream?.getTracks().forEach(track=>track.stop());
        stream = undefined;
        if (audioContext) { void audioContext.close().catch(()=>undefined); audioContext = undefined; }
      };
      const finish = (event: VoiceEvent) => {
        if (done) return;
        done = true;
        controller.abort();
        if (recorder) {
          recorder.ondataavailable = recorder.onstop = recorder.onerror = null;
          if (recorder.state !== "inactive") {
            try { recorder.stop(); } catch { /* track cleanup still runs */ }
          }
        }
        release(); chunks.length = 0;
        emit(event);
      };
      const stop = () => {
        if (done || stopping) return;
        stopping = true;
        clearInterval(poll); clearTimeout(deadline);
        if (!recorder || recorder.state==="inactive") { finish({kind:"cancelled"}); return; }
        try {
          recorder.stop();
          if (!done && !processing) deadline = setTimeout(()=>finish({kind:"error",code:"timeout"}),10_000);
        } catch { finish({kind:"error",code:"service"}); }
      };
      const begin = async () => {
        try {
          emit({kind:"permission"});
          const acquired = await devices.getUserMedia({audio:true});
          if (done) { acquired.getTracks().forEach(track=>track.stop()); return; }
          stream = acquired;
          recorder = new Recorder(stream,{mimeType});
          recorder.ondataavailable = event => {
            if (done) return;
            bytes += event.data.size;
            if (bytes > MAX_VOICE_AUDIO_BYTES) { finish({kind:"error",code:"invalid-audio"}); return; }
            chunks.push(event.data);
          };
          recorder.onerror = () => finish({kind:"error",code:"service"});
          recorder.onstop = () => {
            if (done) return;
            processing=true;
            const audio = new Blob(chunks,{type:recorder!.mimeType || mimeType});
            release(); chunks.length = 0;
            void (async () => {
              try {
                audioFilename(audio);
                emit({kind:"processing"});
                const text = await transcribeBatch(config,audio,config.grant,controller.signal,config.credential,env.request);
                finish({kind:"final",text});
              } catch(error) { finish({kind:"error",code:captureError(error)}); }
            })();
          };
          if (config.silenceMs !== null && env.AudioContext) {
            audioContext = new env.AudioContext();
            await audioContext.resume();
            if (done) return;
            const analyser = audioContext.createAnalyser();
            analyser.fftSize = 512;
            audioContext.createMediaStreamSource(stream).connect(analyser);
            const samples = new Float32Array(analyser.fftSize);
            let lastSound = performance.now();
            poll = setInterval(()=>{
              analyser.getFloatTimeDomainData(samples);
              const rms = Math.sqrt(samples.reduce((sum,value)=>sum+value*value,0)/samples.length);
              if (rms > 0.015) lastSound = performance.now();
              if (performance.now()-lastSound >= config.silenceMs!) stop();
            },100);
          }
          recorder.start(250);
          clearTimeout(deadline);
          deadline = setTimeout(stop,MAX_VOICE_RECORDING_MS);
          emit({kind:"listening"});
        } catch(error) { finish({kind:"error",code:captureError(error)}); }
      };
      deadline = setTimeout(()=>finish({kind:"error",code:"timeout"}),30_000);
      void begin();
      return {stop,cancel:()=>finish({kind:"cancelled"})};
    },
  };
}
