import {randomUUID, createHash, randomBytes} from 'node:crypto';
import pg from 'pg';
import {makeTriage} from './support-triage.mjs';

export const HELP_MESSAGES = {
  tooLong:'متن گزارش بیش از حد طولانی است.',
  invalid:'نوع درخواست، متن یا ایمیل واردشده معتبر نیست.',
  rate:'تعداد درخواست‌ها زیاد شده. چند دقیقهٔ دیگر دوباره تلاش کن.',
  unavailable:'ثبت درخواست موقتاً در دسترس نیست.'
};

export function cleanTicket(value){
  if (!value || !['problem','support'].includes(value.kind) || typeof value.message!=='string') return null;
  const message=value.message.trim().replaceAll('\0','');
  const length=Array.from(message).length;
  if(length<12||length>2000) return null;
  if(value.contact!=null && typeof value.contact!=='string') return null;
  const contact=(value.contact||'').trim();
  if(contact && (Buffer.byteLength(contact)>254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contact))) return null;
  return {kind:value.kind,message,contact:contact||null,aiConsent:value.aiConsent===true};
}

export function makeSupportTickets(env=process.env){
  if(env.SUPPORT_TICKETS_ENABLED!=='true'||!env.DATABASE_URL) return null;
  let origin;
  try { origin=new URL(env.SUPPORT_SITE_ORIGIN||env.GOOGLE_OAUTH_REDIRECT_URI).origin; } catch{return null;}
  if(!origin.startsWith('https://') && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) return null;
  const pool=new pg.Pool({connectionString:env.DATABASE_URL,max:3,connectionTimeoutMillis:5000,idleTimeoutMillis:20000});
  pool.on('error',()=>{});
  const buckets=new Map(), salt=randomBytes(32);
  let windowStart=0, globalCount=0;
  function allow(req){
    const now=Date.now();
    if(now-windowStart>=600000){windowStart=now;globalCount=0;buckets.clear();}
    // Railway adds a client address at the end of the forwarded-for chain.
    const ip=String(req.headers['x-forwarded-for']||'').split(',').at(-1)?.trim()||req.socket.remoteAddress||'unknown';
    const key=createHash('sha256').update(salt).update(ip.slice(0,128)).digest('hex');
    const count=buckets.get(key)||0;
    if(globalCount>=160||count>=6)return false;
    buckets.set(key,count+1);globalCount++;return true;
  }
  const triage=makeTriage(env);
  async function add(t){
    const id=randomUUID();
    await pool.query('INSERT INTO market_support.tickets(id,kind,message,contact) VALUES($1,$2,$3,$4)',[id,t.kind,t.message,t.contact]);
    if(t.kind!=='problem'||!t.aiConsent||!triage)return {id,state:'open'};
    const result=await triage(t.message);
    try{
      await pool.query('UPDATE market_support.tickets SET triage=$2,triage_reply=$3 WHERE id=$1',[id,result.classification,result.reply]);
    }catch{console.error('Support triage result storage unavailable.');}
    return {id,state:'open',triage:result};
  }
  return {origin,allow,add,aiEnabled:Boolean(triage)};
}
