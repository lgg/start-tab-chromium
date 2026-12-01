import assert from "node:assert/strict";
import { installChrome, installDom, i18n, button, until } from "./ui-fixture-dom.mjs";
import { parseSchedule, scheduleActive, normalizeSchedules, nextScheduleTransition } from "../src/lib/blocker-schedule.js";
import { normalizeHistory, appendHistory, filterHistory, rollingHistory, historySummary, HISTORY_KEY, HISTORY_LIMIT, HISTORY_RETENTION } from "../src/lib/blocker-history.js";
import { OneTimeAccess, normalizeAccessReason, accessDestination, exactAccessRegex } from "../src/lib/one-time-access.js";
import { syncRules, setSiteSchedule, blockHost, unblockHost, configuredBlockedSiteForUrl, blockedSiteForUrl } from "../src/lib/blocklist.js";
import { isMessage } from "../src/lib/messages.js";
import { exportBackup, importBackup } from "../src/lib/backup.js";
import { recordBlockedNavigation, getFocusStats } from "../src/lib/focus-stats.js";
import { scheduleControl, historyView } from "../src/options/blocker-tools.js";
const local=(y,m,d,h=0,minute=0)=>new Date(y,m-1,d,h,minute);
const monday=local(2026,12,7,9), tuesday=local(2026,12,8,1);
const schedule=parseSchedule({version:1,intervals:[{days:[1,1],start:540,end:1080},{days:[1],start:1320,end:120}],exceptions:[]});
assert.deepEqual(schedule.intervals[0].days,[1]);
assert.equal(scheduleActive(undefined,monday),true);
assert.equal(scheduleActive(schedule,local(2026,12,7,8,59)),false);
assert.equal(scheduleActive(schedule,monday),true);
assert.equal(scheduleActive(schedule,local(2026,12,7,18)),false);
assert.equal(scheduleActive(schedule,tuesday),true);
assert.equal(scheduleActive(schedule,local(2026,12,8,2)),false);
assert.equal(scheduleActive({...schedule,exceptions:["2026-12-08"]},tuesday),false);
assert.equal(scheduleActive({...schedule,from:"2026-12-08"},monday),false);
assert.equal(scheduleActive({...schedule,through:"2026-12-07"},tuesday),true);
assert.equal(scheduleActive({...schedule,until:monday.getTime()},monday),false);
assert.equal(nextScheduleTransition(schedule,monday),local(2026,12,7,18).getTime());
assert.equal(nextScheduleTransition({version:1,intervals:[],exceptions:[],from:"2027-01-10"},monday),local(2027,1,10).getTime());
assert.equal(nextScheduleTransition({version:1,intervals:[],exceptions:[]},monday),undefined);
for(const value of [null,{}, {version:2,intervals:[],exceptions:[]},{version:1,intervals:[],exceptions:["2026-02-30"]},
  {version:1,intervals:[{days:[],start:1,end:2}],exceptions:[]},{version:1,intervals:[{days:[7],start:1,end:2}],exceptions:[]},
  {version:1,intervals:[{days:[1],start:3,end:3}],exceptions:[]},{version:1,intervals:[],exceptions:[],from:"2026-12-31",through:"2026-12-01"},
  {version:1,intervals:[],exceptions:[],until:-1}])assert.throws(()=>parseSchedule(value));
assert.deepEqual(Object.keys(normalizeSchedules({"example.com":schedule,"other.example":schedule},["example.com"])),["example.com"]);
assert.deepEqual(Object.keys(normalizeSchedules({"example.com":null},["example.com"])),[]);
assert.throws(()=>normalizeSchedules({"example.com":null},["example.com"],true));

const now=Date.now();
const event=(id,at,type="attempted",site="example.com")=>({id,at,type,site,source:"navigation"});
const raw={version:1,since:now-HISTORY_RETENTION-100,events:[event("old",now-HISTORY_RETENTION-1),event("boundary",now-86400000),
  event("recent",now-1000),event("recent",now-1000),event("future",now+1),event("other",now,"added","other.example"),
  {...event("invalid",now),site:"https://bad.example/path"}]};
