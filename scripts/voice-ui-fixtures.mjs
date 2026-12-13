import assert from "node:assert/strict";
import { installDom, installChrome, browserEvent, host, one, button, field, value, event, submit, until, delay, i18n } from "./ui-fixture-dom.mjs";
import { createBlockInstance, createDefaultStartPageSettings, normalizeStartPageSettings } from "../src/lib/start-page-settings.js";
import { normalizeRuntimeState } from "../src/lib/start-page-runtime.js";
import { editBlockInstance } from "../src/lib/block-settings-editor.js";
import { exportBackup, migrateBackup } from "../src/lib/backup.js";
import { normalizeVoicePreferences } from "../src/lib/voice-settings.js";
import { renderSearch } from "../src/newtab/block-renderers-static.js";
import { beginVoiceSession, checkVoiceReadiness, clearVoiceDrafts, pruneVoiceDrafts, voiceEngineAvailable } from "../src/newtab/voice-widget.js";
import { createPortableVoiceControls, createDeviceVoiceOptions } from "../src/options/voice-options.js";
import { observedChatGPTPrompt, submitChatGPTOnce, chatGPTQueryUrl, setVoiceAutoSendAllowed, voiceAutoSendAllowed, VOICE_AUTOSEND_KEY } from "../src/newtab/voice-destinations.js";
import { voiceDeviceKey } from "../src/lib/voice-device-settings.js";

