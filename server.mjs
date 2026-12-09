import http from 'node:http';
import {makeSupportTickets,cleanTicket,HELP_MESSAGES} from './lib/support-tickets.mjs';
import {makeProjectGmailTest} from './lib/project-gmail-test.mjs';
import {createGoogleLogin,googleCallbackPath} from './lib/google-login.mjs';
import {makeProfiles,profileFromIdentity,isUsername,isWebp} from './lib/user-profiles.mjs';
import { createSheetsHistoryReader, mergeMarketHistory } from './lib/google-sheets-history.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(ROOT, 'public');
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(ROOT, '.local-data'));
const STATE_FILE = path.join(DATA_DIR, 'market-state.json');
const PORT = Number(process.env.PORT || 3000);
const MAX_BODY_BYTES = 1_000_000;
const DEFAULT_CLOCK_SKEW_SECONDS = 300;
const MAX_ASSETS = 200;
const MAX_NEWS = 500;
const MAX_HISTORY_POINTS = 500;
const MAX_PREDICTION_HISTORY = 50;
const MAX_PENDING_PREDICTIONS = 5000;
const JSON_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store, max-age=0',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY'
};
const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8'
};

const OWNER_EMAIL = normalizeEmail(process.env.ADMIN_EMAIL || 'mahaneli1394@gmail.com') || 'mahaneli1394@gmail.com';
const SOCIAL_PROVIDERS = ['google','github','azure'];
const enabledProviders = SOCIAL_PROVIDERS.filter(p=>String(process.env.AUTH_ENABLED_PROVIDERS || '').split(',').map(s=>s.trim()).includes(p));
const ACCOUNT_ACCESS_ENABLED = process.env.ACCOUNT_ACCESS_ENABLED === 'true' && Boolean(process.env.DATABASE_URL) && enabledProviders.length > 0;
const profiles = ACCOUNT_ACCESS_ENABLED ? makeProfiles() : null;
const googleLogin=enabledProviders.includes('google') ? createGoogleLogin(profiles) : null;
// Profile access must not implicitly enable the old email-based admin console.
const ADMIN_ACCESS_ENABLED = false;
let state = { latest: null, events: {}, adminEmails: [], workflowEnabled: true, paidOutput: null, userPlans: {}, predictionHistory: [] };
let writeQueue = Promise.resolve();
const sheetsHistoryReader = createSheetsHistoryReader();
const supportTickets=makeSupportTickets();
const projectGmailTest=makeProjectGmailTest();
let publishWindow = { startedAt: Date.now(), count: 0 };
const MAX_PUBLISH_REQUESTS_PER_MINUTE = 120;

function json(res, status, body, extraHeaders = {}) {
  res.writeHead(status, { ...JSON_HEADERS, ...extraHeaders });
  res.end(JSON.stringify(body));
}

function withWriteLock(fn) {
  const current = writeQueue.then(fn);
  writeQueue = current.catch(() => {});
  return current;
}

async function loadState() {
  await mkdir(DATA_DIR, { recursive: true });
  try {
    const parsed = JSON.parse(await readFile(STATE_FILE, 'utf8'));
    state = {
      latest: parsed?.latest && typeof parsed.latest === 'object' ? parsed.latest : null,
      events: parsed?.events && typeof parsed.events === 'object' ? parsed.events : {},
      adminEmails: Array.isArray(parsed?.adminEmails) ? [...new Set(parsed.adminEmails.map(normalizeEmail).filter(Boolean))] : [],
      workflowEnabled: parsed?.workflowEnabled !== false,
      paidOutput: typeof parsed?.paidOutput === 'string' ? parsed.paidOutput : null,
      userPlans: parsed?.userPlans && typeof parsed.userPlans === 'object' && !Array.isArray(parsed.userPlans) ? parsed.userPlans : {},
      predictionHistory: Array.isArray(parsed?.predictionHistory) ? parsed.predictionHistory.slice(-MAX_PREDICTION_HISTORY) : []
    };
  } catch (error) {
    if (error.code !== 'ENOENT') {
      console.error('Could not read stored market state:', error.message);
      throw error;
    }
    await saveState(state);
  }
}

async function saveState(nextState) {
  await mkdir(DATA_DIR, { recursive: true });
  const tempFile = `${STATE_FILE}.${process.pid}.${randomUUID()}.tmp`;
  await writeFile(tempFile, JSON.stringify(nextState), { encoding: 'utf8', mode: 0o600 });
  await rename(tempFile, STATE_FILE);
}

function header(req, name) {
  const value = req.headers[name.toLowerCase()];
  return String(Array.isArray(value) ? value[0] : value || '').trim();
}

async function readRequestBody(req, maxBytes=MAX_BODY_BYTES) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes > maxBytes) {
      const error = new Error('BODY_TOO_LARGE');
      error.statusCode = 413;
      throw error;
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function extractAssets(payload) {
  if (Array.isArray(payload.assets)) return payload.assets;
  if (Array.isArray(payload.currencies)) return payload.currencies;
  if (Array.isArray(payload.prices)) return payload.prices;
  if (payload.prices && typeof payload.prices === 'object') {
    return Object.entries(payload.prices).map(([symbol, value]) => ({
      symbol,
      name: ({ tgju: 'دلار آزاد (TGJU)', tindex_usd: 'دلار آمریکا (Tindex)' })[symbol] || symbol,
      ...(value && typeof value === 'object' && !Array.isArray(value) ? value : { price: value })
    }));
  }
  return [];
}

function symbolOf(asset) {
  return String(asset?.symbol ?? asset?.code ?? asset?.id ?? asset?.slug ?? '').trim();
}

function numericPrice(asset) {
  const value = asset?.actual_price ?? asset?.current_price ?? asset?.price ?? asset?.value ?? asset?.last_price ?? asset?.last ?? asset?.current_price ?? asset?.close;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'string') return null;
  const parsed = Number(value.replace(/[,_\s٬،]/g, ''));
  return Number.isFinite(parsed) && value.trim() !== '' ? parsed : null;
}

