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
  const previous=new Date(at.getTime()); previous.setDate(previous.getDate()-1);
  return schedule.intervals.some(i => i.start < i.end
    ? inRange(at) && i.days.includes(at.getDay()) && minute >= i.start && minute < i.end
    : (inRange(at) && i.days.includes(at.getDay()) && minute >= i.start)
      || (inRange(previous) && i.days.includes(previous.getDay()) && minute < i.end));
}
export function activeScheduledSites(sites: string[], schedules: SiteSchedules, at=new Date()): string[] {
  return sites.filter(site=>scheduleActive(Object.hasOwn(schedules,site)?schedules[site]:undefined,at));
}
/** Scan local-minute boundaries so skipped/repeated DST hours use actual instants. */
export function nextScheduleTransition(schedule: SiteSchedule, at: Date): number | undefined {
  const now=at.getTime(), initial=scheduleActive(schedule,at);
  let candidate: number | undefined;
  if (schedule.until !== undefined && schedule.until>now) candidate=schedule.until;
  const dates=[now];
  for (const key of [schedule.from,schedule.through,...schedule.exceptions]) if (key) {
    const t=new Date(key+"T00:00:00").getTime();
    if (t>now) dates.push(t-60000);
  }
  // An ordinary weekly pattern changes within eight days. Also inspect
  // explicit future date boundaries, even outside that horizon.
  for (const start of dates) {
    const first=Math.max(Math.floor(now/60000)*60000+60000,Math.floor(start/60000)*60000);
    for(let t=first;t<=first+8*86400000 && (candidate===undefined||t<candidate);t+=60000) {
      if(scheduleActive(schedule,new Date(t))!==initial) {candidate=t;break;}
    }
  }
  return candidate!==undefined && scheduleActive(schedule,new Date(candidate))!==initial?candidate:undefined;
}
