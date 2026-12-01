import { hostFromUrl } from "./blocklist.js";
export const ACCESS_WAIT_MS=10000;
const GRANT_MS=30000;
const TICKET_MS=120000;
const PREFIX="blocker-access-expiry:";
const RULE_START=1000000000;
const RULE_END=RULE_START+10000;
type Sender=chrome.runtime.MessageSender;
interface Ticket {token:string;site:string;reason:string;documentId:string|undefined;url:string;destination:string;started:number}
interface Grant {ruleId:number;url:string;expires:number;observed:boolean;consumed:boolean;invalidated:boolean;removing?:Promise<void>}
export function normalizeAccessReason(value:unknown):string {
  if(typeof value!=="string"||!value.trim()||value.length>500)throw new Error("A reason of 1–500 characters is required");
  return value.trim();
}
export function accessDestination(value:string,site:string):string {
  const u=new URL(value);const host=hostFromUrl(value);
  if(!host||!(host===site||host.endsWith("."+site))||u.username||u.password||u.href.length>1800)throw new Error("Invalid one-time destination");
  u.hash="";
  return u.href;
}
export function exactAccessRegex(url:string):string {
  return "^"+url.replace(/[.*+?^${}()|[\]\\]/g,"\\$&")+"$";
}
export class OneTimeAccess {
  private tickets=new Map<number,Ticket>();
  private grants=new Map<number,Grant>();
  private tail:Promise<unknown>=Promise.resolve();
  private recovered=false;
  constructor(private readonly current:(sender:Sender,site:string)=>Promise<boolean>,
    private readonly destination:(tab:number,site:string)=>Promise<string|null>,
    private readonly record:(site:string,reason:string)=>Promise<void>,
    private readonly active:(url:string)=>Promise<string|null>) {}
  private run<T>(op:()=>Promise<T>):Promise<T> {
    const next=this.tail.catch(()=>undefined).then(op);this.tail=next;return next;
  }
  private tab(sender:Sender):number {
    const id=sender.tab?.id;
    if(chrome.extension?.inIncognitoContext||sender.tab?.incognito||typeof id!=="number"||!Number.isSafeInteger(id)||id<0||sender.frameId!==0)throw new Error("One-time access requires a regular top-level tab");
    return id;
  }
  private matches(t:Ticket,sender:Sender,site:string,token:string):boolean {
    return t.site===site&&t.token===token&&t.documentId===sender.documentId&&t.url===sender.url;
  }
  private ownedRule(rule:chrome.declarativeNetRequest.Rule):boolean {
    return rule.id>=RULE_START&&rule.id<RULE_END&&rule.action.type===chrome.declarativeNetRequest.RuleActionType.ALLOW&&
      rule.priority===10000&&rule.condition.tabIds?.length===1&&rule.condition.regexFilter?.startsWith("^")===true&&
      rule.condition.regexFilter.endsWith("$")&&rule.condition.resourceTypes?.length===1&&
      rule.condition.resourceTypes[0]===chrome.declarativeNetRequest.ResourceType.MAIN_FRAME;
  }
  private async removeOrphans(tab?:number):Promise<void> {
    const rules=await chrome.declarativeNetRequest.getSessionRules();
    const ids=rules.filter(r=>this.ownedRule(r)&&(tab===undefined||r.condition.tabIds?.[0]===tab)).map(r=>r.id);
    if(ids.length)await chrome.declarativeNetRequest.updateSessionRules({removeRuleIds:ids});
  }
  private async recoverInternal():Promise<void> {
    if(chrome.extension?.inIncognitoContext||typeof chrome.declarativeNetRequest.getSessionRules!=="function")return;
    // A restarted worker cannot know whether an in-flight request consumed
    // its exception. Revoke our exact, reserved session rules fail-closed.
    await this.removeOrphans();
    this.grants.clear();this.tickets.clear();this.recovered=true;
  }
  async recover():Promise<void> { await this.run(()=>this.recoverInternal()); }
  begin(sender:Sender,site:string,reason:unknown):Promise<string> {
    return this.run(async()=>{
      const tab=this.tab(sender);const normalized=normalizeAccessReason(reason);
      if(!this.recovered)await this.recoverInternal();
      if(!this.recovered)throw new Error("Session rules unavailable");
      if(!await this.current(sender,site))throw new Error("Blocked document changed");
      const original=await this.destination(tab,site);
      if(!original||await this.active(original)!==site||!await this.current(sender,site))throw new Error("Original blocked navigation unavailable");
      if(this.grants.has(tab))throw new Error("A navigation grant is already active");
      const token=crypto.randomUUID();
      this.tickets.set(tab,{token,site,reason:normalized,documentId:sender.documentId,url:sender.url!,destination:original,started:performance.now()});
      return token;
    });
  }
  cancel(sender:Sender,site:string,token:string):Promise<void> {
    return this.run(async()=>{const tab=this.tab(sender);const ticket=this.tickets.get(tab);if(ticket&&this.matches(ticket,sender,site,token))this.tickets.delete(tab);});
  }
  finish(sender:Sender,site:string,token:string):Promise<void> {
    return this.run(async()=>{
      const tab=this.tab(sender);const ticket=this.tickets.get(tab);
      if(!ticket||!this.matches(ticket,sender,site,token))throw new Error("Missing access countdown");
      const elapsed=performance.now()-ticket.started;
      if(elapsed<ACCESS_WAIT_MS||elapsed>TICKET_MS)throw new Error("Access countdown is incomplete or expired");
      this.tickets.delete(tab);
      if(!await this.current(sender,site))throw new Error("Blocked document changed");
      const original=await this.destination(tab,site);
      if(!original||original!==ticket.destination)throw new Error("Original navigation changed");
      const url=accessDestination(original,site);
      if(await this.active(url)!==site||!await this.current(sender,site))throw new Error("Blocking state changed");
      const rules=await chrome.declarativeNetRequest.getSessionRules();
      const ids=new Set([...rules.map(r=>r.id),...Array.from(this.grants.values(),g=>g.ruleId)]);let ruleId=RULE_START;
      while(ids.has(ruleId)&&ruleId<RULE_END)ruleId++;
      if(ruleId>=RULE_END)throw new Error("Session rule capacity reached");
      const regexFilter=exactAccessRegex(url);
      const support=await chrome.declarativeNetRequest.isRegexSupported({regex:regexFilter,isCaseSensitive:true});
      if(!support.isSupported)throw new Error("Destination cannot be scoped safely");
      const expires=Date.now()+GRANT_MS;
      await chrome.alarms.create(PREFIX+tab,{when:expires});
      const grant:Grant={ruleId,url,expires,observed:false,consumed:false,invalidated:false};
      this.grants.set(tab,grant);
      try{
        await chrome.declarativeNetRequest.updateSessionRules({addRules:[{
          id:ruleId,priority:10000,action:{type:chrome.declarativeNetRequest.RuleActionType.ALLOW},
          condition:{tabIds:[tab],regexFilter,isUrlFilterCaseSensitive:true,resourceTypes:[chrome.declarativeNetRequest.ResourceType.MAIN_FRAME]},
        }]});
        if(grant.invalidated||await this.active(url)!==site||!await this.current(sender,site)||grant.invalidated)throw new Error("Blocking state or document changed");
        // Persist the grant before opening the destination. A storage
        // failure revokes the exception instead of silently losing its reason.
        await this.record(site,ticket.reason);
        if(grant.invalidated||!await this.current(sender,site)||grant.invalidated)throw new Error("Blocked document changed");
        await chrome.tabs.update(tab,{url:original});
      }catch(e){await this.revoke(tab);throw e;}
    });
  }
  /** Begin removal on the request event itself, rather than queueing behind
   * an unrelated grant's asynchronous work. All cleanup paths share the
   * same in-flight promise so a recycled rule ID cannot be removed twice. */
  private removeRule(grant:Grant):Promise<void>{
    if(grant.consumed)return Promise.resolve();
    if(grant.removing)return grant.removing;
    const removal=chrome.declarativeNetRequest.updateSessionRules({removeRuleIds:[grant.ruleId]})
      .then(()=>{grant.consumed=true;}).finally(()=>{grant.removing=undefined;});
    grant.removing=removal;return removal;
  }
  private async revoke(tab:number):Promise<void> {
    const grant=this.grants.get(tab);if(!grant)return;
    try{await this.removeRule(grant);}
    catch(e){await chrome.alarms.create(PREFIX+tab,{when:Date.now()+GRANT_MS});throw e;}
    this.grants.delete(tab);await chrome.alarms.clear(PREFIX+tab);
  }
  /** Observe synchronously before the blocked-navigation registry is queued.
   * Waiting on the grant job here could deadlock finish()'s registry lookup. */
  observe(tab:number,url:string):boolean {
    const grant=this.grants.get(tab);
    if(!grant){this.tickets.delete(tab);return false;}
    let normalized="";try{const u=new URL(url);u.hash="";normalized=u.href;}catch{/* revoke */}
    if(grant.invalidated||grant.expires<=Date.now()||normalized!==grant.url||grant.observed){
      grant.invalidated=true;
      void this.end(tab).catch(()=>undefined);return false;
    }
    grant.observed=true;
    return true;
  }
  async sent(tab:number,url:string):Promise<void> {
    const grant=this.grants.get(tab);if(!grant)return;
    try{const u=new URL(url);u.hash="";if(u.href===grant.url)await this.removeRule(grant);}
    catch{/* expiry remains armed */}
  }
  end(tab:number):Promise<void> {
    this.tickets.delete(tab);
    const grant=this.grants.get(tab);if(grant)grant.invalidated=true;
    return this.run(async()=>{this.tickets.delete(tab);await this.revoke(tab);});
  }
  alarm(name:string):boolean {
    if(!name.startsWith(PREFIX))return false;
    const tab=Number(name.slice(PREFIX.length));
    if(Number.isSafeInteger(tab)&&tab>=0&&!chrome.extension?.inIncognitoContext)void this.run(async()=>{
      this.tickets.delete(tab);
      if(this.grants.has(tab))await this.revoke(tab);
      else if(typeof chrome.declarativeNetRequest.getSessionRules==="function"){
        try{await this.removeOrphans(tab);}catch(e){await chrome.alarms.create(PREFIX+tab,{when:Date.now()+GRANT_MS});throw e;}
      }
    }).catch(()=>undefined);
    return true;
  }
}
