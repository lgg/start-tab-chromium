import assert from "node:assert/strict";
import { chatGPTQueryUrl, dispatchVoiceText } from "../src/newtab/voice-destinations.js";
import { normalizeVoicePreferences } from "../src/lib/voice-settings.js";
import { VoiceError } from "../src/lib/voice-providers.js";
import type { VoiceDestinationEnvironment } from "../src/newtab/voice-destinations.js";
const text="привет & hello? 🌍";
assert.equal(new URL(chatGPTQueryUrl(text)!).searchParams.get("q"),text);
assert.equal(chatGPTQueryUrl("🌍".repeat(900)),null);
const events:string[]=[];
let allow=false, copyFailed=false;
const env:VoiceDestinationEnvironment={
  copy:async(text)=>{if(copyFailed) throw Error("denied"); events.push("copy:"+text);},
  navigate:async(url,newTab)=>{events.push("nav:"+url+":"+newTab);},
  submitChatGPT:async(url,prompt)=>{assert.equal(new URL(url).searchParams.get("q"),prompt); events.push("submit:"+prompt); return "submitted";},
  autoSendAllowed:async()=>allow,
};
const signal=new AbortController().signal;
const dispatch=(destination:string,prompt=text)=>dispatchVoiceText(prompt,normalizeVoicePreferences({enabled:true,destination}),"https://example.test/?q={query}",signal,env);
assert.equal(await dispatch("chatgpt-review"),"review");
assert.deepEqual(events.splice(0),["copy:"+text,"nav:https://chatgpt.com/:true"]);
assert.equal(await dispatch("copy"),"copied");
assert.deepEqual(events.splice(0),["copy:"+text]);
assert.equal(await dispatch("search"),"navigated");
assert.equal(new URL(events.splice(0)[0]!.slice(4,-5)).searchParams.get("q"),text);
assert.equal(await dispatch("chatgpt-send"),"review");
assert.deepEqual(events.splice(0),["copy:"+text,"nav:https://chatgpt.com/:true"]);
allow=true;
assert.equal(await dispatch("chatgpt-send"),"submitted");
assert.deepEqual(events.splice(0),["submit:"+text]);
assert.equal(await dispatch("chatgpt-send","x".repeat(9000)),"review");
assert.equal(events.splice(0).length,2);
copyFailed=true;
assert.equal(await dispatch("chatgpt-review"),"manual");
assert.deepEqual(events,[]);
const code=(expected:string)=>(error:unknown)=>error instanceof VoiceError&&error.code===expected;
await assert.rejects(dispatch("copy"," "),code("no-speech"));
await assert.rejects(dispatchVoiceText(text,normalizeVoicePreferences({}),undefined,signal,env),code("cancelled"));
await assert.rejects(dispatchVoiceText(text,normalizeVoicePreferences({enabled:true,destination:"search"}),undefined,signal,env),code("invalid-endpoint"));
console.log("Voice destination routing fixtures passed");