function pointOf(point) {
  if (Array.isArray(point) && point.length >= 2) {
    const price = Number(String(point[1]).replace(/[,_\s٬،]/g, ''));
    return point[0] != null && Number.isFinite(price) ? { time: String(point[0]), price } : null;
  }
  if (!point || typeof point !== 'object') return null;
  const time = point.time ?? point.timestamp ?? point.date ?? point.generated_at;
  const value = point.price ?? point.value;
  const price = Number(typeof value === 'string' ? value.replace(/[,_\s٬،]/g, '') : value);
  return time != null && Number.isFinite(price) ? { time: String(time), price } : null;
}

function attachHistory(incomingAssets, previousAssets, receivedAt) {
  const previousBySymbol = new Map((Array.isArray(previousAssets) ? previousAssets : [])
    .map(asset => [symbolOf(asset), asset]).filter(([symbol]) => symbol));
  return incomingAssets.slice(0, MAX_ASSETS).map(original => {
    const asset = original && typeof original === 'object' && !Array.isArray(original) ? { ...original } : { price: original };
    const symbol = symbolOf(asset);
    const previous = previousBySymbol.get(symbol);
    const oldPoints = [
      ...(Array.isArray(previous?.history) ? previous.history : []),
      ...(Array.isArray(asset.history) ? asset.history : [])
    ].map(pointOf).filter(Boolean);
    const currentPrice = numericPrice(asset);
    const observed = marketDate(asset.observed_at ?? asset.actual_observed_at);
    if (currentPrice !== null) {
      // Preserve source timestamps; don't add repeat samples for a stale undated quote.
      const last = oldPoints.at(-1);
      if (observed !== null || !last || last.price !== currentPrice) {
        oldPoints.push({ time: observed === null ? receivedAt : new Date(observed).toISOString(), price: currentPrice });
      }
    }
    const unique = new Map();
    for (const point of oldPoints) unique.set(`${point.time}|${point.price}`, point);
    const history = [...unique.values()].sort((a, b) => {
      const ta = Date.parse(a.time), tb = Date.parse(b.time);
      if (Number.isFinite(ta) && Number.isFinite(tb)) return ta - tb;
      return String(a.time).localeCompare(String(b.time));
    }).slice(-MAX_HISTORY_POINTS);
    return { ...asset, history };
  });
}

function marketDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2}))?$/.test(value)) return null;
  const time = Date.parse(value);
  return Number.isFinite(time) ? time : null;
}

function forecastDue(value, timeframe, predictedAt) {
  const direct = marketDate(value) ?? marketDate(timeframe);
  if (direct !== null) return direct >= predictedAt ? direct : null;
  // Only parse an unambiguous single English duration. Free-form horizons need target_at.
  const rel = /^\s*(\d{1,3})\s+(day|week)s?\s*$/i.exec(timeframe || '');
  if (!rel || Number(rel[1]) < 1) return null;
  return predictedAt + Number(rel[1]) * (rel[2].toLowerCase() === 'week' ? 7 : 1) * 86400000;
}

function evaluateAndRecordPredictions(previousHistory, finalActualPrice, finalPredictedPrice, timeframe, receivedAt, generatedAt, observedAt, targetAt) {
  const history = Array.isArray(previousHistory) ? previousHistory.map(item => ({ ...item })) : [];
  const observed = marketDate(observedAt);
  const receipt = Date.parse(receivedAt);
  const generated = marketDate(generatedAt);
  const issued = Math.max(receipt, generated ?? receipt);
  const due = forecastDue(targetAt, timeframe, issued);

  // Evaluate any pending predictions against the newly arrived actual price.
  if (observed !== null && observed <= receipt && Number.isFinite(finalActualPrice) && finalActualPrice > 0) {
    for (const entry of history) {
      if (entry.evaluated || !Number.isFinite(entry.predicted_price) || entry.predicted_price <= 0) continue;
      const target = marketDate(entry.target_at);
      const made = marketDate(entry.predicted_at);
      if (target === null || made === null || observed < target || observed <= made) continue;
      const errorRial = Math.abs(finalActualPrice - entry.predicted_price);
      const errorPercent = Number(((errorRial / finalActualPrice) * 100).toFixed(2));
      const accuracyPercent = Number(Math.max(0, Math.min(100, 100 - errorPercent)).toFixed(2));
      let directionCorrect = null;
      if (entry.actual_price_at_prediction != null && Number.isFinite(entry.actual_price_at_prediction)) {
        const predDelta = entry.predicted_price - entry.actual_price_at_prediction;
        const actualDelta = finalActualPrice - entry.actual_price_at_prediction;
        directionCorrect = (predDelta === 0 && actualDelta === 0) || (predDelta > 0 && actualDelta > 0) || (predDelta < 0 && actualDelta < 0);
      }
      entry.evaluated = true;
      entry.resolved_at = receivedAt;
      entry.actual_price_later = finalActualPrice;
      entry.error_rial = Math.round(errorRial);
      entry.actual_observed_at = new Date(observed).toISOString();
      entry.error_percent = errorPercent;
      entry.accuracy_percent = accuracyPercent;
      entry.direction_correct = directionCorrect;
    }
  }

  // Record the new prediction as pending for future evaluation.
  if (due !== null && Number.isFinite(finalPredictedPrice) && finalPredictedPrice > 0) {
    const target = new Date(due).toISOString();
    if (!history.some(x => !x.evaluated && x.target_at === target && x.predicted_price === finalPredictedPrice)) history.push({
      predicted_at: new Date(issued).toISOString(),
      target_at: target,
      timeframe: timeframe || null,
      actual_price_at_prediction: finalActualPrice !== null && Number.isFinite(finalActualPrice) ? finalActualPrice : null,
      predicted_price: finalPredictedPrice,
      evaluated: false,
      resolved_at: null,
      actual_price_later: null,
      error_rial: null,
      error_percent: null,
      accuracy_percent: null,
      direction_correct: null
    });
  }

  const verified = history.filter(x => x.evaluated && x.target_at && x.actual_observed_at);
  const pending = history.filter(x => !x.evaluated && x.target_at);
  // Retain legacy entries, but don't include prior scores without a verified observation time.
  const legacy = history.filter(x => !x.target_at).slice(-MAX_PREDICTION_HISTORY);
  return [...legacy, ...verified.slice(-MAX_PREDICTION_HISTORY), ...pending.slice(-MAX_PENDING_PREDICTIONS)];

}

