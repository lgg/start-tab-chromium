import type { I18n } from "../lib/i18n.js";
import { DEFAULT_VOICE, voiceDestinationLabel, normalizeVoicePreferences, VOICE_DESTINATIONS, VOICE_ENGINES } from "../lib/voice-settings.js";
import type { VoicePreferences } from "../lib/voice-settings.js";
import { batchEndpoint, VoiceError, VOICE_CAPABILITIES } from "../lib/voice-providers.js";
import type { BatchProviderId, VoiceSession } from "../lib/voice-providers.js";
import { forgetDeviceVoiceConfig, normalizeDeviceVoiceConfig, readDeviceVoiceConfig, saveDeviceVoiceConfig, voiceHostPattern, VOICE_DEVICE_KEY_PREFIX } from "../lib/voice-device-settings.js";
import type { DeviceVoiceConfig } from "../lib/voice-device-settings.js";
import { beginVoiceSession, providerTitle, voiceEngineAvailable, checkVoiceReadiness } from "../newtab/voice-widget.js";
import { setVoiceAutoSendAllowed, voiceAutoSendAllowed } from "../newtab/voice-destinations.js";

function el<K extends keyof HTMLElementTagNameMap>(tag:K,cls="",text=""):HTMLElementTagNameMap[K] {
  const node=document.createElement(tag);node.className=cls;node.textContent=text;return node;
}
function button(text:string):HTMLButtonElement {const node=el("button","button button--secondary",text);node.type="button";return node;}
function field(label:string,control:HTMLElement,description=""):HTMLElement {
  const node=el("label","option-field");node.append(el("span","option-field__label",label),control);
  if(description)node.append(el("span","option-field__description",description));return node;
}
function input(type:string,value:string):HTMLInputElement {const node=el("input","input");node.type=type;node.value=value;node.autocomplete="off";return node;}
function checkbox(checked:boolean):HTMLInputElement {const node=input("checkbox","");node.checked=checked;return node;}
function select(values:readonly (readonly [string,string])[],value:string):HTMLSelectElement {
  const node=el("select","select");
  for(const [id,title] of values){const option=el("option","",title);option.value=id;option.selected=id===value;node.append(option);}
  return node;
}
export function createPortableVoiceControls(i18n:I18n,initial:VoicePreferences|undefined) {
  const t=i18n.t, values=normalizeVoicePreferences(initial);
  const root=el("fieldset","voice-options");root.append(el("legend","",t("voiceSettings")));
  const enabled=checkbox(values.enabled),showMic=checkbox(values.showMic),autoAction=checkbox(values.autoAction),newTab=checkbox(values.newTab);
  const engine=select(VOICE_ENGINES.map(id=>[id,providerTitle(id)]),values.engine);
  const language=input("text",values.language);language.pattern="(?:browser|auto|[a-z]{2,3}(?:-[a-zA-Z0-9]{2,8}){0,3})";language.required=true;
  const destination=select(VOICE_DESTINATIONS.map(id=>[id,voiceDestinationLabel(i18n, id)]),values.destination);
  const silence=checkbox(values.silenceMs!==null),threshold=input("number",String(values.silenceMs??2500));threshold.min="1000";threshold.max="15000";threshold.step="1";
  const shortcut=select([["none",t("voiceShortcutNone")],["alt-shift-v","Alt + Shift + V"]],values.shortcut);
  const fallbackOptions: [string,string][]=[["",t("voiceShortcutNone")],...VOICE_ENGINES.map(id=>[id,providerTitle(id)] as [string,string])];
  const fallback1=select(fallbackOptions,values.fallback[0]??""),fallback2=select(fallbackOptions,values.fallback[1]??"");
  const privacy=el("p","option-field__description");
  const reset=button(t("voiceReset"));
  const controls=[showMic,engine,language,destination,silence,threshold,autoAction,shortcut,newTab,fallback1,fallback2];
  const refresh=()=>{
    for(const control of controls)control.disabled=!enabled.checked;
    threshold.disabled=!enabled.checked||!silence.checked;
    const id=normalizeVoicePreferences({engine:engine.value}).engine;
    privacy.textContent=t("voiceTransport_"+(VOICE_CAPABILITIES[id].transport).replaceAll("-","_"));
  };
  const read=()=>normalizeVoicePreferences({enabled:enabled.checked,showMic:showMic.checked,engine:engine.value,language:language.value.trim(),destination:destination.value,silenceMs:silence.checked?Number(threshold.value):null,autoAction:autoAction.checked,shortcut:shortcut.value,newTab:newTab.checked,fallback:[fallback1.value,fallback2.value]});
  const signature=()=>JSON.stringify(read());
  reset.addEventListener("click",()=>{
    const d=DEFAULT_VOICE;enabled.checked=d.enabled;showMic.checked=d.showMic;engine.value=d.engine;language.value=d.language;destination.value=d.destination;silence.checked=false;threshold.value="2500";autoAction.checked=d.autoAction;shortcut.value=d.shortcut;newTab.checked=d.newTab;fallback1.value=fallback2.value="";refresh();root.dispatchEvent(new Event("input",{bubbles:true}));
  });
  enabled.addEventListener("change",refresh);engine.addEventListener("change",refresh);silence.addEventListener("change",refresh);
  root.append(field(t("voiceEnabled"),enabled,t("voiceEnabledNote")),field(t("voiceShowMic"),showMic),field(t("voiceEngine"),engine),privacy,field(t("voiceLanguage"),language,t("voiceLanguageNote")),field(t("voiceDestination"),destination),field(t("voiceSilence"),silence),field(t("voiceSilenceMs"),threshold),field(t("voiceAutoAction"),autoAction,t("voiceAutoActionNote")),field(t("voiceShortcut"),shortcut),field(t("voiceNewTab"),newTab),field(t("voiceFallbackFirst"),fallback1,t("voiceFallbackNote")),field(t("voiceFallbackSecond"),fallback2),reset);
  refresh();
  return {root,read,signature};
}
const defaults:Record<BatchProviderId,DeviceVoiceConfig>={
  "whisper-local":{endpoint:"http://127.0.0.1:8081/inference",model:"",protocol:"whisper-cpp",apiKey:""},
  "openai-compatible":{endpoint:"https://api.openai.com/v1/audio/transcriptions",model:"whisper-1",protocol:"openai",apiKey:""},
};
function deviceEditor(i18n:I18n,provider:BatchProviderId):HTMLElement {
  const t=i18n.t,root=el("fieldset","voice-options");
  root.append(el("legend","",providerTitle(provider)));
  const endpoint=input("url",defaults[provider].endpoint),model=input("text",defaults[provider].model),secret=input("password","");
  const protocol=select(provider==="whisper-local"?[["whisper-cpp","whisper.cpp"],["openai","OpenAI-compatible"]]:[["openai","OpenAI-compatible"]],defaults[provider].protocol);
  const status=el("p","option-field__description");status.setAttribute("role","status");
  const save=button(t("voiceAuthorizeEndpoint")),forget=button(t("voiceForgetEndpoint"));
  let stored:DeviceVoiceConfig|null=null,loading=true;
  const setBusy=(busy:boolean)=>{loading=busy;for(const control of [endpoint,model,secret,protocol,save,forget])control.disabled=busy;};
  const refresh=async()=>{
    setBusy(true);
    try{
      stored=await readDeviceVoiceConfig(provider);
      if(!root.isConnected)return;
      const config=stored??defaults[provider];endpoint.value=config.endpoint;model.value=config.model;protocol.value=config.protocol;secret.value="";
      secret.placeholder=stored?.apiKey?t("voiceKeySaved"):t("voiceKeyOptional");
      status.textContent=t(stored?"voiceEndpointAuthorized":"voiceEndpointNotAuthorized");
    }catch{status.textContent=t("voiceError_invalid_endpoint");}finally{setBusy(false);}
  };
  save.addEventListener("click",()=>{
    if(loading||!root.isConnected)return;
    const run=async()=>{
      try{
        const canonical=batchEndpoint(provider,endpoint.value.trim()).href;
        const value=normalizeDeviceVoiceConfig(provider,{endpoint:canonical,model:model.value,protocol:protocol.value,apiKey:secret.value||(stored?.endpoint===canonical?stored.apiKey:"")});
        if(!window.confirm(t("voiceEndpointConsent")+"\n"+canonical))return;
        setBusy(true);
        const permitted=await chrome.permissions.request({origins:[voiceHostPattern(canonical)]});
        if(!permitted)throw new VoiceError("permission");
        await saveDeviceVoiceConfig(provider,value);
        await refresh();
      }catch(error){status.textContent=t("voiceError_"+((error instanceof VoiceError?error.code:"service")).replaceAll("-","_"));setBusy(false);}
    };void run();
  });
  forget.addEventListener("click",()=>{
    if(loading||!root.isConnected)return;setBusy(true);
    void forgetDeviceVoiceConfig(provider).then(refresh,()=>{status.textContent=t("voiceError_service");setBusy(false);});
  });
  root.append(field(t("voiceEndpoint"),endpoint),field(t("voiceProtocol"),protocol),field(t("voiceModel"),model),field(t("voiceApiKey"),secret,t("voiceLocalSecretNote")),status,save,forget);
  if(provider==="openai-compatible"){
    const preset=button("Groq · whisper-large-v3-turbo");
    preset.addEventListener("click",()=>{endpoint.value="https://api.groq.com/openai/v1/audio/transcriptions";model.value="whisper-large-v3-turbo";protocol.value="openai";secret.value="";});
    root.append(preset);
  }
  setBusy(true);
  queueMicrotask(()=>void refresh());
  return root;
}
export function createDeviceVoiceOptions(i18n:I18n,preferences:VoicePreferences):HTMLElement {
  const t=i18n.t,root=el("div","voice-device-options");
  root.append(el("h3","",t("voiceDeviceSettings")),el("p","option-field__description",t("voiceDeviceSettingsNote")),deviceEditor(i18n,"whisper-local"),deviceEditor(i18n,"openai-compatible"));
  const consent=button(t("voiceAllowAutoSend")),revoke=button(t("voiceRevokeAutoSend")),status=el("p","option-field__description");status.setAttribute("role","status");
  let consentInvalidated=false;
  const refresh=()=>void voiceAutoSendAllowed().then(allowed=>{consent.disabled=consentInvalidated||!preferences.enabled||allowed;revoke.disabled=!allowed;status.textContent=t(allowed?"voiceAutoSendAllowed":"voiceAutoSendNotAllowed");},()=>{status.textContent=t("voiceError_service");});
  consent.addEventListener("click",()=>{if(!root.isConnected||consent.disabled)return;if(!window.confirm(t("voiceAutoSendConsent")))return;consent.disabled=true;void setVoiceAutoSendAllowed(true).then(refresh,refresh);});
  revoke.addEventListener("click",()=>{if(!root.isConnected||revoke.disabled)return;revoke.disabled=true;void setVoiceAutoSendAllowed(false).then(refresh,refresh);});
  root.append(consent,revoke,status);refresh();
  const test=button(t("voiceTest")),probe=button(t("voiceCheckSetup")),stop=button(t("voiceStop")),cancel=button(t("cancel")),testStatus=el("p","voice-status");testStatus.setAttribute("role","status");
  if(!preferences.enabled){test.disabled=true;probe.disabled=true;stop.disabled=true;cancel.disabled=true;root.append(el("h3","",t("voiceTest")),probe,test,stop,cancel);return root;}
  let session:VoiceSession|null=null,active=false,generation=0,invalidated=false;
  const effective={...preferences,language:preferences.engine==="native"&&preferences.language==="auto"?"browser":preferences.language};
  const available=voiceEngineAvailable(effective);
  let checking=false;
  const update=()=>{test.disabled=invalidated||!available||active||checking;probe.disabled=invalidated||active||checking;stop.disabled=!active;cancel.disabled=!active;};
  const cancelTest=()=>{generation++;active=false;checking=false;const old=session;session=null;old?.cancel();testStatus.textContent=t("voiceState_cancelled");update();};
  testStatus.textContent=t(available?"voiceAvailable":"voiceUnavailable");
  probe.addEventListener("click",()=>{
    if(probe.disabled||!root.isConnected)return;
    const token=++generation;checking=true;update();
    void checkVoiceReadiness(effective).then(()=>{
      if(token===generation&&root.isConnected)testStatus.textContent=t("voiceSetupReady");
    },error=>{
      if(token===generation&&root.isConnected)testStatus.textContent=t("voiceError_"+(error instanceof VoiceError?error.code:"service").replaceAll("-","_"));
    }).finally(()=>{if(token===generation){checking=false;update();}});
  });
  test.addEventListener("click",()=>{
    if(test.disabled||!root.isConnected)return;active=true;const token=++generation;update();
    void beginVoiceSession(effective,event=>{
      if(token!==generation||!root.isConnected)return;
      if(event.kind==="interim"){testStatus.textContent=event.text;return;}
      if(event.kind==="final"||event.kind==="error"||event.kind==="cancelled"){active=false;session=null;update();}
      testStatus.textContent=event.kind==="final"?event.text:event.kind==="error"?t("voiceError_"+(event.code).replaceAll("-","_")):t("voiceState_"+event.kind);
    },()=>token===generation&&root.isConnected).then(created=>{if(token!==generation||!active||!root.isConnected)created?.cancel();else session=created;},error=>{if(token!==generation)return;active=false;testStatus.textContent=t("voiceError_"+((error instanceof VoiceError?error.code:"service")).replaceAll("-","_"));update();});
  });
  stop.addEventListener("click",()=>session?.stop());cancel.addEventListener("click",cancelTest);
  const storageChanged=(changes:Record<string,chrome.storage.StorageChange>,area:string)=>{if(area!=="local")return;if(changes.startPageSettings){const next=changes.startPageSettings.newValue;if(next?.startTab?.enabled!==true||JSON.stringify(normalizeVoicePreferences(next.voice))!==JSON.stringify(preferences)){invalidated=true;consentInvalidated=true;consent.disabled=true;cancelTest();}}else if(Object.keys(changes).some(key=>key.startsWith(VOICE_DEVICE_KEY_PREFIX)))cancelTest();};
  const permissionRemoved=()=>cancelTest();
  const dispose=()=>{invalidated=true;consentInvalidated=true;consent.disabled=true;cancelTest();observer.disconnect();window.removeEventListener("pagehide",dispose);chrome.storage.onChanged.removeListener(storageChanged);chrome.permissions.onRemoved.removeListener(permissionRemoved);};
  const observer=new MutationObserver(()=>{if(!root.isConnected)dispose();});
  queueMicrotask(()=>{if(root.isConnected){observer.observe(document.body,{childList:true,subtree:true});window.addEventListener("pagehide",dispose,{once:true});chrome.storage.onChanged.addListener(storageChanged);chrome.permissions.onRemoved.addListener(permissionRemoved);}});
  root.append(el("h3","",t("voiceTest")),probe,test,stop,cancel,testStatus);update();
  return root;
}
