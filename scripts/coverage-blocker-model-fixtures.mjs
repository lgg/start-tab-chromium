import assert from "node:assert/strict";
import {installChrome,until,delay} from "./ui-fixture-dom.mjs";
import * as bl from "../src/lib/blocklist.js";
import * as backup from "../src/lib/backup.js";
import {getFocusStats,recordBlockedNavigation} from "../src/lib/focus-stats.js";
import {SCHEDULE_KEY,parseSchedule,normalizeSchedules,scheduleActive,nextScheduleTransition} from "../src/lib/blocker-schedule.js";
import {HISTORY_KEY,HISTORY_PAGE_STATS_KEY} from "../src/lib/blocker-history.js";
import {OneTimeAccess,accessDestination} from "../src/lib/one-time-access.js";
import {isMessage} from "../src/lib/messages.js";
const control=installChrome({blockedSites:["example.com","sub.example.com"]});
const local=chrome.storage.local,dnr=chrome.declarativeNetRequest;
const expired={version:1,intervals:[],exceptions:[],until:Date.now()-1};
const scheduled={version:1,intervals:[],exceptions:[],until:Date.now()+86400000};
await bl.syncRules();
// An old or foreign redirect can reference a percent-encoded malformed
// hostname. Ownership inspection must not crash or remove that rule.
{
  const site="%zz.example";
  assert.throws(()=>new URL("https://"+site+"/"));
  const foreign={id:999,priority:2,action:{type:"redirect",redirect:{url:chrome.runtime.getURL("blocked.html?site="+encodeURIComponent(site)+"&owner=start-tab-blocklist-v1")}},condition:{requestDomains:["example.net"],resourceTypes:["main_frame"]}};
  await dnr.updateDynamicRules({addRules:[foreign]});
  try{
    assert.equal((await bl.readDynamicRulesSnapshot()).some(rule=>rule.id===foreign.id),false);
    await bl.syncRules();
    assert.deepEqual((await dnr.getDynamicRules()).find(rule=>rule.id===foreign.id),foreign);
  }finally{await dnr.updateDynamicRules({removeRuleIds:[foreign.id]})}
}
// Simulate storage changing while the worker is asleep: the installed child
// rule still wins, but the history must not record a false avoided visit.
await local.set({[SCHEDULE_KEY]:{"sub.example.com":expired}});
const stale=[];
assert.equal(await bl.rememberBlockedNavigation("https://sub.example.com/path",site=>stale.push(site)),"sub.example.com");
assert.deepEqual(stale,["sub.example.com"]);
assert.equal(await bl.getLastBlockedUrl("sub.example.com"),null);
await bl.reconcileScheduledRules();
assert.equal(await bl.rememberBlockedNavigation("https://sub.example.com/path",site=>stale.push(site)),"example.com");
assert.deepEqual(stale,["sub.example.com"]);
await local.set({[SCHEDULE_KEY]:{"sub.example.com":scheduled}});
assert.equal(await bl.rememberBlockedNavigation("https://sub.example.com/path",site=>stale.push(site)),"example.com");
assert.deepEqual(stale,["sub.example.com","example.com"]);
await bl.reconcileScheduledRules();
await local.set({[SCHEDULE_KEY]:{"sub.example.com":expired}});
await bl.reconcileScheduledRules();
const before=await local.get(null), beforeRules=await dnr.getDynamicRules();
const update=dnr.updateDynamicRules;
let fail=true;
dnr.updateDynamicRules=async x=>{if(fail){fail=false;throw Error("schedule DNR write denied")}return update(x)};
try{
  await assert.rejects(bl.setSiteSchedule("sub.example.com",scheduled,expired),/schedule DNR write denied/);
  assert.deepEqual(await local.get(null),before);
  assert.deepEqual(await dnr.getDynamicRules(),beforeRules);
}finally{dnr.updateDynamicRules=update}
await bl.setSiteSchedule("sub.example.com",expired,expired);
await assert.rejects(bl.setSiteSchedule("missing.example",scheduled,null),/no longer exists/);
await bl.setSiteSchedule("sub.example.com",null,expired);
await local.remove(SCHEDULE_KEY);
const absent=await local.get(null);
fail=true;
dnr.updateDynamicRules=async x=>{if(fail){fail=false;throw Error("new schedule rejected")}return update(x)};
try{
  await assert.rejects(bl.setSiteSchedule("sub.example.com",expired,null),/new schedule rejected/);
  assert.deepEqual(await local.get(null),absent);
}finally{dnr.updateDynamicRules=update}
assert.equal(await bl.configuredBlockedSiteForUrl("chrome://settings"),null);
// Preserve local-only history and avoid collecting private browsing reasons.
await recordBlockedNavigation("example.com","normal-navigation",Date.now());
const history=structuredClone(control.state[HISTORY_KEY]);
const stats=await getFocusStats();
chrome.extension={inIncognitoContext:true};
await recordBlockedNavigation("example.com","private-navigation",Date.now());
assert.deepEqual(control.state[HISTORY_KEY],history);
assert.equal((await getFocusStats()).totals.blockHits,stats.totals.blockHits+1);
const privateSnapshot=await bl.getBlockerViewSnapshot();
assert.equal(privateSnapshot.privateContext,true);
assert.equal(privateSnapshot.history,undefined);
assert.equal(privateSnapshot.showPageStats,false);
await bl.blockHost("private.example");
assert.deepEqual(control.state[HISTORY_KEY],history);
await bl.unblockHost("private.example");
delete chrome.extension;
const exported=await backup.exportBackup();
// Restore in a private worker must not add private history records.
chrome.extension={inIncognitoContext:true};
const privateHistory=structuredClone(control.state[HISTORY_KEY]);
const privateBackup=structuredClone(exported);
privateBackup.storage.blockedSites=["private-restore.example"];
privateBackup.storage.lastBlockedUrls={};
await backup.importBackup(privateBackup);
assert.deepEqual(control.state.blockedSites,["private-restore.example"]);
assert.deepEqual(control.state[HISTORY_KEY],privateHistory);
await backup.importBackup(exported);
delete chrome.extension;
// Schedule metadata is pruned when an entry is removed, not silently
// retained and reapplied if that domain is added again later.
await bl.setSiteSchedule("sub.example.com",expired,null);
await bl.unblockHost("sub.example.com");
assert.equal(Object.hasOwn(control.state[SCHEDULE_KEY]??{},"sub.example.com"),false);
await bl.blockHost("sub.example.com");
assert.equal(await bl.blockedSiteForUrl("https://sub.example.com/"),"sub.example.com");
await local.remove(SCHEDULE_KEY);
const corrupt=structuredClone(exported);
corrupt.storage.focusStats.version=0;
assert.throws(()=>backup.migrateBackup(corrupt),/focusStats\.version/);
const missing=structuredClone(exported);
missing.schema.storageKeys.push(SCHEDULE_KEY);
assert.throws(()=>backup.migrateBackup(missing),/blockerSchedules/);
assert.throws(()=>normalizeSchedules({"unconfigured.example":scheduled},["example.com"],true),/unconfigured/);
assert.throws(()=>normalizeSchedules([],["example.com"],true),/collection/);
assert.throws(()=>parseSchedule({...scheduled,from:"invalid"}),/start date/);
assert.throws(()=>parseSchedule({...scheduled,through:"invalid"}),/end date/);
assert.throws(()=>parseSchedule({...scheduled,exceptions:[20261201]}),/schedule/);
assert.equal(scheduleActive(scheduled,new Date(NaN)),true);
assert.equal(nextScheduleTransition(expired,new Date()),undefined);
assert.equal(nextScheduleTransition(scheduled,new Date(NaN)),undefined);
assert.equal(isMessage({type:"set-site-schedule",host:"example.com",schedule:scheduled,expected:expired}),true);
assert.equal(isMessage({type:"set-site-schedule",host:"example.com",schedule:null,expected:5}),false);
// Exercise retry and recovery via the actual grant controller, not its internals.
const sender={frameId:0,tab:{id:5},documentId:"doc",url:"https://extension.example/blocked.html?site=example.com"};
const original="https://example.com/a?x=1";
let current=true,destination=original,active="example.com",record=async()=>{};
const access=new OneTimeAccess(async()=>current,async()=>destination,(...args)=>record(...args),async()=>active);
const perf=Object.getOwnPropertyDescriptor(globalThis,"performance");let tick=100;
Object.defineProperty(globalThis,"performance",{configurable:true,value:{now:()=>tick}});
const sessionUpdate=dnr.updateSessionRules,tabUpdate=chrome.tabs.update,regexSupport=dnr.isRegexSupported;
const ruleCount=async()=> (await dnr.getSessionRules()).length;
const grant=async(controller=access)=>{const token=await controller.begin(sender,"example.com","work");tick+=10000;await controller.finish(sender,"example.com",token);return token;};
const nextTicket=async()=>{const token=await access.begin(sender,"example.com","work");tick+=10000;return token;};
try{
  assert.throws(()=>accessDestination("https://example.com/"+"x".repeat(1801),"example.com"),/Invalid/);
  await access.recover();
  // Missing API or private context must fail closed even on first recovery.
  const getSession=dnr.getSessionRules;
  const unavailable=new OneTimeAccess(async()=>true,async()=>original,async()=>{},async()=>"example.com");
  chrome.extension={inIncognitoContext:true};
  await unavailable.recover();
  await assert.rejects(unavailable.begin(sender,"example.com","work"),/regular top-level/);
  assert.equal(unavailable.alarm("blocker-access-expiry:5"),true);
  delete chrome.extension;
  delete dnr.getSessionRules;
  try{
    await unavailable.recover();
    await assert.rejects(unavailable.begin(sender,"example.com","work"),/Session rules unavailable/);
    assert.equal(unavailable.alarm("blocker-access-expiry:5"),true);
    await delay(20);
  }finally{dnr.getSessionRules=getSession}
  await access.sent(999,original);
  // Reserve the entire ID interval with unrelated rules. No foreign rule
  // may be removed, and no new allow rule may be installed.
  const foreign=Array.from({length:10000},(_,i)=>({id:1000000000+i,priority:1,action:{type:"block"},condition:{urlFilter:"||unrelated.example^",resourceTypes:["main_frame"]}}));
  await sessionUpdate({addRules:foreign});
  let full=await nextTicket();
  await assert.rejects(access.finish(sender,"example.com",full),/Session rule capacity reached/);
  assert.equal(await ruleCount(),foreign.length);
  assert.deepEqual((await dnr.getSessionRules()).map(r=>r.id),foreign.map(r=>r.id));
  await sessionUpdate({removeRuleIds:foreign.slice(1).map(r=>r.id)});
  await grant();
  assert.ok((await dnr.getSessionRules()).some(r=>r.id===1000000001&&r.action.type==="allow"));
  await access.end(5);assert.equal(await ruleCount(),1);
  await sessionUpdate({removeRuleIds:[foreign[0].id]});
  // A navigation event between installation and the post-installation
  // validation must invalidate the grant and prevent tabs.update.
  const previousUpdates=control.calls.filter(c=>c[0]==="update").length;
  let invalidation;
  dnr.updateSessionRules=async x=>{
    await sessionUpdate(x);
    if(x.addRules?.length)invalidation=access.end(5);
  };
  try{
    const pending=await nextTicket();
    await assert.rejects(access.finish(sender,"example.com",pending),/Blocking state or document changed/);
    await invalidation;
    assert.equal(await ruleCount(),0);
    assert.equal(control.calls.filter(c=>c[0]==="update").length,previousUpdates);
  }finally{dnr.updateSessionRules=sessionUpdate}
  current=false;await assert.rejects(access.begin(sender,"example.com","work"),/changed/);current=true;
  destination=null;await assert.rejects(access.begin(sender,"example.com","work"),/unavailable/);destination=original;
  let token=await nextTicket();destination=original+"2";
  await assert.rejects(access.finish(sender,"example.com",token),/Original navigation changed/);destination=original;
  token=await nextTicket();active=null;
  await assert.rejects(access.finish(sender,"example.com",token),/Blocking state changed/);active="example.com";
  token=await nextTicket();dnr.isRegexSupported=async()=>({isSupported:false});
  await assert.rejects(access.finish(sender,"example.com",token),/cannot be scoped/);dnr.isRegexSupported=regexSupport;
  token=await nextTicket();tick+=120000;
  await assert.rejects(access.finish(sender,"example.com",token),/expired/);
  token=await nextTicket();
  chrome.tabs.update=async()=>{throw Error("tab navigation rejected")};
  await assert.rejects(access.finish(sender,"example.com",token),/tab navigation rejected/);
  assert.equal(await ruleCount(),0);chrome.tabs.update=tabUpdate;
  token=await nextTicket();record=async()=>{current=false};
  await assert.rejects(access.finish(sender,"example.com",token),/document changed/);
  assert.equal(await ruleCount(),0);current=true;record=async()=>{};
  await grant();
  await assert.rejects(access.begin(sender,"example.com","work"),/already active/);
  await access.sent(5,"https://other.example/");
  assert.equal(await ruleCount(),1);
  await access.sent(5,"not a URL");
  assert.equal(await ruleCount(),1);
  // A failed immediate remove keeps the cleanup alarm armed.
  dnr.updateSessionRules=async()=>{throw Error("session cleanup unavailable")};
  await access.sent(5,original);
  assert.equal(await ruleCount(),1);
  await assert.rejects(access.end(5),/session cleanup unavailable/);
  assert.ok(control.alarms.has("blocker-access-expiry:5"));
  dnr.updateSessionRules=sessionUpdate;
  assert.equal(access.alarm("blocker-access-expiry:5"),true);
  await until(()=>!control.alarms.has("blocker-access-expiry:5"),"grant alarm revokes");
  assert.equal(await ruleCount(),0);
  await grant();
  assert.equal(access.observe(5,"invalid navigation"),false);
  await access.end(5);assert.equal(await ruleCount(),0);
  await grant();
  // Simulate a fresh service-worker controller receiving an expiry alarm.
  const restarted=new OneTimeAccess(async()=>true,async()=>original,async()=>{},async()=>"example.com");
  const create=chrome.alarms.create;
  let rearmed=0;
  chrome.alarms.create=async(...args)=>{rearmed++;return create(...args)};
  dnr.updateSessionRules=async()=>{throw Error("orphan cleanup unavailable")};
  try{
    assert.equal(restarted.alarm("unrelated"),false);
    assert.equal(restarted.alarm("blocker-access-expiry:bad"),true);
    assert.equal(restarted.alarm("blocker-access-expiry:5"),true);
    await until(()=>rearmed===1,"orphan cleanup retry");
    assert.equal(await ruleCount(),1);
    dnr.updateSessionRules=sessionUpdate;
    restarted.alarm("blocker-access-expiry:5");
    await delay(30);
    assert.equal(await ruleCount(),0);
  }finally{chrome.alarms.create=create;dnr.updateSessionRules=sessionUpdate;await access.end(5)}
  // Both concurrent cleanup requests share one in-flight removal.
  await grant();
  let resolveRemove,removes=0;
  dnr.updateSessionRules=async x=>{removes++;await new Promise(resolve=>resolveRemove=resolve);return sessionUpdate(x)};
  const first=access.sent(5,original);
  await until(()=>resolveRemove);
  const second=access.sent(5,original);
  resolveRemove();await Promise.all([first,second]);
  assert.equal(removes,1);dnr.updateSessionRules=sessionUpdate;
  await access.end(5);
  assert.equal(await ruleCount(),0);
}finally{Object.defineProperty(globalThis,"performance",perf);dnr.updateSessionRules=sessionUpdate;dnr.isRegexSupported=regexSupport;chrome.tabs.update=tabUpdate}
// Exercise a half-hour DST shift directly, independent of random schedule
// generation. A wall-clock interval beginning inside the skipped range
// becomes active at the offset change, not at its normalized minute.
const oldTZ=process.env.TZ;
try{
  process.env.TZ="Australia/Lord_Howe";
  const at=new Date(2026,9,4,0,0);
  const gap={version:1,intervals:[{days:[0],start:135,end:210}],exceptions:[]};
  const transition=nextScheduleTransition(gap,at);
  let expected;
  for(let t=at.getTime()+60000;t<at.getTime()+6*3600000;t+=60000){
    if(scheduleActive(gap,new Date(t-1))!==scheduleActive(gap,new Date(t))){expected=t;break}
  }
  assert.ok(expected!==undefined);
  assert.equal(transition,expected);
}finally{if(oldTZ===undefined)delete process.env.TZ;else process.env.TZ=oldTZ}
console.log("Coverage completion: schedule transactions, stale rules, private history and scoped grant failure/recovery.");
