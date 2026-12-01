import { parseSchedule, scheduleActive, nextScheduleTransition, type SiteSchedule } from "../lib/blocker-schedule.js";
import { filterHistory, rollingHistory, type BlockerHistory, type BlockerEventType } from "../lib/blocker-history.js";
import { sendMessage } from "../lib/messages.js";
import type { I18n } from "../lib/i18n.js";

function node<K extends keyof HTMLElementTagNameMap>(tag:K,text?:string):HTMLElementTagNameMap[K] {
  const n=document.createElement(tag); if(text!==undefined)n.textContent=text; return n;
}
function control(text:string,action:()=>void):HTMLButtonElement {
  const b=node("button",text);b.type="button";b.className="button button--secondary";b.addEventListener("click",action);return b;
}
function field(name:string,input:HTMLElement):HTMLLabelElement {
  const label=node("label",name+" ");label.append(input);return label;
}
function input(type:string,value=""):HTMLInputElement {const i=node("input");i.type=type;i.value=value;return i;}
function minutes(value:string):number {
  if(!/^([01]\d|2[0-3]):[0-5]\d$|^24:00$/.test(value))throw new Error("Invalid time");
  const [h,m]=value.split(":").map(Number);return h!*60+m!;
}
function time(value:number):string {return String(Math.floor(value/60)).padStart(2,"0")+":"+String(value%60).padStart(2,"0");}
function localDateTime(at:number):string {
  const d=new Date(at);return new Date(at-d.getTimezoneOffset()*60000).toISOString().slice(0,16);
}
export function scheduleControl(site:string,schedule:SiteSchedule|undefined,i18n:I18n,refresh:()=>void):HTMLElement {
  const root=node("div");root.className="blocker-schedule";
  const active=scheduleActive(schedule,new Date());
  const status=node("span",i18n.t(schedule?(active?"scheduleActive":"scheduleInactive"):"scheduleAlways"));
  if(schedule){const next=nextScheduleTransition(schedule,new Date());if(next!==undefined)status.textContent+=" · "+i18n.t("scheduleNext")+" "+new Date(next).toLocaleString(i18n.locale);}
  const edit=control(i18n.t("scheduleEdit"),()=>{
    const existing=document.querySelector<HTMLElement>(".blocker-editor");
    if(existing){existing.querySelector<HTMLElement>("input,button")?.focus();return;}
    const form=node("form");form.className="blocker-editor";
    const from=input("date",schedule?.from),through=input("date",schedule?.through),until=input("datetime-local",schedule?.until===undefined?"":localDateTime(schedule.until));
    const exceptions=node("textarea");exceptions.value=schedule?.exceptions.join("\n")??"";exceptions.rows=3;
    const intervals=node("div");
    const add=(v?:SiteSchedule["intervals"][number])=>{
      if(intervals.children.length>=32)return;
      const row=node("fieldset");
      row.append(node("legend",i18n.t("scheduleInterval")));
      const days=Array.from({length:7},(_,d)=>{
        const c=input("checkbox");c.checked=v?.days.includes(d)??(d>=1&&d<=5);
        const label=new Intl.DateTimeFormat(i18n.locale,{weekday:"short",timeZone:"UTC"}).format(new Date(Date.UTC(2024,0,7+d)));
        row.append(field(label,c));return c;
      });
      const start=input("time",time(v?.start??540)),end=input("text",time(v?.end??1080));
      end.placeholder="HH:MM / 24:00";end.pattern="(?:[01]\\d|2[0-3]):[0-5]\\d|24:00";
      start.required=end.required=true;
      row.append(field(i18n.t("scheduleStart"),start),field(i18n.t("scheduleEnd"),end),control(i18n.t("scheduleRemove"),()=>row.remove()));
      readers.set(row,()=>({days:days.flatMap((c,d)=>c.checked?[d]:[]),start:minutes(start.value),end:minutes(end.value)}));intervals.append(row);
    };
    const readers=new Map<HTMLElement,()=>SiteSchedule["intervals"][number]>();
    schedule?.intervals.forEach(add);
    const error=node("p");error.setAttribute("role","alert");
    const save=node("button",i18n.t("save"));save.type="submit";save.className="button button--primary";
    const cancel=control(i18n.t("cancel"),()=>form.remove());
    const always=control(i18n.t("scheduleAlways"),()=>void persist(null));
    let pending=false;
    const persist=async(value:SiteSchedule|null)=>{
      if(pending)return;pending=true;save.disabled=cancel.disabled=always.disabled=true;
      try{await sendMessage({type:"set-site-schedule",host:site,schedule:value,expected:schedule??null});form.remove();refresh();}
      catch(e){error.textContent=i18n.t("scheduleInvalid")+" "+(e instanceof Error?e.message:String(e));}
      finally{pending=false;save.disabled=cancel.disabled=always.disabled=false;}
    };
    form.addEventListener("submit",e=>{
      e.preventDefault();if(!form.reportValidity())return;
      try{const value=parseSchedule({version:1,intervals:Array.from(intervals.children).map(r=>readers.get(r as HTMLElement)!()),exceptions:exceptions.value.split(/[\s,]+/).filter(Boolean),
        ...(from.value?{from:from.value}:{}),...(through.value?{through:through.value}:{}),...(until.value?{until:new Date(until.value).getTime()}: {})});
        void persist(value);
      }catch{error.textContent=i18n.t("scheduleInvalid");}
    });
    form.append(node("p",i18n.t("scheduleHelp")),field(i18n.t("scheduleFrom"),from),field(i18n.t("scheduleThrough"),through),field(i18n.t("scheduleUntil"),until),
      field(i18n.t("scheduleExceptions"),exceptions),intervals,control(i18n.t("scheduleAdd"),()=>add()),save,always,cancel,error);
    root.append(form);from.focus();
  });
  root.append(status,edit);return root;
}
const kinds:BlockerEventType[]=["added","removed","attempted","avoided","access"];
const kindKeys:Record<BlockerEventType,string>={added:"history_added",removed:"history_removed",attempted:"history_attempted",avoided:"history_avoided",access:"history_access"};
const sourceKeys:Record<string,string>={options:"historySource_options",popup:"historySource_popup",delayed:"historySource_delayed",bulk:"historySource_bulk",navigation:"historySource_navigation",access:"historySource_access",restore:"historySource_restore"};
export function historyView(history:BlockerHistory,i18n:I18n,refresh:()=>void,showPageStats=false):HTMLElement {
  const root=node("section");root.className="blocker-history";
  root.append(node("h3",i18n.t("blockerHistory")),node("p",i18n.t("historyCoverage")+" "+new Date(history.since).toLocaleString(i18n.locale)));
  const site=input("search"),from=input("datetime-local"),to=input("datetime-local"),type=node("select");
  for(const kind of ["",...kinds]){const opt=node("option",kind?i18n.t(kindKeys[kind as BlockerEventType]):i18n.t("historyAll"));opt.value=kind;type.append(opt);}
  const stats=node("div");stats.setAttribute("aria-live","polite");const events=node("ol"),groups=node("div");
  let page=0;
  const previous=control(i18n.t("historyPrevious"),()=>{page=Math.max(0,page-1);render();});
  const next=control(i18n.t("historyNext"),()=>{page++;render();});
  const render=()=>{
    const filter={site:site.value.trim().toLowerCase(),type:(type.value||undefined) as BlockerEventType|undefined,
      from:from.value?new Date(from.value).getTime():undefined,to:to.value?new Date(to.value).getTime():undefined};
    const filtered=filterHistory(history,filter);
    const rolling=filterHistory({...history,events:rollingHistory(history)},{site:filter.site,type:filter.type});
    stats.textContent=i18n.t("historyCount")+": "+filtered.length+" · "+i18n.t("history24h")+": "+rolling.length;
    const grouped=new Map<string,number>();
    for(const e of filtered) for(const key of [e.site,new Date(e.at).toLocaleDateString(i18n.locale),e.site+" · "+new Date(e.at).toLocaleDateString(i18n.locale)]) grouped.set(key,(grouped.get(key)??0)+1);
    const details=node("details");details.append(node("summary",i18n.t("historyGroups")));
    const dl=node("dl");for(const [key,count] of grouped){dl.append(node("dt",key),node("dd",String(count)));}details.append(dl);groups.replaceChildren(details);
    events.replaceChildren(...filtered.slice().reverse().slice(page*50,(page+1)*50).map(e=>node("li",new Date(e.at).toLocaleString(i18n.locale)+" · "+e.site+" · "+i18n.t(kindKeys[e.type])+" · "+i18n.t(Object.hasOwn(sourceKeys,e.source)?sourceKeys[e.source]!:"historySource_unknown")+(e.reason?" · "+e.reason:""))));
    previous.disabled=page===0;next.disabled=(page+1)*50>=filtered.length;
  };
  for(const c of [site,from,to,type])c.addEventListener("input",()=>{page=0;render();});
  const error=node("p");error.setAttribute("role","alert");
  const clear=control(i18n.t("historyClear"),()=>{if(!window.confirm(i18n.t("historyClearConfirm")))return;void sendMessage({type:"clear-blocker-history"}).then(refresh).catch(()=>{error.textContent=i18n.t("historyClearFailed");});});
  const showStats=input("checkbox");showStats.checked=showPageStats;
  showStats.addEventListener("change",()=>{const enabled=showStats.checked;showStats.disabled=true;
    void sendMessage({type:"set-blocker-page-stats",enabled}).catch(()=>{showStats.checked=!enabled;error.textContent=i18n.t("historyClearFailed");}).finally(()=>{showStats.disabled=false;});
  });
  root.append(field(i18n.t("historyShowPageStats"),showStats),control(i18n.t("historyRefresh"),refresh),field(i18n.t("historySite"),site),field(i18n.t("scheduleFrom"),from),field(i18n.t("scheduleThrough"),to),field(i18n.t("historyType"),type),stats,groups,events,previous,next,clear,error);render();return root;
}
