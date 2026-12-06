import { sign } from 'node:crypto';

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const SHEETS_SCOPE = 'https://www.googleapis.com/auth/spreadsheets.readonly';
const API_ORIGIN = 'https://sheets.googleapis.com';
const MAX_HISTORY = 500;
const MAX_CURRENCIES = 20;
const MAX_HEADER_COLUMNS = 52;
const CACHE_MS = 10 * 60 * 1000;

function parseServiceAccount(raw) {
  try {
    const account = JSON.parse(raw || '{}');
    if (typeof account.client_email !== 'string' || !account.client_email.endsWith('.gserviceaccount.com')) return null;
    if (typeof account.private_key !== 'string' || !account.private_key.includes('BEGIN PRIVATE KEY')) return null;
    return { email: account.client_email, privateKey: account.private_key };
  } catch { return null; }
}

function a1Column(index) {
  let n = index + 1;
  let name = '';
  while (n > 0) {
    n -= 1;
    name = String.fromCharCode(65 + n % 26) + name;
    n = Math.floor(n / 26);
  }
  return name;
}

function validatedPrice(value) {
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  const normalized = String(value).trim().replace(/[,_\s٬،]/g, '');
  if (!/^\d+(?:\.\d+)?$/.test(normalized)) return null;
  const price = Number(normalized);
  return Number.isFinite(price) && price > 0 ? price : null;
}

function validatedTime(value) {
  if (typeof value === 'number' && Number.isFinite(value)) {
    // Google Sheets date cells return days since 1899-12-30 with UNFORMATTED_VALUE.
    if (value >= 35000 && value <= 90000) return new Date(Math.round((value - 25569) * 86400000)).toISOString();
    if (value >= 1e12 && value < 4e12) return new Date(value).toISOString();
    return null;
  }
  if (typeof value !== 'string' || !value.trim()) return null;
  const timestamp = Date.parse(value.trim());
  return Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : null;
}

function safeHeader(value) {
  return String(value ?? '').replace(/^\uFEFF/, '').trim().toLowerCase().replace(/[\s-]+/g, '_');
}

function sanitizeHistory(points) {
  const clean = [];
  const seen = new Set();
  for (const point of points || []) {
    if (!point || typeof point !== 'object') continue;
    const time = validatedTime(String(point.time ?? point.timestamp ?? ''));
    const price = validatedPrice(point.price ?? point.value);
    if (!time || price === null) continue;
    const key = time + ':' + price;
    if (!seen.has(key)) {
      clean.push({ time, price });
      seen.add(key);
    }
  }
  return clean.sort((a, b) => Date.parse(a.time) - Date.parse(b.time)).slice(-MAX_HISTORY);
}

