import assert from "node:assert/strict";
import { mock } from "node:test";
import { nativeVoiceAdapter } from "../src/lib/voice-native.js";
import { batchVoiceAdapter } from "../src/lib/voice-batch-capture.js";
import { MAX_VOICE_AUDIO_BYTES, MAX_VOICE_RECORDING_MS, transcribeBatch, VOICE_CAPABILITIES } from "../src/lib/voice-providers.js";
import { normalizeVoicePreferences } from "../src/lib/voice-settings.js";
import type { VoiceEvent } from "../src/lib/voice-providers.js";
import type { BatchVoiceConfig } from "../src/lib/voice-batch-capture.js";

let events:VoiceEvent[]=[];
const emit=(event:VoiceEvent)=>events.push(event);
const last=()=>events.at(-1);
const flush=async()=>{for(let i=0;i<20;i++)await Promise.resolve();};
class Recognition {
  static current:Recognition;
  static behavior:"pending"|"start-failure"|"stop-failure"|"normal"|"stop-pending"="normal";
  lang="";continuous=false;interimResults=false;
  onstart:(()=>void)|null=null;
  onresult:((event:{results:{isFinal:boolean;0:{transcript:string}}[]})=>void)|null=null;
  onerror:((event:{error:string})=>void)|null=null;
  onend:(()=>void)|null=null;
  aborted=0;
  constructor(){Recognition.current=this;}
  start(){if(Recognition.behavior==="start-failure")throw Error("start failed");if(Recognition.behavior!=="pending")this.onstart?.();}
  stop(){if(Recognition.behavior==="stop-failure")throw Error("stop failed");if(Recognition.behavior!=="stop-pending")this.onend?.();}
  abort(){this.aborted++;}
}
const native=nativeVoiceAdapter({SpeechRecognition:Recognition},()=>"en-US");
const config={language:"browser",silenceMs:null};
let session;
for(const behavior of ["pending","start-failure","stop-failure","normal","stop-pending"] as const){
  events=[];Recognition.behavior=behavior;
  mock.timers.enable({apis:["setTimeout","setInterval"]});
  try {
    session=native.start(config,emit);
    const rec=Recognition.current;
    if(behavior==="pending"){
      session.stop();assert.deepEqual(last(),{kind:"cancelled"});
    }else if(behavior==="start-failure"){
      assert.deepEqual(last(),{kind:"error",code:"service"});
    }else if(behavior==="stop-failure"){
      session.stop();assert.deepEqual(last(),{kind:"error",code:"service"});
    }else if(behavior==="normal"){
      rec.onerror?.({error:"aborted"});assert.deepEqual(last(),{kind:"cancelled"});
    }else{
      mock.timers.tick(MAX_VOICE_RECORDING_MS);
      mock.timers.tick(10_000);assert.deepEqual(last(),{kind:"error",code:"timeout"});
    }
    assert.equal(rec.aborted,1);
    const count=events.length;session.cancel();session.stop();assert.equal(events.length,count);
  }finally{mock.timers.reset();}
}
assert.equal(VOICE_CAPABILITIES.native.recognitionMode,"streaming");
assert.deepEqual(VOICE_CAPABILITIES["whisper-local"].permissions,["microphone","endpoint"]);
assert.equal(VOICE_CAPABILITIES["openai-compatible"].languageMode,"explicit-or-automatic");
const a=normalizeVoicePreferences(undefined);a.fallback.push("whisper-local");
assert.deepEqual(normalizeVoicePreferences(undefined).fallback,[],"Default fallback arrays must not be shared");

class Recorder {
  static current:Recorder;
  static supported=true;
  static behavior:"normal"|"start-failure"|"stop-failure"|"stop-pending"|"empty"="normal";
  static isTypeSupported(type:string){return Recorder.supported&&type==="audio/webm;codecs=opus";}
  state="inactive";mimeType:string;
  ondataavailable:((event:{data:Blob})=>void)|null=null;
  onstop:(()=>void)|null=null;
  onerror:(()=>void)|null=null;
  constructor(_stream:unknown,options:{mimeType:string}){this.mimeType=options.mimeType;Recorder.current=this;}
  start(){if(Recorder.behavior==="start-failure")throw Error("start failed");this.state="recording";}
  stop(){
    if(Recorder.behavior==="stop-failure")throw Error("stop failed");
    this.state="inactive";
    if(Recorder.behavior==="stop-pending")return;
    if(Recorder.behavior!=="empty")this.ondataavailable?.({data:new Blob(["synthetic audio"],{type:"audio/webm"})});
    this.onstop?.();
  }
}
let released=0,requests=0;
const stream={getTracks:()=>[{stop:()=>released++}]} as unknown as MediaStream;
const endpoint="http://127.0.0.1:8081/inference";
const batchConfig:BatchVoiceConfig={provider:"whisper-local",endpoint,model:"",language:"auto",protocol:"whisper-cpp",grant:{provider:"whisper-local",endpoint},silenceMs:null};
const env={mediaDevices:{getUserMedia:async()=>stream},Recorder:Recorder as unknown as typeof MediaRecorder,request:async()=>{requests++;return Response.json({text:"test"});}};
const batch=batchVoiceAdapter("whisper-local",env);
assert.throws(()=>batch.start({...batchConfig,credential:{provider:"whisper-local",endpoint:"http://localhost:8081/inference",apiKey:"wrong"}},emit),/not-authorized/);
assert.throws(()=>batch.start({...batchConfig,provider:"openai-compatible"},emit),/not-authorized/);
assert.throws(()=>batch.start({...batchConfig,silenceMs:2000},emit),/unsupported/);
Recorder.supported=false;
assert.equal(batch.available(),false);assert.throws(()=>batch.start(batchConfig,emit),/unsupported/);
Recorder.supported=true;
for(const behavior of ["start-failure","stop-failure","stop-pending","empty"] as const){
  events=[];Recorder.behavior=behavior;
  mock.timers.enable({apis:["setTimeout","setInterval"]});
  try{
    session=batch.start(batchConfig,emit);await flush();
    if(behavior!=="start-failure")session.stop();
    if(behavior==="stop-pending")mock.timers.tick(10_000);
    await flush();
    assert.deepEqual(last(),{kind:"error",code:behavior==="stop-pending"?"timeout":behavior==="empty"?"invalid-audio":"service"});
    session.cancel();
  }finally{mock.timers.reset();}
}
Recorder.behavior="normal";
events=[];
let acquire:(value:MediaStream)=>void=()=>{};
const pending=batchVoiceAdapter("whisper-local",{...env,mediaDevices:{getUserMedia:()=>new Promise<MediaStream>(resolve=>{acquire=resolve;})}});
session=pending.start(batchConfig,emit);session.stop();assert.deepEqual(last(),{kind:"cancelled"});
const beforeRelease=released;acquire(stream);await flush();assert.equal(released,beforeRelease+1);
events=[];
mock.timers.enable({apis:["setTimeout","setInterval"]});
try{
  session=pending.start(batchConfig,emit);mock.timers.tick(30_000);assert.deepEqual(last(),{kind:"error",code:"timeout"});
  acquire(stream);await flush();
}finally{mock.timers.reset();}
events=[];session=batch.start(batchConfig,emit);await flush();
const data=Recorder.current.ondataavailable;
data?.({data:new Blob([new Uint8Array(MAX_VOICE_AUDIO_BYTES+1)],{type:"audio/webm"})});
assert.deepEqual(last(),{kind:"error",code:"invalid-audio"});data?.({data:new Blob(["late"])});session.cancel();
assert.equal(requests,0,"Errors and cancelled recordings must never upload audio");

