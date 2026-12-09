const PROJECT = '32de0709-695b-4904-8a44-eea6e2eb2dc0';
const RECIPIENT = 'mahan.market.agent@gmail.com';
const TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token';
const USERINFO_ENDPOINT = 'https://openidconnect.googleapis.com/v1/userinfo';
const SEND_ENDPOINT = 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send';
export const TEST_SUBJECT = '[Mahan Market Agent TEST] Gmail connection check';
export const TEST_TEXT = 'Synthetic email from the Market Agent staging site. No customer information.';

export function makeProjectGmailTest(env = process.env, request = fetch) {
  if (env.RAILWAY_PROJECT_ID !== PROJECT || env.PROJECT_GMAIL_TEST_ENABLED !== 'true') return null;
  const {PROJECT_GMAIL_CLIENT_ID:clientId, PROJECT_GMAIL_CLIENT_SECRET:secret,
    PROJECT_GMAIL_REFRESH_TOKEN:refreshToken} = env;
  if (![clientId, secret, refreshToken].every(value=>typeof value==='string' && value.trim())) return null;
  const safeRequest = (url, opts) => request(url, {...opts,redirect:'error',signal:AbortSignal.timeout(7000)});
  let pending = false;
  let previousAttempt = null;
  return async function sendTest() {
    const now = Date.now();
    if (pending || (previousAttempt !== null && now - previousAttempt < 60000)) return {ok:false,reason:'rate'};
    pending = true;
    previousAttempt = now;
    try {
      const t = await safeRequest(TOKEN_ENDPOINT, {
        method:'POST', headers:{'Content-Type':'application/x-www-form-urlencoded'},
        body:new URLSearchParams({client_id:clientId,client_secret:secret,grant_type:'refresh_token',refresh_token:refreshToken})
      });
      if (!t.ok) return {ok:false,reason:'authorization'};
      const token = (await t.json()).access_token;
      if (typeof token !== 'string' || !token || !/^[\x21-\x7e]+$/.test(token)) return {ok:false,reason:'authorization'};
      const identity = await safeRequest(USERINFO_ENDPOINT, {headers:{Authorization:'Bearer '+token}});
      if (!identity.ok) return {ok:false,reason:'identity'};
      const profile = await identity.json();
      const email = String(profile.email || '').trim().toLowerCase();
      if (profile.email_verified !== true || !/^mahan\.?market\.?agent@gmail\.com$/.test(email))
        return {ok:false,reason:'identity'};
      const raw = Buffer.from([
        'From: '+RECIPIENT, 'To: '+RECIPIENT, 'Subject: '+TEST_SUBJECT, 'MIME-Version: 1.0',
        'Content-Type: text/plain; charset=UTF-8', '', TEST_TEXT, ''
      ].join('\r\n'), 'utf8').toString('base64url');
      const result = await safeRequest(SEND_ENDPOINT, {
        method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
        body:JSON.stringify({raw})
      });
      if (!result.ok) return {ok:false,reason:'delivery'};
      return (await result.json()).id ? {ok:true} : {ok:false,reason:'delivery'};
    } catch { return {ok:false,reason:'unavailable'}; }
    finally { pending = false; }
  };
}
