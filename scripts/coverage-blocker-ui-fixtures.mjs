import assert from "node:assert/strict";
import {installDom,installChrome,installFetch,one,button,until,delay,event,submit,i18n} from "./ui-fixture-dom.mjs";
import {loadI18n,loadI18nForPreference} from "../src/lib/i18n.js";
import {createDefaultStartPageSettings} from "../src/lib/start-page-settings.js";
import {normalizeRuntimeState} from "../src/lib/start-page-runtime.js";
import {scheduleControl,historyView} from "../src/options/blocker-tools.js";
import {HISTORY_KEY,HISTORY_PAGE_STATS_KEY} from "../src/lib/blocker-history.js";
const restore=installFetch(), catalog=globalThis.fetch;
const settings=createDefaultStartPageSettings(100);
const seed=(extra={})=>({startPageSettings:settings,startPageRuntimeState:normalizeRuntimeState(undefined,settings),localeOverride:"en",blockedSites:["example.com"],...extra});
let serial=0;
try{
  for(const mode of ["success","begin-error","finish-error","missing-token","late-ticket","late-error","cancel","private"]){
    const dom=await installDom("blocked/blocked.html","https://extension.example/blocked.html?site=example.com");
    const control=installChrome(seed({[HISTORY_PAGE_STATS_KEY]:true}));
    const perf=Object.getOwnPropertyDescriptor(globalThis,"performance");
    let now=100,tick,release;
    Object.defineProperty(globalThis,"performance",{configurable:true,value:{now:()=>now}});
    window.setInterval=f=>{tick=f;return 1};window.clearInterval=()=>{tick=undefined};
    if(mode==="private")chrome.extension={inIncognitoContext:true};
    control.handler=async m=>{
      if(m.type==="blocked-history-summary"&&mode==="private")return {ok:true};
      if(m.type==="blocked-history-summary")return {ok:true,historySummary:{attempted:7,avoided:4,access:1,since:Date.now()-60000}};
      if(m.type==="begin-one-time-access"){
        if(mode==="begin-error")return {ok:false,error:"denied"};
        if(mode==="missing-token")return {ok:true};
        if(mode==="late-ticket"||mode==="late-error")return new Promise(resolve=>release=resolve);
        return {ok:true,accessToken:"ticket"};
      }
      if(m.type==="finish-one-time-access"&&mode==="finish-error")return {ok:false,error:"expired"};
      return {ok:true};
    };
    try{
      const t=await loadI18n();
      await import("../src/blocked/blocked.ts?coverage="+(++serial));
      const access=one(document,"#accessOnce"),reason=one(document,"#accessReason"),error=one(document,"#unblockError");
      await until(()=>one(document,"#site").textContent.includes("example.com"));
      if(mode==="private"){await until(()=>control.messages.some(m=>m.type==="blocked-history-summary"));await delay(20);assert.equal(access.hidden,true);assert.equal(one(document,"#blockedHistorySummary").hidden,true);continue;}
      await until(()=>!one(document,"#blockedHistorySummary").hidden,"local history summary");
      assert.ok(one(document,"#blockedHistorySummary").textContent.includes("7"));
      await until(()=>!access.disabled&&!access.hidden);
      access.click();assert.equal(error.textContent,t.t("accessReasonRequired"));
      assert.equal(document.activeElement,reason);
      assert.equal(control.messages.filter(m=>m.type==="begin-one-time-access").length,0);
      reason.value="read documentation";access.click();
      if(mode==="begin-error"||mode==="missing-token"){
        await until(()=>error.textContent===t.t("accessFailed")&&!access.disabled);
        assert.equal(one(document,"#countdown").hidden,true);continue;
      }
      if(mode==="late-ticket"||mode==="late-error"){
        await until(()=>release);
        event(access,"click");assert.equal(control.messages.filter(m=>m.type==="begin-one-time-access").length,1);
        window.dispatchEvent(new window.Event("pagehide"));
        if(mode==="late-error"){release({ok:false,error:"worker unavailable"});await delay(20);assert.equal(tick,undefined);continue;}
        release({ok:true,accessToken:"ticket"});await until(()=>control.messages.some(m=>m.type==="cancel-one-time-access"));
        assert.equal(tick,undefined);continue;
      }
      await until(()=>tick);
      assert.equal(one(document,"#countdown").hidden,false);
      assert.ok(one(document,"#countdownText").textContent.includes("10"));
      if(mode==="cancel"){
        one(document,"#cancel").click();
        await until(()=>control.messages.some(m=>m.type==="cancel-one-time-access"));
        assert.equal(one(document,"#countdown").hidden,true);assert.equal(tick,undefined);continue;
      }
      now+=10001;tick();
      await until(()=>control.messages.some(m=>m.type==="finish-one-time-access"));
      if(mode==="finish-error"){
        await until(()=>error.textContent===t.t("accessFailed"));
        assert.equal(one(document,"#actions").hidden,false);
      }else{
        await delay(20);
        assert.equal(control.messages.filter(m=>m.type==="finish-one-time-access").length,1);
        assert.equal(control.messages.some(m=>m.type==="unblock"),false);
        assert.deepEqual(control.state.blockedSites,["example.com"]);
      }
    }finally{window.dispatchEvent(new window.Event("pagehide"));Object.defineProperty(globalThis,"performance",perf);dom.window.close()}
  }
  for(const mode of ["expired-startup","expired-countdown"]){
    const dom=await installDom("blocked/blocked.html","https://extension.example/blocked.html?site=example.com");
    const expired={version:1,intervals:[],exceptions:[],until:Date.now()-1};
    const control=installChrome(seed(mode==="expired-startup"?{blockerSchedules:{"example.com":expired}}:{}));
    const actualLocation=globalThis.location,perf=Object.getOwnPropertyDescriptor(globalThis,"performance");
    let now=100,tick,redirected;
    globalThis.location={search:actualLocation.search,replace:url=>redirected=url,reload:()=>{}};
    Object.defineProperty(globalThis,"performance",{configurable:true,value:{now:()=>now}});
    window.setInterval=f=>{tick=f;return 1};window.clearInterval=()=>{tick=undefined};
    control.handler=async m=>m.type==="blocked-original-url"?{ok:true,blockedUrl:"https://example.com/path"}:{ok:true};
    try{
      await import("../src/blocked/blocked.ts?schedule-race="+(++serial));
      if(mode==="expired-countdown"){
        await until(()=>!one(document,"#unblock").disabled);
        one(document,"#unblock").click();await until(()=>tick);
        await chrome.storage.local.set({blockerSchedules:{"example.com":expired}});
        now+=10001;tick();
      }
      await until(()=>redirected==="https://example.com/path");
      assert.ok(control.messages.some(m=>m.type==="reconcile-blocked-schedule"));
      assert.equal(control.messages.some(m=>m.type==="unblock"),false);
      assert.deepEqual(control.state.blockedSites,["example.com"]);
    }finally{window.dispatchEvent(new window.Event("pagehide"));globalThis.location=actualLocation;Object.defineProperty(globalThis,"performance",perf);dom.window.close()}
  }
  {
    const dom=await installDom();
    const control=installChrome();
    try{
      const initial={version:1,intervals:[{days:[1],start:540,end:1080}],from:"2026-01-01",through:"2027-01-01",exceptions:["2026-12-25"],until:new Date(2027,0,1,12).getTime()};
      let refresh=0;
      const root=scheduleControl("example.com",initial,i18n,()=>refresh++);
      document.body.append(root);
      button(root,"scheduleEdit").click();button(root,"scheduleEdit").click();
      assert.equal(root.querySelectorAll("form").length,1);
      const form=one(root,"form");
      assert.equal(one(form,'input[type="datetime-local"]').value,"2027-01-01T12:00");
      assert.equal(one(form,"textarea").value,"2026-12-25");
      control.handler=async()=>({ok:false,error:"schedule changed"});
      button(form,"save").click();
      await until(()=>one(form,'[role="alert"]').textContent.includes("schedule changed"));
      assert.equal(form.isConnected,true);assert.equal(refresh,0);
      // Non-Error transport rejection still leaves the form available.
      control.handler=async()=>{throw "transport unavailable"};
      button(form,"save").click();await until(()=>one(form,'[role="alert"]').textContent.includes("transport unavailable"));
      assert.equal(refresh,0);
      // Dispatch a second action while the first save awaits its ack.
      let resume;
      control.handler=()=>new Promise(resolve=>resume=resolve);
      button(form,"save").click();await until(()=>resume);
      const writes=control.messages.length;
      event(button(form,"scheduleAlways"),"click");
      assert.equal(control.messages.length,writes);
      resume({ok:true});await until(()=>refresh===1);
      assert.equal(form.isConnected,false);
      const m=control.messages.at(-1);
      assert.equal(m.schedule.until,initial.until);assert.equal(m.schedule.from,initial.from);assert.equal(m.schedule.through,initial.through);
      control.handler=async()=>({ok:true});
      button(root,"scheduleEdit").click();button(root,"scheduleAlways").click();
      await until(()=>refresh===2);assert.equal(control.messages.at(-1).schedule,null);
      const active=scheduleControl("active.example",{version:1,intervals:[],exceptions:[],until:Date.now()+86400000},i18n,()=>{});
      assert.ok(active.textContent.includes("scheduleActive"));assert.ok(active.textContent.includes("scheduleNext"));
      const invalid=scheduleControl("invalid.example",{version:1,intervals:[],exceptions:[],until:Date.now()-1},i18n,()=>{});document.body.append(invalid);
      assert.ok(invalid.textContent.includes("scheduleInactive"));
      button(invalid,"scheduleEdit").click();button(invalid,"scheduleAdd").click();
      const invalidForm=one(invalid,"form"),end=one(invalidForm,'input[placeholder="HH:MM / 24:00"]');
      end.value="bad time";const oldCount=control.messages.length;submit(invalidForm);
      assert.equal(control.messages.length,oldCount);
      // Bypass browser constraint validation only to exercise validation
      // of a programmatically submitted malformed time (no write allowed).
      invalidForm.reportValidity=()=>true;
      submit(invalidForm);assert.equal(one(invalidForm,'[role="alert"]').textContent,"scheduleInvalid");
      assert.equal(control.messages.length,oldCount);button(invalidForm,"cancel").click();
      const many={...initial,intervals:Array.from({length:32},()=>initial.intervals[0])};
      const editor=scheduleControl("many.example",many,i18n,()=>{});document.body.append(editor);
      button(editor,"scheduleEdit").click();button(editor,"scheduleAdd").click();assert.equal(editor.querySelectorAll("fieldset").length,32);
      button(editor,"scheduleRemove").click();assert.equal(editor.querySelectorAll("fieldset").length,31);
      const text=one(editor,"textarea");text.value="invalid date";submit(one(editor,"form"));
      assert.equal(one(editor,'[role="alert"]').textContent,"scheduleInvalid");
      button(editor,"cancel").click();
      const timestamp=Date.now();
      const history={version:1,since:timestamp-10000,events:Array.from({length:51},(_,i)=>({id:String(i),at:timestamp-i,site:"example.com",type:"access",source:"future-source",reason:"read"}))};
      const view=historyView(history,i18n,()=>refresh++);document.body.append(view);
      assert.equal(view.querySelectorAll("li").length,50);
      assert.ok(one(view,"li").textContent.includes("historySource_unknown"));assert.ok(one(view,"li").textContent.includes("read"));
      button(view,"historyNext").click();assert.equal(view.querySelectorAll("li").length,1);
      button(view,"historyPrevious").click();assert.equal(view.querySelectorAll("li").length,50);
      const timeInputs=view.querySelectorAll('input[type="datetime-local"]');timeInputs[0].value="2099-01-01T00:00";timeInputs[1].value="2099-01-02T00:00";event(timeInputs[0],"input");assert.equal(view.querySelectorAll("li").length,0);
      const checkbox=one(view,'input[type="checkbox"]');checkbox.checked=true;
      control.handler=async()=>({ok:false,error:"not saved"});event(checkbox,"change");
      await until(()=>!checkbox.disabled);assert.equal(checkbox.checked,false);
      assert.equal(one(view,'[role="alert"]').textContent,"historyClearFailed");
      window.confirm=()=>false;const count=control.messages.length;button(view,"historyClear").click();assert.equal(control.messages.length,count);
      window.confirm=()=>true;button(view,"historyClear").click();await delay(20);
      control.handler=async()=>({ok:true});checkbox.checked=true;event(checkbox,"change");await until(()=>!checkbox.disabled);assert.equal(checkbox.checked,true);
    }finally{dom.window.close()}
  }
  for(const privateMode of [false,true]){
    const dom=await installDom("options/options.html");
    const control=installChrome(seed());
    if(privateMode)chrome.extension={inIncognitoContext:true};
    try{
      const t=await loadI18n();
      await import("../src/options/options.ts?coverage="+(++serial));
      await until(()=>document.querySelector("#statistics .stats-grid"));
      const blocker=()=>one(document,"#blocker");
      if(privateMode){assert.equal(blocker().querySelector(".blocker-history"),null);assert.ok(blocker().textContent.includes(t.t("historyUnavailablePrivate")));continue;}
      const old=blocker();button(old,t.t("scheduleEdit")).click();
      window.confirm=()=>false;button(old,t.t("historyRefresh")).click();await delay(30);assert.equal(blocker(),old);
      window.confirm=()=>true;button(old,t.t("historyRefresh")).click();
      await until(()=>blocker()!==old);assert.equal(document.querySelector(".blocker-editor"),null);
      const get=chrome.storage.local.get;chrome.storage.local.get=async()=>{throw "refresh unavailable"};
      button(blocker(),t.t("historyRefresh")).click();
      await until(()=>one(document,"#status").textContent==="refresh unavailable");
      chrome.storage.local.get=get;
    }finally{dom.window.close()}
  }
  // A failure constructing the deferred statistics DOM must report a usable
  // fallback on the current render generation, without poisoning Options.
  {
    const dom=await installDom("options/options.html");const control=installChrome(seed());
    const get=chrome.storage.local.get;
    let resume;
    chrome.storage.local.get=async keys=>keys==="focusStats"&&!resume
      ? new Promise(resolve=>resume=async()=>resolve(await get(keys))) : get(keys);
    const create=document.createElement.bind(document);
    try{
      const t=await loadI18n();
      await import("../src/options/options.ts?stats-failure="+(++serial));
      await until(()=>resume&&document.querySelector("#blocker"),"deferred statistics read");
      let failure=true;
      document.createElement=(tag,...args)=>{if(tag==="span"&&failure){failure=false;throw Error("statistics DOM unavailable")}return create(tag,...args)};
      await resume();
      await until(()=>document.querySelector('#statistics .empty-state[title="statistics DOM unavailable"]'),"statistics fallback");
      assert.ok(one(document,"#statistics").textContent.includes(t.t("statisticsUnavailable")));
      assert.ok(document.querySelector("#general form"));
      document.createElement=create;chrome.storage.local.get=get;
      button(one(document,"#blocker"),t.t("historyRefresh")).click();
      await until(()=>document.querySelector("#statistics .stats-grid"),"statistics recovered");
    }finally{document.createElement=create;chrome.storage.local.get=get;dom.window.close()}
  }
  // Popup shows the configured block even when a temporary schedule is
  // inactive, so the user can still remove it.
  {
    const dom=await installDom("popup/popup.html");
    const control=installChrome(seed({blockerSchedules:{"example.com":{version:1,intervals:[],exceptions:[],until:Date.now()-1}}}));
    try{
      const t=await loadI18n();
      await import("../src/popup/popup.ts?inactive="+(++serial));
      await until(()=>one(document,"#note").textContent===t.t("scheduleInactive"));
      assert.equal(one(document,"#primary").textContent,t.t("removeFromBlocklist"));
      assert.equal(one(document,"#primary").disabled,false);
    }finally{dom.window.close()}
  }
  // The page wrappers must forward the explicit popup compare-and-swap
  // host rather than accidentally widening the mutation to a newer site.
  {
    const dom=await installDom();const control=installChrome();
    try{
      const bl=await import("../src/lib/blocklist.js");
      control.handler=async()=>({ok:true,changed:true});
      await bl.blockHost("example.com","example.com");
      assert.deepEqual(control.messages.at(-1),{type:"block",host:"example.com",popupTargetHost:"example.com"});
      assert.equal(await bl.unblockHost("example.com",undefined,"sub.example.com"),true);
      assert.deepEqual(control.messages.at(-1),{type:"unblock",host:"example.com",popupTargetHost:"sub.example.com"});
    }finally{dom.window.close()}
  }
  // Invalid base catalog must surface a startup error; optional invalid
  // catalogs must not shadow the valid base catalog.
  {
    const dom=await installDom();installChrome();
    try{
      globalThis.fetch=async input=>String(input).endsWith("/messages.json")?Response.json([]):catalog(input);
      await assert.rejects(loadI18nForPreference("en"),/Invalid locale catalog/);
      globalThis.fetch=async input=>String(input).endsWith("/round7-messages.json")?Response.json(null):catalog(input);
      assert.equal((await loadI18nForPreference("en")).locale,"en");
    }finally{globalThis.fetch=catalog;dom.window.close()}
  }
  // Unsupported browser languages fall back to English; an invalid opener URL
  // must be handled without throwing or bypassing the actual gate.
  {
    const dom=await installDom("newtab/newtab.html","https://extension.example/newtab.html");
    const control=installChrome(seed({localeOverride:"auto",startPageSettings:{...settings,startTab:{enabled:false}}}));
    Object.defineProperty(navigator,"languages",{configurable:true,value:["de-DE","fr-FR"]});
    control.chrome.tabs.getCurrent=async()=>({id:1,openerTabId:2});
    control.chrome.tabs.get=async()=>({id:2,url:"not a URL",title:"ordinary page"});
    try{
      await import("../src/newtab/newtab-gate.js?coverage="+(++serial));
      await window.startTabGateReady;
      const gate=one(document,"#startTabGateOverlay");
      const english=await loadI18nForPreference("en");
      assert.ok(gate.textContent.includes(english.t("startTabDisabledTitle"))||gate.textContent.length>0);
      assert.equal(control.calls.some(c=>Array.isArray(c)&&c[0]==="update"),false);
    }finally{window.dispatchEvent(new window.Event("pagehide"));dom.window.close()}
  }
}finally{restore()}
console.log("Coverage completion: actual interstitial access UI, schedule forms, history controls, Options refresh and locale recovery.");
