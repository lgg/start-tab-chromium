import { VoiceError } from "../lib/voice-providers.js";
import type { VoicePreferences } from "../lib/voice-settings.js";
import { buildSearchUrl } from "../lib/start-page-validation-primitives.js";
export const VOICE_AUTOSEND_KEY = "startTabVoiceAutoSend";
const CHATGPT = "https://chatgpt.com/";
const MAX_QUERY_URL = 8000;
export type VoiceDispatchStatus = "copied" | "review" | "navigated" | "submitted" | "unconfirmed" | "manual";
export interface VoiceDestinationEnvironment {
  copy(text:string):Promise<void>;
  navigate(url:string,newTab:boolean):Promise<void>;
  submitChatGPT(url:string,prompt:string,signal:AbortSignal):Promise<"submitted"|"unconfirmed">;
  autoSendAllowed():Promise<boolean>;
}
export function chatGPTQueryUrl(text:string):string|null {
  const url = new URL(CHATGPT);
  url.searchParams.set("q",text);
  return url.href.length<=MAX_QUERY_URL ? url.href : null;
}
export async function dispatchVoiceText(text:string,preferences:VoicePreferences,searchTemplate:string|undefined,signal:AbortSignal,env:VoiceDestinationEnvironment):Promise<VoiceDispatchStatus> {
  const prompt = text.trim();
  if (!preferences.enabled || signal.aborted) throw new VoiceError("cancelled");
  if (!prompt) throw new VoiceError("no-speech");
  if (preferences.destination==="search") {
    const url = searchTemplate && buildSearchUrl(searchTemplate,prompt);
    if (!url) throw new VoiceError("invalid-endpoint");
    await env.navigate(url,preferences.newTab);
    return "navigated";
  }
  if (preferences.destination==="chatgpt-send") {
    const url = chatGPTQueryUrl(prompt);
    const allowed = await env.autoSendAllowed();
    if (signal.aborted) throw new VoiceError("cancelled");
    if (url && allowed) return env.submitChatGPT(url,prompt,signal);
  }
  // Review deliberately never uses ?q=: the website has been observed to auto-send it.
  try { await env.copy(prompt); }
  catch { return "manual"; }
  if (signal.aborted) throw new VoiceError("cancelled");
  if (preferences.destination==="copy") return "copied";
  await env.navigate(CHATGPT,preferences.newTab);
  return "review";
}
export async function voiceAutoSendAllowed():Promise<boolean> {
  const values = await chrome.storage.local.get(VOICE_AUTOSEND_KEY);
  return values[VOICE_AUTOSEND_KEY]===true && await chrome.permissions.contains({permissions:["scripting"],origins:["https://chatgpt.com/*"]});
}
/** Must be invoked directly from the Options consent button. */
export async function setVoiceAutoSendAllowed(enabled:boolean):Promise<boolean> {
  if (!enabled) { await chrome.storage.local.remove(VOICE_AUTOSEND_KEY); await chrome.permissions.remove({permissions:["scripting"]}); return false; }
  const granted = await chrome.permissions.request({permissions:["scripting"],origins:["https://chatgpt.com/*"]});
  if (granted) await chrome.storage.local.set({[VOICE_AUTOSEND_KEY]:true});
  return granted;
}
// Runs in the extension's isolated world in the exact tab we opened. No DOM mutation.
export function observedChatGPTPrompt(prompt:string):boolean {
  const messages = document.querySelectorAll<HTMLElement>('[data-message-role="user"],[data-message-author-role="user"]');
  return Array.from(messages).some(message=>(message.innerText || message.textContent || "").trim()===prompt);
}
function delay(ms:number):Promise<void> { return new Promise(resolve=>setTimeout(resolve,ms)); }
export async function submitChatGPTOnce(url:string,prompt:string,signal:AbortSignal):Promise<"submitted"|"unconfirmed"> {
  if (signal.aborted || url!==chatGPTQueryUrl(prompt)) throw new VoiceError("cancelled");
  const tab = await chrome.tabs.create({url,active:true});
  if (tab.id===undefined) return "unconfirmed";
  // A single navigation is the dispatch. Poll only to confirm; never click Send or retry.
  for (let i=0;i<30 && !signal.aborted;i++) {
    await delay(500);
    if (signal.aborted) break;
    try {
      const current = await chrome.tabs.get(tab.id);
      if (!current.url) continue;
      const location = new URL(current.url);
      if (location.origin!=="https://chatgpt.com") return "unconfirmed";
      if (location.pathname.startsWith("/auth") || location.pathname.startsWith("/login")) return "unconfirmed";
      if (location.pathname==="/" && location.searchParams.get("q")!==prompt) continue;
      if (location.pathname!=="/" && !/^\/(?:c|uc)\/[a-zA-Z0-9-]+\/?$/.test(location.pathname)) return "unconfirmed";
      if (current.status==="loading") continue;
      const result = await chrome.scripting.executeScript({target:{tabId:tab.id},func:observedChatGPTPrompt,args:[prompt]});
      if (signal.aborted) return "unconfirmed";
      if (result.some(entry=>entry.result===true)) return "submitted";
    } catch { return "unconfirmed"; }
  }
  return "unconfirmed";
}
export function browserVoiceDestination():VoiceDestinationEnvironment {
  return {
    copy:text=>navigator.clipboard.writeText(text),
    navigate:async(url,newTab)=>{ if(newTab) await chrome.tabs.create({url,active:true}); else location.href=url; },
    submitChatGPT:submitChatGPTOnce,
    autoSendAllowed:voiceAutoSendAllowed,
  };
}
