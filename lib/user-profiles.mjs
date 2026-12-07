import { createHash, randomUUID } from 'node:crypto';
import pg from 'pg';

export const palette = ['#17715f','#31578d','#714f8e','#8b4939','#344c70','#216268','#7b3b5f','#5b5c2d'];
const allowedAvatars = new Set(['lh3.googleusercontent.com','lh4.googleusercontent.com','lh5.googleusercontent.com','lh6.googleusercontent.com','avatars.githubusercontent.com']);
export const isUsername = name => /^[a-zA-Z0-9_]{3,30}$/.test(name);
export function avatarFromIdentity(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && !url.port &&
      allowedAvatars.has(url.hostname) && Buffer.byteLength(url.href) <= 2048 ? url.href : null;
  } catch { return null; }
}
export function profileFromIdentity(user) {
  const identity = user.identities?.find(i => i.provider === user.app_metadata?.provider) || user.identities?.[0];
  const d = identity?.identity_data || {};
  const name = typeof (d.full_name || d.name) === 'string' ? Array.from(d.full_name || d.name).slice(0,80).join('') : null;
  const username = String(d.user_name || d.preferred_username || d.preferredUsername || user.email?.split('@')[0] || '').replace(/[^a-zA-Z0-9_]/g,'').slice(0,21);
  return { name, username, avatar: avatarFromIdentity(d.avatar_url || d.picture) };
}
function view(row) {
  return { id:row.user_id, username:row.username, email:row.email, name:row.display_name,
    color:palette[row.avatar_color] || palette[0], avatarUrl:row.avatar_version ? '/api/profile/avatar?v=' + row.avatar_version : row.provider_avatar_url,
    initial:(row.username?.[0] || 'U').toUpperCase() };
}
export function isWebp(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 24 || bytes.length > 5000 ||
      bytes.toString('ascii',0,4) !== 'RIFF' || bytes.toString('ascii',8,12) !== 'WEBP' ||
      bytes.readUInt32LE(4) !== bytes.length - 8) return false;
  let found = false;
  for (let off=12; off < bytes.length;) {
    if (off + 8 > bytes.length) return false;
    const type = bytes.toString('ascii',off,off+4), size = bytes.readUInt32LE(off+4), start = off+8, limit = start+size+(size&1);
    if(limit > bytes.length || ['ANIM','ANMF','EXIF','XMP ','ICCP'].includes(type)) return false;
    let width, height;
    if(type==='VP8X') {
      if(size!==10 || bytes[start] & 0x02) return false;
      width=1+bytes.readUIntLE(start+4,3); height=1+bytes.readUIntLE(start+7,3);
    } else if(type==='VP8L') {
      if(found || size<6 || bytes[start]!==0x2f) return false;
      const bits=bytes.readUInt32LE(start+1);width=1+(bits&0x3fff);height=1+((bits>>>14)&0x3fff);found=true;
    } else if(type==='VP8 ') {
      if(found || size<11 || bytes.readUIntLE(start+3,3)!==0x2a019d) return false;
      width=bytes.readUInt16LE(start+6)&0x3fff;height=bytes.readUInt16LE(start+8)&0x3fff;found=true;
    } else if(type!=='ALPH') return false;
    if(width!==undefined && (!width || !height || width>2048 || height>2048)) return false;
    off=limit;
  }
  return found;
}

