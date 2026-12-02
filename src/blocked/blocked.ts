import { blockedSiteForUrl, hostFromUrl, normalizeHost } from "../lib/blocklist.js";
import { loadI18n, type I18n } from "../lib/i18n.js";
import { sendMessage } from "../lib/messages.js";
import { remainingCountdownSeconds, countdownSecondUnitKey } from "./countdown.js";

const WAIT_SECONDS = 10;
const messageEl = document.getElementById("message") as HTMLHeadingElement;
const siteEl = document.getElementById("site") as HTMLParagraphElement;
const actionsEl = document.getElementById("actions") as HTMLDivElement;
const countdownEl = document.getElementById("countdown") as HTMLDivElement;
const countdownTextEl = document.getElementById("countdownText") as HTMLParagraphElement;
const unblockEl = document.getElementById("unblock") as HTMLButtonElement;
const cancelEl = document.getElementById("cancel") as HTMLButtonElement;
const errorEl = document.getElementById("unblockError") as HTMLParagraphElement;

const accessButton=document.getElementById("accessOnce") as HTMLButtonElement|null;
const reasonInput=document.getElementById("accessReason") as HTMLTextAreaElement|null;
const reasonLabel=document.getElementById("accessReasonLabel");
const reasonText=document.getElementById("accessReasonText");
let accessToken:string|undefined;
let startingAccess=false;
const host = readBlockedHost();
let interval: number | undefined;
let countdownActive = false;
let countdownGeneration = 0;
let pageActive = true;
let i18n: I18n;

function readBlockedHost(): string {
  const sites = new URLSearchParams(location.search).getAll("site");
  if (sites.length !== 1) return "";
  const value = sites[0]!;
  const normalized = normalizeHost(value);
  return normalized && normalized === value && hostFromUrl(`https://${normalized}/`) === normalized ? normalized : "";
}

async function blockedHostIsActive(): Promise<boolean> {
  return Boolean(host) && await blockedSiteForUrl(`https://${host}/`) === host;
}

function renderMessage(): void {
  const phrases = i18n.list("motivationPhrases");
  messageEl.textContent = phrases[Math.floor(Math.random() * phrases.length)] ?? i18n.t("blockedUnknownSiteMessage");
  siteEl.textContent = host
    ? i18n.t("blockedSiteMessage", { host })
    : i18n.t("blockedUnknownSiteMessage");
}

function clearCountdownTimer(): void {
  countdownGeneration += 1;
  window.clearInterval(interval);
  interval = undefined;
}

function startCountdown(): void {
  if (!pageActive || !host || countdownActive || startingAccess && !accessToken) return;
  countdownActive = true;
  errorEl.hidden = true;
  errorEl.textContent = "";
  unblockEl.disabled = true;
  cancelEl.disabled = false;
  actionsEl.hidden = true;
  countdownEl.hidden = false;
  const generation = ++countdownGeneration;
  const deadline = performance.now() + WAIT_SECONDS * 1000;

  const tick = (): void => {
    if (!pageActive || !countdownActive || generation !== countdownGeneration) return;
    const remaining = remainingCountdownSeconds(deadline, performance.now());
    countdownTextEl.textContent = i18n.t(accessToken?"accessCountdown":"unblockingCountdown", {
      host,
      remaining,
      unit: i18n.t(countdownSecondUnitKey(i18n.locale, remaining)),
    });
    if (remaining <= 0) {
      clearCountdownTimer();
      cancelEl.disabled = true;
      void (accessToken?finishAccess():finishUnblock()).catch(showUnblockFailed);
      return;
    }
  };

  tick();
  interval = window.setInterval(tick, 250);
}

function cancelCountdown(): void {
  if (!pageActive || cancelEl.disabled) return;
  cancelAccessTicket();
  clearCountdownTimer();
  countdownActive = false;
  unblockEl.disabled = false;
  cancelEl.disabled = false;
  countdownEl.hidden = true;
  actionsEl.hidden = false;
}

function showUnblockFailed(): void {
  const wasAccess=!!accessToken||startingAccess;
  cancelAccessTicket();
  if (!pageActive) return;
  clearCountdownTimer();
  errorEl.textContent = i18n.t(wasAccess?"accessFailed":"failedToUnblock");
  errorEl.hidden = false;
  countdownActive = false;
  unblockEl.disabled = false;
  cancelEl.disabled = false;
  actionsEl.hidden = false;
  countdownEl.hidden = true;
}

function showStartupFailed(error: unknown): void {
  clearCountdownTimer();
  countdownActive = false;
  unblockEl.disabled = true;
  actionsEl.hidden = true;
  countdownEl.hidden = true;
  errorEl.textContent = error instanceof Error ? error.message : String(error);
  errorEl.hidden = false;
}

type UnblockResult = "removed" | "unchanged" | "failed";

async function requestUnblock(): Promise<UnblockResult> {
  try {
    if (!await blockedHostIsActive() || !pageActive) return "unchanged";
    const ack = await sendMessage({ type: "unblock", host });
    return ack.changed === true ? "removed" : "unchanged";
  } catch {
    // The MV3 service worker can restart while the blocked page is open.
    return "failed";
  }
}

