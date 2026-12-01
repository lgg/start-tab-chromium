/** Local-only event log; no URLs, sync or backup payload. */
export const HISTORY_KEY="blockerHistory";
export const HISTORY_PAGE_STATS_KEY="blockerShowPageStats";
export const NAVIGATION_DEDUPE_KEY="blockerNavigationDedupe";
export const HISTORY_LIMIT=10000;
export const HISTORY_RETENTION=30*86400000;
export type BlockerEventType="added"|"removed"|"attempted"|"avoided"|"access";
export interface BlockerEvent { id:string; at:number; site:string; type:BlockerEventType; source:string; reason?:string }
export interface BlockerHistory {version:1; since:number; events:BlockerEvent[]}
const types=new Set(["added","removed","attempted","avoided","access"]);
export function normalizeHistory(value:unknown,now=Date.now()):BlockerHistory {
  const v=value as Partial<BlockerHistory>|null;
  let since=v?.version===1 && typeof v.since==="number" && Number.isSafeInteger(v.since)&&v.since>=0&&v.since<=now?v.since:now;
  const events:BlockerEvent[]=[];const ids=new Set<string>();
  if(v?.version===1&&Array.isArray(v.events)) for(const e of v.events) {
    if(!e||typeof e.id!=="string"||e.id.length>200||ids.has(e.id)||!Number.isSafeInteger(e.at)||e.at<now-HISTORY_RETENTION||e.at>now||
       typeof e.site!=="string"||e.site.length>253||!/^[-a-z0-9_]+(?:\.[-a-z0-9_]+)*$/.test(e.site)||
       !types.has(e.type)||typeof e.source!=="string"||e.source.length>64) continue;
    ids.add(e.id);events.push({id:e.id,at:e.at,site:e.site,type:e.type,source:e.source,...(e.type==="access"&&typeof e.reason==="string"?{reason:e.reason.slice(0,500)}:{})});
  }
  events.sort((a,b)=>a.at-b.at||a.id.localeCompare(b.id));
  if(events.length>HISTORY_LIMIT) {since=Math.max(since,events[events.length-HISTORY_LIMIT]!.at);events.splice(0,events.length-HISTORY_LIMIT);}
  since=Math.max(since,now-HISTORY_RETENTION);
  return {version:1,since,events};
}
export function appendHistory(value:unknown,events:BlockerEvent[],now=Date.now()):BlockerHistory {
  const current=normalizeHistory(value,now);
  const since=value===undefined||value===null?Math.min(current.since,...events.map(e=>e.at)):current.since;
  return normalizeHistory({...current,since,events:[...current.events,...events]},now);
}
export function eventFor(site:string,type:BlockerEventType,source:string,at=Date.now(),reason?:string):BlockerEvent {
  return {id:crypto.randomUUID(),at,site,type,source,...(reason===undefined?{}:{reason})};
}
export function filterHistory(history:BlockerHistory,filter:{site?:string;type?:BlockerEventType;from?:number;to?:number}={}):BlockerEvent[] {
  return history.events.filter(e=>(!filter.site||e.site===filter.site)&&(!filter.type||e.type===filter.type)&&
    (filter.from===undefined||e.at>=filter.from)&&(filter.to===undefined||e.at<filter.to));
}
export function rollingHistory(history:BlockerHistory,now=Date.now()):BlockerEvent[] {
  return filterHistory(history,{from:now-86400000,to:now+1});
}

export interface BlockerHistorySummary {attempted:number;avoided:number;access:number;since:number}
export function historySummary(history:BlockerHistory,site:string,now=Date.now()):BlockerHistorySummary {
  const events=filterHistory({...history,events:rollingHistory(history,now)},{site});
  return {attempted:events.filter(e=>e.type==="attempted").length,avoided:events.filter(e=>e.type==="avoided").length,
    access:events.filter(e=>e.type==="access").length,since:Math.max(history.since,now-86400000)};
}

/** A short local ledger keeps duplicate deliveries from incrementing aggregate
 * counters even after the visible history is cleared or capped. No URLs. */
export function navigationDedupe(value:unknown,now=Date.now()):Record<string,number>{
  const result:Record<string,number>=Object.create(null);
  if(!value||typeof value!=="object"||Array.isArray(value))return result;
  const entries=Object.entries(value).filter(([id,at])=>id.length>0&&id.length<=180&&typeof at==="number"&&Number.isSafeInteger(at)&&at>=now-86400000&&at<=now)
    .sort((a,b)=>Number(b[1])-Number(a[1])).slice(0,2048);
  for(const [id,at] of entries)result[id]=at as number;
  return result;
}
