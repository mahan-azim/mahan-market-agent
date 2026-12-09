import {randomUUID, createHash, randomBytes} from 'node:crypto';
import pg from 'pg';
import {makeTriage,sanitizeSupportText} from './support-triage.mjs';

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
  return {kind:value.kind,message,contact:contact||null,aiConsent:value.aiConsent===true,forceHuman:value.forceHuman===true};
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
  function scopeFor(user){
    return user?.issuer && user?.id ? createHash('sha256').update('market-help-v1\0').update(user.issuer).update('\0').update(user.id).digest('hex') : null;
  }
  async function history(user,kind){
    const scope=scopeFor(user);
    if(!scope)return [];
    return (await pool.query(
      "SELECT user_text,assistant_text FROM market_support.chat_turns WHERE account_scope=$1 AND kind=$2 AND created_at>now()-interval '30 days' ORDER BY id DESC LIMIT 10",
      [scope,kind])).rows.reverse();
  }
  async function clearHistory(user){
    const scope=scopeFor(user);
    if(scope)await pool.query('DELETE FROM market_support.chat_turns WHERE account_scope=$1',[scope]);
  }
  async function remember(user,kind,message,reply){
    const scope=scopeFor(user);
    if(!scope)return;
    const client=await pool.connect();
    try{
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',[scope]);
      await client.query('INSERT INTO market_support.chat_turns(account_scope,kind,user_text,assistant_text) VALUES($1,$2,$3,$4)',
        [scope,kind,Array.from(sanitizeSupportText(message)).slice(0,2000).join(''),Array.from(sanitizeSupportText(reply)).slice(0,650).join('')]);
      await client.query("DELETE FROM market_support.chat_turns WHERE created_at<now()-interval '30 days' OR (account_scope=$1 AND id NOT IN (SELECT id FROM market_support.chat_turns WHERE account_scope=$1 ORDER BY id DESC LIMIT 20))",[scope]);
      await client.query('COMMIT');
    }catch(error){await client.query('ROLLBACK').catch(()=>{});throw error;}
    finally{client.release();}
  }
  async function add(t,user){
    const useAI=t.aiConsent&&!t.forceHuman&&triage;
    const recent=useAI&&user ? await history(user,t.kind) : [];
    const result=useAI ? await triage(t.message,t.kind,recent) : null;
    if(result&&user)try{await remember(user,t.kind,t.message,result.reply);}catch{console.error('Support history storage unavailable.');}
    if(result?.classification==='guidance')return {state:'guided',triage:result};
    const id=randomUUID();
    await pool.query('INSERT INTO market_support.tickets(id,kind,message,contact,triage,triage_reply) VALUES($1,$2,$3,$4,$5,$6)',
      [id,t.kind,Array.from(sanitizeSupportText(t.message)).slice(0,2000).join(''),null,result?.classification??null,result?.reply??null]);
    console.info('MARKET_SUPPORT_QUEUED kind='+t.kind+' triage='+(result?.classification||'human'));
    return {state:'open',...(result?{triage:result}:{})};
  }
  return {origin,allow,add,history,clearHistory,aiEnabled:Boolean(triage)};
}