function summarizePredictionAccuracy(predictionHistory) {
  const list = Array.isArray(predictionHistory) ? predictionHistory : [];
  const evaluated = list.filter(item => item?.evaluated === true && item.target_at && item.actual_observed_at && Number.isFinite(item.accuracy_percent));
  const pendingCount = list.filter(item => item && !item.evaluated && item.target_at).length;
  if (!evaluated.length) {
    return {
      total_evaluated: 0,
      pending_count: pendingCount,
      average_accuracy_percent: null,
      direction_hit_rate_percent: null,
      mean_absolute_error: null,
      latest_evaluation: null,
      recent: []
    };
  }
  const avgAccuracy = Number((evaluated.reduce((sum, item) => sum + item.accuracy_percent, 0) / evaluated.length).toFixed(2));
  const mae = Math.round(evaluated.reduce((sum, item) => sum + (Number(item.error_rial) || 0), 0) / evaluated.length);
  const withDir = evaluated.filter(item => typeof item.direction_correct === 'boolean');
  const dirHitRate = withDir.length
    ? Number(((withDir.filter(item => item.direction_correct).length / withDir.length) * 100).toFixed(1))
    : null;
  return {
    total_evaluated: evaluated.length,
    pending_count: pendingCount,
    average_accuracy_percent: avgAccuracy,
    direction_hit_rate_percent: dirHitRate,
    mean_absolute_error: mae,
    latest_evaluation: evaluated[evaluated.length - 1],
    recent: evaluated.slice(-8).reverse()
  };
}

function validPayload(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return false;
  const keys = ['analysis', 'output', 'report', 'ai_analysis', 'news', 'articles', 'assets', 'currencies', 'prices', 'market_context', 'dollar', 'free_output', 'paid_output'];
  if (!keys.some(key => payload[key] !== undefined && payload[key] !== null)) return false;
  for (const key of ['news', 'articles', 'assets', 'currencies']) {
    if (payload[key] !== undefined && !Array.isArray(payload[key])) return false;
  }
  if (payload.assets && payload.assets.length > MAX_ASSETS) return false;
  if (payload.news && payload.news.length > MAX_NEWS) return false;
  if (payload.analysis !== undefined && typeof payload.analysis !== 'string' && typeof payload.analysis !== 'object') return false;
  return true;
}

function allowedPublishRate() {
  // Simple instance-wide flood control. Authentication via HMAC is the real security boundary.
  const now = Date.now();
  if (now - publishWindow.startedAt >= 60_000) publishWindow = { startedAt: now, count: 0 };
  publishWindow.count += 1;
  return publishWindow.count <= MAX_PUBLISH_REQUESTS_PER_MINUTE;
}


function normalizeEmail(value) {
  const email = String(value || '').trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : '';
}

function isOwner(user) {
  return Boolean(ADMIN_ACCESS_ENABLED && user?.emailVerified && user.email && user.email.toLowerCase() === OWNER_EMAIL);
}

function isAdmin(user) {
  if (!ADMIN_ACCESS_ENABLED || !user?.emailVerified || !user.email) return false;
  const email = user.email.toLowerCase();
  return email === OWNER_EMAIL || state.adminEmails.includes(email);
}

