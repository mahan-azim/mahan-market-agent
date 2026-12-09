import pg from 'pg';
import { readFile } from 'node:fs/promises';
if (!process.env.DATABASE_URL) { console.error('DATABASE_URL is not configured'); process.exit(1); }
const db=new pg.Client({connectionString:process.env.DATABASE_URL,connectionTimeoutMillis:8000});
try{
  await db.connect();
  for(const name of ['001_profiles.sql','002_profile_presentation.sql','003_google_sessions.sql','004_support_tickets.sql','005_support_triage.sql','006_support_history.sql']){
    await db.query(await readFile(new URL('../db/migrations/'+name,import.meta.url),'utf8'));
    console.log('Applied '+name);
  }
}catch(e){
  console.error('Profile migration failed', e.code || 'CONNECTION_OR_CONFIGURATION');
  process.exitCode=1;
}finally{await db.end().catch(()=>{});}
