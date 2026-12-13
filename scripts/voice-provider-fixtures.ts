import assert from "node:assert/strict";
import { audioFilename, batchEndpoint, MAX_VOICE_AUDIO_BYTES, transcribeBatch, VoiceError, VOICE_CAPABILITIES } from "../src/lib/voice-providers.js";
import type { BatchConfig, EndpointGrant } from "../src/lib/voice-providers.js";

const local: BatchConfig = { provider: "whisper-local", endpoint: "http://127.0.0.1:8080/inference", model: "", language: "auto", protocol: "whisper-cpp" };
const remote: BatchConfig = { provider: "openai-compatible", endpoint: "https://api.example.test/v1/audio/transcriptions", model: "whisper-1", language: "ru-RU", protocol: "openai" };
const grant = (config: BatchConfig): EndpointGrant => ({ provider: config.provider, endpoint: config.endpoint });
const code = (expected: string) => (error: unknown) => error instanceof VoiceError && error.code === expected;
assert.equal(VOICE_CAPABILITIES.native.interim, true);
assert.equal(VOICE_CAPABILITIES["whisper-local"].transport, "loopback-server");
assert.equal(VOICE_CAPABILITIES["openai-compatible"].interim, false);
for (const endpoint of ["http://localhost:8080/inference", "https://[::1]:8080/inference", local.endpoint]) assert.equal(batchEndpoint("whisper-local", endpoint).href, endpoint);
for (const endpoint of ["broken", "http://evil.test/", "http://localhost.evil.test/", "ftp://localhost/", "http://user:pass@localhost/", "http://localhost/?key=secret", "http://localhost/#fragment"]) assert.throws(() => batchEndpoint("whisper-local", endpoint), code("invalid-endpoint"));
for (const endpoint of ["http://remote.test/", "https://localhost/", "https://127.0.0.1/"]) assert.throws(() => batchEndpoint("openai-compatible", endpoint), code("invalid-endpoint"));
assert.equal(batchEndpoint(remote.provider, remote.endpoint).href, remote.endpoint);
const audio = new Blob(["speech"], { type: "audio/webm;codecs=opus" });
assert.equal(audioFilename(audio), "dictation.webm");
for (const [mime, extension] of [["audio/ogg","ogg"],["audio/mp4","m4a"],["audio/mpeg","mp3"],["audio/wav","wav"],["audio/x-wav","wav"]]) assert.equal(audioFilename(new Blob(["x"], {type:mime})), "dictation."+extension);
for (const bad of [new Blob([], {type:"audio/webm"}), new Blob(["x"], {type:"text/plain"}), new Blob([new Uint8Array(MAX_VOICE_AUDIO_BYTES+1)], {type:"audio/webm"})]) assert.throws(() => audioFilename(bad), code("invalid-audio"));
let calls = 0;
const success: typeof fetch = async (url, options) => {
  calls++;
  assert.equal(options?.redirect, "error");
  assert.equal(options?.credentials, "omit");
  assert.equal(options?.cache, "no-store");
  assert.equal(options?.referrerPolicy, "no-referrer");
  assert.equal(options?.method, "POST");
  const body = options?.body as FormData;
  assert.equal((body.get("file") as File).name, "dictation.webm");
  assert.equal(body.get("response_format"), "json");
  const headers = new Headers(options?.headers);
  if (url === local.endpoint) {
    assert.equal(body.get("language"), "auto");
    assert.equal(body.get("model"), null);
    assert.equal(headers.has("Authorization"), false);
  } else {
    assert.equal(body.get("model"), "whisper-1");
    assert.equal(body.get("language"), "ru");
    assert.equal(headers.get("Authorization"), "Bearer example");
  }
  return Response.json({text:"  привет 🌍  "});
};
const signal = new AbortController().signal;
assert.equal(await transcribeBatch(local,audio,grant(local),signal,undefined,success),"привет 🌍");
assert.equal(await transcribeBatch(remote,audio,grant(remote),signal,{...grant(remote),apiKey:"example"},success),"привет 🌍");
await assert.rejects(transcribeBatch(remote,audio,grant(local),signal,undefined,success),code("not-authorized"));
await assert.rejects(transcribeBatch(remote,audio,grant(remote),signal,{...grant(local),apiKey:"secret"},success),code("not-authorized"));
await assert.rejects(transcribeBatch({...remote,model:" "},audio,grant(remote),signal,undefined,success),code("invalid-endpoint"));
const cancelled = new AbortController(); cancelled.abort();
await assert.rejects(transcribeBatch(local,audio,grant(local),cancelled.signal,undefined,success),code("cancelled"));
assert.equal(calls,2,"Rejected authorization and cancelled requests must not send audio");
for (const [status, expected] of [[401,"authentication"],[403,"authentication"],[429,"rate-limit"],[500,"service"]] as const) {
  await assert.rejects(transcribeBatch(local,audio,grant(local),signal,undefined,async()=>new Response(null,{status})),code(expected));
}
for (const value of [null, 1, {}, {text:4}]) await assert.rejects(transcribeBatch(local,audio,grant(local),signal,undefined,async()=>Response.json(value)),code("invalid-response"));
await assert.rejects(transcribeBatch(local,audio,grant(local),signal,undefined,async()=>new Response("bad json")),code("invalid-response"));
await assert.rejects(transcribeBatch(local,audio,grant(local),signal,undefined,async()=>Response.json({text:" "})),code("no-speech"));
await assert.rejects(transcribeBatch(local,audio,grant(local),signal,undefined,async()=>{throw new TypeError("network");}),code("service"));
const pending: typeof fetch = async (_url, init) => new Promise((_resolve,reject) => init?.signal?.addEventListener("abort",()=>reject(new DOMException("Aborted","AbortError")),{once:true}));
await assert.rejects(transcribeBatch(local,audio,grant(local),signal,undefined,pending,5),code("timeout"));
const during = new AbortController();
const request = transcribeBatch(local,audio,grant(local),during.signal,undefined,pending);
during.abort();
await assert.rejects(request,code("cancelled"));
assert.equal(await transcribeBatch({...remote,language:"auto"},audio,grant(remote),signal,{...grant(remote),apiKey:""},async(_url,init)=>{
  assert.equal(new Headers(init?.headers).has("Authorization"),false);
  assert.equal((init?.body as FormData).has("language"),false);
  return Response.json({text:"ok"});
}),"ok");
assert.equal(await transcribeBatch({...local,language:"en-US"},audio,grant(local),signal,undefined,async(_url,init)=>{
  assert.equal((init?.body as FormData).get("language"),"en");
  return Response.json({text:"ok"});
}),"ok");
console.log("Voice provider transport and endpoint security fixtures passed");
