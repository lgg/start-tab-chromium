import assert from "node:assert/strict";
import { nativeVoiceAdapter, assembleSpeech } from "../src/lib/voice-native.js";
import { batchVoiceAdapter } from "../src/lib/voice-batch-capture.js";
import type { VoiceEvent } from "../src/lib/voice-providers.js";
import type { BatchVoiceConfig } from "../src/lib/voice-batch-capture.js";

class FakeRecognition {
  static current: FakeRecognition;
  lang=""; continuous=false; interimResults=false;
  onstart:(()=>void)|null=null;
  onresult:((event:{results:{isFinal:boolean;0:{transcript:string}}[]})=>void)|null=null;
  onerror:((event:{error:string})=>void)|null=null;
  onend:(()=>void)|null=null;
  aborted=0; stopped=0;
  constructor(){FakeRecognition.current=this;}
  start(){this.onstart?.();}
  stop(){this.stopped++;this.onend?.();}
  abort(){this.aborted++;}
}
const item=(transcript:string,isFinal:boolean)=>({0:{transcript},isFinal});
assert.deepEqual(assembleSpeech([item(" hello ",true),item("world",false),item(" ",true)]),{final:"hello",interim:"world"});
const adapter=nativeVoiceAdapter({webkitSpeechRecognition:FakeRecognition},()=>"ru-RU");
assert.equal(adapter.available(),true);
assert.equal(nativeVoiceAdapter({},()=>"en").available(),false);
assert.throws(()=>nativeVoiceAdapter({},()=>"en").start({language:"browser",silenceMs:null},()=>{}),/unsupported/);
assert.throws(()=>adapter.start({language:"auto",silenceMs:null},()=>{}),/unsupported/);
let events:VoiceEvent[]=[];
const emit=(event:VoiceEvent)=>events.push(event);
const reset=()=>{events=[];};
let session=adapter.start({language:"browser",silenceMs:null},emit);
let recognition=FakeRecognition.current;
assert.equal(recognition.lang,"ru-RU");
assert.equal(recognition.continuous,true);
assert.equal(recognition.interimResults,true);
recognition.onresult?.({results:[item("hello",true),item("wor",false)]});
recognition.onresult?.({results:[item("hello",true),item("world",true)]});
session.stop();session.stop();session.cancel();
assert.deepEqual(events,[{kind:"permission"},{kind:"listening"},{kind:"interim",text:"hello wor"},{kind:"interim",text:"hello world"},{kind:"final",text:"hello world"}]);
assert.equal(recognition.stopped,1);
for(const [error,expected] of [["not-allowed","permission"],["service-not-allowed","permission"],["audio-capture","permission"],["no-speech","no-speech"],["network","offline"],["language-not-supported","unsupported"],["unknown","service"]] as const){
  reset();adapter.start({language:"en",silenceMs:null},emit);recognition=FakeRecognition.current;recognition.onerror?.({error});
  assert.deepEqual(events.at(-1),{kind:"error",code:expected});
}
reset();session=adapter.start({language:"en",silenceMs:null},emit);recognition=FakeRecognition.current;const stale=recognition.onresult;
session.cancel();stale?.({results:[item("late",true)]});assert.equal(recognition.aborted,1);assert.deepEqual(events.at(-1),{kind:"cancelled"});
reset();session=adapter.start({language:"en",silenceMs:null},emit);session.stop();assert.deepEqual(events.at(-1),{kind:"error",code:"no-speech"});
reset();session=adapter.start({language:"en",silenceMs:5},emit);await new Promise(r=>setTimeout(r,20));assert.deepEqual(events.at(-1),{kind:"error",code:"no-speech"});

class FakeRecorder {
  static current:FakeRecorder;
  static isTypeSupported(type:string){return type==="audio/webm;codecs=opus";}
  state="inactive";mimeType:string;
  ondataavailable:((event:{data:Blob})=>void)|null=null;
  onstop:(()=>void)|null=null;
  onerror:(()=>void)|null=null;
  constructor(_stream:unknown,options:{mimeType:string}){this.mimeType=options.mimeType;FakeRecorder.current=this;}
  start(){this.state="recording";}
  stop(){this.state="inactive";this.ondataavailable?.({data:new Blob(["voice"],{type:"audio/webm"})});this.onstop?.();}
}
let released=0,requests=0;
const stream={getTracks:()=>[{stop:()=>released++}]} as unknown as MediaStream;
const config:BatchVoiceConfig={provider:"whisper-local",endpoint:"http://127.0.0.1:8080/inference",model:"",language:"auto",protocol:"whisper-cpp",grant:{provider:"whisper-local",endpoint:"http://127.0.0.1:8080/inference"},silenceMs:null};
const env={mediaDevices:{getUserMedia:async()=>stream},Recorder:FakeRecorder as unknown as typeof MediaRecorder,request:async()=>{requests++;return new Response(JSON.stringify({text:"hello"}),{status:200});}};
const batch=batchVoiceAdapter("whisper-local",env);
assert.equal(batch.available(),true);
assert.equal(batchVoiceAdapter("whisper-local",{}).available(),false);
assert.throws(()=>batch.start({...config,grant:{...config.grant,endpoint:"http://localhost:8080/inference"}},emit),/not-authorized/);
assert.throws(()=>batchVoiceAdapter("whisper-local",{}).start(config,emit),/unsupported/);
const tick=()=>new Promise(r=>setTimeout(r,0));
reset();session=batch.start(config,emit);await tick();assert.equal(events.at(-1)?.kind,"listening");session.stop();await tick();
assert.deepEqual(events.map(event=>event.kind),["permission","listening","processing","final"]);assert.equal(released,1);assert.equal(requests,1);
reset();session=batch.start(config,emit);await tick();session.cancel();await tick();assert.equal(requests,1);assert.equal(released,2);assert.equal(events.at(-1)?.kind,"cancelled");
reset();session=batch.start(config,emit);session.cancel();await tick();assert.equal(released,3);assert.equal(requests,1);
reset();const denied=batchVoiceAdapter("whisper-local",{...env,mediaDevices:{getUserMedia:async()=>{throw new DOMException("denied","NotAllowedError");}}});denied.start(config,emit);await tick();assert.deepEqual(events.at(-1),{kind:"error",code:"permission"});
reset();session=batch.start(config,emit);await tick();FakeRecorder.current.onerror?.();assert.equal(released,4);assert.deepEqual(events.at(-1),{kind:"error",code:"service"});
console.log("Voice native and batch capture fixtures passed");