async function getAuthenticatedUser(req) {
  if (!ACCOUNT_ACCESS_ENABLED) return null;
  if (googleLogin?.hasSessionCookie(req)) {
    try { return await googleLogin.user(req); } catch { return null; }
  }
  if (googleLogin) return null;
  const token = header(req, 'authorization').match(/^Bearer\s+(.+)$/i)?.[1]?.trim();
  const supabaseUrl = String(process.env.SUPABASE_URL || '').replace(/\/+$/, '');
  const anonKey = process.env.SUPABASE_ANON_KEY || process.env.SUPABASE_PUBLISHABLE_KEY || '';
  if (!token || !supabaseUrl || !anonKey) return null;
  try {
    const response = await fetch(`${supabaseUrl}/auth/v1/user`, {
      headers: { apikey: anonKey, Authorization: `Bearer ${token}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(8000)
    });
    if (!response.ok) return null;
    const raw = await response.json();
    const provider=String(raw.app_metadata?.provider || '');
    const email=normalizeEmail(raw.email);
    const id=String(raw.id || '');
    if(!enabledProviders.includes(provider) || !raw.email_confirmed_at || !email || Buffer.byteLength(email)>254 ||
       !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return null;
    return {id,email,issuer:new URL(supabaseUrl).origin,profile:profileFromIdentity(raw),
      emailVerified:true,phone:'',phoneVerified:false,provider};

  } catch (error) {
    console.error('Supabase user verification failed:', error.message);
    return null;
  }
}

async function authorize(req, res, ownerOnly = false) {
  const user = await getAuthenticatedUser(req);
  if (!user) {
    json(res, 401, { error: 'برای ادامه باید وارد حساب کاربری شوی.', code: 'AUTH_REQUIRED' });
    return null;
  }
  if (!isAdmin(user)) {
    json(res, 403, { error: 'این بخش فقط برای مدیران مجاز است.', code: 'ADMIN_REQUIRED' });
    return null;
  }
  if (ownerOnly && !isOwner(user)) {
    json(res, 403, { error: 'فقط مدیر اصلی اجازهٔ مدیریت دسترسی مدیران را دارد.', code: 'OWNER_REQUIRED' });
    return null;
  }
  return user;
}

async function readJsonBody(req, res) {
  try {
    const raw = await readRequestBody(req);
    return JSON.parse(raw || '{}');
  } catch (error) {
    json(res, error.statusCode || 400, { error: error.statusCode === 413 ? 'حجم درخواست بیش از حد مجاز است.' : 'بدنهٔ درخواست JSON معتبر نیست.' });
    return null;
  }
}

function getN8nConfig() {
  const rawBase = String(process.env.N8N_API_BASE_URL || '').trim().replace(/\/+$/, '');
  const apiKey = String(process.env.N8N_API_KEY || '').trim();
  const workflowId = String(process.env.N8N_WORKFLOW_ID || '').trim();
  if (!rawBase || !apiKey || !workflowId) return null;
  const base = /\/api\/v\d+$/i.test(rawBase) ? rawBase : `${rawBase}/api/v1`;
  return { base, apiKey, workflowId };
}

async function callN8nWorkflow(action = 'read') {
  const config = getN8nConfig();
  if (!config) return { configured: false, active: null, message: 'اتصال مدیریتی n8n هنوز تنظیم نشده است.' };
  const suffix = action === 'read' ? '' : `/${action === 'enable' ? 'activate' : 'deactivate'}`;
  const method = action === 'read' ? 'GET' : 'POST';
  const response = await fetch(`${config.base}/workflows/${encodeURIComponent(config.workflowId)}${suffix}`, {
    method,
    headers: {
      'X-N8N-API-KEY': config.apiKey,
      Accept: 'application/json',
      ...(method === 'POST' ? { 'Content-Type': 'application/json' } : {})
    },
    ...(method === 'POST' ? { body: '{}' } : {}),
    signal: AbortSignal.timeout(10000)
  });
  if (!response.ok) throw new Error(`n8n API returned HTTP ${response.status}`);
  const workflow = await response.json();
  return {
    configured: true,
    available: true,
    active: Boolean(workflow.active),
    name: String(workflow.name || 'n8n workflow'),
    id: String(workflow.id || config.workflowId),
    updatedAt: workflow.updatedAt || null
  };
}

async function adminApi(req, res, pathname) {
  if (pathname === '/api/admin/overview' && req.method === 'GET') {
    const user = await authorize(req, res);
    if (!user) return;
    return json(res, 200, {
      brand: 'Mahan Market Agent',
      account: { email: user.email, phone: user.phone, provider: user.provider, isOwner: isOwner(user) },
      api: {
        signingKeyConfigured: Buffer.byteLength(process.env.N8N_PUSH_SECRET || '', 'utf8') >= 32,
        lastReceivedAt: state.latest?.received_at || null,
        lastEventId: state.latest?.event_id || null
      },
      data: {
        hasSnapshot: Boolean(state.latest),
        assetCount: Array.isArray(state.latest?.assets) ? state.latest.assets.length : extractAssets(state.latest || {}).length,
        newsCount: Array.isArray(state.latest?.news) ? state.latest.news.length : 0,
        generatedAt: state.latest?.generated_at || null
      },
      services: {
        authenticationConfigured: Boolean(process.env.SUPABASE_URL && (process.env.SUPABASE_ANON_KEY || process.env.SUPABASE_PUBLISHABLE_KEY)),
        n8nManagementConfigured: Boolean(getN8nConfig()),
        persistentVolumeConfigured: Boolean(process.env.DATA_DIR)
      }
    });
  }

  if (pathname === '/api/admin/workflow' && req.method === 'GET') {
    const user = await authorize(req, res);
    if (!user) return;
    try {
      const result = await callN8nWorkflow('read');
      if (result.configured && result.available && typeof result.active === 'boolean' && state.workflowEnabled !== result.active) {
        await withWriteLock(async () => {
          const next = { ...state, workflowEnabled: result.active };
          await saveState(next);
          state = next;
        });
      }
      return json(res, 200, result);
    } catch (error) {
      console.error('Could not read n8n workflow state:', error.message);
      return json(res, 502, { configured: true, available: false, active: null, message: 'وضعیت ورک‌فلو از n8n قابل دریافت نیست. کلید API و شناسهٔ ورک‌فلو را بررسی کن.' });
    }
  }

  if (pathname === '/api/admin/workflow' && req.method === 'POST') {
    const user = await authorize(req, res);
    if (!user) return;
    const body = await readJsonBody(req, res);
    if (!body) return;
    if (typeof body.enabled !== 'boolean') return json(res, 400, { error: 'مقدار enabled باید true یا false باشد.' });
    if (!getN8nConfig()) return json(res, 503, { error: 'برای کنترل واقعی ورک‌فلو، N8N_API_BASE_URL، N8N_API_KEY و N8N_WORKFLOW_ID را در Railway تنظیم کن.', code: 'N8N_MANAGEMENT_NOT_CONFIGURED' });
    try {
      const result = await callN8nWorkflow(body.enabled ? 'enable' : 'disable');
      await withWriteLock(async () => {
        const next = { ...state, workflowEnabled: body.enabled };
        await saveState(next);
        state = next;
      });
      return json(res, 200, { ok: true, ...result, active: result.active ?? body.enabled });
    } catch (error) {
      console.error('Could not change n8n workflow state:', error.message);
      return json(res, 502, { error: 'n8n نتوانست وضعیت ورک‌فلو را تغییر دهد. API key و دسترسی workflow:activate را بررسی کن.' });
    }
  }

  if (pathname === '/api/admin/admins' && req.method === 'GET') {
    const user = await authorize(req, res);
    if (!user) return;
    const emails = [...new Set([OWNER_EMAIL, ...state.adminEmails])].filter(Boolean).sort();
    return json(res, 200, { ownerEmail: OWNER_EMAIL, isOwner: isOwner(user), admins: emails.map(email => ({ email, owner: email === OWNER_EMAIL })) });
  }

  if (pathname === '/api/admin/admins' && req.method === 'POST') {
    const user = await authorize(req, res, true);
    if (!user) return;
    const body = await readJsonBody(req, res);
    if (!body) return;
    const email = normalizeEmail(body.email);
    if (!email) return json(res, 400, { error: 'یک نشانی ایمیل معتبر وارد کن.' });
    if (email === OWNER_EMAIL || state.adminEmails.includes(email)) return json(res, 409, { error: 'این ایمیل از قبل دسترسی مدیر دارد.' });
    if (state.adminEmails.length >= 100) return json(res, 409, { error: 'حداکثر ۱۰۰ مدیر قابل ثبت است.' });
    try {
      await withWriteLock(async () => {
        const next = { ...state, adminEmails: [...new Set([...state.adminEmails, email])].slice(0, 100) };
        await saveState(next);
        state = next;
      });
      return json(res, 201, { ok: true, email, message: 'ایمیل مدیر ثبت شد؛ ورود با همین ایمیل و تأیید آن لازم است.' });
    } catch (error) {
      console.error('Could not add admin:', error.message);
      return json(res, 503, { error: 'ذخیرهٔ دسترسی مدیر ناموفق بود.' });
    }
  }

  const removeAdminMatch = pathname.match(/^\/api\/admin\/admins\/([^/]+)$/);
  if (removeAdminMatch && req.method === 'DELETE') {
    const user = await authorize(req, res, true);
    if (!user) return;
    let email;
    try { email = normalizeEmail(decodeURIComponent(removeAdminMatch[1])); }
    catch { return json(res, 400, { error: 'ایمیل نامعتبر است.' }); }
    if (!email) return json(res, 400, { error: 'ایمیل نامعتبر است.' });
    if (email === OWNER_EMAIL) return json(res, 403, { error: 'دسترسی مدیر اصلی قابل حذف نیست.' });
    try {
      await withWriteLock(async () => {
        const next = { ...state, adminEmails: state.adminEmails.filter(item => item !== email) };
        await saveState(next);
        state = next;
      });
      return json(res, 200, { ok: true, email });
    } catch (error) {
      console.error('Could not remove admin:', error.message);
      return json(res, 503, { error: 'حذف دسترسی مدیر ناموفق بود.' });
    }
  }

  return json(res, 404, { error: 'مسیر مدیریت پیدا نشد.' });
}

async function publish(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return json(res, 405, { error: 'فقط درخواست POST پذیرفته می‌شود.' });
  }
  if (state.workflowEnabled === false) return json(res, 423, { error: 'دریافت داده از n8n توسط مدیر غیرفعال شده است.', code: 'WORKFLOW_DISABLED' });
  const secret = process.env.N8N_PUSH_SECRET || '';
  if (Buffer.byteLength(secret, 'utf8') < 32) {
    return json(res, 503, { error: 'کلید N8N_PUSH_SECRET در تنظیمات سرور تعریف نشده یا کوتاه است.' });
  }
  const suppliedKey = header(req, 'x-api-key');
  const expectedKey = Buffer.from(secret, 'utf8');
  const actualKey = Buffer.from(suppliedKey, 'utf8');
  const acceptedKey = Boolean(suppliedKey && actualKey.length === expectedKey.length && timingSafeEqual(actualKey, expectedKey));
  if (suppliedKey && !acceptedKey) return json(res, 401, { error: 'کلید API معتبر نیست.' });
  const timestamp = header(req, 'x-mahan-timestamp');
  const eventId = header(req, 'x-mahan-event-id') || (acceptedKey ? randomUUID() : '');
  const signature = header(req, 'x-mahan-signature').replace(/^sha256=/i, '').toLowerCase();
  if (!acceptedKey && (!/^\d{10,13}$/.test(timestamp) || !/^[A-Za-z0-9._:-]{16,128}$/.test(eventId) || !/^[a-f0-9]{64}$/.test(signature))) {
    return json(res, 401, { error: 'هدرهای احراز هویت ناقص یا نامعتبر هستند.' });
  }
  const timestampNumber = acceptedKey ? Math.floor(Date.now() / 1000) : Number(timestamp.length === 13 ? Math.floor(Number(timestamp) / 1000) : timestamp);
  const maxSkew = Math.max(30, Math.min(900, Number(process.env.N8N_MAX_CLOCK_SKEW_SECONDS) || DEFAULT_CLOCK_SKEW_SECONDS));
  if (!acceptedKey && (!Number.isSafeInteger(timestampNumber) || Math.abs(Math.floor(Date.now() / 1000) - timestampNumber) > maxSkew)) {
    return json(res, 401, { error: 'زمان درخواست منقضی شده است؛ ساعت n8n و سرور را بررسی کنید.' });
  }
  const contentLength = Number(req.headers['content-length'] || 0);
  if (contentLength > MAX_BODY_BYTES) return json(res, 413, { error: 'حجم پیام از حد مجاز بیشتر است.' });

  let rawBody;
  try {
    rawBody = await readRequestBody(req);
  } catch (error) {
    return json(res, error.statusCode || 400, { error: error.statusCode === 413 ? 'حجم پیام از حد مجاز بیشتر است.' : 'خواندن بدنهٔ درخواست ناموفق بود.' });
  }
  const expected = createHmac('sha256', secret).update(`${timestamp}.${eventId}.${rawBody}`, 'utf8').digest();
  const supplied = Buffer.from(signature, 'hex');
  if (!acceptedKey && (supplied.length !== expected.length || !timingSafeEqual(supplied, expected))) {
    return json(res, 401, { error: 'امضای امنیتی درست نیست؛ پیام پذیرفته نشد.' });
  }
  // Reject unauthenticated requests before consuming the trusted publisher's rate limit.
  if (!allowedPublishRate()) return json(res, 429, { error: 'تعداد درخواست‌ها بیش از حد مجاز است.' });
  let payload;
  try { payload = JSON.parse(rawBody); }
  catch { return json(res, 400, { error: 'بدنهٔ درخواست JSON معتبر نیست.' }); }

  // n8n supplies public/free and private/paid analysis separately.
  // Only allowlisted market fields enter the public /api/market response.
  const inputPayload = payload;
  const query = new URL(req.url || '/', 'http://localhost').searchParams;
  const freeOutput = query.get('free_output') ?? inputPayload.free_output ?? null;
  const paidOutput = query.get('paid_output') ?? inputPayload.paid_output ?? null;
  const parsePrice = value => {
    if (value == null || String(value).trim() === '') return null;
    const parsed = Number(String(value).replace(/[,_\s٬،]/g, ''));
    return Number.isFinite(parsed) ? parsed : null;
  };
  const actualPrice = parsePrice(header(req, 'actual_dollar') || header(req, 'actual-dollar'));
  const predictedPrice = parsePrice(header(req, 'predicted_dollar') || header(req, 'predicted-dollar'));
  const allowedFields = ['assets','currencies','prices','news','articles','analysis','output','report','ai_analysis','sources','market_context','forecasts','predictions','generated_at','updated_at','dollar'];
  const publicPacket = {};
  for (const field of allowedFields) if (inputPayload[field] !== undefined) publicPacket[field] = inputPayload[field];
  if (freeOutput !== null) publicPacket.analysis = String(freeOutput);

  // Merge dollar prices from both headers and body.dollar object (backward compatible).
  const dollarBody = inputPayload.dollar && typeof inputPayload.dollar === 'object' ? inputPayload.dollar : null;
  const finalActualPrice = actualPrice ?? (dollarBody ? parsePrice(dollarBody.actual_price) : null);
  const finalPredictedPrice = predictedPrice ?? (dollarBody ? parsePrice(dollarBody.predicted_price) : null);

  // Build/enrich the dollar object for the public response.
  if (dollarBody || finalActualPrice !== null || finalPredictedPrice !== null) {
    publicPacket.dollar = {
      ...(dollarBody || {}),
      ...(finalActualPrice !== null ? { actual_price: finalActualPrice } : {}),
      ...(finalPredictedPrice !== null ? { predicted_price: finalPredictedPrice } : {})
    };
  }

  // Keep analysis object intact if it's structured (scenarios, confidence, etc.).
  if (inputPayload.analysis && typeof inputPayload.analysis === 'object' && !Array.isArray(inputPayload.analysis)) {
    publicPacket.analysis_data = inputPayload.analysis;
  }

  if ((finalActualPrice !== null || finalPredictedPrice !== null) && !Array.isArray(publicPacket.assets)) {
    publicPacket.assets = [{ symbol: 'USD', name: 'دلار آمریکا', ...(finalActualPrice !== null ? {price: finalActualPrice} : {}) }];
    publicPacket.forecasts = [{ name: 'دلار آمریکا', current_price: finalActualPrice, predicted_price: finalPredictedPrice }];
  }
  let incomingUsers = null;
  if (inputPayload.users !== undefined) {
    let rawUsers = inputPayload.users;
    if (typeof rawUsers === 'string') {
      try { rawUsers = JSON.parse(rawUsers); }
      catch { return json(res, 422, { error: 'فیلد users باید شیء JSON باشد.' }); }
    }
    if (!rawUsers || typeof rawUsers !== 'object' || Array.isArray(rawUsers) || Object.keys(rawUsers).length > 10000) {
      return json(res, 422, { error: 'فیلد users معتبر نیست.' });
    }
    incomingUsers = Object.create(null);
    for (const [identifier, rawPlan] of Object.entries(rawUsers)) {
      const key = String(identifier).trim();
      const plan = String(rawPlan).trim().toLowerCase();
      if (key && key.length <= 320 && ['free','pro','admin'].includes(plan) && key !== '__proto__' && key !== 'constructor') incomingUsers[key] = plan;
    }
  }
  payload = publicPacket;
  if (!validPayload(payload)) return json(res, 422, { error: 'ساختار داده با قرارداد API سازگار نیست.' });

  const receivedAt = new Date().toISOString();
  const idHash = createHash('sha256').update(eventId).digest('hex');
  const eventBucket = Math.floor(timestampNumber / 300);
  const eventKey = `${eventBucket}:${idHash}`;
  try {
    const result = await withWriteLock(async () => {
      const nextEvents = { ...state.events };
      const nowBucket = Math.floor(Date.now() / 1000 / 300);
      for (const key of Object.keys(nextEvents)) {
        const bucket = Number(key.slice(0, key.indexOf(':')));
        if (!Number.isFinite(bucket) || bucket < nowBucket - 4) delete nextEvents[key];
      }
      if (nextEvents[eventKey]) return { duplicate: true };

      const previous = state.latest;
      const incomingAssets = extractAssets(payload);
      const previousAssets = previous?.assets || extractAssets(previous || {});
      const enrichedAssets = incomingAssets.length
        ? attachHistory(incomingAssets, previousAssets, receivedAt)
        : previousAssets;
      const generatedAt = payload.generated_at ?? payload.updated_at ?? receivedAt;
      const nextPredictionHistory = evaluateAndRecordPredictions(
        state.predictionHistory,
        finalActualPrice,
        finalPredictedPrice,
        publicPacket.dollar?.prediction_timeframe || null,
        receivedAt,
        generatedAt,
        dollarBody?.observed_at ?? incomingAssets.find(a => symbolOf(a).toUpperCase() === 'USD' && numericPrice(a) === finalActualPrice)?.observed_at,
        dollarBody?.target_at
      );
      const nextLatest = {
        ...(previous && typeof previous === 'object' ? previous : {}),
        ...payload,
        generated_at: generatedAt,
        assets: enrichedAssets,
        news: Array.isArray(payload.news) ? payload.news.slice(0, MAX_NEWS)
          : Array.isArray(payload.articles) ? payload.articles.slice(0, MAX_NEWS)
          : Array.isArray(previous?.news) ? previous.news : [],
        sources: payload.sources ?? previous?.sources ?? {},
        prediction_accuracy: summarizePredictionAccuracy(nextPredictionHistory),
        received_at: receivedAt,
        event_id: eventId,
        server_received_at: receivedAt
      };
      for (const privateKey of ['users', 'userPlans', 'paid_output', 'paidOutput', 'free_output', 'freeOutput', 'privateData']) delete nextLatest[privateKey];
      nextEvents[eventKey] = { event_id_hash: idHash, received_at: receivedAt };
      const nextState = {
        ...state, latest: nextLatest, events: nextEvents,
        predictionHistory: nextPredictionHistory,
        ...(incomingUsers !== null ? { userPlans: incomingUsers } : {}),
        ...(paidOutput !== null ? { paidOutput: String(paidOutput) } : {})
      };
      await saveState(nextState);
      state = nextState;
      return { duplicate: false, assetCount: enrichedAssets.length };
    });
    if (result.duplicate) return json(res, 409, { error: 'این رویداد قبلاً دریافت شده است.', code: 'DUPLICATE_EVENT' });
    return json(res, 200, { ok: true, received_at: receivedAt, event_id: eventId, asset_count: result.assetCount });
  } catch (error) {
    console.error('market publish failed:', error.message);
    return json(res, 503, { error: 'ذخیره‌سازی داده ناموفق بود؛ پیام با موفقیت منتشر نشد.' });
  }
}

async function serveStatic(req, res, urlPath) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.setHeader('Allow', 'GET, HEAD');
    return json(res, 405, { error: 'این مسیر فقط GET را می‌پذیرد.' });
  }
  let decoded;
  try { decoded = decodeURIComponent(urlPath); }
  catch { return json(res, 400, { error: 'آدرس نامعتبر است.' }); }
  if (decoded === '/') decoded = '/index.html';
  const safePath = path.resolve(PUBLIC_DIR, `.${decoded}`);
  if (safePath !== PUBLIC_DIR && !safePath.startsWith(`${PUBLIC_DIR}${path.sep}`)) {
    return json(res, 403, { error: 'دسترسی غیرمجاز است.' });
  }
  try {
    const data = await readFile(safePath);
    const type = MIME_TYPES[path.extname(safePath).toLowerCase()] || 'application/octet-stream';
    const cache = type.startsWith('text/html') ? 'no-cache' : 'public, max-age=3600';
    res.writeHead(200, { 'Content-Type': type, 'Cache-Control': cache, 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY' });
    if (req.method === 'HEAD') return res.end();
    return res.end(data);
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'EISDIR') return json(res, 404, { error: 'صفحه یا فایل پیدا نشد.' });
    console.error('static file error:', error.message);
    return json(res, 500, { error: 'خواندن فایل ناموفق بود.' });
  }
}

const server = http.createServer(async (req, res) => {
  const host = req.headers.host || 'localhost';
  let pathname;
  try { pathname = new URL(req.url || '/', `http://${host}`).pathname; }
  catch { return json(res, 400, { error: 'آدرس درخواست نامعتبر است.' }); }

  if(pathname==='/api/help/project-gmail-test'){
    if(!projectGmailTest||!googleLogin)return json(res,404,{enabled:false});
    if(!['GET','POST'].includes(req.method))return json(res,405,{error:'روش درخواست مجاز نیست.'},{Allow:'GET, POST'});
    if(req.method==='POST'&&!googleLogin.validOrigin(req))return json(res,403,{error:'مبدأ درخواست معتبر نیست.'});
    const user=await getAuthenticatedUser(req);
    if(!user)return json(res,401,{enabled:false});
    const address=String(user.email||'').trim().toLowerCase();
    if(user.provider!=='google'||user.issuer!=='https://accounts.google.com'||!user.emailVerified||
        !/^mahan\.?market\.?agent@gmail\.com$/.test(address))return json(res,403,{enabled:false});
    if(req.method==='GET')return json(res,200,{enabled:true});
    const result=await projectGmailTest();
    if(result.ok)return json(res,200,{sent:true});
    if(result.reason==='rate')return json(res,429,{error:'برای تکرار آزمون کمی صبر کنید.'},{'Retry-After':'60'});
    console.warn('MARKET_GMAIL_TEST_FAILED reason='+result.reason);
    return json(res,503,{error:'ارسال ایمیل آزمایشی تأیید نشد.'});
  }

  if(pathname==='/api/help/config' && req.method==='GET'){
    return json(res,200,{enabled:Boolean(supportTickets),aiEnabled:Boolean(supportTickets?.aiEnabled)});
  }
  if(pathname==='/api/help/history'){
    if(!supportTickets)return json(res,503,{error:HELP_MESSAGES.unavailable});
    if(!['GET','DELETE'].includes(req.method))return json(res,405,{error:'روش درخواست مجاز نیست.'});
    if(req.method==='DELETE'&&header(req,'origin')!==supportTickets.origin)return json(res,403,{error:'مبدأ درخواست معتبر نیست.'});
    const user=await getAuthenticatedUser(req);
    if(!user)return json(res,401,{error:'برای سابقه وارد حساب خودت شو.'});
    try{
      if(req.method==='DELETE'){await supportTickets.clearHistory(user);return json(res,200,{ok:true});}
      const kind=new URL(req.url,'http://localhost').searchParams.get('kind');
      if(!['support','problem'].includes(kind))return json(res,400,{error:HELP_MESSAGES.invalid});
      return json(res,200,{history:await supportTickets.history(user,kind)});
    }catch{return json(res,503,{error:HELP_MESSAGES.unavailable});}
  }
  if(pathname==='/api/help/tickets'){
    if(req.method!=='POST')return json(res,405,{error:'روش درخواست مجاز نیست.'});
    if(!supportTickets)return json(res,503,{error:HELP_MESSAGES.unavailable});
    if(header(req,'origin')!==supportTickets.origin)return json(res,403,{error:'مبدأ درخواست معتبر نیست.'});
    if(!/^application\/json(?:\s*;|$)/i.test(header(req,'content-type')))return json(res,415,{error:'قالب درخواست معتبر نیست.'});
    if(!supportTickets.allow(req))return json(res,429,{error:HELP_MESSAGES.rate},{'Retry-After':'600'});
    let body;
    try{body=JSON.parse(await readRequestBody(req,16_384));}
    catch(e){return json(res,e.statusCode===413?413:400,{error:e.statusCode===413?HELP_MESSAGES.tooLong:HELP_MESSAGES.invalid});}
    const ticket=cleanTicket(body);
    if(!ticket)return json(res,400,{error:HELP_MESSAGES.invalid});
    try{const user=await getAuthenticatedUser(req);const result=await supportTickets.add(ticket,user);return json(res,result.state==='open'?201:200,result);}
    catch{console.error('Support ticket storage unavailable.');return json(res,503,{error:HELP_MESSAGES.unavailable});}
  }

  if (pathname === '/health') {
    return json(res, 200, { ok: true, service: 'mahan-market-agent', storage: 'file-backed' });
  }

  if (['/api/auth/google/start',googleCallbackPath,'/api/auth/logout'].includes(pathname)) {
    if (!googleLogin) return json(res,503,{error:'ورود مستقیم گوگل هنوز فعال نیست.'});
    if (pathname==='/api/auth/google/start' && req.method==='GET') return googleLogin.begin(req,res);
    if (pathname===googleCallbackPath && req.method==='GET') return googleLogin.finish(req,res);
    if (pathname==='/api/auth/logout' && req.method==='POST') {
      if (!googleLogin.validOrigin(req)) return json(res,403,{error:'مبدأ درخواست معتبر نیست.'});
      try { await googleLogin.signout(req,res); } catch { return json(res,503,{error:'خروج موقتاً ممکن نیست.'}); }
      return json(res,200,{ok:true});
    }
    return json(res,405,{error:'روش درخواست مجاز نیست.'});
  }
  if (pathname === '/api/auth/config' && req.method === 'GET') {
    if (googleLogin) return json(res,200,{configured:true,directGoogle:true,methods:['google'],avatarUploadEnabled:profiles.storageReady,accountAccessEnabled:true});
    const supabaseUrl = String(process.env.SUPABASE_URL || '').replace(/\/+$/, '');
    const anonKey = process.env.SUPABASE_ANON_KEY || process.env.SUPABASE_PUBLISHABLE_KEY || '';
    const configured = Boolean(ACCOUNT_ACCESS_ENABLED && supabaseUrl && anonKey);
    return json(res, 200, {configured, supabaseUrl:configured ? supabaseUrl : null,
      supabaseAnonKey:configured ? anonKey : null, methods:configured ? enabledProviders : [],
      avatarUploadEnabled:configured && profiles.storageReady, accountAccessEnabled:configured});
  }
  if (['/api/auth/me','/api/profile','/api/profile/avatar'].includes(pathname)) {
    if (!ACCOUNT_ACCESS_ENABLED || !profiles) return json(res,503,{error:'ورود کاربران هنوز فعال نشده است.'});
    if (googleLogin && ['PATCH','PUT','POST','DELETE'].includes(req.method) && !googleLogin.validOrigin(req)) return json(res,403,{error:'مبدأ درخواست معتبر نیست.'});
    const user = await getAuthenticatedUser(req);
    if (!user) return json(res,401,{error:'نشست معتبر نیست.'});
    try {
      if (pathname === '/api/auth/me' && req.method === 'GET') {
        const profile=await profiles.ensure(user);
        if(!profile) return json(res,409,{error:'این ایمیل از قبل پروفایل دارد. با روش ورود قبلی وارد شوید.'});
        return json(res,200,{user:{...profile,provider:user.provider,emailVerified:true},isAdmin:false,isOwner:false});
      }
      if(pathname==='/api/profile' && req.method==='PATCH') {
        const body=await readJsonBody(req,res);if(!body)return;
        if(typeof body.username!=='string'||!isUsername(body.username))return json(res,400,{error:'نام کاربری باید ۳ تا ۳۰ حرف انگلیسی، عدد یا زیرخط باشد.'});
        const profile=await profiles.update(user,body.username);
        return profile?json(res,200,{user:profile}):json(res,404,{error:'پروفایل هنوز ساخته نشده است.'});
      }
      if(pathname==='/api/profile/avatar'){
        if(!profiles.storageReady)return json(res,503,{error:'محل ذخیرهٔ عکس هنوز آماده نیست.'});
        if(req.method==='GET'){
          const bytes=await profiles.readAvatar(user);if(!bytes)return json(res,404,{error:'عکسی ثبت نشده است.'});
          res.writeHead(200,{...JSON_HEADERS,'Content-Type':'image/webp','Content-Length':bytes.length});
          return res.end(bytes);
        }
        if(req.method==='PUT'){
          if(header(req,'content-type')!=='image/webp')return json(res,415,{error:'فقط نسخهٔ تأییدشدهٔ WebP پذیرفته می‌شود.'});
          const chunks=[];let total=0;
          for await (const chunk of req){total+=chunk.length;if(total>5000)return json(res,413,{error:'حجم عکس از ۵۰۰۰ بایت بیشتر است.'});chunks.push(chunk);}
          const bytes=Buffer.concat(chunks);
          if(!isWebp(bytes))return json(res,400,{error:'فایل WebP معتبر یا قابل پذیرش نیست.'});
          const profile=await profiles.upload(user,bytes);
          return profile?json(res,200,{user:profile}):json(res,404,{error:'پروفایل هنوز ساخته نشده است.'});
        }
      }
      return json(res,405,{error:'روش درخواست مجاز نیست.'});
    } catch (error) {
      if(error.code==='23505')return json(res,409,{error:'این نام کاربری قبلاً انتخاب شده است.'});
      console.error('Profile operation failed:',error.code||'PROFILE_OPERATION_FAILED');
      return json(res,503,{error:'پروفایل موقتاً در دسترس نیست.'});
    }
  }

  if (pathname.startsWith('/api/admin/')) {
    if (!ADMIN_ACCESS_ENABLED) return json(res, 503, { error: 'پنل مدیریت فعلاً غیرفعال است.' });
    return adminApi(req, res, pathname);
  }
  if (pathname === '/api/publish') return publish(req, res);
  if (pathname === '/api/market') {
    if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET');
      return json(res, 405, { error: 'این مسیر فقط برای خواندن داده و با GET در دسترس است.' });
    }
    let market = state.latest;
    if (sheetsHistoryReader.configured) {
      try {
        // Fetch only timestamp and *_actual_price columns from Google Sheets.
        // Keep free/paid analysis private and preserve the existing n8n publish API.
        market = mergeMarketHistory(market, await sheetsHistoryReader.getHistory());
      } catch (error) {
        console.error('Google Sheets history unavailable:', error.message);
        // A transient Google outage must not interrupt the existing live market feed.
      }
    }
    if (!market) return json(res, 404, { error: 'هنوز اولین داده از n8n دریافت نشده است.', code: 'WAITING_FOR_FIRST_PUSH' });
    return json(res, 200, market);
  }
  return serveStatic(req, res, pathname);
});

await loadState();
server.listen(PORT, '0.0.0.0', () => {
  console.log(`Mahan Market Agent running on 0.0.0.0:${PORT}`);
  console.log(`Persistent data file: ${STATE_FILE}`);
});

function shutdown(signal) {
  console.log(`${signal} received; closing HTTP server.`);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 10_000).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

