import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import vm from "node:vm";
import {fileURLToPath} from "node:url";
import {installDom,installChrome,installFetch,one,button,until,delay,event,submit,value} from "./ui-fixture-dom.mjs";
import {createDefaultStartPageSettings} from "../src/lib/start-page-settings.js";
import {normalizeRuntimeState} from "../src/lib/start-page-runtime.js";
import {loadI18n} from "../src/lib/i18n.js";

const restore=installFetch(),catalog=globalThis.fetch;
const settings=createDefaultStartPageSettings(100);
const seed=(extra={})=>({startPageSettings:settings,startPageRuntimeState:normalizeRuntimeState(undefined,settings),startPageOnboarding:{onboarded:true},blockedSites:["example.com"],localeOverride:"en",...extra});
let serial=0;
try{
  // Exercise the real early script with a closed page before any microtask
  // has started initialization. This is possible for a rapidly replaced
  // navigation and must not register listeners on the disposed page.
  {
    const dom=await installDom("newtab/newtab.html");
    const control=installChrome(seed());
    try{
      const gate=await readFile(new URL("../src/newtab/newtab-gate.js",import.meta.url),"utf8");
      vm.runInThisContext(gate,{filename:fileURLToPath(new URL("../src/newtab/newtab-gate.js",import.meta.url))});
      window.dispatchEvent(new window.Event("pagehide"));
      await window.startTabGateReady;
      assert.equal(control.chrome.storage.onChanged.listeners.size,0);
      assert.equal(document.getElementById("startTabGateOverlay"),null);
    }finally{dom.window.close()}
  }
  // Each browser query is an independent suspension boundary. Closing
  // a page while any query awaits a response must not mount an overlay.
  for(const stage of ["current","opener","split-current","split-query"]){
    const dom=await installDom("newtab/newtab.html");
    const control=installChrome(seed());
    let release,calls=0;
    const pending=()=>new Promise(resolve=>release=resolve);
    if(stage.startsWith("split"))window.name="split-view";
    chrome.tabs.getCurrent=async()=>{
      calls++;
      if(stage==="current"||stage==="split-current"&&calls===2)return pending();
      return {id:1,openerTabId:stage==="opener"?2:undefined};
    };
    chrome.tabs.get=async()=>stage==="opener"?pending():{id:2,url:"https://example.com/"};
    chrome.tabs.query=async()=>stage==="split-query"?pending():[];
    try{
      await import("../src/newtab/newtab-gate.js?branch-lifecycle="+(++serial));
      await until(()=>release,"gate suspended: "+stage);
      window.dispatchEvent(new window.Event("pagehide"));
      release(stage==="split-query"?[]:{id:2,url:"chrome://new-tab-page/"});
      await window.startTabGateReady;
      assert.equal(document.getElementById("startTabGateOverlay"),null,stage);
      assert.equal(control.messages.length,0);
    }finally{dom.window.close()}
  }
  // If a second gate generation wins while the first query is still in
  // transit, the old result cannot restore its disabled/split overlay.
  {
    const dom=await installDom("newtab/newtab.html");
    const control=installChrome(seed({startPageSettings:{...settings,startTab:{enabled:false}}}));
    let release,calls=0;
    chrome.tabs.getCurrent=async()=>++calls===1?new Promise(resolve=>release=resolve):{id:1};
    try{
      await import("../src/newtab/newtab-gate.js?branch-generation="+(++serial));
      await until(()=>release);
      control.state.startPageSettings={...settings,startTab:{enabled:true}};
      chrome.storage.onChanged.emit({startPageSettings:{newValue:control.state.startPageSettings}},"local");
      await until(()=>calls>=2);await delay(20);
      release({id:1});await window.startTabGateReady;
      assert.equal(document.getElementById("startTabGateOverlay"),null);
    }finally{window.dispatchEvent(new window.Event("pagehide"));dom.window.close()}
  }
  // Unsupported language list with a valid navigator.language fallback.
  // Optional malformed catalogs must not override valid base translations.
  {
    const dom=await installDom("newtab/newtab.html");
    const control=installChrome(seed({localeOverride:"auto",startPageSettings:{...settings,startTab:{enabled:false}}}));
    Object.defineProperty(navigator,"languages",{configurable:true,value:[]});
    Object.defineProperty(navigator,"language",{configurable:true,value:"ru-RU"});
    globalThis.fetch=async input=>String(input).endsWith("/round7-messages.json")?Response.json([]):catalog(input);
    try{
      await import("../src/newtab/newtab-gate.js?branch-locale="+(++serial));await window.startTabGateReady;
      const t=await loadI18n();
      assert.equal(t.locale,"ru");
      assert.ok(one(document,"#startTabGateOverlay").textContent.includes(t.t("startTabDisabledTitle")));
      let release;
      control.handler=()=>new Promise(resolve=>release=resolve);
      one(document,"#startTabGateOverlay [data-native-new-tab]").click();
      await until(()=>release);
      const old=one(document,"#startTabGateOverlay").textContent;
      window.dispatchEvent(new window.Event("pagehide"));
      release({ok:false,error:"obsolete worker reply"});await delay(30);
      assert.equal(one(document,"#startTabGateOverlay").textContent,old);
    }finally{globalThis.fetch=catalog;dom.window.close()}
  }
  // Onboarding confirmation can queue behind a different page's lock.
  // Dismissing its dialog before the lock is acquired must cancel the write.
  {
    const dom=await installDom("newtab/newtab.html");
    const control=installChrome(seed({startPageOnboarding:{onboarded:false}}));
    let resume;
    Object.defineProperty(navigator,"locks",{configurable:true,value:{request(name,options,callback){
      if(name==="start-tab:onboarding")return new Promise((resolve,reject)=>resume=()=>Promise.resolve().then(callback).then(resolve,reject));
      return Promise.resolve().then(callback);
    }}});
    try{
      const t=await loadI18n();
      await import("../src/newtab/newtab.ts?branch-onboarding="+(++serial));
      await until(()=>document.getElementById("onboarding"));
      button(one(document,"#onboarding"),t.t("onboardingSkip")).click();await until(()=>resume);
      window.dispatchEvent(new window.Event("start-tab-dismiss-onboarding"));
      assert.equal(document.getElementById("onboarding"),null);
      await resume();await delay(20);
      assert.equal(control.state.startPageOnboarding.onboarded,false);
      assert.equal(control.messages.length,0);
    }finally{window.dispatchEvent(new window.Event("pagehide"));dom.window.close()}
  }
  // An error from a delayed startup read is obsolete after pagehide.
  {
    const dom=await installDom("newtab/newtab.html");
    const control=installChrome(seed());let reject;
    chrome.storage.local.get=async()=>new Promise((_,fail)=>reject=fail);
    try{
      await import("../src/newtab/newtab.ts?branch-failed-startup="+(++serial));await until(()=>reject);
      const old=one(document,"#grid").innerHTML;
      window.dispatchEvent(new window.Event("pagehide"));
      reject(Error("late storage error"));await delay(30);
      assert.equal(one(document,"#grid").innerHTML,old);
      assert.equal(document.querySelector(".fatal-error"),null);
    }finally{dom.window.close()}
  }
  // A queued click on an obsolete onboarding control must not enter the
  // action runner after page disposal (including BFCache navigation).
  {
    const dom=await installDom("newtab/newtab.html");
    const control=installChrome(seed({startPageOnboarding:{onboarded:false}}));
    try{
      const t=await loadI18n();
      await import("../src/newtab/newtab.ts?branch-disposed-control="+(++serial));
      await until(()=>document.getElementById("onboarding"));
      const skip=button(one(document,"#onboarding"),t.t("onboardingSkip"));
      window.dispatchEvent(new window.Event("pagehide"));
      event(skip,"click");await delay(20);
      assert.equal(control.state.startPageOnboarding.onboarded,false);
      assert.equal(control.messages.length,0);
    }finally{dom.window.close()}
  }
  // Another tab can disable Start Tab while a preset is waiting for its
  // authoritative settings refresh, even before the early gate mounts.
  {
    const dom=await installDom("newtab/newtab.html");
    const control=installChrome(seed({startPageOnboarding:{onboarded:false}}));
    const store=chrome.storage.local,get=store.get;
    try{
      await import("../src/newtab/newtab.ts?branch-disabled-preset="+(++serial));
      await until(()=>document.getElementById("onboarding"));
      let changed=false;
      store.get=async keys=>{
        if(keys==="startPageOnboarding"&&!changed){
          changed=true;
          control.state.startPageSettings={...control.state.startPageSettings,startTab:{enabled:false}};
        }
        return get(keys);
      };
      one(document,"#onboarding .onboarding__presets button").click();
      await until(()=>changed);await delay(30);
      assert.equal(control.state.startPageSettings.startTab.enabled,false);
      assert.equal(control.state.startPageOnboarding.onboarded,false);
      assert.equal(control.messages.length,0);
    }finally{store.get=get;window.dispatchEvent(new window.Event("pagehide"));dom.window.close()}
  }
  // An unrelated Options action must respect the open schedule form.
  {
    const dom=await installDom("options/options.html");
    const control=installChrome(seed());
    try{
      const t=await loadI18n();
      await import("../src/options/options.ts?branch-schedule-guard="+(++serial));
      await until(()=>document.querySelector("#statistics .stats-grid"));
      const section=one(document,"#blocker");
      button(section,t.t("scheduleEdit")).click();
      const form=one(section,".blocker-editor");let confirmations=0;
      // A declined replacement is not a storage error. The open modal
      // must show the localized cancellation and keep both drafts intact.
      const row=one(document,"#blocks .instance-row");
      button(row,t.t("edit")).click();
      const dialog=one(document,"dialog[open]");
      const input=one(dialog,'input[type="text"]');
      const draft="Unsaved block with schedule form open";
      value(input,draft);
      window.confirm=()=>false;
      submit(one(dialog,"form"));
      await until(()=>one(dialog,".form-error").textContent===t.t("editorSaveNotCompleted"));
      assert.equal(input.value,draft);assert.equal(form.isConnected,true);
      assert.ok(!control.state.startPageSettings.layout.blocks.some(block=>block.title===draft));
      window.confirm=()=>true;button(dialog,t.t("cancel")).click();
      await until(()=>!dialog.isConnected);
      window.confirm=()=>++confirmations===1;
      button(section,t.t("clearBlocklist")).click();await delay(20);
      assert.equal(confirmations,2);
      assert.equal(form.isConnected,true);assert.equal(control.messages.length,0);
      control.handler=async m=>{assert.equal(m.type,"clear");control.state.blockedSites=[];return {ok:true}};
      window.confirm=()=>true;
      button(section,t.t("clearBlocklist")).click();
      await until(()=>!form.isConnected);
      assert.deepEqual(control.state.blockedSites,[]);
      assert.equal(control.messages.length,1);
    }finally{dom.window.close()}
  }
}finally{restore()}
console.log("Branch lifecycle fixtures: early gate, stale browser queries, private locale fallback, onboarding lock and Options draft guards.");