async function redirectUrlAfterUnblock(): Promise<string> {
  try {
    const { blockedUrl } = await sendMessage({ type: "blocked-original-url", host });
    const originalHost = blockedUrl ? hostFromUrl(blockedUrl) : null;
    // Never fall back to the shared historical URL from a different tab.
    if (blockedUrl && originalHost && (originalHost === host || originalHost.endsWith("." + host))) return blockedUrl;
    return `https://${host}/`;
  } catch {
    return `https://${host}/`;
  }
}

async function finishUnblock(): Promise<void> {
  countdownTextEl.textContent = i18n.t("unblockingNow", { host });
  const redirectUrl = await redirectUrlAfterUnblock();
  if (!pageActive) return;
  const result = await requestUnblock();
  if(result==="unchanged"&&pageActive){
    const stored=await chrome.storage.local.get("blockerSchedules");
    if(stored.blockerSchedules)await sendMessage({type:"reconcile-blocked-schedule",host});
  }
  if (!pageActive) return;
  if (result === "failed") {
    showUnblockFailed();
    return;
  }
  if (pageActive) location.replace(redirectUrl);
}

function cancelAccessTicket():void {
  const token=accessToken;accessToken=undefined;
  if(token)void sendMessage({type:"cancel-one-time-access",host,token}).catch(()=>undefined);
}
async function beginAccess():Promise<void> {
  if(!reasonInput||!accessButton||!pageActive||countdownActive||startingAccess)return;
  if(!reasonInput.value.trim()){reasonInput.focus();errorEl.textContent=i18n.t("accessReasonRequired");errorEl.hidden=false;return;}
  startingAccess=true;accessButton.disabled=unblockEl.disabled=true;
  try{
    const ack=await sendMessage({type:"begin-one-time-access",host,reason:reasonInput.value});
    if(!ack.accessToken)throw new Error("Missing ticket");
    accessToken=ack.accessToken;
    if(!pageActive){cancelAccessTicket();return;}
    startCountdown();
  }catch{showUnblockFailed();}
  finally{startingAccess=false;accessButton.disabled=false;if(!countdownActive)unblockEl.disabled=false;}
}
async function finishAccess():Promise<void> {
  const token=accessToken;if(!token||!pageActive)return;
  await sendMessage({type:"finish-one-time-access",host,token});
  accessToken=undefined;
}
async function init(): Promise<void> {
  // DNR redirects only main-frame navigations. The web-accessible page
  // can also be framed by arbitrary sites; never arm actions in that case.
  if (window.top !== window.self) {
    unblockEl.disabled = true;
    cancelEl.disabled = true;
    actionsEl.hidden = true;
    countdownEl.hidden = true;
    return;
  }
  i18n = await loadI18n();
  if (!pageActive) return;
  document.title = i18n.t("blockedPageTitle");
  unblockEl.textContent = i18n.t("unblockThisSite");
  cancelEl.textContent = i18n.t("cancelUnblocking");
  const active = host ? await blockedHostIsActive() : false;
  if (!pageActive) return;
  if (host && !active) {
    // A missed schedule alarm may have left a stale redirect rule. Repair
    // it before returning to the site instead of bouncing in a loop.
    const scheduleStored=await chrome.storage.local.get("blockerSchedules");
    if(scheduleStored.blockerSchedules)await sendMessage({type:"reconcile-blocked-schedule",host});
    const redirectUrl = await redirectUrlAfterUnblock();
    if (pageActive) location.replace(redirectUrl);
    return;
  }
  unblockEl.disabled = !host;
  unblockEl.addEventListener("click", startCountdown);
  cancelEl.addEventListener("click", cancelCountdown);
  renderMessage();
  const summaryEl=document.getElementById("blockedHistorySummary");
  if(summaryEl&&host)void chrome.storage.local.get("blockerShowPageStats").then(async stored=>{
    if(stored.blockerShowPageStats!==true||!pageActive)return;
    const {historySummary:s}=await sendMessage({type:"blocked-history-summary",host});
    if(!pageActive||!s)return;
    summaryEl.textContent=i18n.t("blockedHistorySummary",{attempted:s.attempted,avoided:s.avoided,access:s.access})+" · "+new Date(s.since).toLocaleString(i18n.locale);
    summaryEl.hidden=false;
  }).catch(()=>undefined);
  if(accessButton&&reasonInput&&reasonLabel&&reasonText&&host&&!chrome.extension?.inIncognitoContext){
    reasonText.textContent=i18n.t("accessReason");reasonLabel.hidden=false;accessButton.hidden=false;accessButton.disabled=false;
    accessButton.textContent=i18n.t("accessOnce");accessButton.addEventListener("click",()=>void beginAccess());
  }
}

// Register before initialization: a blocked page may enter BFCache while
// reading its locale or blocklist, including before any controls are armed.
window.addEventListener("pageshow", (event) => {
  if (event.persisted && !pageActive) location.reload();
});
window.addEventListener("pagehide", () => {
  pageActive = false;
  cancelAccessTicket();
  countdownActive = false;
  clearCountdownTimer();
});
void init().catch((error: unknown) => { if (pageActive) showStartupFailed(error); });