export function makeProfiles(env=process.env) {
  if(!env.DATABASE_URL) return null;
  const pool = new pg.Pool({connectionString:env.DATABASE_URL,max:5,connectionTimeoutMillis:5000,idleTimeoutMillis:20000});
  pool.on('error',()=>{});
  const get = async (client,user,lock=false) => (await client.query(
    'SELECT p.* FROM market_accounts.auth_accounts a JOIN market_accounts.profiles p USING(user_id) WHERE a.issuer=$1 AND a.subject=$2'+(lock?' FOR UPDATE OF p':''),
    [user.issuer,user.id]
  )).rows[0];
  const storageURL = String(env.SUPABASE_URL||'').replace(/\/+$/,'');
  const storageKey = env.AVATAR_STORAGE_SERVICE_KEY;
  const storageReady = Boolean(storageURL && storageKey);
  function storage(userId,version,method,bytes) {
    if(!storageReady) throw new Error('AVATAR_STORAGE_UNAVAILABLE');
    const base=storageURL+'/storage/v1/object/'+(method==='GET'?'authenticated/':'')+'market-avatars/';
    return fetch(base+userId+'/'+version+'.webp',{method,headers:{apikey:storageKey,Authorization:'Bearer '+storageKey,...(bytes?{'Content-Type':'image/webp','x-upsert':'false'}:{})},body:bytes,signal:AbortSignal.timeout(7000)});
  }
  async function ensure(user) {
    const c=await pool.connect();try {
      await c.query('BEGIN');
      await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',[user.issuer+'|'+user.id]);
      let row=await get(c,user);
      if(!row){
        const meta=user.profile;
        const hash=createHash('sha256').update(user.issuer+'|'+user.id).digest('hex').slice(0,8);
        const first=isUsername(meta.username)?meta.username:'user_'+hash;
        for(const candidate of new Set([first,(meta.username||'user').slice(0,21)+'_'+hash])){
          const q=await c.query('INSERT INTO market_accounts.profiles (username,email,email_verified_at,display_name,provider_avatar_url) VALUES ($1,$2,now(),$3,$4) ON CONFLICT DO NOTHING RETURNING *',[candidate,user.email,meta.name,meta.avatar]);
          row=q.rows[0];if(row) break;
        }
        if(!row){await c.query('ROLLBACK');return null;}
        await c.query('INSERT INTO market_accounts.auth_accounts(issuer,subject,user_id) VALUES ($1,$2,$3)',[user.issuer,user.id,row.user_id]);
      }
      await c.query('COMMIT');
      return view(row);
    } catch(e){await c.query('ROLLBACK').catch(()=>{});throw e;} finally {c.release();}
  }
  async function update(user,username){
    const row=(await pool.query('UPDATE market_accounts.profiles p SET username=$3,updated_at=now() FROM market_accounts.auth_accounts a WHERE a.user_id=p.user_id AND a.issuer=$1 AND a.subject=$2 RETURNING p.*',[user.issuer,user.id,username])).rows[0]; return row?view(row):null;
  }
  async function upload(user,bytes) {
    const c=await pool.connect();let old,version,previous,stored=false,committed=false,attemptedCommit=false;
    try {
      await c.query('BEGIN'); old=await get(c,user,true); if(!old){await c.query('ROLLBACK');return null;}
      previous=old.avatar_version;version=randomUUID();
      const put=await storage(old.user_id,version,'POST',bytes);if(!put.ok)throw Error('AVATAR_UPLOAD_FAILED');stored=true;
      const q=await c.query('UPDATE market_accounts.profiles SET avatar_version=$2,avatar_bytes=$3,updated_at=now() WHERE user_id=$1 RETURNING *',[old.user_id,version,bytes.length]);
      attemptedCommit=true;await c.query('COMMIT');committed=true;
      if(previous) void storage(old.user_id,previous,'DELETE').catch(()=>{});
      return view(q.rows[0]);
    } catch(e){await c.query('ROLLBACK').catch(()=>{});if(stored&&!committed&&!attemptedCommit)void storage(old.user_id,version,'DELETE').catch(()=>{});throw e;} finally {c.release();}
  }
  async function readAvatar(user) {
    const row=await get(pool,user);if(!row?.avatar_version)return null;
    const r=await storage(row.user_id,row.avatar_version,'GET');
    if(!r.ok)return null;
    const bytes=Buffer.from(await r.arrayBuffer());
    return isWebp(bytes)?bytes:null;
  }
  return {ensure,update,upload,readAvatar,storageReady,close:()=>pool.end()};
}