const history=normalizeHistory(raw,now);
assert.deepEqual(history.events.map(e=>e.id),["boundary","recent","other"]);
assert.equal(history.since,now-HISTORY_RETENTION);
assert.equal(rollingHistory(history,now).length,3);
assert.equal(historySummary(history,"example.com",now).attempted,2);
assert.equal(filterHistory(history,{site:"example.com",type:"attempted",from:now-1000,to:now}).length,1);
assert.equal(filterHistory(history,{to:now}).length,2);
assert.equal(appendHistory(history,[event("recent",now-1000)],now).events.length,3);
assert.equal(normalizeHistory({version:1,since:now-100000,events:Array.from({length:HISTORY_LIMIT+2},(_,i)=>event("e"+i,now-i))},now).events.length,HISTORY_LIMIT);
assert.equal(normalizeHistory(null,now).since,now);
assert.equal(normalizeAccessReason(" study "),"study");
for(const reason of ["", "  ", null, "x".repeat(501)])assert.throws(()=>normalizeAccessReason(reason));
assert.equal(accessDestination("https://sub.example.com/a?x=1#fragment","example.com"),"https://sub.example.com/a?x=1");
for(const url of ["https://evil.example/","https://user@example.com/","file:///tmp/x"])assert.throws(()=>accessDestination(url,"example.com"));
const regex=new RegExp(exactAccessRegex("https://example.com/a?x=1"));
assert.equal(regex.test("https://example.com/a?x=1"),true);
assert.equal(regex.test("https://example.com/aXx=1"),false);
assert.equal(isMessage({type:"begin-one-time-access",host:"example.com",reason:" "}),false);
assert.equal(isMessage({type:"begin-one-time-access",host:"example.com",reason:"work"}),true);
assert.equal(isMessage({type:"finish-one-time-access",host:"example.com",token:"token"}),true);
assert.equal(isMessage({type:"set-site-schedule",host:"example.com",schedule:null,expected:null}),true);
assert.equal(isMessage({type:"clear-blocker-history"}),true);

const control=installChrome({blockedSites:["example.com","always.example"]});
let sessionRules=[];
Object.assign(control.chrome.declarativeNetRequest,{
  getSessionRules:async()=>structuredClone(sessionRules),
  updateSessionRules:async({addRules=[],removeRuleIds=[]})=>{sessionRules=[...sessionRules.filter(r=>!removeRuleIds.includes(r.id)),...structuredClone(addRules)];},
  isRegexSupported:async()=>({isSupported:true}),
});
await syncRules();
assert.equal((await chrome.declarativeNetRequest.getDynamicRules()).length,2);
const expired={version:1,intervals:[],exceptions:[],until:Date.now()-1};
await setSiteSchedule("example.com",expired,null);
assert.equal(await configuredBlockedSiteForUrl("https://example.com/"),"example.com");
assert.equal(await blockedSiteForUrl("https://example.com/"),null);
assert.equal((await chrome.declarativeNetRequest.getDynamicRules()).length,1);
await assert.rejects(setSiteSchedule("example.com",null,null),/changed/);
const snapshot=await exportBackup();
assert.deepEqual(snapshot.storage.blockerSchedules["example.com"],expired);
assert.equal(Object.hasOwn(snapshot.storage,HISTORY_KEY),false);
await setSiteSchedule("example.com",null,expired);
await importBackup(snapshot);
assert.equal(await blockedSiteForUrl("https://example.com/"),null);
await setSiteSchedule("example.com",null,expired);
assert.equal(await blockedSiteForUrl("https://example.com/"),"example.com");
await blockHost("new.example");
await blockHost("new.example");
assert.equal(control.state[HISTORY_KEY].events.filter(e=>e.site==="new.example"&&e.type==="added").length,1);
await unblockHost("new.example");
assert.equal(control.state[HISTORY_KEY].events.filter(e=>e.site==="new.example"&&e.type==="removed").length,1);

const timestamp=Date.now();
await recordBlockedNavigation("example.com","fixture-navigation",timestamp);
await recordBlockedNavigation("example.com","fixture-navigation",timestamp);
assert.equal(control.state[HISTORY_KEY].events.filter(e=>e.id==="fixture-navigation:attempted").length,1);
assert.equal((await getFocusStats()).totals.blockHits,1);
assert.equal(control.state[HISTORY_KEY].events.filter(e=>e.id==="fixture-navigation:avoided").length,1);
await chrome.storage.local.set({[HISTORY_KEY]:normalizeHistory(null)});
await recordBlockedNavigation("example.com","fixture-navigation",timestamp);
assert.equal((await getFocusStats()).totals.blockHits,1);
assert.equal(control.state[HISTORY_KEY].events.length,0);

