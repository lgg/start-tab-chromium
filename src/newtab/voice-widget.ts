import type { BlockInstance } from "../lib/start-page-types.js";
import type { BlockRenderContext } from "./block-renderer-types.js";
import { VoiceError, VOICE_CAPABILITIES } from "../lib/voice-providers.js";
import type { VoiceEvent, VoiceSession, VoiceProviderId } from "../lib/voice-providers.js";
import { nativeVoiceAdapter } from "../lib/voice-native.js";
import { batchVoiceAdapter } from "../lib/voice-batch-capture.js";
import { authorizedBatchConfig, VOICE_DEVICE_KEY_PREFIX } from "../lib/voice-device-settings.js";
import { resolveVoicePreferences, voiceDestinationLabel } from "../lib/voice-settings.js";
import type { VoicePreferences } from "../lib/voice-settings.js";
import { browserVoiceDestination, dispatchVoiceText, VOICE_AUTOSEND_KEY } from "./voice-destinations.js";

type State = "idle"|"permission"|"listening"|"processing"|"ready"|"error"|"cancelled"|"dispatching"|"sent";
let activeCapture: (()=>void)|null = null;
type VoiceDraft = { text:string; state:"ready"|"sent"; signature:string; detail?:string };
const voiceDrafts=new Map<string,VoiceDraft>();
export function clearVoiceDrafts():void {voiceDrafts.clear();}
export function pruneVoiceDrafts(settings:BlockRenderContext["settings"]):void {
  for(const [id,draft] of voiceDrafts){
    const block=settings.layout.blocks.find(candidate=>candidate.id===id);
    if(!settings.startTab.enabled||block?.type!=="search"||!block.enabled||
       !resolveVoicePreferences(settings.voice,block.config.voice).enabled||
       JSON.stringify(resolveVoicePreferences(settings.voice,block.config.voice))!==draft.signature)voiceDrafts.delete(id);
  }
}
export function providerTitle(id:VoiceProviderId):string {
  return id==="native"?"Chrome Web Speech":id==="whisper-local"?"Local Whisper":"OpenAI-compatible";
}
function node<K extends keyof HTMLElementTagNameMap>(tag:K,className:string,text=""):HTMLElementTagNameMap[K] {
  const element=document.createElement(tag); element.className=className; element.textContent=text; return element;
}
function browserNativeAdapter(){
  return nativeVoiceAdapter(window as unknown as Parameters<typeof nativeVoiceAdapter>[0],()=>navigator.language);
}
function browserBatchAdapter(engine:Exclude<VoiceProviderId,"native">){
  return batchVoiceAdapter(engine,{mediaDevices:navigator.mediaDevices,Recorder:globalThis.MediaRecorder,AudioContext:globalThis.AudioContext});
}
export function voiceEngineAvailable(preferences:VoicePreferences):boolean {
  return preferences.engine==="native"
    ?browserNativeAdapter().available()
    :browserBatchAdapter(preferences.engine).available()&&(preferences.silenceMs===null||typeof globalThis.AudioContext==="function");
}
type PreparedVoiceSession = (emit:(event:VoiceEvent)=>void)=>VoiceSession;
/** Local-only configuration/permission check. It never requests microphone access or contacts an endpoint. */
async function prepareVoiceSession(preferences:VoicePreferences):Promise<PreparedVoiceSession>{
  const {engine,language,silenceMs}=preferences;
  if(!preferences.enabled)throw new VoiceError("cancelled");
  if(!voiceEngineAvailable(preferences))throw new VoiceError("unsupported");
  if(engine==="native"){
    if(language==="auto")throw new VoiceError("unsupported");
    const adapter=browserNativeAdapter();
    return emit=>adapter.start({language,silenceMs},emit);
  }
  const authorized=await authorizedBatchConfig(engine,language==="browser"?navigator.language:language);
  const adapter=browserBatchAdapter(engine);
  return emit=>adapter.start({...authorized.config,grant:authorized.grant,credential:authorized.credential,silenceMs},emit);
}
export async function checkVoiceReadiness(preferences:VoicePreferences):Promise<void>{
  await prepareVoiceSession(preferences);
}
export async function beginVoiceSession(preferences:VoicePreferences,emit:(event:VoiceEvent)=>void,isCurrent:()=>boolean):Promise<VoiceSession|null> {
  if(!isCurrent())return null;
  const start=await prepareVoiceSession(preferences);
  if(!isCurrent())return null;
  return start(emit);
}
export function mountVoiceWidget(block:Extract<BlockInstance,{type:"search"}>,form:HTMLFormElement,container:HTMLElement,context:BlockRenderContext):void {
  const preferences=resolveVoicePreferences(context.settings.voice,block.config.voice);
  if (!preferences.enabled || !context.settings.startTab.enabled || !block.enabled || context.editingLayout) return;
  const signature=JSON.stringify(preferences);
  const saved=voiceDrafts.get(block.id);
  const restored=saved?.signature===signature?saved:undefined;
  voiceDrafts.delete(block.id);
  const t=context.i18n.t;
  const mic=node("button","button button--secondary voice-mic","🎙");
  mic.type="button"; mic.title=t("voiceStart"); mic.setAttribute("aria-label",t("voiceStart"));
  mic.setAttribute("aria-expanded","false");
  mic.hidden=!preferences.showMic;
  const panel=node("div","voice-panel"); panel.hidden=true;
  const status=node("p","voice-status"); status.setAttribute("role","status"); status.setAttribute("aria-live","polite");
  const provider=node("p","voice-provider",providerTitle(preferences.engine)+" · "+t("voiceTransport_"+(VOICE_CAPABILITIES[preferences.engine].transport).replaceAll("-","_")));
  const live=node("p","voice-interim"); live.setAttribute("aria-live","polite");
  const transcript=node("textarea","input voice-transcript"); transcript.rows=3; transcript.setAttribute("aria-label",t("voiceTranscript")); transcript.autocomplete="off";
  const controls=node("div","voice-actions");
  const start=node("button","button button--secondary",t("voiceStart"));
  const stop=node("button","button button--secondary",t("voiceStop"));
  const cancel=node("button","button button--secondary",t("cancel"));
  const action=node("button","button button--primary",voiceDestinationLabel(context.i18n, preferences.destination));
  const copy=node("button","button button--secondary",t("voiceCopy"));
  for (const button of [start,stop,cancel,action,copy]) button.type="button";
  controls.append(start,stop,cancel,action,copy); panel.append(provider,status,live,transcript,controls);
  form.append(mic); container.append(panel);
  let state:State="idle", disposed=false, generation=0, session:VoiceSession|null=null;
  let dispatchAbort:AbortController|null=null, confirmedText="", currentEngine=preferences.engine;
  const attempted=new Set<VoiceProviderId>();
  const isCurrent=(token:number)=>!disposed&&token===generation&&form.isConnected;
  const capturing=()=>state==="permission"||state==="listening"||state==="processing";
  const update=(next:State,detail?:string)=>{
    state=next; panel.dataset.state=next; mic.dataset.state=next;
    status.textContent=detail??t("voiceState_"+next);
    mic.setAttribute("aria-pressed",String(capturing()));
    mic.setAttribute("aria-expanded",String(!panel.hidden));
    start.disabled=capturing()||next==="dispatching"||next==="sent";
    stop.disabled=next!=="listening";
    cancel.disabled=false;
    action.disabled=next!=="ready"||!transcript.value.trim();
    copy.disabled=!transcript.value.trim()||capturing()||next==="dispatching";
    transcript.readOnly=capturing()||next==="dispatching"||next==="sent";
    start.textContent=t(next==="ready"?"voiceContinue":next==="error"?"voiceRetry":"voiceStart");
  };
  const cancelCapture=(clear:boolean)=>{
    generation++; const old=session; session=null; old?.cancel();
    dispatchAbort?.abort(); dispatchAbort=null;
    if(activeCapture===cancelOwned)activeCapture=null;
    live.textContent="";
    if(clear){confirmedText="";transcript.value="";attempted.clear();currentEngine=preferences.engine;}
    update("cancelled");
  };
  const cancelOwned=()=>cancelCapture(true);
  const close=()=>{if(disposed||!form.isConnected)return;voiceDrafts.delete(block.id);cancelCapture(true);panel.hidden=true;mic.setAttribute("aria-expanded","false");if(!mic.hidden)mic.focus();else form.querySelector("input")?.focus();};
  const selectFallback=()=>preferences.fallback.find(id=>!attempted.has(id));
  const startCapture=async()=>{
    if(disposed||!form.isConnected||capturing()||state==="dispatching"||state==="sent")return;
    if(state==="error"&&currentEngine!==preferences.engine&&currentEngine!=="whisper-local"&&!window.confirm(t("voiceCloudFallbackConsent")))return;
    if(activeCapture&&activeCapture!==cancelOwned)activeCapture();
    activeCapture=cancelOwned;
    panel.hidden=false;
    const token=++generation;
    confirmedText=transcript.value.trim();
    if(state!=="error"){attempted.clear();currentEngine=preferences.engine;}
    attempted.add(currentEngine);
    provider.textContent=providerTitle(currentEngine)+" · "+t("voiceTransport_"+(VOICE_CAPABILITIES[currentEngine].transport).replaceAll("-","_"));
    live.textContent=""; update("permission");
    const fail=(code:string)=>{
      if(!isCurrent(token))return;
      session=null; if(activeCapture===cancelOwned)activeCapture=null;
      live.textContent=""; transcript.value=confirmedText;
      const fallback=selectFallback();
      if(fallback){currentEngine=fallback;update("error",t("voiceError_"+(code).replaceAll("-","_"))+" · "+t("voiceFallbackNext")+": "+providerTitle(fallback));}
      else {attempted.clear();currentEngine=preferences.engine;update("error",t("voiceError_"+(code).replaceAll("-","_")));}
    };
    const emit=(event:VoiceEvent)=>{
      if(!isCurrent(token))return;
      switch(event.kind){
        case "permission":update("permission");break;
        case "listening":update("listening");break;
        case "interim":live.textContent=event.text;break;
        case "processing":update("processing");break;
        case "cancelled":cancelCapture(false);break;
        case "error":fail(event.code);break;
        case "final":
          session=null;if(activeCapture===cancelOwned)activeCapture=null;live.textContent="";
          transcript.value=[confirmedText,event.text.trim()].filter(Boolean).join(" ");
          confirmedText=transcript.value;update("ready");transcript.focus();
          if(preferences.autoAction&&event.text.trim())void dispatch();
          break;
      }
    };
    try{
      const language=currentEngine==="native"&&preferences.language==="auto"?"browser":preferences.language;
      const created=await beginVoiceSession({...preferences,engine:currentEngine,language},emit,()=>isCurrent(token));
      if(!isCurrent(token)||!capturing())created?.cancel();else session=created;
    }catch(error){fail(error instanceof VoiceError?error.code:"service");}
  };
  const dispatch=async()=>{
    if(disposed||!form.isConnected||state!=="ready"||!transcript.value.trim())return;
    const token=generation;
    const controller=new AbortController();dispatchAbort=controller;
    update("dispatching");
    const searchProvider=block.config.providers.find(candidate=>candidate.id===block.config.provider)??block.config.providers[0];
    try{
      const result=await dispatchVoiceText(transcript.value,preferences,searchProvider?.urlTemplate,controller.signal,browserVoiceDestination());
      if(!isCurrent(token))return;
      update(result==="manual"?"ready":"sent",t("voiceDispatch_"+result));
    }catch{
      if(isCurrent(token))update("sent",t("voiceDispatch_unconfirmed"));
    }finally{if(dispatchAbort===controller)dispatchAbort=null;}
  };
  const toggle=()=>{
    if(disposed||!form.isConnected)return;
    if(capturing()){session?.stop();return;}
    if(panel.hidden){void startCapture();return;}
    if(state==="sent"){close();return;}
    void startCapture();
  };
  const keydown=(event:KeyboardEvent)=>{
    if(preferences.shortcut!=="alt-shift-v"||event.code!=="KeyV"||!event.altKey||!event.shiftKey||event.ctrlKey||event.metaKey||event.repeat)return;
    event.preventDefault();toggle();
  };
  const storageChanged=(changes:Record<string,chrome.storage.StorageChange>,area:string)=>{
    if(area!=="local"||disposed)return;
    const settings=changes.startPageSettings?.newValue;
    if(changes.startPageSettings){
      const widget=Array.isArray(settings?.layout?.blocks)?settings.layout.blocks.find((candidate:BlockInstance)=>candidate.id===block.id):undefined;
      if(!settings?.startTab?.enabled||!widget?.enabled||JSON.stringify(resolveVoicePreferences(settings.voice,widget.config?.voice))!==JSON.stringify(preferences)){
        voiceDrafts.delete(block.id);dispose(false);panel.hidden=true;mic.hidden=true;mic.disabled=true;
      }
    }
    if(!disposed&&Object.keys(changes).some(key=>key.startsWith(VOICE_DEVICE_KEY_PREFIX)||key===VOICE_AUTOSEND_KEY)){voiceDrafts.delete(block.id);cancelCapture(true);}
  };
  const permissionRemoved=()=>{voiceDrafts.delete(block.id);cancelCapture(true);};
  mic.addEventListener("click",toggle);start.addEventListener("click",()=>void startCapture());stop.addEventListener("click",()=>session?.stop());cancel.addEventListener("click",close);
  transcript.addEventListener("input",()=>{if(disposed||!form.isConnected||transcript.readOnly)return;confirmedText=transcript.value;if(state==="ready")update("ready");});
  action.addEventListener("click",()=>void dispatch());
  copy.addEventListener("click",()=>{
    if(disposed||!form.isConnected||copy.disabled)return;
    const token=generation;
    void navigator.clipboard.writeText(transcript.value).then(()=>{if(isCurrent(token))status.textContent=t("voiceDispatch_copied");},()=>{if(isCurrent(token))status.textContent=t("voiceDispatch_manual");});
  });
  if(preferences.shortcut!=="none")container.addEventListener("keydown",keydown);
  chrome.storage.onChanged.addListener(storageChanged);
  chrome.permissions.onRemoved.addListener(permissionRemoved);
  const pageHide=()=>{clearVoiceDrafts();dispose(false);};
  const dispose=(preserve:boolean)=>{
    if(disposed)return;
    if(preserve && transcript.value.trim()){
      const dispatched=state==="sent"||state==="dispatching";
      voiceDrafts.set(block.id,{text:transcript.value,signature,state:dispatched?"sent":"ready",detail:state==="dispatching"?t("voiceDispatch_unconfirmed"):state==="sent"?status.textContent??undefined:undefined});
    }
    disposed=true;cancelCapture(true);
    chrome.storage.onChanged.removeListener(storageChanged);
    chrome.permissions.onRemoved.removeListener(permissionRemoved);
    container.removeEventListener("keydown",keydown);
    window.removeEventListener("pagehide",pageHide);
  };
  window.addEventListener("pagehide",pageHide,{once:true});
  context.registerCleanup(()=>dispose(true));
  if(restored){panel.hidden=false;transcript.value=restored.text;confirmedText=restored.text;update(restored.state,restored.detail);}else update("idle");
}