export function mergeMarketHistory(latest, historyBySymbol) {
  const symbols = Object.keys(historyBySymbol || {}).filter(symbol =>
    /^[A-Z0-9]{2,12}$/.test(symbol) && Array.isArray(historyBySymbol[symbol]));
  if (!symbols.length) return latest;
  const originalAssets = Array.isArray(latest?.assets) ? latest.assets : [];
  const bySymbol = new Map(originalAssets
    .filter(asset => asset && typeof asset === 'object')
    .map(asset => [String(asset.symbol ?? asset.code ?? '').toUpperCase(), asset]));
  let sheetDollar = null;
  for (const symbol of symbols) {
    const historicalPoints = sanitizeHistory(historyBySymbol[symbol]);
    if (!historicalPoints.length) continue;
    const old = bySymbol.get(symbol);
    const history = sanitizeHistory([
      ...historicalPoints,
      ...(Array.isArray(old?.history) ? old.history : [])
    ]);
    const last = historicalPoints.at(-1);
    const previous = historicalPoints.at(-2);
    // Forecasts stay separate from the observed-price series and from accuracy scoring.
    const lastRow = historyBySymbol[symbol].findLast(point => point.time === last.time && point.price === last.price);
    const sheetForecast = validatedPrice(lastRow?.predicted_price);
    const publishedTime = validatedTime(latest?.generated_at ?? latest?.received_at);
    const applicable = sheetForecast !== null && (!latest || (publishedTime && last.time >= publishedTime));
    const existingForecast = validatedPrice(old?.predicted_price ?? (symbol === 'USD' ? latest?.dollar?.predicted_price : null));
    const extra = applicable && existingForecast === null ? {
      predicted_price: sheetForecast,
      prediction_source: 'google_sheets',
      prediction_timeframe: 'ثبت‌شده در شیت (تأییدنشده)'
    } : {};
    if (symbol === 'USD' && Object.hasOwn(extra, 'predicted_price')) {
      sheetDollar = { previous_price: previous?.price ?? null, actual_price: last.price, ...extra };
    }
    if (old) {
      const current = validatedPrice(old.actual_price ?? old.current_price ?? old.price);
      const comparablePrevious = current === null || current === last.price ? previous?.price : null;
      bySymbol.set(symbol, { ...old, ...extra, history, history_source: 'google_sheets',
        ...(current === null ? { actual_price: last.price } : {}),
        ...(old.previous_price == null && comparablePrevious != null ? { previous_price: comparablePrevious } : {}) });
    } else {
      bySymbol.set(symbol, {
        symbol, name: symbol === 'USD' ? 'دلار آمریکا' : symbol,
        price: last.price, actual_price: last.price, previous_price: previous?.price ?? null, ...extra, unit: 'ریال', history, history_source: 'google_sheets'
      });
    }
  }
  const assets = [...bySymbol.values()];
  if (!assets.length) return latest;
  if (latest) return { ...latest, assets, ...(sheetDollar ? { dollar: { ...sheetDollar, ...latest.dollar, predicted_price: sheetDollar.predicted_price, prediction_source: sheetDollar.prediction_source, prediction_timeframe: sheetDollar.prediction_timeframe } } : {}) };
  const allTimes = assets.flatMap(asset => asset.history?.map(point => point.time) || []).sort();
  return {
    generated_at: allTimes.at(-1) || new Date().toISOString(),
    assets, ...(sheetDollar ? { dollar: sheetDollar } : {}), news: [], analysis: '', sources: {}
  };
}

