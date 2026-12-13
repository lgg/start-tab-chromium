import assert from "node:assert/strict";
import { mock } from "node:test";
import { browserVoiceDestination, chatGPTQueryUrl, dispatchVoiceText, observedChatGPTPrompt, setVoiceAutoSendAllowed, submitChatGPTOnce, voiceAutoSendAllowed, VOICE_AUTOSEND_KEY } from "../src/newtab/voice-destinations.js";
import { normalizeVoicePreferences } from "../src/lib/voice-settings.js";
import type { VoiceDestinationEnvironment } from "../src/newtab/voice-destinations.js";

const text="проверка 🌍",url=chatGPTQueryUrl(text)!;
const state:Record<string,unknown>={};
let permitted=true,creates=0,reads=0,observations=0,removeCalls=0,requestCalls=0;
let tabId:number|undefined=9;
let pages:Array<Record<string,unknown>>=[];
let result:unknown=false,readFailure=false,scriptFailure=false,abortDuringScript:AbortController|undefined;
let seenTarget:unknown;
const oldChrome=Object.getOwnPropertyDescriptor(globalThis,"chrome");
const oldDoc=Object.getOwnPropertyDescriptor(globalThis,"document");
const oldNavigator=Object.getOwnPropertyDescriptor(globalThis,"navigator");
const oldLocation=Object.getOwnPropertyDescriptor(globalThis,"location");
const oldSetTimeout=globalThis.setTimeout;
Object.defineProperty(globalThis,"chrome",{configurable:true,value:{
  storage:{local:{get:async()=>({...state}),set:async(values:Record<string,unknown>)=>{Object.assign(state,values);},remove:async(key:string)=>{delete state[key];}}},
  permissions:{contains:async()=>permitted,request:async()=>{requestCalls++;return permitted;},remove:async()=>{removeCalls++;return true;}},
  tabs:{
    create:async()=>{creates++;return {id:tabId};},
    get:async()=>{reads++;if(readFailure)throw Error("tab closed");return pages.length>1?pages.shift():pages[0];},
  },
  scripting:{executeScript:async(options:unknown)=>{observations++;seenTarget=options;if(scriptFailure)throw Error("not allowed");abortDuringScript?.abort();return [{result}];}},
}});
const restore=(key:string,descriptor:PropertyDescriptor|undefined)=>{if(descriptor)Object.defineProperty(globalThis,key,descriptor);else Reflect.deleteProperty(globalThis,key);};
const flush=async()=>{for(let i=0;i<100;i++)await Promise.resolve();};
try{
  assert.equal(await voiceAutoSendAllowed(),false);
  permitted=false;assert.equal(await setVoiceAutoSendAllowed(true),false);
  assert.equal(Object.hasOwn(state,VOICE_AUTOSEND_KEY),false);
  permitted=true;assert.equal(await setVoiceAutoSendAllowed(true),true);assert.equal(await voiceAutoSendAllowed(),true);
  permitted=false;assert.equal(await voiceAutoSendAllowed(),false);
  assert.equal(await setVoiceAutoSendAllowed(false),false);assert.equal(removeCalls,1);assert.equal(requestCalls,2);
  Object.defineProperty(globalThis,"document",{configurable:true,value:{querySelectorAll:()=>[{innerText:" "},{textContent:" "+text+" "},{}]}});
  assert.equal(observedChatGPTPrompt(text),true);assert.equal(observedChatGPTPrompt("unrelated"),false);
  const signal=new AbortController().signal;
  await assert.rejects(submitChatGPTOnce("https://example.test/",text,signal),/cancelled/);
  const preCancelled=new AbortController();preCancelled.abort();
  await assert.rejects(submitChatGPTOnce(url,text,preCancelled.signal),/cancelled/);
  assert.equal(creates,0);
  tabId=undefined;assert.equal(await submitChatGPTOnce(url,text,signal),"unconfirmed");tabId=9;
  const immediate=(callback:()=>void)=>{queueMicrotask(callback);return 1;};
  globalThis.setTimeout=immediate as unknown as typeof setTimeout;
  result=true;pages=[{}, {url:"https://chatgpt.com/?q=wrong"}, {url,status:"loading"}, {url,status:"complete"}];
  assert.equal(await submitChatGPTOnce(url,text,signal),"submitted");assert.equal(reads,4);assert.equal(observations,1);
  assert.equal((seenTarget as {target:{tabId:number}}).target.tabId,9);
  for(const other of ["https://blocked.example/","https://chatgpt.com/login","https://chatgpt.com/auth","https://chatgpt.com/settings","not a URL"]){
    pages=[{url:other,status:"complete"}];assert.equal(await submitChatGPTOnce(url,text,signal),"unconfirmed");
  }
  pages=[{url:"https://chatgpt.com/uc/abc-123",status:"complete"}];result=false;
  const before=observations;assert.equal(await submitChatGPTOnce(url,text,signal),"unconfirmed");assert.equal(observations-before,30);
  result=true;readFailure=true;assert.equal(await submitChatGPTOnce(url,text,signal),"unconfirmed");readFailure=false;
  scriptFailure=true;assert.equal(await submitChatGPTOnce(url,text,signal),"unconfirmed");scriptFailure=false;
  abortDuringScript=new AbortController();assert.equal(await submitChatGPTOnce(url,text,abortDuringScript.signal),"unconfirmed");abortDuringScript=undefined;
  globalThis.setTimeout=oldSetTimeout;
  mock.timers.enable({apis:["setTimeout"]});
  try{
    const during=new AbortController(),pending=submitChatGPTOnce(url,text,during.signal);await flush();during.abort();mock.timers.tick(500);
    assert.equal(await pending,"unconfirmed");
  }finally{mock.timers.reset();}
  const clipboard:string[]=[];
  Object.defineProperty(globalThis,"navigator",{configurable:true,value:{clipboard:{writeText:async(value:string)=>clipboard.push(value)}}});
  const destination=browserVoiceDestination();
  await destination.copy(text);assert.deepEqual(clipboard,[text]);
  const beforeNav=creates;await destination.navigate("https://example.test/",true);assert.equal(creates,beforeNav+1);
  const location={href:""};Object.defineProperty(globalThis,"location",{configurable:true,value:location});
  await destination.navigate("https://example.test/",false);assert.equal(location.href,"https://example.test/");
  let dispatched=0;
  const abortCopy=new AbortController(),abortAuth=new AbortController();
  const env:VoiceDestinationEnvironment={
    copy:async()=>{abortCopy.abort();},
    navigate:async()=>{dispatched++;},
    submitChatGPT:async()=>{dispatched++;return "submitted";},
    autoSendAllowed:async()=>{abortAuth.abort();return true;},
  };
  await assert.rejects(dispatchVoiceText(text,normalizeVoicePreferences({enabled:true,destination:"chatgpt-review"}),undefined,abortCopy.signal,env),/cancelled/);
  await assert.rejects(dispatchVoiceText(text,normalizeVoicePreferences({enabled:true,destination:"chatgpt-send"}),undefined,abortAuth.signal,env),/cancelled/);
  assert.equal(dispatched,0);
  console.log("Voice destination permission, cancellation and at-most-once observation fixtures passed");
}finally{
  globalThis.setTimeout=oldSetTimeout;
  restore("chrome",oldChrome);restore("document",oldDoc);restore("navigator",oldNavigator);restore("location",oldLocation);
}
