import assert from "node:assert/strict";
import { authorizedBatchConfig, forgetDeviceVoiceConfig, hasVoiceHostPermission, normalizeDeviceVoiceConfig, readDeviceVoiceConfig, saveDeviceVoiceConfig, voiceDeviceKey } from "../src/lib/voice-device-settings.js";
import { VoiceError } from "../src/lib/voice-providers.js";
const code = (expected:string) => (error:unknown) => error instanceof VoiceError && error.code===expected;
const previous = globalThis.chrome;
const values:Record<string,unknown> = {};
let permitted = true;
let checked:unknown;
Object.defineProperty(globalThis,"chrome",{configurable:true,writable:true,value:{
  storage:{local:{
    get:async(key:string)=>Object.hasOwn(values,key)?{[key]:values[key]}:{},
    set:async(items:Record<string,unknown>)=>{Object.assign(values,items);},
    remove:async(key:string)=>{delete values[key];},
  }},
  permissions:{contains:async(value:unknown)=>{checked=value;return permitted;}},
}});
try {
  assert.equal(await readDeviceVoiceConfig("whisper-local"),null);
  await assert.rejects(authorizedBatchConfig("whisper-local","auto"),code("not-authorized"));
  for (const bad of [null, [], {}, {endpoint:"x".repeat(2050)}, {endpoint:"http://example.test/"}]) assert.throws(()=>normalizeDeviceVoiceConfig("whisper-local",bad),code("invalid-endpoint"));
  const local={endpoint:"http://localhost:8080/inference",protocol:"whisper-cpp",model:"",apiKey:""};
  const remote={endpoint:"https://example.test/v1/audio/transcriptions",protocol:"openai",model:"whisper-1",apiKey:"test"};
  assert.deepEqual(normalizeDeviceVoiceConfig("whisper-local",local),local);
  assert.equal(normalizeDeviceVoiceConfig("whisper-local",{...local,model:undefined}).model,"");
  assert.throws(()=>normalizeDeviceVoiceConfig("openai-compatible",{...remote,model:""}),code("invalid-endpoint"));
  assert.throws(()=>normalizeDeviceVoiceConfig("openai-compatible",{...remote,apiKey:"x\ny"}),code("authentication"));
  assert.equal(normalizeDeviceVoiceConfig("openai-compatible",{...remote,apiKey:undefined}).apiKey,"");
  assert.equal(normalizeDeviceVoiceConfig("openai-compatible",{...remote,protocol:"whisper-cpp"}).protocol,"openai");
  await saveDeviceVoiceConfig("whisper-local",local);
  assert.deepEqual(checked,{origins:["http://localhost/*"]});
  await saveDeviceVoiceConfig("openai-compatible",remote);
  assert.equal((await authorizedBatchConfig("whisper-local","auto")).credential,undefined);
  assert.equal((await authorizedBatchConfig("openai-compatible","ru")).credential?.apiKey,"test");
  assert.equal(await hasVoiceHostPermission(remote.endpoint),true);
  permitted=false;
  await assert.rejects(authorizedBatchConfig("openai-compatible","ru"),code("permission"));
  await assert.rejects(saveDeviceVoiceConfig("openai-compatible",remote),code("permission"));
  await forgetDeviceVoiceConfig("openai-compatible");
  assert.equal(Object.hasOwn(values,voiceDeviceKey("openai-compatible")),false);
  assert.deepEqual(await readDeviceVoiceConfig("whisper-local"),local);
} finally {
  if (previous===undefined) Reflect.deleteProperty(globalThis,"chrome");
  else Object.defineProperty(globalThis,"chrome",{configurable:true,writable:true,value:previous});
}
console.log("Voice device authorization fixtures passed");