const sender={frameId:0,tab:{id:5},documentId:"doc",url:"https://extension.example/blocked.html?site=example.com"};
let current=true;const recorded=[];
const access=new OneTimeAccess(async()=>current,async()=>"https://example.com/path?x=1",async(site,reason)=>recorded.push({site,reason}),async()=>"example.com");
const originalPerformance=globalThis.performance;let tick=100;
Object.defineProperty(globalThis,"performance",{value:{now:()=>tick},configurable:true});
try{
  await assert.rejects(access.begin({...sender,frameId:1},"example.com","work"),/top-level/);
  await assert.rejects(access.begin({...sender,tab:{id:5,incognito:true}},"example.com","work"),/regular/);
  const token=await access.begin(sender,"example.com"," work ");
  await assert.rejects(access.finish(sender,"example.com",token),/countdown/);
  tick+=10000;
  await assert.rejects(access.finish({...sender,documentId:"other"},"example.com",token),/countdown/);
  await access.finish(sender,"example.com",token);
  assert.deepEqual(recorded,[{site:"example.com",reason:"work"}]);
  assert.equal(sessionRules.length,1);
  assert.deepEqual(sessionRules[0].condition.tabIds,[5]);
  assert.equal(await access.observe(6,"https://example.com/path?x=1"),false);
  assert.equal(await access.observe(5,"https://example.com/path?x=1"),true);
  await access.sent(5,"https://example.com/path?x=1");
  assert.equal(sessionRules.length,0);
  assert.equal(await access.observe(5,"https://example.com/path?x=1"),false);
  const canceled=await access.begin(sender,"example.com","study");await access.cancel(sender,"example.com",canceled);
  tick+=10000;await assert.rejects(access.finish(sender,"example.com",canceled),/countdown/);
  const stale=await access.begin(sender,"example.com","study");current=false;tick+=10000;
  await assert.rejects(access.finish(sender,"example.com",stale),/changed/);current=true;
  const unused=await access.begin(sender,"example.com","study");tick+=10000;await access.finish(sender,"example.com",unused);
  assert.equal(sessionRules.length,1);await access.recover();assert.equal(sessionRules.length,0);
}finally{Object.defineProperty(globalThis,"performance",{value:originalPerformance,configurable:true});}

const dom=await installDom();
try{
  let refresh=0;control.handler=async()=>({ok:true});
  const editor=scheduleControl("example.com",undefined,i18n,()=>refresh++);
  document.body.append(editor);
  button(editor,"scheduleEdit").click();button(editor,"scheduleAdd").click();
  assert.equal(editor.querySelectorAll("fieldset").length,1);
  button(editor,"save").click();
  await until(()=>refresh===1,"schedule save");
  assert.equal(control.messages.at(-1).type,"set-site-schedule");
  const view=historyView(history,i18n,()=>refresh++);
  document.body.append(view);
  assert.equal(view.querySelectorAll("li").length,3);
  view.querySelector("input[type=search]").value="other.example";
  view.querySelector("input[type=search]").dispatchEvent(new window.Event("input"));
  assert.equal(view.querySelectorAll("li").length,1);
  button(view,"historyClear").click();await until(()=>refresh===2,"clear history");
  assert.equal(control.messages.at(-1).type,"clear-blocker-history");
}finally{dom.window.close();}
// Cross-check the transition finder against independent minute scanning in
// zones with ordinary DST, non-hour DST and no DST.
const savedTZ=process.env.TZ;
try{
  let seed=123456;const random=n=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed%n;};
  for(const zone of ["UTC","Europe/Amsterdam","America/New_York","Australia/Lord_Howe"]){
    process.env.TZ=zone;
    for(let i=0;i<80;i++){
      const at=[local(2026,3,7,20),local(2026,3,28,20),local(2026,10,24,20),local(2026,10,31,20),local(2026,12,7,12)][i%5];
      const intervals=Array.from({length:1+random(4)},()=>{const start=random(1440),end=(start+1+random(1439))%1440;return {days:[random(7),random(7)],start,end};});
      const candidate=parseSchedule({version:1,intervals,exceptions:i%3===0?["2026-03-29","2026-10-25"]:[]});
      let expected;
      for(let t=at.getTime()+60000;t<at.getTime()+8*86400000;t+=60000){
        if(scheduleActive(candidate,new Date(t-1))!==scheduleActive(candidate,new Date(t))){expected=t;break;}
      }
      if(expected!==undefined)assert.equal(nextScheduleTransition(candidate,at),expected);
    }
  }
}finally{if(savedTZ===undefined)delete process.env.TZ;else process.env.TZ=savedTZ;}
console.log("Blocker schedule, history and access fixtures passed.");