const dom=await installDom();
const settings=createDefaultStartPageSettings(100);
settings.startTab.enabled=true;
settings.voice=normalizeVoicePreferences({enabled:true,destination:"copy",shortcut:"alt-shift-v"});
settings.layout.blocks=[];
const runtime=normalizeRuntimeState(undefined,settings);
const control=installChrome({startPageSettings:settings,startPageRuntimeState:runtime,blockedSites:[]});
const removed=browserEvent();
let permitted=true,requested=[],permissionFailure=false;
chrome.permissions={
  contains:async()=>{if(permissionFailure)throw Error("permission check failed");return permitted;},
  request:async spec=>{requested.push(spec);return permitted;},
  remove:async()=>{permitted=false;removed.emit({permissions:["scripting"]});return true;},
  onRemoved:removed,
};
const copied=[];
let copyFailure=false;
Object.defineProperty(navigator,"clipboard",{configurable:true,value:{writeText:async text=>{if(copyFailure)throw Error("clipboard denied");copied.push(text);}}});
class Recognition {
  static current;
  static instances=[];
  lang="";continuous=false;interimResults=false;
  constructor(){Recognition.current=this;Recognition.instances.push(this);}
  start(){this.onstart?.();}
  stop(){this.onend?.();}
  abort(){this.aborted=true;}
  result(text,final=true){this.onresult?.({results:[{isFinal:final,0:{transcript:text}}]});}
  error(error){this.onerror?.({error});}
}
window.SpeechRecognition=Recognition;
const mounts=[];
let serial=0;
function mount(overrides={},global=settings.voice,existing,editingLayout=false){
  const block=existing??createBlockInstance("search",{id:"voice-"+(++serial)});
  if(!existing)block.config.voice=overrides;
  const snapshot={...settings,voice:global,layout:{...settings.layout,blocks:[block]}};
  const root=host(),cleanups=[];
  renderSearch(block,root,{i18n,settings:snapshot,runtime,editingLayout,setRuntime:async()=>({ok:true}),requestRender:()=>{},reportError:error=>{throw error;},registerCleanup:fn=>cleanups.push(fn)});
  const item={root,block,snapshot,dispose:()=>{for(const cleanup of cleanups.splice(0))cleanup();root.remove();}};
  mounts.push(item);return item;
}
const mic=m=>one(m.root,".voice-mic");
const panel=m=>one(m.root,".voice-panel");
const transcript=m=>one(m.root,".voice-transcript");
const state=m=>panel(m).dataset.state;
const status=m=>one(m.root,".voice-status").textContent;
const start=async m=>{mic(m).click();await until(()=>state(m)==="listening","native recording");return Recognition.current;};
const finish=async(m,text)=>{Recognition.current.result(text);button(panel(m),"voiceStop").click();await until(()=>state(m)==="ready","final transcript");};
const option=(root,key)=>one([...root.querySelectorAll("label")].find(node=>node.querySelector(".option-field__label")?.textContent===key),"input,select");
try{
  const listenerBaseline=chrome.storage.onChanged.listeners.size;
  for(const item of [mount({},normalizeVoicePreferences({enabled:false})),mount({enabled:false}),mount({},settings.voice,undefined,true)]){
    assert.equal(item.root.querySelector(".voice-mic"),null);
    assert.equal(item.root.querySelector(".voice-panel"),null);
    item.dispose();
  }
  assert.equal(chrome.storage.onChanged.listeners.size,listenerBaseline);
  assert.equal(Recognition.instances.length,0);
  assert.equal(voiceEngineAvailable(settings.voice),true);
  await checkVoiceReadiness(settings.voice);
  assert.equal(Recognition.instances.length,0,"Configuration check must not request microphone access");
  await assert.rejects(checkVoiceReadiness({...settings.voice,enabled:false}),/cancelled/);
  await assert.rejects(checkVoiceReadiness({...settings.voice,language:"auto"}),/unsupported/);
  assert.equal(await beginVoiceSession(settings.voice,()=>{},()=>false),null);
  const oldConstructor=window.SpeechRecognition;delete window.SpeechRecognition;
  assert.equal(voiceEngineAvailable(settings.voice),false);
  await assert.rejects(checkVoiceReadiness(settings.voice),/unsupported/);
  window.SpeechRecognition=oldConstructor;
  const a=mount();
  assert.equal(panel(a).hidden,true);assert.equal(mic(a).type,"button");
  const rec=await start(a);rec.result("partial",false);
  assert.equal(one(a.root,".voice-interim").textContent,"partial");
  assert.equal(transcript(a).value,"");
  assert.equal(button(panel(a),"voiceDestination_copy").disabled,true);
  await finish(a,"hello");
  assert.equal(transcript(a).value,"hello");assert.equal(document.activeElement,transcript(a));
  value(transcript(a),"edited");
  button(panel(a),"voiceContinue").click();await until(()=>state(a)==="listening");
  await finish(a,"world");assert.equal(transcript(a).value,"edited world");
  copyFailure=true;button(panel(a),"voiceCopy").click();await until(()=>status(a)==="voiceDispatch_manual");
  copyFailure=false;button(panel(a),"voiceCopy").click();await until(()=>status(a)==="voiceDispatch_copied");
  assert.equal(copied.at(-1),"edited world");
  button(panel(a),"voiceDestination_copy").click();await until(()=>state(a)==="sent");assert.equal(copied.at(-1),"edited world");
  const savedBlock=a.block;a.dispose();
  const remount=mount({},settings.voice,savedBlock);
  assert.equal(state(remount),"sent");assert.equal(transcript(remount).value,"edited world");
  assert.equal(button(panel(remount),"voiceDestination_copy").disabled,true,"Rerender must not enable a repeated submission");
  button(panel(remount),"cancel").click();assert.equal(panel(remount).hidden,true);
  assert.equal(transcript(remount).value,"");
  await start(remount);await finish(remount,"retained");
  remount.dispose();
  const preserved=mount({},settings.voice,savedBlock);assert.equal(transcript(preserved).value,"retained");assert.equal(state(preserved),"ready");
  preserved.dispose();pruneVoiceDrafts({...settings,voice:normalizeVoicePreferences({enabled:false})});
  const afterDisable=mount({},settings.voice,savedBlock);assert.equal(transcript(afterDisable).value,"");assert.equal(panel(afterDisable).hidden,true);
  const prior=await start(afterDisable);
  const second=mount();await start(second);assert.equal(prior.aborted,true);assert.equal(state(afterDisable),"cancelled");
  assert.equal(transcript(second).value,"");
  const active=Recognition.current;removed.emit({permissions:["scripting"]});assert.equal(active.aborted,true);assert.equal(state(second),"cancelled");
  await start(second);chrome.storage.onChanged.emit({[voiceDeviceKey("whisper-local")]:{newValue:{}}},"local");assert.equal(state(second),"cancelled");
  await start(second);const old=Recognition.current;
  chrome.storage.onChanged.emit({startPageSettings:{newValue:{...second.snapshot,voice:normalizeVoicePreferences({enabled:false})}}},"local");
  assert.equal(old.aborted,true);assert.equal(mic(second).hidden,true);assert.equal(mic(second).disabled,true);
  const hidden=mount({showMic:false,shortcut:"alt-shift-v"});assert.equal(mic(hidden).hidden,true);
  const search=one(hidden.root,"input");
  search.dispatchEvent(new window.KeyboardEvent("keydown",{bubbles:true,code:"KeyV",altKey:true,shiftKey:true}));
  await until(()=>state(hidden)==="listening");button(panel(hidden),"cancel").click();assert.equal(document.activeElement,search);
  const fallback=mount({fallback:["openai-compatible"]});
  await start(fallback);Recognition.current.error("network");await until(()=>state(fallback)==="error");
  assert.match(status(fallback),/voiceFallbackNext/);
  let prompts=0;window.confirm=()=>{prompts++;return false;};
  button(panel(fallback),"voiceRetry").click();assert.equal(prompts,1);assert.equal(state(fallback),"error");
  window.confirm=()=>true;
  button(panel(fallback),"voiceRetry").click();await until(()=>state(fallback)==="error");assert.match(status(fallback),/voiceError_/);
  // A genuinely configured batch fallback starts a new recording only after consent.
  class Recorder {
    static isTypeSupported(type){return type==="audio/webm;codecs=opus";}
    state="inactive";
    constructor(_stream,options){this.mimeType=options.mimeType;}
    start(){this.state="recording";}
    stop(){this.state="inactive";this.ondataavailable?.({data:new Blob(["synthetic audio"],{type:"audio/webm"})});this.onstop?.();}
  }
  let released=0,uploads=0;
  Object.defineProperty(globalThis,"MediaRecorder",{configurable:true,value:Recorder});
  Object.defineProperty(navigator,"mediaDevices",{configurable:true,value:{getUserMedia:async()=>({getTracks:()=>[{stop:()=>released++}]})}});
  const remoteKey=voiceDeviceKey("openai-compatible"),remoteEndpoint="https://api.example.test/v1/audio/transcriptions";
  control.state[remoteKey]={endpoint:remoteEndpoint,model:"example",protocol:"openai",apiKey:"test-key"};
  const oldFetch=globalThis.fetch;
  globalThis.fetch=async (target,init)=>{uploads++;assert.equal(target,remoteEndpoint);assert.equal(new Headers(init.headers).get("Authorization"),"Bearer test-key");return Response.json({text:"batch result"});};
  try{
    const remotePrefs=normalizeVoicePreferences({enabled:true,engine:"openai-compatible",language:"auto"});
    assert.equal(voiceEngineAvailable(remotePrefs),true);
    await checkVoiceReadiness(remotePrefs);assert.equal(uploads,0);
    const remoteFallback=mount({fallback:["openai-compatible"]});
    await start(remoteFallback);Recognition.current.error("network");assert.equal(state(remoteFallback),"error");
    window.confirm=()=>false;button(panel(remoteFallback),"voiceRetry").click();assert.equal(uploads,0);
    window.confirm=()=>true;button(panel(remoteFallback),"voiceRetry").click();await until(()=>state(remoteFallback)==="listening");
    assert.equal(one(remoteFallback.root,".voice-interim").textContent,"");
    button(panel(remoteFallback),"voiceStop").click();await until(()=>state(remoteFallback)==="ready");
    assert.equal(transcript(remoteFallback).value,"batch result");assert.equal(released,1);assert.equal(uploads,1);
    const cancelledBatch=mount({engine:"openai-compatible"});mic(cancelledBatch).click();await until(()=>state(cancelledBatch)==="listening");
    button(panel(cancelledBatch),"cancel").click();assert.equal(released,2);assert.equal(uploads,1);
    const abortedNative=mount();await start(abortedNative);Recognition.current.error("aborted");assert.equal(state(abortedNative),"cancelled");
  }finally{globalThis.fetch=oldFetch;Reflect.deleteProperty(globalThis,"MediaRecorder");Reflect.deleteProperty(navigator,"mediaDevices");delete control.state[remoteKey];}
  const auto=mount({autoAction:true});await start(auto);Recognition.current.result("automatic");button(panel(auto),"voiceStop").click();await until(()=>state(auto)==="sent");assert.equal(copied.at(-1),"automatic");
  const review=mount({destination:"chatgpt-review"});await start(review);await finish(review,"safe review");button(panel(review),"voiceDestination_chatgpt_review").click();await until(()=>state(review)==="sent");
  assert.ok(control.calls.some(call=>Array.isArray(call)&&call[0]==="create"&&call[1].url==="https://chatgpt.com/"));
  assert.equal(copied.at(-1),"safe review");
  const invalid=mount({destination:"search"});invalid.block.config.providers=[];
  await start(invalid);await finish(invalid,"query");
  button(panel(invalid),"voiceDestination_search").click();await until(()=>state(invalid)==="sent");assert.equal(status(invalid),"voiceDispatch_unconfirmed");
  const cancelPage=mount();await start(cancelPage);const live=Recognition.current;window.dispatchEvent(new window.Event("pagehide"));assert.equal(live.aborted,true);
  for(const item of mounts)item.dispose();clearVoiceDrafts();

  const form=createPortableVoiceControls(i18n,undefined);document.body.append(form.root);
  assert.equal(form.read().enabled,false);assert.equal(option(form.root,"voiceEngine").disabled,true);
  const enable=option(form.root,"voiceEnabled");enable.checked=true;event(enable,"change");
  value(option(form.root,"voiceEngine"),"whisper-local","change");
  assert.match(form.root.textContent,/voiceTransport_loopback_server/);
  option(form.root,"voiceSilence").checked=true;event(option(form.root,"voiceSilence"),"change");
  value(option(form.root,"voiceSilenceMs"),"3200");value(option(form.root,"voiceLanguage"),"ru-RU");
  value(option(form.root,"voiceDestination"),"search");value(option(form.root,"voiceFallbackFirst"),"native");
  assert.equal(form.read().silenceMs,3200);assert.equal(form.read().language,"ru-RU");assert.equal(form.read().engine,"whisper-local");
  assert.deepEqual(form.read().fallback,["native"]);assert.equal(form.signature(),JSON.stringify(form.read()));
  button(form.root,"voiceReset").click();assert.deepEqual(form.read(),normalizeVoicePreferences(undefined));form.root.remove();

  const local=voiceDeviceKey("whisper-local"),remote=voiceDeviceKey("openai-compatible");
  control.state[local]={endpoint:"http://127.0.0.1:8081/inference",model:"",protocol:"whisper-cpp",apiKey:"private-local-key"};
  control.state[remote]={endpoint:"https://api.example.test/v1/audio/transcriptions",model:"example",protocol:"openai",apiKey:"private-remote-key"};
  control.state[VOICE_AUTOSEND_KEY]=true;
  const device=createDeviceVoiceOptions(i18n,settings.voice);document.body.append(device);
  await until(()=>device.textContent.includes("voiceEndpointAuthorized"));
  const editors=device.querySelectorAll("fieldset");assert.equal(editors.length,2);
  assert.equal(option(editors[0],"voiceApiKey").value,"");assert.equal(option(editors[0],"voiceApiKey").placeholder,"voiceKeySaved");
  assert.equal(option(editors[0],"voiceEndpoint").value,control.state[local].endpoint);
  value(option(editors[0],"voiceEndpoint"),"https://remote.example.test/inference");button(editors[0],"voiceAuthorizeEndpoint").click();await until(()=>editors[0].textContent.includes("voiceError_invalid_endpoint"));
  permitted=false;
  value(option(editors[0],"voiceEndpoint"),"http://127.0.0.1:8082/inference");
  button(editors[0],"voiceAuthorizeEndpoint").click();await until(()=>editors[0].textContent.includes("voiceError_permission"));
  assert.equal(control.state[local].endpoint,"http://127.0.0.1:8081/inference");
  permitted=true;
  button(editors[0],"voiceAuthorizeEndpoint").click();await until(()=>control.state[local].endpoint==="http://127.0.0.1:8082/inference");
  assert.equal(control.state[local].apiKey,"","Changed endpoint must not reuse the previous credential");
  await until(()=>!button(editors[0],"voiceForgetEndpoint").disabled);
  button(editors[0],"voiceForgetEndpoint").click();await until(()=>!Object.hasOwn(control.state,local));
  button(editors[1],"Groq · whisper-large-v3-turbo").click();
  assert.equal(option(editors[1],"voiceEndpoint").value,"https://api.groq.com/openai/v1/audio/transcriptions");
  button(device,"voiceCheckSetup").click();await until(()=>device.textContent.includes("voiceSetupReady"));
  delete window.SpeechRecognition;button(device,"voiceCheckSetup").click();await until(()=>device.textContent.includes("voiceError_unsupported"));window.SpeechRecognition=Recognition;
  button(device,"voiceTest").click();await until(()=>device.textContent.includes("voiceState_listening"));
  Recognition.current.result("test partial",false);assert.match(device.textContent,/test partial/);
  Recognition.current.result("test final");button(device,"voiceStop").click();await until(()=>device.textContent.includes("test final"));
  button(device,"voiceTest").click();await until(()=>device.textContent.includes("voiceState_listening"));
  removed.emit({permissions:["scripting"]});assert.equal(Recognition.current.aborted,true);
  button(device,"voiceTest").click();await until(()=>device.textContent.includes("voiceState_listening"));
  chrome.storage.onChanged.emit({startPageSettings:{newValue:{...settings,voice:normalizeVoicePreferences({enabled:false})}}},"local");
  assert.equal(button(device,"voiceTest").disabled,true);assert.equal(Recognition.current.aborted,true);
  device.remove();await delay();
  const disabled=createDeviceVoiceOptions(i18n,normalizeVoicePreferences(undefined));document.body.append(disabled);
  assert.equal(button(disabled,"voiceTest").disabled,true);assert.equal(button(disabled,"voiceCheckSetup").disabled,true);disabled.remove();

  // Existing backup allowlist, including portable overrides, must strip all device secrets.
  const source=createBlockInstance("search",{id:"backup-voice"});
  source.config.voice={enabled:true,engine:"whisper-local",language:"ru-RU",apiKey:"injected secret"};
  const normalized=normalizeStartPageSettings({...settings,voice:{...settings.voice,endpoint:"https://secret.test",apiKey:"injected global secret"},layout:{...settings.layout,blocks:[source]}});
  control.state.startPageSettings=normalized;
  control.state.startPageRuntimeState=normalizeRuntimeState(undefined,normalized);
  const bundle=await exportBackup();
  assert.deepEqual(bundle.storage.startPageSettings.voice,normalized.voice);
  assert.deepEqual(bundle.storage.startPageSettings.layout.blocks[0].config.voice,{enabled:true,engine:"whisper-local",language:"ru-RU"});
  const json=JSON.stringify(bundle);
  for(const secret of ["private-remote-key","injected secret","injected global secret",remote,local,VOICE_AUTOSEND_KEY,"https://secret.test"])assert.ok(!json.includes(secret));
  assert.deepEqual(migrateBackup(bundle).storage.startPageSettings,normalized);

  const dialogPromise=editBlockInstance(source,i18n);
  const dialog=one(document,"dialog[open]");
  value(field(dialog,"voiceEnabled"),"false","change");
  value(field(dialog,"voiceEngine"),"native","change");
  value(field(dialog,"voiceShowMic"),"false","change");
  value(field(dialog,"voiceShortcut"),"alt-shift-v","change");
  value(field(dialog,"voiceCompletionMode"),"silence","change");value(field(dialog,"voiceSilenceMs"),"3500");
  value(field(dialog,"voiceAutoAction"),"true","change");
  value(field(dialog,"voiceNewTab"),"false","change");
  value(field(dialog,"voiceFallbackCustom"),"custom","change");value(field(dialog,"voiceFallbackFirst"),"whisper-local","change");
  submit(one(dialog,"form"));
  const saved=await dialogPromise;
  assert.deepEqual(saved.config.voice,{enabled:false,showMic:false,engine:"native",language:"ru-RU",silenceMs:3500,autoAction:true,shortcut:"alt-shift-v",newTab:false,fallback:["whisper-local"]});

  const blockerOnlyDialogPromise=editBlockInstance(saved,i18n,undefined,false);
  const blockerOnlyDialog=one(document,"dialog[open]");
  assert.ok(!blockerOnlyDialog.textContent.includes("voiceEnabled"));
  value(field(blockerOnlyDialog,"searchPlaceholderLabel"),"Updated text search");
  submit(one(blockerOnlyDialog,"form"));
  const blockerOnlySaved=await blockerOnlyDialogPromise;
  assert.deepEqual(blockerOnlySaved.config.voice,saved.config.voice,"Blocker-only editing must preserve hidden portable voice settings");
  assert.equal(blockerOnlySaved.config.placeholder,"Updated text search");

  // Confirmation checks only the intended tab, not arbitrary composers.
  permitted=true;
  assert.equal(await setVoiceAutoSendAllowed(true),true);
  assert.equal(await voiceAutoSendAllowed(),true);
  const message=host();message.dataset.messageRole="user";message.textContent="matching prompt";
  assert.equal(observedChatGPTPrompt("matching prompt"),true);assert.equal(observedChatGPTPrompt("different"),false);message.remove();
  chrome.scripting={executeScript:async options=>{assert.equal(options.target.tabId,9);assert.deepEqual(options.args,["matching prompt"]);return [{result:true}];}};
  control.tab={id:9,url:"https://chatgpt.com/c/abc-123",status:"complete"};
  const prompt="matching prompt",url=chatGPTQueryUrl(prompt),signal=new AbortController().signal;
  assert.equal(await submitChatGPTOnce(url,prompt,signal),"submitted");
  control.tab={id:9,url:"https://blocked.example/",status:"complete"};
  assert.equal(await submitChatGPTOnce(url,prompt,signal),"unconfirmed");
  control.tab={id:9,url:"https://chatgpt.com/auth/login",status:"complete"};
  assert.equal(await submitChatGPTOnce(url,prompt,signal),"unconfirmed");
  await assert.rejects(submitChatGPTOnce("https://example.test/",prompt,signal),/cancelled/);
  await setVoiceAutoSendAllowed(false);assert.equal(await voiceAutoSendAllowed(),false);
  assert.ok(requested.some(request=>request.permissions?.includes("scripting")));

  // Draft lifetime: all independent causes of invalidation, and a matching
  // snapshot that must preserve a finalized transcript.
  permitted=true;
  const draftCase=async (change,retained=false)=>{
    const item=mount();await start(item);await finish(item,"draft lifecycle");
    item.dispose();
    pruneVoiceDrafts(change(item.snapshot,item.block));
    const restored=mount({},settings.voice,item.block);
    assert.equal(transcript(restored).value,retained?"draft lifecycle":"");
    restored.dispose();clearVoiceDrafts();
  };
  await draftCase(s=>({...s,startTab:{...s.startTab,enabled:false}}));
  await draftCase(s=>({...s,layout:{...s.layout,blocks:[]}}));
  await draftCase((s,b)=>({...s,layout:{...s.layout,blocks:[{...b,enabled:false}]}}));
  await draftCase(s=>({...s,voice:{...s.voice,enabled:false}}));
  await draftCase(s=>({...s,voice:{...s.voice,language:"fr-FR"}}));
  await draftCase(s=>s,true);
  let currentChecks=0;
  assert.equal(await beginVoiceSession(settings.voice,()=>assert.fail("Stale start emitted"),()=>++currentChecks===1),null);
  const lifecycle=mount({shortcut:"none"});
  await start(lifecycle);
  mic(lifecycle).click();await until(()=>state(lifecycle)==="error");
  assert.match(status(lifecycle),/voiceError_no_speech/);
  mic(lifecycle).click();await until(()=>state(lifecycle)==="listening");
  Recognition.current.result("keyboard");
  event(transcript(lifecycle),"input"); // read-only while recording
  mic(lifecycle).click();await until(()=>state(lifecycle)==="ready");
  value(transcript(lifecycle),"");assert.equal(button(panel(lifecycle),"voiceDestination_copy").disabled,true);
  value(transcript(lifecycle),"copy retry");
  copyFailure=true;button(panel(lifecycle),"voiceDestination_copy").click();
  await until(()=>status(lifecycle)==="voiceDispatch_manual");
  assert.equal(state(lifecycle),"ready");
  copyFailure=false;button(panel(lifecycle),"voiceDestination_copy").click();await until(()=>state(lifecycle)==="sent");
  mic(lifecycle).click();assert.equal(panel(lifecycle).hidden,true);
  lifecycle.dispose();
  const keys=mount();
  const keyInput=one(keys.root,"input");
  for(const mods of [{code:"KeyA",altKey:true,shiftKey:true},{code:"KeyV",shiftKey:true},{code:"KeyV",altKey:true},{code:"KeyV",altKey:true,shiftKey:true,ctrlKey:true},{code:"KeyV",altKey:true,shiftKey:true,metaKey:true},{code:"KeyV",altKey:true,shiftKey:true,repeat:true}]){
    keyInput.dispatchEvent(new window.KeyboardEvent("keydown",{bubbles:true,...mods}));
    assert.equal(panel(keys).hidden,true);
  }
  await start(keys);
  chrome.storage.onChanged.emit({startPageSettings:{newValue:keys.snapshot}},"sync");
  assert.equal(state(keys),"listening");
  chrome.storage.onChanged.emit({startPageSettings:{newValue:keys.snapshot}},"local");
  assert.equal(state(keys),"listening");
  chrome.storage.onChanged.emit({[VOICE_AUTOSEND_KEY]:{newValue:false}},"local");
  assert.equal(state(keys),"cancelled");
  keys.dispose();
  const malformed=mount();await start(malformed);
  chrome.storage.onChanged.emit({startPageSettings:{newValue:{startTab:{enabled:true}}}},"local");
  assert.equal(mic(malformed).disabled,true);
  malformed.dispose();
  // Clipboard completion after a rerender cannot send or reopen the old panel.
  const delayed=mount();await start(delayed);await finish(delayed,"pending clipboard");
  let settleCopy;
  const clipboard=navigator.clipboard,originalWrite=clipboard.writeText;
  clipboard.writeText=()=>new Promise(resolve=>{settleCopy=resolve;});
  try {
    button(panel(delayed),"voiceDestination_copy").click();assert.equal(state(delayed),"dispatching");
    delayed.dispose();
    settleCopy();await delay();
    const restored=mount({},settings.voice,delayed.block);
    assert.equal(state(restored),"sent");assert.equal(status(restored),"voiceDispatch_unconfirmed");
    restored.dispose();clearVoiceDrafts();
  }finally{clipboard.writeText=originalWrite;}

  // Endpoint editor: explicit cancellation, credential replacement and
  // storage failures never turn into implicit authorization.
  permitted=true;permissionFailure=false;
  control.state[remote]={endpoint:"https://api.example.test/v1/audio/transcriptions",model:"example",protocol:"openai",apiKey:"previous-test-key"};
  const optionPanel=createDeviceVoiceOptions(i18n,settings.voice);document.body.append(optionPanel);
  const [,remoteEditor]=optionPanel.querySelectorAll("fieldset");
  await until(()=>remoteEditor.textContent.includes("voiceEndpointAuthorized")&&!button(remoteEditor,"voiceAuthorizeEndpoint").disabled,"stored remote endpoint loaded");
  assert.equal(option(remoteEditor,"voiceEndpoint").value,control.state[remote].endpoint);
  assert.equal(option(remoteEditor,"voiceModel").value,"example");
  const priorRemote=structuredClone(control.state[remote]);
  window.confirm=()=>false;
  value(option(remoteEditor,"voiceApiKey"),"replacement-test-key");
  button(remoteEditor,"voiceAuthorizeEndpoint").click();
  assert.deepEqual(control.state[remote],priorRemote);
  window.confirm=()=>true;
  button(remoteEditor,"voiceAuthorizeEndpoint").click();
  await until(()=>!button(remoteEditor,"voiceAuthorizeEndpoint").disabled,"credential replacement settled");
  assert.equal(control.state[remote]?.apiKey,"replacement-test-key",remoteEditor.textContent);
  button(remoteEditor,"voiceAuthorizeEndpoint").click();
  await until(()=>!button(remoteEditor,"voiceAuthorizeEndpoint").disabled);
  assert.equal(control.state[remote].apiKey,"replacement-test-key","Blank masked field preserves same-endpoint credential");
  const originalRequest=chrome.permissions.request;
  chrome.permissions.request=async()=>{throw Error("permission transport unavailable");};
  button(remoteEditor,"voiceAuthorizeEndpoint").click();
  await until(()=>remoteEditor.textContent.includes("voiceError_service"));
  chrome.permissions.request=originalRequest;
  const originalRemove=chrome.storage.local.remove;
  chrome.storage.local.remove=async()=>{throw Error("storage unavailable");};
  button(remoteEditor,"voiceForgetEndpoint").click();
  await until(()=>!button(remoteEditor,"voiceForgetEndpoint").disabled);
  assert.equal(control.state[remote].apiKey,"replacement-test-key");
  chrome.storage.local.remove=originalRemove;
  const optionTest=button(optionPanel,"voiceTest");
  optionTest.click();await until(()=>optionPanel.textContent.includes("voiceState_listening"));
  Recognition.current.error("network");await until(()=>optionPanel.textContent.includes("voiceError_offline"));
  optionTest.click();await until(()=>optionPanel.textContent.includes("voiceState_listening"));
  Recognition.current.error("aborted");await until(()=>optionPanel.textContent.includes("voiceState_cancelled"));
  optionTest.click();await until(()=>optionPanel.textContent.includes("voiceState_listening"));
  chrome.storage.onChanged.emit({[remote]:{newValue:{}}},"sync");assert.equal(Recognition.current.aborted,undefined);
  chrome.storage.onChanged.emit({[remote]:{newValue:{}}},"local");assert.equal(Recognition.current.aborted,true);
  optionPanel.remove();await delay();
  // Unavailable recognition and malformed device storage are shown as errors.
  delete window.SpeechRecognition;
  control.state[local]={endpoint:"https://invalid.example/"};
  const unavailable=createDeviceVoiceOptions(i18n,{...settings.voice,language:"auto"});document.body.append(unavailable);
  await until(()=>unavailable.textContent.includes("voiceError_invalid_endpoint"));
  assert.equal(button(unavailable,"voiceTest").disabled,true);
  assert.match(unavailable.textContent,/voiceUnavailable/);
  unavailable.remove();await delay();window.SpeechRecognition=Recognition;delete control.state[local];
  const nativeAuto=createDeviceVoiceOptions(i18n,{...settings.voice,language:"auto"});document.body.append(nativeAuto);
  button(nativeAuto,"voiceTest").click();await until(()=>nativeAuto.textContent.includes("voiceState_listening"));
  button(nativeAuto,"cancel").click();assert.equal(Recognition.current.aborted,true);
  nativeAuto.remove();await delay();

  // Per-widget manual/silence and fallback editing, including no overrides in
  // the blocker-only profile, preserves the existing portable model.
  const explicit=createBlockInstance("search",{id:"explicit-voice"});
  explicit.config.voice={silenceMs:null,fallback:["native","whisper-local"]};
  const editManual=editBlockInstance(explicit,i18n);
  const manualDialog=one(document,"dialog[open]");
  assert.equal(field(manualDialog,"voiceCompletionMode").value,"manual");
  assert.equal(field(manualDialog,"voiceFallbackSecond").value,"whisper-local");
  submit(one(manualDialog,"form"));assert.deepEqual((await editManual).config.voice,explicit.config.voice);
  explicit.config.voice={silenceMs:3200,fallback:[]};
  const editSilence=editBlockInstance(explicit,i18n);
  const silenceDialog=one(document,"dialog[open]");
  assert.equal(field(silenceDialog,"voiceCompletionMode").value,"silence");
  submit(one(silenceDialog,"form"));assert.deepEqual((await editSilence).config.voice,explicit.config.voice);
  delete explicit.config.voice;
  const editPlain=editBlockInstance(explicit,i18n,undefined,false);
  submit(one(one(document,"dialog[open]"),"form"));
  assert.equal((await editPlain).config.voice,undefined);

  // Pending permission and clipboard callbacks must respect cancellation.
  const interrupted=mount();
  mic(interrupted).click();assert.equal(state(interrupted),"permission");
  button(panel(interrupted),"cancel").click();
  await delay();assert.equal(state(interrupted),"cancelled");
  assert.equal(panel(interrupted).hidden,true);
  interrupted.dispose();
  const stale=mount();await start(stale);await finish(stale,"stale copy");
  const clip=navigator.clipboard,write=clip.writeText;
  let resolveCopy,rejectCopy;
  try {
    clip.writeText=()=>new Promise(resolve=>{resolveCopy=resolve;});
    button(panel(stale),"voiceCopy").click();
    button(panel(stale),"cancel").click();resolveCopy();await delay();
    assert.equal(status(stale),"voiceState_cancelled");
    await start(stale);await finish(stale,"stale rejection");
    clip.writeText=()=>new Promise((_,reject)=>{rejectCopy=reject;});
    button(panel(stale),"voiceCopy").click();
    button(panel(stale),"cancel").click();rejectCopy(Error("clipboard unavailable"));await delay();
    assert.equal(status(stale),"voiceState_cancelled");
  }finally{clip.writeText=write;stale.dispose();}
  // A local fallback needs no cloud consent; a native fallback with automatic
  // language uses the browser locale rather than an unsupported auto tag.
  const localFallback=mount({fallback:["whisper-local"]});
  await start(localFallback);Recognition.current.error("network");
  let localConfirm=0;window.confirm=()=>{localConfirm++;return false;};
  button(panel(localFallback),"voiceRetry").click();
  await until(()=>state(localFallback)==="error"&&!status(localFallback).includes("voiceFallbackNext"));
  assert.equal(localConfirm,0);localFallback.dispose();window.confirm=()=>true;
  class MinimalRecorder {static isTypeSupported(){return true;}}
  Object.defineProperty(globalThis,"MediaRecorder",{configurable:true,value:MinimalRecorder});
  Object.defineProperty(navigator,"mediaDevices",{configurable:true,value:{getUserMedia:async()=>{throw Error("unexpected capture");}}});
  try {
    assert.equal(voiceEngineAvailable(normalizeVoicePreferences({enabled:true,engine:"whisper-local",silenceMs:2000})),typeof globalThis.AudioContext==="function");
    const fallbackToNative=mount({engine:"whisper-local",language:"auto",fallback:["native"]});
    mic(fallbackToNative).click();await until(()=>state(fallbackToNative)==="error");
    assert.match(status(fallbackToNative),/voiceFallbackNext/);
    window.confirm=()=>true;
    button(panel(fallbackToNative),"voiceRetry").click();await until(()=>state(fallbackToNative)==="listening","native fallback");
    assert.equal(Recognition.current.lang,navigator.language);
    button(panel(fallbackToNative),"cancel").click();fallbackToNative.dispose();
    const failing=mount({engine:"openai-compatible"});
    const contains=chrome.permissions.contains;
    chrome.permissions.contains=async()=>{throw Error("permission service unavailable");};
    try {
      mic(failing).click();await until(()=>state(failing)==="error");
      assert.match(status(failing),/voiceError_service/);
      const opts=createDeviceVoiceOptions(i18n,normalizeVoicePreferences({enabled:true,engine:"openai-compatible"}));document.body.append(opts);
      const testStatus=one(opts,".voice-status");
      button(opts,"voiceCheckSetup").click();await until(()=>testStatus.textContent==="voiceError_service"&&!button(opts,"voiceCheckSetup").disabled,"failed readiness check settled");
      button(opts,"voiceTest").click();await until(()=>testStatus.textContent==="voiceError_service"&&!button(opts,"voiceTest").disabled,"failed recording setup settled");
      opts.remove();await delay();
    } finally {chrome.permissions.contains=contains;failing.dispose();}
  }finally{Reflect.deleteProperty(globalThis,"MediaRecorder");Reflect.deleteProperty(navigator,"mediaDevices");}

  // A queued user event can outlive a removed widget or Options panel.
  // Dispatch it on the detached DOM before the scheduled cleanup and verify
  // that it cannot record, copy, submit or save device credentials.
  const detached=mount();
  await start(detached);await finish(detached,"detached draft");
  const detachedPanel=panel(detached);
  const detachedMic=mic(detached);
  const detachedStart=button(detachedPanel,"voiceContinue");
  const detachedAction=button(detachedPanel,"voiceDestination_copy");
  const detachedCopy=button(detachedPanel,"voiceCopy");
  const detachedCancel=button(detachedPanel,"cancel");
  const detachedRecordings=Recognition.instances.length,detachedCopies=copied.length;
  detached.root.remove();
  for(const control of [detachedMic,detachedStart,detachedAction,detachedCopy,detachedCancel])
    control.dispatchEvent(new window.MouseEvent("click",{bubbles:true}));
  await delay();
  assert.equal(Recognition.instances.length,detachedRecordings);
  assert.equal(copied.length,detachedCopies);
  detached.dispose();clearVoiceDrafts();
  const detachedOptions=createDeviceVoiceOptions(i18n,settings.voice);
  document.body.append(detachedOptions);
  const detachedRemote=detachedOptions.querySelectorAll("fieldset")[1];
  await until(()=>!button(detachedRemote,"voiceAuthorizeEndpoint").disabled);
  const staleSettings=structuredClone(control.state[remote]);
  const staleRequests=requested.length;
  detachedOptions.remove();
  for(const control of [button(detachedRemote,"voiceAuthorizeEndpoint"),button(detachedRemote,"voiceForgetEndpoint"),button(detachedOptions,"voiceCheckSetup"),button(detachedOptions,"voiceTest")])
    control.dispatchEvent(new window.MouseEvent("click",{bubbles:true}));
  await delay();
  assert.deepEqual(control.state[remote],staleSettings);
  assert.equal(requested.length,staleRequests);
  assert.equal(Recognition.instances.length,detachedRecordings);

  // The recorder can be cancelled while the provider permission check
  // is pending. Late success and late rejection must not change the UI.
  Object.defineProperty(globalThis,"MediaRecorder",{configurable:true,value:MinimalRecorder});
  Object.defineProperty(navigator,"mediaDevices",{configurable:true,value:{getUserMedia:async()=>assert.fail("Cancelled setup must not acquire microphone")}});
  const realContains=chrome.permissions.contains;
  let resolvePermission,rejectPermission;
  const remoteOptions=createDeviceVoiceOptions(i18n,normalizeVoicePreferences({enabled:true,engine:"openai-compatible"}));
  document.body.append(remoteOptions);
  await until(()=>remoteOptions.textContent.includes("voiceEndpointAuthorized"));
  const optionStatus=one(remoteOptions,".voice-status");
  try{
    chrome.permissions.contains=()=>new Promise(resolve=>{resolvePermission=resolve;});
    button(remoteOptions,"voiceCheckSetup").click();
    await until(()=>typeof resolvePermission==="function","pending setup permission");
    chrome.storage.onChanged.emit({[remote]:{newValue:control.state[remote]}},"local");
    resolvePermission(true);await delay();
    assert.equal(optionStatus.textContent,"voiceState_cancelled");
    assert.equal(button(remoteOptions,"voiceCheckSetup").disabled,false);
    chrome.permissions.contains=()=>new Promise((_,reject)=>{rejectPermission=reject;});
    button(remoteOptions,"voiceTest").click();
    await until(()=>typeof rejectPermission==="function","pending test permission");
    button(remoteOptions,"cancel").click();
    rejectPermission(Error("late permission error"));await delay();
    assert.equal(optionStatus.textContent,"voiceState_cancelled");
    assert.equal(button(remoteOptions,"voiceTest").disabled,false);
  }finally{
    chrome.permissions.contains=realContains;
    remoteOptions.remove();await delay();
    Reflect.deleteProperty(globalThis,"MediaRecorder");Reflect.deleteProperty(navigator,"mediaDevices");
  }
  console.log("Voice widget, settings, backup privacy and destination integration fixtures passed");
}finally{
  for(const item of mounts)item.dispose();
  clearVoiceDrafts();dom.window.close();
}