let closed=0,level=0;
class AudioContextMock {
  static resumePending=false;
  static resumeResolve:()=>void=()=>{};
  resume(){return AudioContextMock.resumePending?new Promise<void>(resolve=>{AudioContextMock.resumeResolve=resolve;}):Promise.resolve();}
  close(){closed++;return Promise.resolve();}
  createAnalyser(){return {fftSize:0,getFloatTimeDomainData:(samples:Float32Array)=>samples.fill(level)};}
  createMediaStreamSource(){return {connect:()=>{}};}
}
const silenceAdapter=batchVoiceAdapter("whisper-local",{...env,AudioContext:AudioContextMock as unknown as typeof AudioContext});
const oldNow=Object.getOwnPropertyDescriptor(performance,"now");let now=0;
Object.defineProperty(performance,"now",{configurable:true,value:()=>now});
try{
  events=[];AudioContextMock.resumePending=true;
  session=silenceAdapter.start({...batchConfig,silenceMs:1000},emit);await flush();
  session.cancel();AudioContextMock.resumeResolve();await flush();assert.deepEqual(last(),{kind:"cancelled"});assert.equal(closed,1);
  AudioContextMock.resumePending=false;events=[];now=0;level=0;
  mock.timers.enable({apis:["setTimeout","setInterval"]});
  try{
    session=silenceAdapter.start({...batchConfig,silenceMs:1000},emit);await flush();
    assert.deepEqual(last(),{kind:"listening"});
    now=800;level=.1;mock.timers.tick(100);
    now=1700;level=0;mock.timers.tick(100);assert.deepEqual(last(),{kind:"listening"});
    now=1900;mock.timers.tick(100);await flush();
    assert.deepEqual(last(),{kind:"final",text:"test"});assert.equal(requests,1);assert.equal(closed,2);
  }finally{mock.timers.reset();}
}finally{
  if(oldNow)Object.defineProperty(performance,"now",oldNow);else Reflect.deleteProperty(performance,"now");
}
const controller=new AbortController();
const audio=new Blob(["test"],{type:"audio/webm"});
const rejection=await transcribeBatch(batchConfig,audio,batchConfig.grant,controller.signal,undefined,async()=>{
  controller.abort();
  return Response.json({text:"late"});
}).then(()=>null,error=>error);
assert.equal(rejection?.code,"cancelled");
const duringJson=new AbortController();
await assert.rejects(transcribeBatch(batchConfig,audio,batchConfig.grant,duringJson.signal,undefined,async()=>{
  const response=Response.json({text:"late"});
  response.json=async()=>{duringJson.abort();return {text:"late"};};
  return response;
}),/cancelled/);
Recognition.behavior="normal";events=[];session=native.start(config,emit);
Recognition.current.abort=()=>{throw Error("already ended");};session.cancel();assert.deepEqual(last(),{kind:"cancelled"});
events=[];Recorder.behavior="stop-pending";session=batch.start(batchConfig,emit);await flush();
session.stop();session.stop();const staleStop=Recorder.current.onstop;session.cancel();staleStop?.();
assert.deepEqual(last(),{kind:"cancelled"});
Recorder.behavior="normal";
events=[];session=batch.start(batchConfig,emit);await flush();Recorder.current.mimeType="";session.stop();await flush();
assert.deepEqual(last(),{kind:"final",text:"test"});
class RejectingCloseContext extends AudioContextMock { close(){return Promise.reject(Error("already closed"));} }
events=[];const rejectClose=batchVoiceAdapter("whisper-local",{...env,AudioContext:RejectingCloseContext as unknown as typeof AudioContext});
session=rejectClose.start({...batchConfig,silenceMs:1000},emit);await flush();session.cancel();await flush();assert.deepEqual(last(),{kind:"cancelled"});
console.log("Voice cancellation, deadlines, silence and capability boundary fixtures passed");
