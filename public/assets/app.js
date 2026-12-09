(() => {
  "use strict";
  const $ = (s) => document.querySelector(s);
  const state = { payload: null, chart: null, selectedAsset: null, authClient: null, authConfigured: false, currentUser: null, isAdmin: false, isOwner: false, otpTarget: null, workflowEnabled: null };

  const themeSettings = { mode: "dark", color: "#00ffc4" };
  const themeStorageKey = "mahan-market-agent-theme";
  function normalizeHexColor(value) {
    const raw = String(value ?? "").trim();
    if (!/^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(raw)) return "";
    return raw.length === 4 ? "#" + [...raw.slice(1)].map(ch => ch + ch).join("").toLowerCase() : raw.toLowerCase();
  }
  function hexToRgba(hex, alpha = 0.12) {
    const color = normalizeHexColor(hex) || "#00ffc4";
    const number = Number.parseInt(color.slice(1), 16);
    const red = (number >> 16) & 255, green = (number >> 8) & 255, blue = number & 255;
    return `rgba(${red},${green},${blue},${alpha})`;
  }
  function setThemeMessage(message, kind = "") {
    const node = $("#theme-settings-message");
    if (!node) return;
    node.textContent = message;
    node.dataset.kind = kind;
  }
  function applyThemeSettings(persist = true) {
    document.body.dataset.themeMode = themeSettings.mode;
    const root = document.documentElement;
    root.style.setProperty("--cyan", themeSettings.color);
    root.style.setProperty("--blue", `color-mix(in srgb, ${themeSettings.color} 76%, white)`);
    root.style.setProperty("--theme-accent", themeSettings.color);
    const isLight = themeSettings.mode === "light";
    document.querySelectorAll("[data-theme-mode-choice]").forEach(button => {
      const selected = button.dataset.themeModeChoice === themeSettings.mode;
      button.setAttribute("aria-pressed", String(selected));
    });
    const title = $("#theme-mode-title");
    const description = $("#theme-mode-description");
    const badge = $("#theme-mode-badge");
    if (title) title.textContent = isLight ? "حالت روشن" : "حالت تاریک";
    if (description) description.textContent = isLight ? "پس‌زمینهٔ روشن برای محیط‌های پرنور" : "پس‌زمینهٔ تیره برای استفاده در محیط کم‌نور";
    if (badge) badge.textContent = isLight ? "حالت روشن" : "حالت تاریک";
    const input = $("#custom-theme-color");
    if (input) input.value = themeSettings.color.toUpperCase();
    const preview = $("#custom-color-preview");
    if (preview) preview.style.backgroundColor = themeSettings.color;
    document.querySelectorAll("[data-theme-color]").forEach(button => {
      const active = normalizeHexColor(button.dataset.themeColor) === themeSettings.color;
      button.classList.toggle("active", active);
      button.setAttribute("aria-pressed", String(active));
    });
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) metaTheme.content = isLight ? "#f4f8fb" : "#07111b";
    if (persist) {
      try { localStorage.setItem(themeStorageKey, JSON.stringify(themeSettings)); } catch (error) { console.warn("Theme preferences could not be saved:", error); }
    }
    if (state.payload && state.selectedAsset !== null && state.selectedAsset !== "") {
      const index = Number(state.selectedAsset);
      if (Number.isInteger(index)) renderChart(state.payload.assets?.[index] || null);
    }
  }
  function initializeThemeSettings() {
    try {
      const saved = JSON.parse(localStorage.getItem(themeStorageKey) || "{}");
      themeSettings.mode = saved.mode === "light" ? "light" : "dark";
      themeSettings.color = normalizeHexColor(saved.color) || "#00ffc4";
    } catch (_) {
      themeSettings.mode = "dark";
      themeSettings.color = "#00ffc4";
    }
    applyThemeSettings(false);
    document.querySelectorAll("[data-theme-mode-choice]").forEach(button => button.addEventListener("click", event => {
      themeSettings.mode = event.currentTarget.dataset.themeModeChoice === "light" ? "light" : "dark";
      applyThemeSettings();
      setThemeMessage(themeSettings.mode === "light" ? "حالت روشن فعال شد." : "حالت تاریک فعال شد.");
    }));
    document.querySelectorAll("[data-theme-color]").forEach(button => button.addEventListener("click", () => {
      themeSettings.color = normalizeHexColor(button.dataset.themeColor) || "#00ffc4";
      applyThemeSettings();
      setThemeMessage("رنگ اصلی سایت تغییر کرد.");
    }));
    $("#custom-theme-color")?.addEventListener("input", event => {
      const color = normalizeHexColor(event.currentTarget.value);
      const preview = $("#custom-color-preview");
      if (preview) {
        preview.style.backgroundColor = color || "transparent";
        preview.classList.toggle("invalid", !color);
      }
    });
    $("#theme-color-apply")?.addEventListener("click", () => {
      const color = normalizeHexColor($("#custom-theme-color")?.value);
      if (!color) {
        setThemeMessage("کد رنگ معتبر نیست. نمونهٔ درست: #00FFC4", "error");
        $("#custom-theme-color")?.focus();
        return;
      }
      themeSettings.color = color;
      applyThemeSettings();
      setThemeMessage("رنگ سفارشی با موفقیت اعمال شد.");
    });
  }
  const money = (value) => {
    if (value === null || value === undefined || value === "") return "—";
    const n = Number(String(value).replaceAll(",", ""));
    return Number.isFinite(n) ? new Intl.NumberFormat("fa-IR", {maximumFractionDigits: 4}).format(n) : String(value);
  };
  const safeText = (value, fallback = "—") => value === null || value === undefined || value === "" ? fallback : String(value);
  const pick = (obj, keys, fallback = null) => {
    for (const key of keys) if (obj && obj[key] !== undefined && obj[key] !== null) return obj[key];
    return fallback;
  };
  function normalize(raw) {
    // Contract پیشنهادی API: {generated_at, assets:[...], news:[...], analysis, sources}
    // این بخش چند نام فیلد رایج را می‌پذیرد؛ تحلیل در مرورگر انجام نمی‌شود.
    const data = raw?.data && !Array.isArray(raw.data) ? {...raw, ...raw.data} : raw || {};
    let assets = pick(data, ["assets", "currencies", "prices"], []);
    if (!Array.isArray(assets)) {
      const p = assets || {};
      assets = Object.entries(p).map(([symbol, value]) => typeof value === "object" ? {symbol, ...value} : {symbol, price:value});
    }
    const dollar = data.dollar && typeof data.dollar === "object" ? data.dollar : null;
    const usdNames = /^(USD|DOLLAR|US DOLLAR|دلار آمریکا|دلار آزاد)$/i;
    const isUsd = (symbol, name) => usdNames.test(symbol) || usdNames.test(name);
    assets = assets.filter(a => a && typeof a === "object").map(a => {
      const symbol = safeText(pick(a, ["symbol", "slug", "code", "id"]), "—");
      const label = safeText(pick(a, ["name_fa", "name", "title", "label"]), symbol);
      const isDollar = isUsd(symbol, label) && !["USDT", "USDC"].includes(symbol.toUpperCase());
      const fallback = isDollar ? dollar : null;
      const price = pick(a, ["actual_price", "current_price", "price", "value", "last", "last_price"], fallback?.actual_price);
      return {
        symbol,
        name: isDollar && !/[\u0600-\u06ff]/.test(label) ? "دلار آمریکا" : label,
        price,
        past: pick(a, ["previous_price", "past_price"], fallback?.previous_price),
        predicted: Object.hasOwn(a, "predicted_price") ? a.predicted_price : (a.forecast_price ?? fallback?.predicted_price),
        timeframe: pick(a, ["target_at", "prediction_timeframe"], fallback?.target_at ?? fallback?.prediction_timeframe),
        priority: pick(a, ["impact_priority", "priority", "market_impact"], fallback?.impact_priority),
        unit: safeText(pick(a, ["unit", "currency_unit"]), ""),
        change: pick(a, ["change_percent", "change", "percent_change", "changePercentage"]),
        history: Array.isArray(a.history) ? a.history : Array.isArray(a.spark) ? a.spark : []
      };
    });
    if (dollar && !assets.some(a => isUsd(a.symbol, a.name)) && [dollar.previous_price, dollar.actual_price, dollar.predicted_price].some(v => v != null)) {
      assets.push({symbol:"USD", name:"دلار آمریکا", price:dollar.actual_price, past:dollar.previous_price,
        predicted:dollar.predicted_price, priority:dollar.impact_priority, timeframe:dollar.target_at ?? dollar.prediction_timeframe, history:[]});
    }
    let forecasts = pick(data, ["forecasts", "predictions", "forecast", "price_predictions"], []);
    if (!Array.isArray(forecasts)) forecasts = [];
    forecasts = forecasts.filter(f => f && typeof f === "object").map(f => ({
      symbol: safeText(pick(f, ["symbol", "asset", "code"]), ""),
      name: safeText(pick(f, ["name", "asset_name", "title", "symbol", "asset"]), "—"),
      past: pick(f, ["past_price", "previous_price", "price_past", "price_before"]),
      current: pick(f, ["actual_price", "current_price", "price", "latest_price"]),
      predicted: pick(f, ["predicted_price", "forecast_price", "price_prediction", "target_price"]),
      priority: pick(f, ["impact_priority", "priority", "market_impact", "impact", "importance"])
    }));
    let news = pick(data, ["news", "articles", "latest_news"], []);
    if (!Array.isArray(news)) news = [];
    news = news.map(n => ({
      title: safeText(pick(n, ["title_fa", "title", "headline"]), "خبر بدون عنوان"),
      url: pick(n, ["url", "link"]),
      source: safeText(pick(n, ["source", "publisher"]), "منبع نامشخص"),
      published_at: pick(n, ["published_at", "publishedAt", "published", "time_published"]),
      description: pick(n, ["summary_fa", "description_fa", "description", "summary", "snippet"])
    }));
    let analysis = pick(data, ["analysis", "output", "report", "ai_analysis"], "");
    if (analysis && typeof analysis === "object") analysis = pick(analysis, ["output", "text", "content"], JSON.stringify(analysis, null, 2));
    // Extract structured analysis data (confidence, scenarios).
    let analysisData = data.analysis_data && typeof data.analysis_data === "object" ? data.analysis_data : null;
    // Fallback: if analysis is an object with confidence_percent or scenarios, use it directly.
    if (!analysisData && data.analysis && typeof data.analysis === "object" && (data.analysis.confidence_percent !== undefined || data.analysis.scenarios)) {
      analysisData = data.analysis;
    }
    return {
      generated_at: pick(data, ["generated_at", "updated_at", "timestamp"]),
      received_at: pick(data, ["server_received_at", "received_at"]),
      assets, forecasts, news, analysis: String(analysis || ""), sources: data.sources || data.source_status || {},
      dollar, analysisData,
      predictionAccuracy: data.prediction_accuracy && typeof data.prediction_accuracy === "object" ? data.prediction_accuracy : null
    };
  }
  function marketTableRows(data) {
    const key = row => /^(USD|DOLLAR|US DOLLAR|دلار آمریکا|دلار آزاد)$/i.test(row.symbol || row.name)
      ? "USD" : (row.symbol || row.name).trim().toUpperCase();
    const rows = new Map(data.forecasts.map(row => [key(row), row]));
    for (const asset of data.assets) {
      const id = key(asset);
      const legacy = rows.get(id);
      rows.set(id, {name:asset.name, past:asset.past ?? legacy?.past,
        current:asset.price ?? legacy?.current, predicted:asset.predicted !== undefined ? asset.predicted : (legacy?.predicted ?? null),
        priority:asset.priority ?? legacy?.priority});
    }
    const rank = v => Number.isInteger(Number(v)) && Number(v) > 0 ? Number(v) : Infinity;
    return [...rows.values()].sort((a,b) => rank(a.priority) - rank(b.priority));
  }
  function dateText(value) {
    if (!value) return "زمان نامشخص";
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? String(value) : d.toLocaleString("fa-IR");
  }
  function observedPriceText(value) {
    if (!value) return "تاریخ مشاهدهٔ قیمت مشخص نیست";
    const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(String(value));
    const time = new Date(dateOnly ? String(value) + "T00:00:00Z" : value);
    if (!Number.isFinite(time.getTime())) return "تاریخ مشاهدهٔ قیمت مشخص نیست";
    const opts = dateOnly ? {dateStyle:"medium",timeZone:"UTC"} : {dateStyle:"medium",timeStyle:"short"};
    return "مشاهدهٔ قیمت: " + new Intl.DateTimeFormat("fa-IR",opts).format(time);
  }
  function changeClass(v) {
    const n = Number(v);
    return !Number.isFinite(n) || n === 0 ? "neutral" : n > 0 ? "positive" : "negative";
  }
  function changeText(v) {
    if (v === null || v === undefined || v === "") return "بدون داده تغییر";
    const n = Number(v);
    return Number.isFinite(n) ? `${n > 0 ? "+" : ""}${new Intl.NumberFormat("fa-IR",{maximumFractionDigits:2}).format(n)}٪` : String(v);
  }
  function assetRow(a) {
    return `<div class="asset-row"><div><div class="asset-name">${escapeHtml(a.name)}</div><span class="asset-symbol">${escapeHtml(a.symbol)}</span></div><div><div class="asset-price">${escapeHtml(money(a.price))} ${escapeHtml(a.unit)}</div><div class="asset-change ${changeClass(a.change)}">${escapeHtml(changeText(a.change))}</div></div></div>`;
  }
  function escapeHtml(value) {
    return String(value ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
  }
  function renderNews(items, limit = Infinity) {
    const subset = items.slice(0, limit);
    if (!subset.length) return '<div class="empty-state">خبری از API دریافت نشده است.</div>';
    return subset.map(n => `<article class="news-item"><a ${n.url ? `href="${escapeHtml(n.url)}" target="_blank" rel="noopener noreferrer"` : ""}>${escapeHtml(n.title)}</a>${n.description ? `<div class="news-meta">${escapeHtml(n.description)}</div>` : ""}<div class="news-meta"><span>${escapeHtml(n.source)}</span><span>${escapeHtml(dateText(n.published_at))}</span></div></article>`).join("");
  }
  function renderAssets(assets) {
    if (!assets.length) return '<div class="empty-state">دارایی‌ای از API دریافت نشده است.</div>';
    return assets.map(assetRow).join("");
  }
  let viewportAsset = null;
  function enableChartPan(viewport) {
    if (viewport.dataset.panReady) return;
    viewport.dataset.panReady = "true";
    let drag = null;
    viewport.addEventListener("pointerdown", e => {
      if (e.pointerType !== "mouse" || e.button !== 0 || !e.target.closest("canvas") ||
          viewport.scrollWidth <= viewport.clientWidth) return;
      drag = {id:e.pointerId, x:e.clientX, left:viewport.scrollLeft, active:false};
    });
    viewport.addEventListener("pointermove", e => {
      if (!drag || drag.id !== e.pointerId) return;
      if (!(e.buttons & 1)) { end(e); return; }
      const dx = e.clientX - drag.x;
      if (!drag.active && Math.abs(dx) < 4) return;
      if (!drag.active) {
        drag.active = true;
        viewport.setPointerCapture(e.pointerId);
        viewport.classList.add("is-dragging");
      }
      viewport.scrollLeft = drag.left - dx;
    });
    const end = e => {
      if (!drag || drag.id !== e.pointerId) return;
      drag = null;
      viewport.classList.remove("is-dragging");
      if (viewport.hasPointerCapture(e.pointerId)) viewport.releasePointerCapture(e.pointerId);
    };
    viewport.addEventListener("pointerup", end);
    viewport.addEventListener("pointercancel", end);
    viewport.addEventListener("lostpointercapture", end);
    viewport.addEventListener("pointerleave", e => { if (!drag?.active) end(e); });
  }
  function chartPlotWidth(pointCount) {
    return 160 + Math.max(0, pointCount - 1) * 10;
  }
  function renderChart(asset) {
    const canvas = $("#price-chart");
    const empty = $("#chart-empty");
    const viewport = $("#chart-viewport");
    const stage = $("#chart-stage");
    const help = $("#chart-pan-help");
    const sameAsset = viewportAsset === (asset?.symbol ?? null);
    const previousLeft = sameAsset ? viewport.scrollLeft : 0;
    viewportAsset = asset?.symbol ?? null;
    enableChartPan(viewport);
    $("#chart-subtitle").textContent = asset ? "قیمت‌های ثبت‌شده برای دارایی انتخابی" : "برای دیدن تاریخچه، یک دارایی انتخاب کنید";
    if (state.chart) { state.chart.destroy(); state.chart = null; }
    const points = asset?.history || [];
    const parsed = points.map((p, i) => typeof p === "number" ? {label:String(i + 1), value:p} :
      Array.isArray(p) ? {label:String(p[0] ?? i + 1), value:Number(p[1])} :
      {label:String(p.time ?? p.timestamp ?? p.date ?? i + 1), value:Number(p.price ?? p.value)}).filter(p => Number.isFinite(p.value));
    const guess = asset?.predicted == null || asset.predicted === "" ? null : Number(String(asset.predicted).replaceAll(",", ""));
    const actual = asset?.price == null || asset.price === "" ? null : Number(String(asset.price).replaceAll(",", ""));
    if (Number.isFinite(actual) && parsed.at(-1)?.value !== actual) parsed.push({label:"قیمت فعلی", value:actual});
    const canForecast = Number.isFinite(guess) && parsed.length > 0;
    if (!asset || (parsed.length < 2 && !canForecast) || typeof Chart === "undefined") {
      viewport.classList.add("hidden"); help.classList.add("hidden"); empty.classList.remove("hidden"); return;
    }
    viewport.classList.remove("hidden"); empty.classList.add("hidden");
    const labels = parsed.map(p => p.label);
    const actualValues = parsed.map(p => p.value);
    const datasets = [{label:"قیمت واقعی", data:actualValues, borderColor:themeSettings.color,
      backgroundColor:hexToRgba(themeSettings.color,0.12), fill:true, tension:.3, pointRadius:2, borderWidth:2}];
    if (canForecast) {
      labels.push(asset.timeframe ? `پیش‌بینی (${asset.timeframe})` : "پیش‌بینی");
      datasets.push({label:"برآورد غیرقطعی", data:[...actualValues.slice(0,-1).map(() => null), actualValues.at(-1), guess],
        borderColor:"#f6a844", borderDash:[6,5], fill:false, pointRadius:3, borderWidth:2});
      actualValues.push(null);
    }
    const minPlotWidth = chartPlotWidth(labels.length);
    stage.style.minWidth = minPlotWidth + "px";
    viewport.scrollLeft = previousLeft;
    help.classList.toggle("hidden", viewport.scrollWidth <= viewport.clientWidth);
    const chartStyle = getComputedStyle(canvas);
    const family = chartStyle.getPropertyValue("--market-label-font").trim() || 'Vazirmatn, Tahoma, sans-serif';
    const ink = chartStyle.getPropertyValue("--muted").trim() || "#8299a8";
    const compact = viewport.clientWidth < 480;
    const tickLimit = Math.max(compact ? 4 : 6, Math.min(20, Math.floor(stage.clientWidth / 140)));
    const ticks = {family, size:compact ? 11 : 12, weight:"500"};
    const emphasis = {family, size:compact ? 11 : 12, weight:"700"};
    const formatDateTick = new Intl.DateTimeFormat("fa-IR",{month:"numeric",day:"numeric",hour:"2-digit",minute:"2-digit"});
    const formatTickNumber = new Intl.NumberFormat("fa-IR",{maximumFractionDigits:2});
    const chart = new Chart(canvas, { type:"line", data:{labels,datasets},
      options:{responsive:true,maintainAspectRatio:false,font:ticks,onResize(){help.classList.toggle("hidden", viewport.scrollWidth <= viewport.clientWidth);},plugins:{
          legend:{display:true,rtl:true,labels:{font:emphasis,color:ink,usePointStyle:true,boxWidth:8}},
          tooltip:{rtl:true,textDirection:"rtl",titleFont:emphasis,bodyFont:ticks}
        }, scales:{
          x:{ticks:{color:ink,font:ticks,maxTicksLimit:tickLimit,callback(index) {
            const label = this.getLabelForValue(index);
            if (!/^\d{4}-\d{2}-\d{2}T/.test(label)) return /^پیش‌بینی/.test(label) ? "پیش‌بینی" : label;
            const d = new Date(label);
            return Number.isFinite(d.getTime()) ? formatDateTick.format(d) : label;
          }}},
          y:{ticks:{color:ink,font:ticks,callback:value=>formatTickNumber.format(value)}}
        }} });
    state.chart = chart;
    if (document.fonts && !document.fonts.check("700 12px Vazirmatn", "روند قیمت")) {
      document.fonts.load("700 12px Vazirmatn", "روند قیمت").then(() => {
        if (state.chart === chart) chart.update("none");
      }).catch(() => {});
    }
  }
  function render(raw) {
    const d = normalize(raw); state.payload = d;
    $("#connection-label").textContent = "نمایش داده‌های بازار";
    $(".status-dot").style.background = "var(--cyan)";
    $("#last-updated").textContent = "آخرین به‌روزرسانی: " + dateText(d.generated_at);
    $("#asset-count").textContent = money(d.assets.length);
    $("#news-count").textContent = money(d.news.length);
    $("#data-age").textContent = d.received_at ? dateText(d.received_at) : "—";
    const tableRows = marketTableRows(d);
    $("#forecast-table").innerHTML = tableRows.length ? `<table><thead><tr><th>اسم</th><th>قیمت گذشته</th><th>قیمت فعلی</th><th>قیمت پیش‌بینی‌شده</th><th title="رتبه بین ارزهای پوشش‌داده‌شده، نه رتبه جهانی">اولویت تأثیر در بازار</th></tr></thead><tbody>${tableRows.map(f=>`<tr><td>${escapeHtml(f.name)}</td><td>${escapeHtml(f.past == null || f.past === "" ? "داده موجود نیست" : money(f.past))}</td><td>${escapeHtml(f.current == null || f.current === "" ? "داده موجود نیست" : money(f.current))}</td><td>${escapeHtml(f.predicted == null || f.predicted === "" ? "داده موجود نیست" : money(f.predicted))}</td><td>${escapeHtml(f.priority == null || f.priority === "" ? "رتبه اعلام نشده" : money(f.priority))}</td></tr>`).join("")}</tbody></table>` : '<div class="empty-state">هنوز اطلاعات قیمت یا پیش‌بینی از n8n دریافت نشده است.</div>';
    $("#latest-news").innerHTML = renderNews(d.news, 4);
    $("#all-news").innerHTML = renderNews(d.news);
    $("#analysis-output").textContent = d.analysis || "تحلیلی در پاسخ API وجود ندارد. فیلد analysis یا output را به پاسخ اضافه کنید.";
    $("#analysis-output").classList.toggle("empty-state", !d.analysis);
    $("#analysis-time").textContent = dateText(d.generated_at);
    const sources = Object.entries(d.sources);
    $("#sources-list").innerHTML = sources.length ? sources.map(([k,v])=>`<span class="source-chip">${escapeHtml(k)}: ${escapeHtml(typeof v === "boolean" ? (v ? "فعال" : "غیرفعال") : typeof v === "object" ? JSON.stringify(v) : v)}</span>`).join("") : "اطلاعات منبع در دسترس نیست.";
    const select = $("#chart-asset");
    const previous = state.selectedAsset;
    select.innerHTML = '<option value="">انتخاب دارایی</option>' + d.assets.map((a,i)=>`<option value="${i}">${escapeHtml(a.name)} (${escapeHtml(a.symbol)})</option>`).join("");
    const selectedIndex = previous === "" ? "" : previous !== null && Number(previous) < d.assets.length ? previous : (d.assets.length ? "0" : "");
    select.value = selectedIndex;
    state.selectedAsset = selectedIndex;
    renderChart(selectedIndex !== "" ? d.assets[Number(selectedIndex)] : null);
    $("#error-banner").classList.add("hidden");
    $("#demo-banner").classList.toggle("hidden", Boolean(d.generated_at || d.assets.length || d.news.length || d.analysis));

    // ── Render Dollar Prediction Detail ──
    const predPanel = $("#prediction-detail-panel");
    const dollar = d.dollar;
    if (dollar && (dollar.actual_price != null || dollar.predicted_price != null)) {
      predPanel.classList.remove("hidden");
      $("#pred-actual-price").textContent = dollar.actual_price != null ? money(dollar.actual_price) : "—";
      $("#pred-observed-at").textContent = observedPriceText(dollar.observed_at ?? dollar.actual_observed_at);
      $("#pred-predicted-price").textContent = dollar.predicted_price != null ? money(dollar.predicted_price) : "—";
      $("#pred-timeframe").textContent = safeText(dollar.prediction_timeframe, "مشخص نشده");
      $("#pred-timeframe-badge").classList.toggle("sheet-forecast-badge", dollar.prediction_source === "google_sheets");
      $("#pred-main-reason").textContent = safeText(dollar.main_reason, "دلیلی ارائه نشده");
      const deltaPill = $("#pred-delta-pill");
      const actualNum = Number(dollar.actual_price);
      const predNum = Number(dollar.predicted_price);
      if (dollar.actual_price != null && dollar.predicted_price != null && Number.isFinite(actualNum) && Number.isFinite(predNum) && actualNum > 0) {
        const pct = ((predNum - actualNum) / actualNum) * 100;
        deltaPill.textContent = `${pct > 0 ? "+" : ""}${new Intl.NumberFormat("fa-IR", { maximumFractionDigits: 2 }).format(pct)}٪`;
        deltaPill.className = `prediction-delta-pill ${pct > 0 ? "positive" : pct < 0 ? "negative" : "neutral"}`;
      } else {
        deltaPill.textContent = "—";
        deltaPill.className = "prediction-delta-pill neutral";
      }
    } else {
      predPanel.classList.add("hidden");
    }

    // ── Render Confidence Bar ──
    const confPanel = $("#confidence-panel");
    const ad = d.analysisData;
    if (ad && ad.confidence_percent != null) {
      confPanel.classList.remove("hidden");
      const conf = Math.max(0, Math.min(100, Number(ad.confidence_percent) || 0));
      $("#confidence-bar-fill").style.width = conf + "%";
      $("#confidence-progressbar")?.setAttribute("aria-valuenow", String(conf));
      $("#confidence-value").textContent = new Intl.NumberFormat("fa-IR").format(conf) + "٪";
    } else {
      confPanel.classList.add("hidden");
    }

    // ── Render Scenario Cards ──
    const scenPanel = $("#scenarios-panel");
    if (ad && ad.scenarios) {
      scenPanel.classList.remove("hidden");
      const sc = ad.scenarios;
      const bullProb = Math.max(0, Number(sc.bullish?.probability) || 0);
      const neutProb = Math.max(0, Number(sc.neutral?.probability) || 0);
      const bearProb = Math.max(0, Number(sc.bearish?.probability) || 0);
      const totalProb = bullProb + neutProb + bearProb || 1;
      $("#mix-bullish").style.width = ((bullProb / totalProb) * 100).toFixed(1) + "%";
      $("#mix-neutral").style.width = ((neutProb / totalProb) * 100).toFixed(1) + "%";
      $("#mix-bearish").style.width = ((bearProb / totalProb) * 100).toFixed(1) + "%";
      // Bullish
      const bull = sc.bullish || {};
      $("#prob-bullish-fill").style.width = Math.min(100, bullProb) + "%";
      $("#prob-bullish-text").textContent = bull.probability != null ? new Intl.NumberFormat("fa-IR").format(bull.probability) + "٪" : "—";
      $("#scenario-bullish-target").textContent = bull.target_price != null ? money(bull.target_price) + " ریال" : "—";
      $("#scenario-bullish-reason").textContent = safeText(bull.reason, "دلیلی ارائه نشده");
      // Bearish
      const bear = sc.bearish || {};
      $("#prob-bearish-fill").style.width = Math.min(100, bearProb) + "%";
      $("#prob-bearish-text").textContent = bear.probability != null ? new Intl.NumberFormat("fa-IR").format(bear.probability) + "٪" : "—";
      $("#scenario-bearish-target").textContent = bear.target_price != null ? money(bear.target_price) + " ریال" : "—";
      $("#scenario-bearish-reason").textContent = safeText(bear.reason, "دلیلی ارائه نشده");
      // Neutral
      const neut = sc.neutral || {};
      $("#prob-neutral-fill").style.width = Math.min(100, neutProb) + "%";
      $("#prob-neutral-text").textContent = neut.probability != null ? new Intl.NumberFormat("fa-IR").format(neut.probability) + "٪" : "—";
      $("#scenario-neutral-target").textContent = safeText(neut.price_range, neut.target_price != null ? money(neut.target_price) + " ریال" : "—");
      $("#scenario-neutral-reason").textContent = safeText(neut.reason, "دلیلی ارائه نشده");
    } else {
      scenPanel.classList.add("hidden");
    }

    // ── Render Prediction Accuracy Panel ──
    const accPanel = $("#accuracy-panel");
    const acc = d.predictionAccuracy;
    if (acc || (dollar && dollar.predicted_price != null)) {
      accPanel.classList.remove("hidden");
      const badge = $("#accuracy-status-badge");
      if (acc && acc.total_evaluated > 0) {
        $("#accuracy-empty").classList.add("hidden");
        $("#accuracy-content").classList.remove("hidden");
        const avg = Number(acc.average_accuracy_percent) || 0;
        badge.textContent = avg >= 95 ? "دقت بالا" : avg >= 85 ? "دقت قابل قبول" : "نوسان بالا";
        badge.className = `source-chip ${avg >= 95 ? "status-ok" : avg >= 85 ? "status-warn" : "status-error"}`;
        $("#acc-avg-percent").textContent = new Intl.NumberFormat("fa-IR", { maximumFractionDigits: 2 }).format(avg) + "٪";
        $("#acc-eval-count").textContent = `بر اساس ${money(acc.total_evaluated)} ارزیابی ثبت‌شده`;
        $("#acc-dir-rate").textContent = acc.direction_hit_rate_percent != null
          ? new Intl.NumberFormat("fa-IR", { maximumFractionDigits: 1 }).format(acc.direction_hit_rate_percent) + "٪"
          : "—";
        $("#acc-mae").textContent = acc.mean_absolute_error != null ? money(acc.mean_absolute_error) : "—";
        const rows = Array.isArray(acc.recent) ? acc.recent : [];
        $("#accuracy-history-body").innerHTML = rows.map(item => {
          const dirBadge = item.direction_correct === true
            ? '<span class="acc-badge pass">درست</span>'
            : item.direction_correct === false
              ? '<span class="acc-badge fail">نادرست</span>'
              : '<span class="acc-badge">—</span>';
          const accVal = item.accuracy_percent != null
            ? new Intl.NumberFormat("fa-IR", { maximumFractionDigits: 2 }).format(item.accuracy_percent) + "٪"
            : "—";
          return `<tr>
            <td>${escapeHtml(dateText(item.predicted_at))}</td>
            <td class="num-cell">${escapeHtml(money(item.predicted_price))}</td>
            <td class="num-cell">${escapeHtml(money(item.actual_price_later))}</td>
            <td class="num-cell">${escapeHtml(money(item.error_rial))}</td>
            <td class="num-cell"><strong>${escapeHtml(accVal)}</strong></td>
            <td>${dirBadge}</td>
          </tr>`;
        }).join("");
      } else {
        $("#accuracy-empty").classList.remove("hidden");
        $("#accuracy-content").classList.add("hidden");
        badge.textContent = acc?.pending_count ? `${money(acc.pending_count)} پیش‌بینی در انتظار ارزیابی` : "پیش‌بینی قابل ارزیابی ثبت نشده";
        $("#accuracy-empty").textContent = acc?.pending_count
          ? "برای ارزیابی، قیمت واقعی با تاریخ منبع در موعد پیش‌بینی یا بعد از آن لازم است."
          : "برای شروع ارزیابی، یک پیش‌بینی عددی با موعد مشخص لازم است.";
        badge.className = "source-chip status-warn";
      }
    } else {
      accPanel.classList.add("hidden");
    }
  }
  async function refresh() {
    const button = $("#refresh-btn"); button.disabled = true; button.textContent = "در حال دریافت…";
    try {
      const response = await fetch("/api/market", {headers:{"Accept":"application/json"}, cache:"no-store"});
      const data = await response.json().catch(()=>({error:"پاسخ API JSON معتبر نیست."}));
      if (!response.ok) throw new Error(data.error || `خطای API (${response.status})`);
      render(data);
    } catch (err) {
      $("#connection-label").textContent = "داده‌های بازار موقتاً در دسترس نیستند";
      $(".status-dot").style.background = "var(--red)";
      $("#error-banner").textContent = "در حال حاضر دریافت تازه‌ترین داده‌های بازار ممکن نیست. لطفاً کمی بعد دوباره امتحان کن.";
      $("#error-banner").classList.remove("hidden");
      $("#demo-banner").classList.remove("hidden");
    } finally { button.disabled = false; button.textContent = "↻ بروزرسانی"; }
  }

  function setAuthMessage(message, kind = "") {
    const box = $("#auth-message");
    if (!box) return;
    box.textContent = message || "";
    box.classList.toggle("hidden", !message);
    box.classList.toggle("notice-warn", kind === "warn");
    if (kind === "error") box.style.borderColor = "#623241";
    else box.style.borderColor = "";
  }

  function openAuth() {
    $("#auth-modal").classList.remove("hidden");
    $("#auth-modal").setAttribute("aria-hidden", "false");
    setAuthMessage(state.authConfigured ? "" : "ورود هنوز به سرویس احراز هویت وصل نشده است. مدیر سامانه باید متغیرهای SUPABASE_URL و SUPABASE_ANON_KEY را در Railway تنظیم کند.");
    if (state.currentUser) {
      $("#auth-signed-in").classList.remove("hidden");
      $("#auth-methods").classList.add("hidden");
      $("#auth-account-label").textContent = `واردشده با: ${state.currentUser.email || state.currentUser.phone || "حساب کاربری"}${state.isAdmin ? " · دسترسی مدیر" : " · دسترسی عادی"}`;
    } else {
      $("#auth-signed-in").classList.add("hidden");
      $("#auth-methods").classList.remove("hidden");
    }
  }

  function closeAuth() {
    $("#auth-modal").classList.add("hidden");
    $("#auth-modal").setAttribute("aria-hidden", "true");
  }

  function updateAdminVisibility() {
    document.querySelectorAll("[data-admin-only]").forEach(el => el.classList.toggle("hidden", !state.isAdmin));
    $("#view-admin").classList.toggle("hidden", !state.isAdmin);
    if ($("#profile-email")) $("#profile-email").value = state.currentUser?.email || "";
    $("#auth-open").textContent = state.currentUser ? "حساب من" : state.authConfigured ? "ورود" : "ورود (به‌زودی)";
    $("#profile-nav").classList.toggle("hidden",!state.currentUser);
    const profile=$("#view-profile"); profile.classList.toggle("hidden",!state.currentUser);
    profile.inert=!state.currentUser;
    profile.setAttribute("aria-hidden",String(!state.currentUser));
    if(!state.currentUser && location.hash==="#profile") history.replaceState(null,"","#dashboard");
    $("#profile-avatar").disabled=!state.currentUser || !state.avatarUploadEnabled;
    if (state.currentUser) {
      $("#auth-signed-in").classList.remove("hidden");
      $("#auth-methods").classList.add("hidden");
      $("#auth-account-label").textContent = `واردشده با: ${state.currentUser.email || state.currentUser.phone || "حساب کاربری"}${state.isAdmin ? " · دسترسی مدیر" : " · دسترسی عادی"}`;
    } else {
      $("#auth-signed-in").classList.add("hidden");
      $("#auth-methods").classList.remove("hidden");
    }
    if (state.isAdmin && location.hash === "#admin") {
      document.querySelector('[data-view="admin"]')?.click();
    } else if (!state.isAdmin && location.hash === "#admin") {
      history.replaceState(null, "", "#dashboard");
    }
  }

  function apiHeaders(session, extra = {}) {
    const headers = { Accept: "application/json", ...extra };
    if (session?.access_token) headers.Authorization = `Bearer ${session.access_token}`;
    return headers;
  }

  async function authApi(path, options = {}) {
    if (!state.directGoogle && !state.authClient) throw new Error("احراز هویت تنظیم نشده است.");
    const {data} = state.directGoogle ? {} : await state.authClient.auth.getSession();
    if (!state.directGoogle && !data?.session?.access_token) throw new Error("نشست معتبر نیست؛ دوباره وارد شو.");
    const headers = apiHeaders(data?.session, options.body ? { "Content-Type": "application/json", ...(options.headers || {}) } : options.headers || {});
    const response = await fetch(path, { ...options, headers, cache: "no-store" });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(body.error || `خطای سرور (${response.status})`);
    return body;
  }

  async function syncAuthSession(session) {
    const sequence=++profileSessionSequence;
    if (!state.directGoogle && (!session || !state.authClient)) {
      state.currentUser=null; state.isAdmin=false; state.isOwner=false;
      updateAdminVisibility(); paintProfile(); return;
    }
    try {
      const response=await fetch("/api/auth/me",{headers:apiHeaders(session),cache:"no-store"});
      const body=await response.json().catch(()=>({}));
      if(sequence!==profileSessionSequence)return;
      if(response.status===401 && state.directGoogle){state.currentUser=null;updateAdminVisibility();paintProfile();return;}
      if(!response.ok||!body.user)throw Error(body.error||"پروفایل هنوز آماده نیست.");
      state.currentUser=body.user; state.isAdmin=false; state.isOwner=false;
      updateAdminVisibility(); paintProfile();
      if(location.hash==="#profile")showCurrentView();
    } catch (error) {
      if(sequence!==profileSessionSequence)return;
      state.currentUser=null; state.isAdmin=false; state.isOwner=false;
      updateAdminVisibility(); paintProfile(); setAuthMessage(error.message,"warn");
    }
  }

  let profileSessionSequence=0;
  async function loadAuthConfig() {
    try {
      const response = await fetch("/api/auth/config", { cache: "no-store" });
      const config = await response.json();
      state.directGoogle = config.directGoogle===true;
      state.authConfigured = Boolean(config.configured && (state.directGoogle || window.supabase?.createClient));
      state.oauthProviders = new Set((config.methods || []).filter(p=>["google","github","azure"].includes(p)));
      state.avatarUploadEnabled = Boolean(config.avatarUploadEnabled);
      document.querySelectorAll("[data-oauth]").forEach(el => {el.disabled=!state.authConfigured||!state.oauthProviders.has(el.dataset.oauth);});
      const open=$("#auth-open");
      open.disabled=!state.authConfigured;
      open.title=state.authConfigured ? "" : "پس از آماده‌شدن ورود فعال می‌شود";
      open.textContent=state.authConfigured ? "ورود" : "ورود (به‌زودی)";
      if (!state.authConfigured) {
        document.querySelectorAll("[data-oauth], #email-otp-form button").forEach(el => { el.disabled = true; });
        setAuthMessage("ورود هنوز تنظیم نشده است. در Railway متغیرهای SUPABASE_URL و SUPABASE_ANON_KEY را تنظیم و در Supabase روش‌های ورود را فعال کن.");
        return;
      }
      if (state.directGoogle) {
        await syncAuthSession(null);
        const current = new URL(location.href);
        const failure = current.searchParams.get("auth_error");
        if (failure) {
          current.searchParams.delete("auth_error");
          history.replaceState(null,"",current.pathname+current.search+current.hash);
          openAuth();
          setAuthMessage(failure==="google_existing" ? "این ایمیل از قبل حساب دارد. با روش ورود قبلی وارد شو." : "ورود با گوگل انجام نشد. دوباره تلاش کن.","warn");
        }
        return;
      }
      state.authClient = window.supabase.createClient(config.supabaseUrl, config.supabaseAnonKey, {
        auth: { flowType:"pkce", persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }
      });
      state.authClient.auth.onAuthStateChange((_event, session) => {
        window.setTimeout(() => { syncAuthSession(session); }, 0);
      });
      const { data, error } = await state.authClient.auth.getSession();
      if (error) throw error;
      await syncAuthSession(data?.session || null);
    } catch (error) {
      state.authConfigured = false;
      setAuthMessage("آماده‌سازی ورود ناموفق بود. تنظیمات احراز هویت در Railway و Supabase را بررسی کن.");
      console.warn("Auth startup failed:", error.message);
    }
  }

  async function submitOAuth(provider) {
    if (state.directGoogle && provider==="google" && state.oauthProviders?.has(provider)) { location.assign("/api/auth/google/start"); return; }
    if (!state.authClient || !state.oauthProviders?.has(provider)) return setAuthMessage("این روش ورود هنوز تنظیم نشده است.", "warn");
    try {
      setAuthMessage("در حال انتقال به ارائه‌دهندهٔ ورود…");
      const options = { redirectTo: window.location.origin };
      if (provider === "azure") options.scopes = "email";
      const { error } = await state.authClient.auth.signInWithOAuth({ provider, options });
      if (error) throw error;
    } catch (error) {
      setAuthMessage(`ورود انجام نشد: ${error.message}`, "error");
    }
  }

  $("#email-otp-form").addEventListener("submit", async event => {
    event.preventDefault();
    const email = $("#auth-email").value.trim().toLowerCase();
    if (!state.authClient) return setAuthMessage("سرویس ورود هنوز تنظیم نشده است.", "warn");
    try {
      const { error } = await state.authClient.auth.signInWithOtp({ email, options: { shouldCreateUser: true } });
      if (error) throw error;
      state.otpTarget = { kind: "email", value: email };
      $("#verify-otp-form").classList.remove("hidden");
      $("#email-otp-form").classList.add("hidden");
      $(".oauth-grid").classList.add("hidden");
      setAuthMessage(`کد ورود به ${email} ارسال شد. صندوق ورودی و پوشهٔ هرزنامه را بررسی کن.`);
      $("#auth-otp").focus();
    } catch (error) {
      setAuthMessage(`ارسال کد ایمیل ناموفق بود: ${error.message}`, "error");
    }
  });

  $("#verify-otp-form").addEventListener("submit", async event => {
    event.preventDefault();
    if (!state.authClient || !state.otpTarget) return setAuthMessage("ابتدا کد ایمیل را درخواست کن.", "warn");
    const token = $("#auth-otp").value.trim();
    try {
      const params = { email: state.otpTarget.value, token, type: "email" };
      const { data, error } = await state.authClient.auth.verifyOtp(params);
      if (error) throw error;
      state.otpTarget = null;
      $("#verify-otp-form").classList.add("hidden");
      $("#email-otp-form").classList.remove("hidden");
      $(".oauth-grid").classList.remove("hidden");
      $("#auth-otp").value = "";
      setAuthMessage("ورود با موفقیت انجام شد.");
      await syncAuthSession(data.session);
    } catch (error) {
      setAuthMessage(`کد معتبر نیست یا منقضی شده است: ${error.message}`, "error");
    }
  });

  $("#auth-back").addEventListener("click", () => {
    state.otpTarget = null;
    $("#verify-otp-form").classList.add("hidden");
    $("#email-otp-form").classList.remove("hidden");
    $(".oauth-grid").classList.remove("hidden");
    setAuthMessage("");
  });

  document.querySelectorAll("[data-oauth]").forEach(button => {
    button.addEventListener("click", () => submitOAuth(button.dataset.oauth));
  });

  $("#auth-open").addEventListener("click", () => {
    if (state.isAdmin) {
      document.querySelector('[data-view="admin"]')?.click();
      return;
    }
    openAuth();
  });
  $("#auth-close").addEventListener("click", closeAuth);
  $("#auth-dashboard").addEventListener("click", closeAuth);
  $("#auth-modal").addEventListener("click", event => { if (event.target === $("#auth-modal")) closeAuth(); });
  $("#auth-signout").addEventListener("click", async () => {
    if (state.directGoogle) {
      try { await authApi("/api/auth/logout",{method:"POST"}); await syncAuthSession(null); closeAuth(); }
      catch (error) { setAuthMessage(error.message,"error"); }
      return;
    }
    if (!state.authClient) return;
    const { error } = await state.authClient.auth.signOut();
    if (error) setAuthMessage(`خروج ناموفق بود: ${error.message}`, "error");
    else { state.currentUser = null; state.isAdmin = false; state.isOwner = false; closeAuth(); updateAdminVisibility(); }
  });

  function setStatus(id, text, kind = "") {
    const el = $(id);
    if (!el) return;
    el.textContent = text;
    el.classList.remove("positive", "negative", "neutral");
    if (kind) el.classList.add(kind);
  }

  async function loadAdminPanel() {
    if (!state.isAdmin || !state.authClient) return;
    try {
      const overview = await authApi("/api/admin/overview");
      setStatus("#admin-auth-status", overview.services.authenticationConfigured ? "تنظیم شده" : "نیازمند تنظیم", overview.services.authenticationConfigured ? "positive" : "negative");
      setStatus("#admin-api-status", overview.api.signingKeyConfigured ? "فعال" : "تنظیم نشده", overview.api.signingKeyConfigured ? "positive" : "negative");
      setStatus("#admin-data-status", overview.data.hasSnapshot ? "داده موجود است" : "بدون داده", overview.data.hasSnapshot ? "positive" : "neutral");
      $("#admin-data-detail").textContent = overview.data.hasSnapshot
        ? `${money(overview.data.assetCount)} دارایی · ${money(overview.data.newsCount)} خبر · ${dateText(overview.data.generatedAt)}`
        : "هنوز بسته‌ای از n8n دریافت نشده است.";
      $("#admin-api-detail").textContent = overview.api.lastReceivedAt
        ? `آخرین دریافت: ${dateText(overview.api.lastReceivedAt)}`
        : "هنوز درخواستی پذیرفته نشده است.";
      $("#admin-auth-detail").textContent = `حساب: ${overview.account.email || overview.account.phone || "نامشخص"}`;
      $("#admin-services").innerHTML = [
        [ "Supabase Auth", overview.services.authenticationConfigured ],
        [ "API مدیریت n8n", overview.services.n8nManagementConfigured ],
        [ "کلید امضای Push", overview.api.signingKeyConfigured ],
        [ "مسیر داده DATA_DIR", overview.services.persistentVolumeConfigured ]
      ].map(([label, ok]) => `<span class="source-chip ${ok ? "status-ok" : "status-warn"}">${escapeHtml(label)}: ${ok ? "تنظیم شده" : "تنظیم نشده"}</span>`).join("");
      state.isOwner = Boolean(overview.account.isOwner);
      $("#owner-admin-panel").classList.toggle("hidden", !state.isOwner);
      await loadWorkflowStatus();
      if (state.isOwner) await loadAdmins();
    } catch (error) {
      $("#admin-services").innerHTML = `<span class="source-chip status-error">${escapeHtml(error.message)}</span>`;
    }
  }

  async function loadWorkflowStatus() {
    try {
      const result = await authApi("/api/admin/workflow");
      state.workflowEnabled = result.active === null ? null : Boolean(result.active);
      if (!result.configured) {
        $("#workflow-badge").textContent = "اتصال تنظیم نشده";
        $("#workflow-badge").className = "source-chip status-warn";
        $("#workflow-help").textContent = "برای کنترل واقعی n8n، متغیرهای N8N_API_BASE_URL، N8N_API_KEY و N8N_WORKFLOW_ID را در Railway ثبت کن.";
        $("#workflow-toggle").disabled = true;
        $("#workflow-toggle").textContent = "نیازمند تنظیم API n8n";
        return;
      }
      if (result.available === false) {
        $("#workflow-badge").textContent = "دسترسی ناموفق";
        $("#workflow-badge").className = "source-chip status-error";
        $("#workflow-help").textContent = result.message || "وضعیت ورک‌فلو خوانده نشد.";
        $("#workflow-toggle").disabled = true;
        $("#workflow-toggle").textContent = "اتصال n8n را بررسی کن";
        return;
      }
      $("#workflow-badge").textContent = result.active ? "فعال" : "غیرفعال";
      $("#workflow-badge").className = `source-chip ${result.active ? "status-ok" : "status-warn"}`;
      $("#workflow-help").textContent = `${result.name || "n8n workflow"} · شناسه: ${result.id || "—"} · وضعیت از API واقعی n8n دریافت شده است.`;
      $("#workflow-toggle").disabled = false;
      $("#workflow-toggle").textContent = result.active ? "غیرفعال‌کردن ورک‌فلو" : "فعال‌کردن ورک‌فلو";
    } catch (error) {
      $("#workflow-badge").textContent = "خطا";
      $("#workflow-badge").className = "source-chip status-error";
      $("#workflow-help").textContent = error.message;
      $("#workflow-toggle").disabled = true;
      $("#workflow-toggle").textContent = "وضعیت نامشخص";
    }
  }

  async function loadAdmins() {
    try {
      const result = await authApi("/api/admin/admins");
      $("#admins-list").innerHTML = result.admins.map(admin => `
        <div class="admin-row">
          <div><div class="admin-row-email">${escapeHtml(admin.email)}</div><small>${admin.owner ? "مالک اصلی، قابل حذف نیست" : "مدیر مجاز"}</small></div>
          ${admin.owner ? "" : `<button type="button" class="admin-remove" data-remove-admin="${escapeHtml(admin.email)}">حذف دسترسی</button>`}
        </div>`).join("");
    } catch (error) {
      $("#admins-list").innerHTML = `<div class="empty-state">${escapeHtml(error.message)}</div>`;
    }
  }

  $("#admin-add-form").addEventListener("submit", async event => {
    event.preventDefault();
    if (!state.isOwner) return;
    const email = $("#admin-email-input").value.trim().toLowerCase();
    const box = $("#admin-action-message");
    try {
      const result = await authApi("/api/admin/admins", { method: "POST", body: JSON.stringify({ email }) });
      box.textContent = result.message || "مدیر اضافه شد.";
      box.classList.remove("hidden", "notice-warn");
      $("#admin-email-input").value = "";
      await loadAdmins();
    } catch (error) {
      box.textContent = error.message;
      box.classList.remove("hidden");
      box.classList.add("notice-warn");
    }
  });

  $("#admins-list").addEventListener("click", async event => {
    const button = event.target.closest("[data-remove-admin]");
    if (!button || !state.isOwner) return;
    const email = button.dataset.removeAdmin;
    if (!window.confirm(`دسترسی مدیریتی ${email} حذف شود؟`)) return;
    try {
      await authApi(`/api/admin/admins/${encodeURIComponent(email)}`, { method: "DELETE" });
      await loadAdmins();
    } catch (error) {
      const box = $("#admin-action-message");
      box.textContent = error.message;
      box.classList.remove("hidden");
      box.classList.add("notice-warn");
    }
  });

  $("#workflow-toggle").addEventListener("click", async () => {
    if (!state.isAdmin || state.workflowEnabled === null) return;
    const button = $("#workflow-toggle");
    button.disabled = true;
    try {
      await authApi("/api/admin/workflow", { method: "POST", body: JSON.stringify({ enabled: !state.workflowEnabled }) });
      await loadWorkflowStatus();
    } catch (error) {
      $("#workflow-help").textContent = error.message;
      $("#workflow-badge").textContent = "تغییر ناموفق";
      $("#workflow-badge").className = "source-chip status-error";
      button.disabled = false;
    }
  });
  $("#admin-refresh").addEventListener("click", loadAdminPanel);
  let thumbObjectURL=null, previewURL=null, approvedCandidate=null, photoRequest=0;
  const profileMessage=(message)=>{$("#profile-message").textContent=message;};
  function showInitial() {
    $("#profile-photo").classList.add("hidden"); $("#profile-initial").classList.remove("hidden");
  }
  async function paintProfile(){
    const current=state.currentUser, request=++photoRequest;
    const image=$("#profile-photo"); showInitial(); image.removeAttribute("src");
    if(thumbObjectURL){URL.revokeObjectURL(thumbObjectURL);thumbObjectURL=null;}
    $("#profile-username").value=current?.username || "";
    $("#profile-email").value=current?.email || "";
    $("#profile-avatar-display").style.backgroundColor=/^#[0-9a-f]{6}$/i.test(current?.color||"")?current.color:"#31578d";
    $("#profile-initial").textContent=current?.username ? current.username[0].toUpperCase() : "U";
    $("#profile-provider").textContent=({google:"حساب Google",github:"حساب GitHub",azure:"حساب Microsoft"})[current?.provider]||"";
    if(!current?.avatarUrl)return;
    try{
      let src=current.avatarUrl;
      if(src.startsWith("/api/profile/avatar?v=")){
        const {data}=state.directGoogle?{}:await state.authClient.auth.getSession();
        const response=await fetch(src,{headers:apiHeaders(data?.session),cache:"no-store"});
        if(!response.ok)return;
        const blob=await response.blob();if(request!==photoRequest)return;
        src=URL.createObjectURL(blob);thumbObjectURL=src;
      } else {
        const url=new URL(src);
        if(url.protocol!=="https:"||!["lh3.googleusercontent.com","lh4.googleusercontent.com","lh5.googleusercontent.com","lh6.googleusercontent.com","avatars.githubusercontent.com"].includes(url.hostname))return;
      }
      if(request!==photoRequest)return;
      image.referrerPolicy="no-referrer";
      image.onload=()=>{if(request===photoRequest){image.classList.remove("hidden");$("#profile-initial").classList.add("hidden");}};
      image.onerror=()=>{if(request===photoRequest)showInitial();};
      image.src=src;
    } catch {}
  }
  function clearAvatarPreview(){
    approvedCandidate=null;
    if(previewURL)URL.revokeObjectURL(previewURL);
    previewURL=null;
    $("#profile-preview").classList.add("hidden");
    $("#profile-preview-image").removeAttribute("src");
    $("#profile-avatar").value="";
  }
  async function avatarCandidate(file) {
    if(!file || file.size>8_000_000) throw Error("عکس ورودی باید کمتر از ۸ مگابایت باشد.");
    const bitmap=await createImageBitmap(file);
    try {
      if(!bitmap.width||!bitmap.height||bitmap.width*bitmap.height>24_000_000)throw Error("ابعاد فایل ورودی بیش از اندازه بزرگ است.");
      const canvas=document.createElement("canvas");
      const ctx=canvas.getContext("2d");
      if(!ctx)throw Error("پیش‌نمایش در این مرورگر در دسترس نیست.");
      const encode=async(limit)=>{
        const scale=Math.min(1,limit/Math.max(bitmap.width,bitmap.height));
        canvas.width=Math.max(1,Math.round(bitmap.width*scale)); canvas.height=Math.max(1,Math.round(bitmap.height*scale));
        ctx.drawImage(bitmap,0,0,canvas.width,canvas.height);
        for(const q of [.92,.82,.72,.60]){
          const blob=await new Promise(resolve=>canvas.toBlob(resolve,"image/webp",q));
          if(blob?.type==="image/webp"&&blob.size<=5000)return {blob,width:canvas.width,height:canvas.height,smaller:scale<1};
        }
        return null;
      };
      // Keep original dimensions when the compressed WebP fits the cap.
      if(Math.max(bitmap.width,bitmap.height)<=2048){const full=await encode(Infinity);if(full)return full;}
      for(const size of [160,128,96,80,64,48]){if(size>=Math.max(bitmap.width,bitmap.height))continue;const candidate=await encode(size);if(candidate)return candidate;}
      throw Error("نتونستم نسخهٔ WebP زیر ۵ کیلوبایت بسازم. عکس دیگه‌ای انتخاب کن.");
    } finally {bitmap.close();}
  }
  let avatarSelection=0;
  $("#profile-avatar").addEventListener("change",async e=>{
    const f=e.target.files?.[0], selection=++avatarSelection;
    clearAvatarPreview(); if(!f)return;
    try {
      const candidate=await avatarCandidate(f);if(selection!==avatarSelection)return;
      approvedCandidate=candidate;
      previewURL=URL.createObjectURL(candidate.blob);
      $("#profile-preview-image").src=previewURL;
      $("#profile-preview-details").textContent=(candidate.smaller?"نسخهٔ کوچک‌تر پیشنهادی: ":"نسخهٔ WebP بدون تغییر ابعاد: ")+candidate.width+" × "+candidate.height+" پیکسل؛ "+candidate.blob.size+" بایت.";
      $("#profile-preview").classList.remove("hidden"); profileMessage("تا تأیید نکنی، عکسی آپلود نمی‌شود.");
    } catch(e){if(selection===avatarSelection)profileMessage(e.message);}
  });
  $("#profile-cancel-avatar").addEventListener("click",()=>{avatarSelection++;clearAvatarPreview();profileMessage("عکس ذخیره نشد.");});
  $("#profile-confirm-avatar").addEventListener("click",async e=>{
    if(!approvedCandidate||!state.currentUser)return;
    const button=e.currentTarget, blob=approvedCandidate.blob;button.disabled=true;
    try {
      const result=await authApi("/api/profile/avatar",{method:"PUT",headers:{"Content-Type":"image/webp"},body:blob});
      state.currentUser={...state.currentUser,...result.user};clearAvatarPreview();paintProfile();profileMessage("عکس پروفایل ذخیره شد.");
    } catch(e){profileMessage(e.message);} finally {button.disabled=false;}
  });
  $("#profile-save").addEventListener("click",async e=>{
    const button=e.currentTarget, username=$("#profile-username").value.trim();
    if(!/^[A-Za-z0-9_]{3,30}$/.test(username))return profileMessage("۳ تا ۳۰ حرف انگلیسی، عدد یا زیرخط وارد کن.");
    button.disabled=true;
    try {
      const result=await authApi("/api/profile",{method:"PATCH",body:JSON.stringify({username})});
      state.currentUser={...state.currentUser,...result.user};await paintProfile();profileMessage("نام کاربری ذخیره شد.");
    } catch(e){profileMessage(e.message);} finally {button.disabled=false;}
  });
  loadAuthConfig();

  const publicViewTitles = {dashboard:"نمای کلی بازار",settings:"تنظیمات",news:"اخبار بازار"};
  const routeViewTitles = {...publicViewTitles, profile:"پروفایل من", admin:"پنل مدیریت"};
  function showView(requested) {
    const view = Object.hasOwn(routeViewTitles, requested) && (requested !== "admin" || state.isAdmin) && (requested !== "profile" || state.currentUser)
      ? requested : "dashboard";
    document.querySelectorAll(".view").forEach(el => el.classList.toggle("active", el.id === `view-${view}`));
    document.querySelectorAll(".nav-link").forEach(el => {
      const current = el.dataset.view === view;
      el.classList.toggle("active", current);
      if (current) el.setAttribute("aria-current", "page");
      else el.removeAttribute("aria-current");
    });
    $("#page-title").textContent = routeViewTitles[view];
  }
  function showCurrentView() {
    showView(location.hash.slice(1));
  }
  document.querySelectorAll("[data-view]").forEach(link => link.addEventListener("click", event => {
    const view = link.dataset.view;
    if ((view === "profile" && !state.currentUser) || (view === "admin" && !state.isAdmin)) {
      event.preventDefault();
      return;
    }
    if (event.defaultPrevented || event.button > 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    if (!Object.hasOwn(routeViewTitles, view)) return;
    event.preventDefault();
    if (location.hash !== `#${view}`) history.pushState(null, "", `#${view}`);
    showView(view);
  }));
  window.addEventListener("popstate", showCurrentView);
  window.addEventListener("hashchange", showCurrentView);
  $("#refresh-btn").addEventListener("click", refresh);
  $("#chart-asset").addEventListener("change", e => {
    state.selectedAsset = e.target.value;
    renderChart(e.target.value === "" ? null : state.payload?.assets?.[Number(e.target.value)]);
  });
  showCurrentView();
  initializeThemeSettings();
  refresh();
})();