export function createSheetsHistoryReader({
  spreadsheetId = process.env.GOOGLE_SHEETS_SPREADSHEET_ID,
  sheetName = process.env.GOOGLE_SHEETS_SHEET_NAME || 'Market History',
  serviceAccountJson = process.env.GOOGLE_SHEETS_SERVICE_ACCOUNT_JSON,
  fetchImpl = fetch,
  now = () => Date.now(),
  cacheMs = CACHE_MS
} = {}) {
  const account = parseServiceAccount(serviceAccountJson);
  const configured = Boolean(account && /^[a-zA-Z0-9_-]{20,200}$/.test(spreadsheetId || '')
    && typeof sheetName === 'string' && sheetName.length > 0 && sheetName.length <= 100);
  let cachedHistory = null;
  let cacheUntil = 0;
  let inFlight = null;
  let accessToken = null;
  let tokenUntil = 0;
  const quotedTab = "'" + String(sheetName).replace(/'/g, "''") + "'";

  async function token() {
    if (accessToken && now() < tokenUntil) return accessToken;
    const nowSeconds = Math.floor(now() / 1000);
    const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
    const claims = Buffer.from(JSON.stringify({
      iss: account.email, scope: SHEETS_SCOPE, aud: TOKEN_URL,
      iat: nowSeconds, exp: nowSeconds + 3000
    })).toString('base64url');
    const unsigned = header + '.' + claims;
    const signature = sign('RSA-SHA256', Buffer.from(unsigned), account.privateKey).toString('base64url');
    const form = new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: unsigned + '.' + signature
    });
    const response = await fetchImpl(TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form.toString(), signal: AbortSignal.timeout(10000)
    });
    if (!response.ok) throw new Error('Google OAuth returned HTTP ' + response.status);
    const body = await response.json();
    if (!body || typeof body.access_token !== 'string' || !body.access_token) throw new Error('Google OAuth token was not returned');
    accessToken = body.access_token;
    tokenUntil = now() + Math.max(60, Number(body.expires_in) || 3600) * 1000 - 60_000;
    return accessToken;
  }

  async function sheetsJson(url, bearer) {
    const response = await fetchImpl(url, {
      method: 'GET',
      headers: { Authorization: 'Bearer ' + bearer, Accept: 'application/json' },
      signal: AbortSignal.timeout(10000)
    });
    if (!response.ok) throw new Error('Google Sheets returned HTTP ' + response.status);
    return response.json();
  }

  async function loadHistory() {
    const bearer = await token();
    const base = API_ORIGIN + '/v4/spreadsheets/' + encodeURIComponent(spreadsheetId);
    const headerRange = quotedTab + '!A1:AZ1';
    const headerUrl = base + '/values/' + encodeURIComponent(headerRange) + '?valueRenderOption=FORMATTED_VALUE';
    const headerResponse = await sheetsJson(headerUrl, bearer);
    const columns = Array.isArray(headerResponse.values?.[0]) ? headerResponse.values[0] : [];
    const normalizedHeaders = columns.slice(0, MAX_HEADER_COLUMNS).map(safeHeader);
    const timestamp = ['observed_at', 'timestamp', 'recorded_at', 'time', 'datetime', 'date', 'generated_at'].map(name =>
      normalizedHeaders.indexOf(name)).find(index => index >= 0);
    if (timestamp === undefined) throw new Error('Google Sheet has no supported observation date column');
    const seenSymbols = new Set();
    const currencyColumns = normalizedHeaders.flatMap((header, i) => {
      const match = /^([a-z0-9]{2,12})_actual_price$/.exec(header) ||
        /^actual_([a-z0-9]{2,12})(?:_price)?$/.exec(header);
      const symbol = match ? (match[1] === 'dollar' ? 'USD' : match[1].toUpperCase()) : ['dollar_actual','dollar_price','قیمت_فعلی_دلار'].includes(header) ? 'USD' : null;
      if (!symbol || seenSymbols.has(symbol)) return [];
      seenSymbols.add(symbol);
      const aliases = [symbol.toLowerCase() + '_predicted_price', 'predicted_' + symbol.toLowerCase() + '_price'];
      if (symbol === 'USD') aliases.push('predicted_dollar', 'dollar_predicted');
      const predictionIndex = aliases.map(name => normalizedHeaders.indexOf(name)).find(index => index >= 0);
      return [{ symbol, column: a1Column(i), predictionColumn: predictionIndex === undefined ? null : a1Column(predictionIndex) }];
    }).slice(0, MAX_CURRENCIES);
    if (!currencyColumns.length) throw new Error('Google Sheet has no actual price columns');
    const timeColumn = a1Column(timestamp);
    const ranges = [quotedTab + '!' + timeColumn + '2:' + timeColumn, ...currencyColumns.map(x => quotedTab + '!' + x.column + '2:' + x.column)];
    const predictionRanges = new Map();
    for (const { symbol, predictionColumn } of currencyColumns) {
      if (!predictionColumn) continue;
      predictionRanges.set(symbol, ranges.length);
      ranges.push(quotedTab + '!' + predictionColumn + '2:' + predictionColumn);
    }
    const params = new URLSearchParams({ valueRenderOption: 'UNFORMATTED_VALUE', dateTimeRenderOption: 'SERIAL_NUMBER', majorDimension: 'ROWS' });
    for (const range of ranges) params.append('ranges', range);
    const response = await sheetsJson(base + '/values:batchGet?' + params.toString(), bearer);
    const valueRanges = response.valueRanges;
    if (!Array.isArray(valueRanges) || valueRanges.length !== ranges.length) throw new Error('Incomplete Google Sheets response');
    const times = valueRanges[0].values || [];
    const history = {};
    for (const [i, { symbol }] of currencyColumns.entries()) {
      const prices = valueRanges[i + 1].values || [];
      const predictions = valueRanges[predictionRanges.get(symbol)]?.values || [];
      const points = [];
      for (let row = 0; row < times.length; row += 1) {
        const time = validatedTime(times[row]?.[0]);
        const price = validatedPrice(prices[row]?.[0]);
        if (time && price !== null) points.push({ time, price, predicted_price: validatedPrice(predictions[row]?.[0]) });
      }
      if (points.length) history[symbol] = points.sort((a, b) => Date.parse(a.time) - Date.parse(b.time)).slice(-MAX_HISTORY);
    }
    return history;
  }

  async function getHistory() {
    if (!configured) return null;
    if (cachedHistory && now() < cacheUntil) return cachedHistory;
    if (inFlight) return inFlight;
    inFlight = loadHistory().then(history => {
      cachedHistory = history;
      cacheUntil = now() + cacheMs;
      return history;
    }).catch(error => {
      if (cachedHistory) return cachedHistory;
      throw error;
    }).finally(() => { inFlight = null; });
    return inFlight;
  }

  return { configured, getHistory };
}
