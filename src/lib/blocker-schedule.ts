/** Local wall-clock schedules. Dates are inclusive; intervals are half-open.
 * Overnight intervals belong to the day on which they start. Exceptions
 * override the actual calendar day, including overnight spillover. */
export const SCHEDULE_KEY = "blockerSchedules";
export const SCHEDULE_ALARM = "blocker-schedule-reconcile";
export interface ScheduleInterval { days: number[]; start: number; end: number }
export interface SiteSchedule {
  version: 1;
  intervals: ScheduleInterval[];
  from?: string;
  through?: string;
  exceptions: string[];
  until?: number;
}
export type SiteSchedules = Record<string, SiteSchedule>;
function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
function dateKey(d: Date): string {
  return [String(d.getFullYear()).padStart(4, "0"), String(d.getMonth()+1).padStart(2,"0"), String(d.getDate()).padStart(2,"0")].join("-");
}
function validDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(value + "T12:00:00Z");
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0,10) === value;
}
export function parseSchedule(value: unknown): SiteSchedule {
  if (!object(value) || value.version !== 1 || !Array.isArray(value.intervals) || value.intervals.length > 32
    || !Array.isArray(value.exceptions) || value.exceptions.length > 366 || !value.exceptions.every(validDate)) throw new Error("Invalid blocker schedule");
  const intervals = value.intervals.map((v: unknown): ScheduleInterval => {
    if (!object(v) || !Array.isArray(v.days) || !v.days.length || v.days.length > 7 ||
      !v.days.every(d => Number.isInteger(d) && d >= 0 && d <= 6) ||
      typeof v.start !== "number" || !Number.isInteger(v.start) || v.start < 0 || v.start >= 1440 ||
      typeof v.end !== "number" || !Number.isInteger(v.end) || v.end < 0 || v.end > 1440 || v.start === v.end)
      throw new Error("Invalid blocker interval");
    return {days: [...new Set(v.days as number[])].sort(), start:v.start, end:v.end};
  });
  const result: SiteSchedule = {version:1, intervals, exceptions:[...new Set(value.exceptions as string[])].sort()};
  if (value.from !== undefined) { if (!validDate(value.from)) throw new Error("Invalid start date"); result.from=value.from; }
  if (value.through !== undefined) { if (!validDate(value.through)) throw new Error("Invalid end date"); result.through=value.through; }
  if (result.from && result.through && result.from > result.through) throw new Error("Invalid date range");
  if (value.until !== undefined) {
    if (typeof value.until !== "number" || !Number.isSafeInteger(value.until) || value.until <= 0 || value.until > 8640000000000000) throw new Error("Invalid temporary expiry");
    result.until=value.until;
  }
  return result;
}
export function normalizeSchedules(value: unknown, sites: readonly string[], strict=false): SiteSchedules {
  const result: SiteSchedules = Object.create(null);
  if (!object(value)) { if (strict && value !== undefined) throw new Error("Invalid schedule collection"); return result; }
  if(strict){
    const allowed=new Set(sites);
    for(const key of Object.keys(value))if(!allowed.has(key))throw new Error("Schedule refers to an unconfigured site");
  }
  for (const site of sites) if (Object.hasOwn(value,site)) {
    try { result[site]=parseSchedule(value[site]); } catch (e) { if (strict) throw e; }
  }
  return result;
}
export function scheduleActive(schedule: SiteSchedule | undefined, at: Date): boolean {
  if (!schedule) return true;
  if (!Number.isFinite(at.getTime())) return true;
  if (schedule.until !== undefined && at.getTime() >= schedule.until) return false;
  if (schedule.exceptions.includes(dateKey(at))) return false;
  const inRange = (day: Date): boolean => {
    const key=dateKey(day);
    return (!schedule.from || key >= schedule.from) && (!schedule.through || key <= schedule.through);
  };
  if (!schedule.intervals.length) return inRange(at);
  const minute=at.getHours()*60+at.getMinutes();
  // Noon avoids normalizing a nonexistent wall-clock time on DST changes.
  const previous=new Date(at.getFullYear(),at.getMonth(),at.getDate()-1,12);
  return schedule.intervals.some(i => i.start < i.end
    ? inRange(at) && i.days.includes(at.getDay()) && minute >= i.start && minute < i.end
    : (inRange(at) && i.days.includes(at.getDay()) && minute >= i.start)
      || (inRange(previous) && i.days.includes(previous.getDay()) && minute < i.end));
}
export function activeScheduledSites(sites: string[], schedules: SiteSchedules, at=new Date()): string[] {
  return sites.filter(site=>scheduleActive(Object.hasOwn(schedules,site)?schedules[site]:undefined,at));
}
/** Enumerate actual instants at local-time boundaries, including repeated
 * and skipped DST times. Consider explicit distant dates without scanning
 * every intervening minute. */
export function nextScheduleTransition(schedule: SiteSchedule, at: Date): number | undefined {
  const now=at.getTime();
  if(!Number.isFinite(now)||schedule.until!==undefined&&schedule.until<=now)return undefined;
  const days=new Map<string,Date>();
  const addDays=(d:Date,count:number)=>{
    for(let i=0;i<count;i++){
      const day=new Date(d.getFullYear(),d.getMonth(),d.getDate()+i,12);
      if(Number.isFinite(day.getTime()))days.set(dateKey(day),day);
    }
  };
  addDays(at,9);
  for(const key of [schedule.from,schedule.through,...schedule.exceptions]){
    if(!key)continue;
    const date=new Date(key+"T12:00:00");
    if(date.getTime()>=now-2*86400000)addDays(date,9);
  }
  const candidates=new Set<number>();
  if(schedule.until!==undefined)candidates.add(schedule.until);
  const minutes=new Set([0,1440,...schedule.intervals.flatMap(i=>[i.start,i.end])]);
  for(const day of days.values()){
    const y=day.getFullYear(),m=day.getMonth(),d=day.getDate();
    const start=new Date(y,m,d).getTime(),end=new Date(y,m,d+1).getTime();
    const offsets=new Set([new Date(start).getTimezoneOffset(),new Date(end).getTimezoneOffset()]);
    for(const minute of minutes){
      const local=new Date(y,m,d,0,minute);
      candidates.add(local.getTime());
      for(const offset of offsets)candidates.add(Date.UTC(y,m,d,0,minute)+offset*60000);
    }
    // An offset jump can cross an interval boundary without representing
    // that wall-clock minute. Locate the transition to minute precision.
    let previous=start,offset=new Date(start).getTimezoneOffset();
    for(let t=start+3600000;t<=end+3600000;t+=3600000){
      const current=new Date(t).getTimezoneOffset();
      if(current!==offset){
        let lo=previous,hi=t;
        while(hi-lo>60000){const mid=Math.floor((lo+hi)/120000)*60000;if(mid<=lo)break;if(new Date(mid).getTimezoneOffset()===offset)lo=mid;else hi=mid;}
        candidates.add(hi);
      }
      previous=t;offset=current;
    }
  }
  return [...candidates].filter(t=>t>now).sort((a,b)=>a-b).find(t=>scheduleActive(schedule,new Date(t-1))!==scheduleActive(schedule,new Date(t)));
}
