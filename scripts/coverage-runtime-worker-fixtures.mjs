import assert from "node:assert/strict";
import {installChrome,installFetch,until,delay} from "./ui-fixture-dom.mjs";
import {createDefaultStartPageSettings,createBlockInstance} from "../src/lib/start-page-settings.js";
import * as rt from "../src/lib/start-page-runtime.js";
import {NAVIGATION_DEDUPE_KEY,HISTORY_KEY,HISTORY_PAGE_STATS_KEY} from "../src/lib/blocker-history.js";
import {SCHEDULE_KEY,SCHEDULE_ALARM} from "../src/lib/blocker-schedule.js";
import {syncRules,blockedSiteForUrl} from "../src/lib/blocklist.js";
const settings=createDefaultStartPageSettings(100);
const timer=createBlockInstance("timer",{id:"completion",config:{type:"timer",durationSeconds:1,notifyOnComplete:false}});
const tasks=createBlockInstance("localTasks",{id:"task-overflow"});
settings.layout.blocks=[timer,tasks];
const control=installChrome({startPageSettings:settings,startPageRuntimeState:rt.normalizeRuntimeState(undefined,settings),blockedSites:["example.com"]});
const local=chrome.storage.local;
const restore=installFetch();
try{
  // Reject a newer settings schema arriving between the first read and
  // the final durable runtime write. The newer data must remain untouched.
  const before=await rt.getStartPageRuntimeState();
  const get=local.get;
  const future={...settings,schemaVersion:999};
  local.get=async keys=>{
    if(Array.isArray(keys)&&keys.includes("startTabDataRevision")&&keys.includes("startPageSettings"))control.state.startPageSettings=future;
    return get(keys);
  };
  try{await assert.rejects(rt.setStartPageRuntimeState(before),/settings were created by a newer extension/);assert.deepEqual(control.state.startPageRuntimeState,structuredClone(before))}
  finally{local.get=get;await local.set({startPageSettings:settings})}
  const current=await rt.getStartPageRuntimeState();
  const running=rt.startClockState(rt.defaultClockForBlock(timer),Date.now()-10000);
  assert.equal(rt.isCurrentClockCompletionToken(running,running.completionToken),true);
  assert.equal(rt.isCurrentClockCompletionToken(running,null),true);
  assert.equal(rt.isCurrentClockCompletionToken(running,"stale-token"),false);
  assert.equal(rt.isCurrentClockCompletionToken(running,""),false);
  const consumed={...running,lastCompletedToken:running.completionToken};
  assert.equal(rt.isCurrentClockCompletionToken(consumed,running.completionToken),false);
  assert.equal(rt.isCurrentClockCompletionToken(consumed,null),false);
  const idle=rt.defaultClockForBlock(timer);
  assert.equal(rt.isCurrentClockCompletionToken(idle,null),true);
  assert.equal(rt.isCurrentClockCompletionToken(idle,running.completionToken),false);
  // Contradictory imported state must be normalized without replaying a completion.
  const normalized=rt.normalizeRuntimeState({...current,clocks:{[timer.id]:consumed}},settings);
  assert.equal(normalized.clocks[timer.id].running,false);
  assert.equal(normalized.clocks[timer.id].completionToken,null);
  assert.equal(normalized.clocks[timer.id].lastCompletedToken,running.completionToken);
  assert.equal(normalized.clocks[timer.id].accumulatedMs,running.durationMs);

  await rt.setStartPageRuntimeState({...current,clocks:{[timer.id]:running}});
  const rejected=await rt.completeClockInstance(timer.id,"stale-token");
  assert.equal(rejected.completed,false);assert.equal(rejected.clock.running,true);
  assert.equal(rejected.clock.completionToken,running.completionToken);
  const finished=await rt.completeClockInstance(timer.id,null);
  assert.equal(finished.completed,true);assert.equal(finished.clock.running,false);
  await syncRules();
  await import("../src/service-worker.js");
  const opts={url:chrome.runtime.getURL("options.html"),frameId:0};
  const page=chrome.runtime.getURL("blocked.html")+"?site=example.com";
  const sender={url:page,frameId:0,tab:{id:1},documentId:"doc",documentLifecycle:"active"};
  const request=(message,from=opts)=>new Promise(resolve=>chrome.runtime.onMessage.emit(message,from,resolve));
  const ok=async(message,from)=>{const a=await request(message,from);assert.equal(a.ok,true,a.error);return a};
  const bad=async(message,from)=>{const a=await request(message,from);assert.equal(a.ok,false);return a};
  const now=Date.now();
  // Run the real listener for stale rules after an alarm was delayed.
  const expired={version:1,intervals:[],exceptions:[],until:now-1};
  await local.set({[SCHEDULE_KEY]:{"example.com":expired}});
  chrome.webNavigation.onBeforeNavigate.emit({tabId:1,frameId:0,url:"https://example.com/a",timeStamp:now});
  control.tab={id:1,url:page};
  await until(()=>control.state.lastBlockedUrls===undefined);
  await ok({type:"reconcile-blocked-schedule",host:"example.com"},sender);
  assert.equal((await chrome.declarativeNetRequest.getDynamicRules()).length,0);
  assert.equal(await blockedSiteForUrl("https://example.com/"),null);
  await bad({type:"reconcile-blocked-schedule",host:"other.example"},sender);
  await bad({type:"set-blocker-page-stats",enabled:true},sender);
  await bad({type:"set-blocker-page-stats",enabled:true},{...opts,tab:{incognito:true}});
  await bad({type:"clear-blocker-history"},sender);
  await ok({type:"set-blocker-page-stats",enabled:false});
  assert.equal((await ok({type:"blocked-history-summary",host:"example.com"},sender)).historySummary,undefined);
  assert.equal((await ok({type:"blocked-history-summary",host:"example.com"},{...sender,tab:{id:1,incognito:true}})).historySummary,undefined);
  // Context-level incognito is distinct from a sender's tab flag.
  chrome.extension={inIncognitoContext:true};
  await bad({type:"set-blocker-page-stats",enabled:true});
  await bad({type:"clear-blocker-history"});
  assert.equal((await ok({type:"blocked-history-summary",host:"example.com"},sender)).historySummary,undefined);
  await local.set({[NAVIGATION_DEDUPE_KEY]:{private:now-2*86400000}});
  chrome.alarms.onAlarm.emit({name:"blocker-history-retention"});
  await delay(20);
  assert.ok(control.state[NAVIGATION_DEDUPE_KEY].private);
  delete chrome.extension;
  // The blocked document can disappear between the two frame checks.
  const getFrame=chrome.webNavigation.getFrame;let frames=0;
  chrome.webNavigation.getFrame=async x=>++frames===1?getFrame(x):{url:"https://elsewhere.example/",documentId:"new-doc",documentLifecycle:"active"};
  try{assert.equal((await ok({type:"blocked-history-summary",host:"example.com"},sender)).historySummary,undefined);assert.ok(frames>=2)}finally{chrome.webNavigation.getFrame=getFrame}
  chrome.webNavigation.onErrorOccurred.emit({tabId:1,frameId:0,url:"https://example.com/"});
  chrome.webNavigation.onErrorOccurred.emit({tabId:1,frameId:1,url:"https://example.com/"});
  chrome.alarms.onAlarm.emit({name:SCHEDULE_ALARM});
  await until(()=>control.alarms.has(SCHEDULE_ALARM),"schedule rearm");
  await local.remove(SCHEDULE_KEY);
  chrome.storage.onChanged.emit({[SCHEDULE_KEY]:{oldValue:{"example.com":expired}}},"local");
  await until(()=>!control.alarms.has(SCHEDULE_ALARM),"unused schedule alarm cleared");
  await local.set({[NAVIGATION_DEDUPE_KEY]:{obsolete:now-2*86400000}});
  chrome.alarms.onAlarm.emit({name:"blocker-history-retention"});
  await until(()=>!Object.hasOwn(control.state,NAVIGATION_DEDUPE_KEY),"expired dedupe pruned");
  assert.ok(control.state[HISTORY_KEY]);
  chrome.alarms.onAlarm.emit({name:"blocker-access-expiry:123"});
  // The maximum safe task revision must reject before any durable mutation.
  const snapshot=await rt.getStartPageRuntimeState();
  const overflow={...snapshot,updatedAt:Number.MAX_SAFE_INTEGER-1};
  await local.set({startPageRuntimeState:overflow});
  const result=await bad({type:"runtime-tasks",instanceId:tasks.id,tasks:[{id:"t",title:"test",done:false,createdAt:0,updatedAt:0}],expectedTasks:[]},{url:chrome.runtime.getURL("newtab.html")});
  assert.match(result.error,/task revision exceeds the safe integer range/);
  assert.deepEqual(control.state.startPageRuntimeState,structuredClone(overflow));
  await local.set({startPageRuntimeState:snapshot});
}finally{restore()}
console.log("Coverage completion: runtime revision guards, stale completion, schedule recovery and worker privacy.");
