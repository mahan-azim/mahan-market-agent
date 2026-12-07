import { createHash, randomBytes } from 'node:crypto';
import pg from 'pg';
import * as oidc from 'openid-client';
import { profileFromIdentity } from './user-profiles.mjs';

export const googleCallbackPath='/api/auth/google/callback';
const issuer='https://accounts.google.com';
const flowCookie='__Host-market-google-flow';
const sessionCookie='__Host-market-google-session';
const sessionSeconds=8*3600;
const fresh=()=>randomBytes(32).toString('base64url');
const digest=value=>createHash('sha256').update(value).digest('hex');
const cookie=(name,value,maxAge)=>name+'='+value+'; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age='+maxAge;
const getCookie=(req,name)=>{
  const matches=(req.headers.cookie||'').split(';').map(x=>x.trim()).filter(x=>x.startsWith(name+'='));
  const v=matches[0]?.slice(name.length+1);
  return matches.length===1 && /^[A-Za-z0-9_-]{43}$/.test(v) ? v : null;
};
function redirect(res,location,cookies=[]) {
  res.writeHead(303,{'Location':location,'Cache-Control':'no-store','Referrer-Policy':'no-referrer',...(cookies.length?{'Set-Cookie':cookies}:{})});
  res.end();
}

export function createGoogleLogin(profiles,env=process.env) {
  if (!profiles || !env.GOOGLE_OAUTH_CLIENT_ID || !env.GOOGLE_OAUTH_CLIENT_SECRET || !env.GOOGLE_OAUTH_REDIRECT_URI) return null;
  let callback;
  try { callback=new URL(env.GOOGLE_OAUTH_REDIRECT_URI); } catch { return null; }
  if(callback.protocol!=='https:' || callback.pathname!==googleCallbackPath || callback.username || callback.password || callback.search || callback.hash) return null;
  const pool=new pg.Pool({connectionString:env.DATABASE_URL,max:3,connectionTimeoutMillis:5000,idleTimeoutMillis:20000});
  pool.on('error',()=>{});
  let pending;
  const config=()=>pending ||= oidc.discovery(new URL(issuer),env.GOOGLE_OAUTH_CLIENT_ID,env.GOOGLE_OAUTH_CLIENT_SECRET, undefined, {timeout:8,execute:[oidc.enableNonRepudiationChecks]})
    .catch(error=>{pending=undefined;throw error;});
  const validOrigin=req=>req.headers.origin===callback.origin;

  async function begin(req,res) {
    try {
      const cf=await config();
      const state=oidc.randomState(), verifier=oidc.randomPKCECodeVerifier(), nonce=oidc.randomNonce(), flow=fresh();
      const authorization=oidc.buildAuthorizationUrl(cf,{redirect_uri:callback.href,scope:'openid email profile',
        code_challenge:await oidc.calculatePKCECodeChallenge(verifier),code_challenge_method:'S256',state,nonce,prompt:'select_account'});
      await pool.query('DELETE FROM market_accounts.google_login_flows WHERE expires_at<=now()');
      await pool.query("INSERT INTO market_accounts.google_login_flows VALUES ($1,$2,$3,$4,now()+interval '10 minutes')",[digest(flow),state,verifier,nonce]);
      return redirect(res,authorization.href,[cookie(flowCookie,flow,600)]);
    } catch { return redirect(res,'/?auth_error=google_unavailable#profile'); }
  }

  async function finish(req,res) {
    const clearFlow=cookie(flowCookie,'',0);
    try {
      const flow=getCookie(req,flowCookie);
      const query=new URL(req.url,callback.origin).search;
      const responseUrl=new URL(callback.href); responseUrl.search=query;
      if(!flow || !responseUrl.searchParams.has('state')) throw Error('NO_FLOW');
      const f=(await pool.query('DELETE FROM market_accounts.google_login_flows WHERE cookie_hash=$1 AND state=$2 AND expires_at>now() RETURNING *',[digest(flow),responseUrl.searchParams.get('state')])).rows[0];
      if(!f) throw Error('NO_FLOW');
      const tokens=await oidc.authorizationCodeGrant(await config(),responseUrl,{pkceCodeVerifier:f.verifier,expectedState:f.state,expectedNonce:f.nonce});
      const c=tokens.claims();
      const email=typeof c?.email==='string'?c.email.trim().toLowerCase():'';
      if(c?.iss!==issuer || typeof c?.sub!=='string' || !/^[0-9]{1,255}$/.test(c.sub) || c.email_verified!==true || !email.includes('@') || Buffer.byteLength(email)>254) throw Error('INVALID_IDENTITY');
      const profile=await profiles.ensure({issuer,id:c.sub,email,profile:profileFromIdentity({email,identities:[{identity_data:{name:c.name,picture:c.picture}}]})});
      if(!profile) return redirect(res,'/?auth_error=google_existing#profile',[clearFlow]);
      const prev=getCookie(req,sessionCookie), token=fresh();
      if(prev) await pool.query('DELETE FROM market_accounts.google_web_sessions WHERE cookie_hash=$1',[digest(prev)]);
      await pool.query('DELETE FROM market_accounts.google_web_sessions WHERE expires_at<=now()');
      await pool.query("INSERT INTO market_accounts.google_web_sessions VALUES ($1,$2,$3,now()+interval '8 hours')",[digest(token),issuer,c.sub]);
      return redirect(res,'/#profile',[clearFlow,cookie(sessionCookie,token,sessionSeconds)]);
    } catch {
      return redirect(res,'/?auth_error=google_failed#profile',[clearFlow]);
    }
  }

  async function user(req) {
    const token=getCookie(req,sessionCookie);
    if(!token) return null;
    const r=(await pool.query(`SELECT s.issuer,s.subject,p.email FROM market_accounts.google_web_sessions s
      JOIN market_accounts.auth_accounts a USING(issuer,subject) JOIN market_accounts.profiles p USING(user_id)
      WHERE s.cookie_hash=$1 AND s.expires_at>now()`,[digest(token)])).rows[0];
    return r?{issuer:r.issuer,id:r.subject,email:r.email,provider:'google',emailVerified:true}:null;
  }

  async function signout(req,res) {
    const token=getCookie(req,sessionCookie);
    if(token) await pool.query('DELETE FROM market_accounts.google_web_sessions WHERE cookie_hash=$1',[digest(token)]);
    res.setHeader('Set-Cookie',[cookie(flowCookie,'',0),cookie(sessionCookie,'',0)]);
  }
  return {begin,finish,user,signout,validOrigin,hasSessionCookie:req=>Boolean(getCookie(req,sessionCookie))};
}
