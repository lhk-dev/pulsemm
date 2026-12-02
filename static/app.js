// @ts-check
/**
 * Frontend controller for Personal News Aggregator, Weather & Myanmar Market Hub.
 * Zero-build Vanilla JS with strict state handling and keyboard navigation.
 */

/**
 * @typedef {Object} Article
 * @property {string} id
 * @property {string} category
 * @property {string} source
 * @property {string} title
 * @property {string} url
 * @property {string} brief
 * @property {string} published_at
 * @property {number} published_ts
 * @property {boolean} dismissed
 * @property {boolean} [saved]
 */

/**
 * @typedef {Object} ArticlesPayload
 * @property {Article[]} articles
 * @property {Record<string, number>} counts
 * @property {number} total_unread
 */

const SECTIONS = {
  myanmar: {
    id: "myanmar",
    name: "Myanmar Section",
    allCategory: "All Myanmar",
    categories: [
      "Myanmar: Current Situation & Daily Life",
      "Myanmar: Politics & NUG",
      "Myanmar: Business & Economics",
    ],
    labels: {
      "All Myanmar": "All Myanmar",
      "Myanmar: Current Situation & Daily Life": "Daily Life & Passports",
      "Myanmar: Politics & NUG": "Politics & NUG",
      "Myanmar: Business & Economics": "Business & Economics",
    },
  },
  world: {
    id: "world",
    name: "World Section",
    allCategory: "All World",
    categories: [
      "Politics",
      "Crisis & Geopolitics",
      "Military, Weapons & Defense Tech",
      "Cybersecurity & Threat Intel",
      "Singapore & Relocation Watch",
      "Technology & Computer Science",
      "AI",
      "Business & Economics",
      "Science",
      "Space",
      "Health & Wellness",
      "Environment",
      "Opinion, Editorial & Feature Stories",
    ],
    labels: {
      "All World": "All World",
      "Politics": "Politics",
      "Crisis & Geopolitics": "Crisis & Geopolitics",
      "Military, Weapons & Defense Tech": "Military & Defense",
      "Cybersecurity & Threat Intel": "Cybersecurity",
      "Singapore & Relocation Watch": "Singapore & Jobs",
      "Technology & Computer Science": "Tech & Computing",
      "AI": "AI",
      "Business & Economics": "Business & Economics",
      "Science": "Science",
      "Space": "Space",
      "Health & Wellness": "Health & Wellness",
      "Environment": "Environment",
      "Opinion, Editorial & Feature Stories": "Opinion & Features",
    },
  },
};

/** @type {Record<string, string>} */
const CATEGORY_DOT_COLORS = {
  "Myanmar: Current Situation & Daily Life": "bg-rose-500",
  "Myanmar: Politics & NUG": "bg-red-600",
  "Myanmar: Business & Economics": "bg-emerald-500",
  "Myanmar": "bg-rose-500",
  "Politics": "bg-blue-500",
  "Crisis & Geopolitics": "bg-amber-400",
  "World Crises & Geopolitics": "bg-amber-400",
  "Military, Weapons & Defense Tech": "bg-orange-500",
  "Cybersecurity & Threat Intel": "bg-red-500",
  "Singapore & Relocation Watch": "bg-rose-500",
  "Technology & Computer Science": "bg-sky-400",
  "AI": "bg-violet-400",
  "Business & Economics": "bg-emerald-400",
  "Business & Economy": "bg-emerald-400",
  "Science": "bg-cyan-400",
  "Space": "bg-indigo-400",
  "Health & Wellness": "bg-teal-400",
  "Environment": "bg-lime-400",
  "Opinion, Editorial & Feature Stories": "bg-fuchsia-400",
};

const savedSection = localStorage.getItem("pulsemm_section") === "world" ? "world" : "myanmar";
const defaultCategory = savedSection === "world" ? "All World" : "All Myanmar";

const state = {
  activeSection: savedSection,
  activeCategory: localStorage.getItem("pulsemm_category") || defaultCategory,
  /** @type {Article[]} */
  articles: [],
  /** @type {Record<string, number>} */
  counts: {},
  totalUnread: 0,
  searchQuery: "",
  focusedArticleId: /** @type {string | null} */ (null),
  isRefreshing: false,
  marketData: /** @type {any} */ (null),
  selectedMarketDate: /** @type {string | null} */ (null),
  selectedMarketAsset: "ALL",
};

/**
 * Escape text safely before inserting into HTML templates.
 * @param {string} str
 * @returns {string}
 */
function escapeHtml(str) {
  const div = document.createElement("div");
  div.textContent = str;
  return div.innerHTML;
}

/**
 * Format publication timestamp into a concise human-readable time string.
 * @param {number} publishedTs
 * @param {string} isoFallback
 * @returns {string}
 */
function formatPubTime(publishedTs, isoFallback) {
  const nowSec = Math.floor(Date.now() / 1000);
  const diffSec = Math.max(0, nowSec - publishedTs);

  if (diffSec < 60) return "Just now";
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d ago`;

  try {
    const dt = new Date(publishedTs * 1000);
    return dt.toLocaleDateString("en-US", { month: "short", day: "numeric" });
  } catch {
    return isoFallback.slice(0, 10);
  }
}

/**
 * Format integer with commas.
 * @param {number} num
 * @returns {string}
 */
function formatNumber(num) {
  return Number(num).toLocaleString("en-US");
}

let statusPillTimer = null;
/**
 * Show a temporary status message in the top header pill.
 * @param {string} message
 */
function showStatusPill(message) {
  const pill = document.getElementById("status-pill");
  if (!pill) return;
  pill.textContent = message;
  pill.classList.remove("hidden");
  if (statusPillTimer) clearTimeout(statusPillTimer);
  statusPillTimer = setTimeout(() => {
    pill.classList.add("hidden");
  }, 3500);
}

/**
 * Fetch and render Yangon weather from /api/weather.
 */
async function loadWeather() {
  try {
    const res = await fetch("/api/weather");
    if (!res.ok) return;
    const data = await res.json();

    const locEl = document.getElementById("weather-location");
    const condEl = document.getElementById("weather-condition");
    const tempEl = document.getElementById("weather-temp");
    const hiloEl = document.getElementById("weather-hilo");
    const rainEl = document.getElementById("weather-rain");

    if (locEl) {
      locEl.innerHTML = `<span class="h-1.5 w-1.5 rounded-full bg-sky-400"></span>${escapeHtml(data.location)}`;
    }
    if (condEl) {
      condEl.textContent = data.condition_label;
    }
    if (tempEl) {
      tempEl.textContent = `${data.temperature_c}°C`;
    }
    if (hiloEl) {
      hiloEl.textContent = `H: ${data.temp_max_c}° · L: ${data.temp_min_c}°`;
    }
    if (rainEl) {
      rainEl.textContent = `Rain Prob: ${data.rain_prob_pct}%`;
    }
  } catch {
    // Silent fallback kept in DOM
  }
}

/**
 * Format signed delta badge (▲ + / ▼ - / — 0) for MMK price movements.
 * @param {number} delta
 * @param {boolean} [isDecimal]
 * @returns {string}
 */
function formatDeltaBadge(delta, isDecimal = false) {
  const val = Number(delta || 0);
  const threshold = isDecimal ? 0.05 : 0.5;
  if (Math.abs(val) < threshold) {
    return `<span class="font-mono text-[10px] text-slate-400 dark:text-slate-500">— 0</span>`;
  }
  const absText = isDecimal
    ? Math.abs(val).toFixed(1)
    : formatNumber(Math.round(Math.abs(val)));
  if (val > 0) {
    return `<span class="font-mono text-[10px] font-bold text-rose-600 dark:text-rose-400" title="Increased in MMK">▲ +${absText}</span>`;
  }
  return `<span class="font-mono text-[10px] font-bold text-emerald-600 dark:text-emerald-400" title="Decreased in MMK">▼ -${absText}</span>`;
}

/**
 * Format plain signed string (+45 / -12 / 0).
 * @param {number} delta
 * @param {boolean} [isDecimal]
 * @returns {string}
 */
function formatSigned(delta, isDecimal = false) {
  const val = Number(delta || 0);
  const threshold = isDecimal ? 0.05 : 0.5;
  if (Math.abs(val) < threshold) return "0";
  const absText = isDecimal
    ? Math.abs(val).toFixed(1)
    : formatNumber(Math.round(Math.abs(val)));
  return val > 0 ? `+${absText}` : `-${absText}`;
}

/**
 * Open the 7-day & intraday market history drawer focused on an optional asset.
 * @param {string} [assetCode]
 */
function openMarketHistory(assetCode) {
  const drawer = document.getElementById("market-history-drawer");
  if (!drawer) return;
  if (assetCode) {
    state.selectedMarketAsset = assetCode;
    drawer.classList.remove("hidden");
  } else {
    drawer.classList.toggle("hidden");
  }
  renderMarketHistoryDrawer();
}

/**
 * Render the 7-day daily summary strip and selected day's intraday shifts.
 */
function renderMarketHistoryDrawer() {
  const data = state.marketData;
  const days = data && Array.isArray(data.history) ? data.history : [];
  const tabsEl = document.getElementById("market-asset-tabs");
  const gridEl = document.getElementById("market-7d-grid");
  const intradayEl = document.getElementById("market-intraday-panel");
  if (!gridEl || !intradayEl) return;

  if (days.length === 0) {
    gridEl.innerHTML = `<div class="col-span-full text-xs text-slate-500 py-2">Loading 7-day market history…</div>`;
    intradayEl.innerHTML = "";
    return;
  }

  if (
    !state.selectedMarketDate ||
    !days.some((/** @type {any} */ d) => d.mmt_date === state.selectedMarketDate)
  ) {
    state.selectedMarketDate = days[0].mmt_date;
  }

  const assetOptions = [
    { id: "ALL", label: "All Rates" },
    { id: "GOLD_16", label: "16P Gold" },
    { id: "GOLD_15", label: "15P Gold" },
    { id: "USD", label: "USD" },
    { id: "SGD", label: "SGD" },
    { id: "THB", label: "THB" },
    { id: "EUR", label: "EUR" },
  ];

  if (tabsEl) {
    tabsEl.innerHTML = assetOptions
      .map((opt) => {
        const active = state.selectedMarketAsset === opt.id;
        const cls = active
          ? "bg-slate-900 dark:bg-white text-white dark:text-slate-950 border-slate-900 dark:border-white font-bold"
          : "bg-slate-50 dark:bg-[#20242d] text-slate-600 dark:text-slate-300 border-slate-200 dark:border-[#343b48] hover:border-slate-400";
        return `<button type="button" data-market-asset="${opt.id}" class="rounded border px-2 py-0.5 font-sans text-[10px] transition ${cls}">${opt.label}</button>`;
      })
      .join("");
  }

  const asset = state.selectedMarketAsset;

  gridEl.innerHTML = days
    .map((/** @type {any} */ d) => {
      const isSelected = d.mmt_date === state.selectedMarketDate;
      const cardBorder = isSelected
        ? "border-rose-600 dark:border-rose-500 bg-rose-50/40 dark:bg-rose-950/20 ring-1 ring-rose-500/40"
        : "border-slate-200 dark:border-[#2e3442] bg-slate-50/70 dark:bg-[#20242d] hover:border-slate-400";

      let bodyMetrics = "";
      if (asset === "ALL") {
        const g16Short = `${(d.gold_16pae_close / 1000000).toFixed(2)}M`;
        bodyMetrics = `
          <div class="mt-1 flex items-baseline justify-between gap-1">
            <span class="font-mono text-[11px] font-bold text-amber-700 dark:text-amber-400">${g16Short}</span>
            ${formatDeltaBadge(d.gold_16pae_day_change, false)}
          </div>
          <div class="mt-0.5 flex items-baseline justify-between gap-1">
            <span class="font-mono text-[11px] font-bold text-emerald-700 dark:text-emerald-400">$${formatNumber(d.usd_close)}</span>
            ${formatDeltaBadge(d.usd_day_change, false)}
          </div>
        `;
      } else if (asset === "GOLD_16") {
        bodyMetrics = `
          <div class="mt-1 font-mono text-xs font-bold text-amber-700 dark:text-amber-400">${formatNumber(d.gold_16pae_close)}</div>
          <div class="mt-0.5 flex items-center justify-between">${formatDeltaBadge(d.gold_16pae_day_change, false)}</div>
          <div class="mt-0.5 font-mono text-[9px] text-slate-400">L:${(d.gold_16pae_low / 1000000).toFixed(2)}M · H:${(d.gold_16pae_high / 1000000).toFixed(2)}M</div>
        `;
      } else if (asset === "GOLD_15") {
        bodyMetrics = `
          <div class="mt-1 font-mono text-xs font-bold text-amber-700 dark:text-amber-400">${formatNumber(d.gold_15pae_close)}</div>
          <div class="mt-0.5 flex items-center justify-between">${formatDeltaBadge(d.gold_15pae_day_change, false)}</div>
        `;
      } else if (asset === "SGD") {
        bodyMetrics = `
          <div class="mt-1 font-mono text-xs font-bold text-emerald-700 dark:text-emerald-400">${formatNumber(d.sgd_close)} Ks</div>
          <div class="mt-0.5">${formatDeltaBadge(d.sgd_day_change, false)}</div>
          <div class="mt-0.5 font-mono text-[9px] text-slate-400">L:${formatNumber(d.sgd_low)} · H:${formatNumber(d.sgd_high)}</div>
        `;
      } else if (asset === "THB") {
        bodyMetrics = `
          <div class="mt-1 font-mono text-xs font-bold text-emerald-700 dark:text-emerald-400">${d.thb_close.toFixed(1)} Ks</div>
          <div class="mt-0.5">${formatDeltaBadge(d.thb_day_change, true)}</div>
          <div class="mt-0.5 font-mono text-[9px] text-slate-400">L:${d.thb_low.toFixed(1)} · H:${d.thb_high.toFixed(1)}</div>
        `;
      } else if (asset === "EUR") {
        bodyMetrics = `
          <div class="mt-1 font-mono text-xs font-bold text-emerald-700 dark:text-emerald-400">${formatNumber(d.eur_close)} Ks</div>
          <div class="mt-0.5">${formatDeltaBadge(d.eur_day_change, false)}</div>
        `;
      } else {
        bodyMetrics = `
          <div class="mt-1 font-mono text-xs font-bold text-emerald-700 dark:text-emerald-400">${formatNumber(d.usd_close)} Ks</div>
          <div class="mt-0.5">${formatDeltaBadge(d.usd_day_change, false)}</div>
          <div class="mt-0.5 font-mono text-[9px] text-slate-400">L:${formatNumber(d.usd_low)} · H:${formatNumber(d.usd_high)}</div>
        `;
      }

      return `
        <button
          type="button"
          data-select-market-date="${escapeHtml(d.mmt_date)}"
          class="text-left rounded border p-2 transition ${cardBorder}"
        >
          <div class="flex items-center justify-between gap-1">
            <span class="font-sans text-[10px] font-bold text-slate-800 dark:text-slate-200 truncate">${escapeHtml(d.label)}</span>
            <span class="shrink-0 rounded bg-slate-200/80 dark:bg-[#2c3342] px-1 py-0.2 font-mono text-[9px] font-semibold text-slate-700 dark:text-slate-300" title="${d.update_count} price updates recorded on this day">${d.update_count}x</span>
          </div>
          ${bodyMetrics}
        </button>
      `;
    })
    .join("");

  const selectedDay =
    days.find((/** @type {any} */ d) => d.mmt_date === state.selectedMarketDate) ||
    days[0];
  const ticks = Array.isArray(selectedDay.ticks) ? selectedDay.ticks : [];

  /** @param {string} colId */
  const hiCol = (colId) =>
    asset === colId ? "bg-amber-50/70 dark:bg-amber-950/20" : "";

  const rowsHtml = ticks
    .map((/** @type {any} */ t, /** @type {number} */ idx) => {
      const isLatest = idx === ticks.length - 1;
      const badgeLabel =
        t.source_tag === "calibrated"
          ? `<span class="rounded bg-rose-100 dark:bg-rose-950/60 px-1.5 py-0.5 text-[9px] font-bold text-rose-800 dark:text-rose-300">Calibrated</span>`
          : t.source_tag === "live"
          ? `<span class="rounded bg-emerald-100 dark:bg-emerald-950/60 px-1.5 py-0.5 text-[9px] font-bold text-emerald-800 dark:text-emerald-300">Live Street</span>`
          : `<span class="rounded bg-slate-200 dark:bg-[#262b36] px-1.5 py-0.5 text-[9px] font-medium text-slate-600 dark:text-slate-400" title="Estimated from real world gold spot &amp; ECB cross-rates; no historical Yangon street data exists">Estimated</span>`;

      return `
        <tr class="border-t border-slate-200/80 dark:border-[#242936] ${isLatest ? "font-semibold" : ""}">
          <td class="py-1.5 pr-2 font-mono text-[11px] text-slate-800 dark:text-slate-200 whitespace-nowrap">
            #${idx + 1} · ${escapeHtml(t.mmt_time)}
            ${isLatest ? `<span class="ml-1 text-[9px] font-sans font-bold uppercase text-rose-600 dark:text-rose-400">Latest</span>` : ""}
          </td>
          <td class="py-1.5 px-2 font-mono text-[11px] whitespace-nowrap ${hiCol("GOLD_16")}">
            <span class="text-amber-800 dark:text-amber-300">${formatNumber(t.gold_16pae_mmk)}</span>
            <span class="ml-1">${formatDeltaBadge(t.gold_16pae_delta, false)}</span>
          </td>
          <td class="py-1.5 px-2 font-mono text-[11px] whitespace-nowrap ${hiCol("GOLD_15")}">
            <span class="text-amber-700 dark:text-amber-400">${formatNumber(t.gold_15pae_mmk)}</span>
            <span class="ml-1">${formatDeltaBadge(t.gold_15pae_delta, false)}</span>
          </td>
          <td class="py-1.5 px-2 font-mono text-[11px] whitespace-nowrap ${hiCol("USD")}">
            <span class="text-slate-900 dark:text-slate-100">${formatNumber(t.usd_mmk)}</span>
            <span class="ml-1">${formatDeltaBadge(t.usd_delta, false)}</span>
          </td>
          <td class="py-1.5 px-2 font-mono text-[11px] whitespace-nowrap ${hiCol("SGD")}">
            <span class="text-slate-900 dark:text-slate-100">${formatNumber(t.sgd_mmk)}</span>
            <span class="ml-1">${formatDeltaBadge(t.sgd_delta, false)}</span>
          </td>
          <td class="py-1.5 px-2 font-mono text-[11px] whitespace-nowrap ${hiCol("THB")}">
            <span class="text-slate-900 dark:text-slate-100">${Number(t.thb_mmk).toFixed(1)}</span>
            <span class="ml-1">${formatDeltaBadge(t.thb_delta, true)}</span>
          </td>
          <td class="py-1.5 px-2 font-mono text-[11px] whitespace-nowrap ${hiCol("EUR")}">
            <span class="text-slate-900 dark:text-slate-100">${formatNumber(t.eur_mmk)}</span>
            <span class="ml-1">${formatDeltaBadge(t.eur_delta, false)}</span>
          </td>
          <td class="py-1.5 pl-2 text-right whitespace-nowrap">${badgeLabel}</td>
        </tr>
      `;
    })
    .join("");

  intradayEl.innerHTML = `
    <div class="flex flex-wrap items-center justify-between gap-2 mb-1.5">
      <div class="font-sans text-xs font-bold text-slate-900 dark:text-white">
        Intraday Changes — ${escapeHtml(selectedDay.label)}
        <span class="ml-1 font-mono text-[11px] font-normal text-slate-500">(${ticks.length} update${ticks.length === 1 ? "" : "s"} recorded)</span>
      </div>
      <div class="font-mono text-[10px] text-slate-500 dark:text-slate-400">
        Day Open → Close: 16P Gold ${formatNumber(selectedDay.gold_16pae_open)} → ${formatNumber(selectedDay.gold_16pae_close)} Ks · USD ${formatNumber(selectedDay.usd_open)} → ${formatNumber(selectedDay.usd_close)} Ks
      </div>
    </div>
    <div class="overflow-x-auto">
      <table class="w-full text-left border-collapse">
        <thead>
          <tr class="font-sans text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            <th class="pb-1 pr-2">Time (MMT)</th>
            <th class="pb-1 px-2 ${hiCol("GOLD_16")}">16 Pae Gold</th>
            <th class="pb-1 px-2 ${hiCol("GOLD_15")}">15 Pae Gold</th>
            <th class="pb-1 px-2 ${hiCol("USD")}">USD / MMK</th>
            <th class="pb-1 px-2 ${hiCol("SGD")}">SGD / MMK</th>
            <th class="pb-1 px-2 ${hiCol("THB")}">THB / MMK</th>
            <th class="pb-1 px-2 ${hiCol("EUR")}">EUR / MMK</th>
            <th class="pb-1 pl-2 text-right">Source</th>
          </tr>
        </thead>
        <tbody>${rowsHtml}</tbody>
      </table>
    </div>
  `;
}

/**
 * Render MarketResponse payload into the top-bar FX & Gold widgets.
 * @param {any} data
 */
function renderMarketData(data) {
  state.marketData = data;

  const fxUpdated = document.getElementById("fx-updated");
  if (fxUpdated) {
    if (data.is_calibrated) {
      fxUpdated.textContent = `Calibrated · ${data.updated_at}`;
    } else if (data.is_fallback) {
      fxUpdated.textContent = `Offline Ref · ${data.updated_at}`;
    } else {
      fxUpdated.textContent = `Live Street · ${data.updated_at}`;
    }
  }

  const histBtnLabel = document.getElementById("market-history-btn-label");
  if (histBtnLabel) {
    const todayUpdates = Number(data.today_update_count || 0);
    histBtnLabel.textContent =
      todayUpdates > 0 ? `7d & Intraday (${todayUpdates}x today)` : "7d & Intraday";
  }

  const fxGrid = document.getElementById("fx-grid");
  if (fxGrid && Array.isArray(data.currencies)) {
    fxGrid.innerHTML = data.currencies
      .map((/** @type {any} */ c) => {
        const isDec = c.code === "THB";
        return `
        <div
          data-open-asset="${escapeHtml(c.code)}"
          title="Click to inspect 7-day & intraday ${escapeHtml(c.code)}/MMK changes"
          class="cursor-pointer rounded bg-white dark:bg-[#20242d] px-2.5 py-1.5 border border-slate-200 dark:border-[#2e3442] hover:border-emerald-400 dark:hover:border-emerald-500/70 shadow-sm transition"
        >
          <div class="flex items-center justify-between font-mono text-[10px] text-slate-500 dark:text-slate-400">
            <span class="font-bold text-slate-900 dark:text-slate-200">${escapeHtml(c.code)}/MMK</span>
            <span class="text-slate-400 dark:text-slate-500" title="Buy / Sell Street Range">${formatNumber(c.buy_mmk || c.market_est_mmk)}–${formatNumber(c.sell_mmk || c.market_est_mmk)}</span>
          </div>
          <div class="flex items-baseline justify-between gap-1 mt-0.5">
            <div class="font-mono text-xs font-bold text-emerald-700 dark:text-emerald-400">
              ${isDec ? Number(c.market_est_mmk).toFixed(1) : formatNumber(c.market_est_mmk)} <span class="text-[9px] font-normal text-slate-400">Ks</span>
            </div>
            ${formatDeltaBadge(c.day_change_mmk || 0, isDec)}
          </div>
          <div class="mt-0.5 font-mono text-[9px] text-slate-400 dark:text-slate-500">
            7d: ${formatSigned(c.week_change_mmk || 0, isDec)} Ks
          </div>
        </div>
      `;
      })
      .join("");
  }

  const goldBadge = document.getElementById("gold-spot-badge");
  if (goldBadge && data.gold) {
    goldBadge.textContent = `Spot $${formatNumber(data.gold.world_spot_usd_oz)}/oz`;
  }

  const goldContent = document.getElementById("gold-content");
  if (goldContent && data.gold) {
    const todayUpdates = Number(data.today_update_count || 1);
    goldContent.innerHTML = `
      <div
        data-open-asset="GOLD_16"
        title="Click to inspect 7-day & intraday 16 Pae Gold changes"
        class="cursor-pointer rounded bg-white dark:bg-[#20242d] px-2.5 py-1.5 border border-slate-200 dark:border-[#2e3442] hover:border-amber-400 dark:hover:border-amber-500/70 shadow-sm transition"
      >
        <div class="font-sans text-[10px] font-bold uppercase tracking-wider text-amber-800 dark:text-amber-300">16 Pae (Pure Gold)</div>
        <div class="flex items-baseline justify-between gap-1 mt-0.5">
          <div class="font-mono text-xs font-bold text-amber-700 dark:text-amber-400">
            ${formatNumber(data.gold.market_16pae_mmk_tical)} <span class="text-[9px] font-normal text-slate-400">Ks</span>
          </div>
          ${formatDeltaBadge(data.gold.day_change_16pae_mmk || 0, false)}
        </div>
        <div class="mt-0.5 font-mono text-[9px] text-slate-400 dark:text-slate-500">
          7d: ${formatSigned(data.gold.week_change_16pae_mmk || 0, false)} Ks
        </div>
      </div>
      <div
        data-open-asset="GOLD_15"
        title="Click to inspect 7-day & intraday 15 Pae Gold changes"
        class="cursor-pointer rounded bg-white dark:bg-[#20242d] px-2.5 py-1.5 border border-slate-200 dark:border-[#2e3442] hover:border-amber-400 dark:hover:border-amber-500/70 shadow-sm transition"
      >
        <div class="flex items-center justify-between font-sans text-[10px] font-bold uppercase tracking-wider text-amber-800 dark:text-amber-300">
          <span>15 Pae</span>
          <span class="text-slate-400 font-normal" title="YGEA Official Reference">YGEA ${formatNumber(Math.round(data.gold.ygea_ref_mmk_tical / 100000) / 10)}M</span>
        </div>
        <div class="flex items-baseline justify-between gap-1 mt-0.5">
          <div class="font-mono text-xs font-bold text-amber-700 dark:text-amber-400">
            ${formatNumber(data.gold.market_15pae_mmk_tical)} <span class="text-[9px] font-normal text-slate-400">Ks</span>
          </div>
          ${formatDeltaBadge(data.gold.day_change_15pae_mmk || 0, false)}
        </div>
        <div class="mt-0.5 font-mono text-[9px] text-slate-400 dark:text-slate-500">
          ${todayUpdates} update${todayUpdates === 1 ? "" : "s"} today
        </div>
      </div>
    `;
  }

  renderMarketHistoryDrawer();
}

/**
 * Fetch and render Myanmar FX & Gold reference rates from /api/market.
 */
async function loadMarketRates() {
  try {
    const res = await fetch("/api/market");
    if (!res.ok) return;
    const data = await res.json();
    renderMarketData(data);
  } catch {
    // Silent fallback
  }
}

/**
 * Render the Myanmar Section vs World Section switch buttons.
 */
function renderSectionSwitch() {
  const myanmarBtn = document.getElementById("section-myanmar-btn");
  const worldBtn = document.getElementById("section-world-btn");
  const myanmarCount = document.getElementById("section-myanmar-count");
  const worldCount = document.getElementById("section-world-count");

  const mCountVal = state.counts["All Myanmar"] || 0;
  const wCountVal = state.counts["All World"] || 0;

  if (myanmarCount) myanmarCount.textContent = `(${mCountVal})`;
  if (worldCount) worldCount.textContent = `(${wCountVal})`;

  if (myanmarBtn && worldBtn) {
    if (state.activeSection === "myanmar") {
      myanmarBtn.className =
        "section-btn inline-flex items-center gap-1.5 rounded-md px-3.5 py-1.5 font-sans text-xs font-bold transition shadow-sm bg-rose-700 text-white";
      worldBtn.className =
        "section-btn inline-flex items-center gap-1.5 rounded-md px-3.5 py-1.5 font-sans text-xs font-semibold text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white transition";
    } else {
      myanmarBtn.className =
        "section-btn inline-flex items-center gap-1.5 rounded-md px-3.5 py-1.5 font-sans text-xs font-semibold text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white transition";
      worldBtn.className =
        "section-btn inline-flex items-center gap-1.5 rounded-md px-3.5 py-1.5 font-sans text-xs font-bold transition shadow-sm bg-slate-900 dark:bg-white text-white dark:text-slate-900";
    }
  }
}

/**
 * Switch active section between "myanmar" and "world".
 * @param {"myanmar" | "world"} sectionId
 */
function switchSection(sectionId) {
  state.activeSection = sectionId;
  const sectionConfig = SECTIONS[sectionId] || SECTIONS.myanmar;
  state.activeCategory = sectionConfig.allCategory;
  try {
    localStorage.setItem("pulsemm_section", sectionId);
    localStorage.setItem("pulsemm_category", state.activeCategory);
  } catch {}
  renderSectionSwitch();
  renderCategoryTabs();
  updateDismissCategoryButtonLabel();
  loadArticles();
}

/**
 * Render category filter tabs with unread count badges.
 */
function renderCategoryTabs() {
  const container = document.getElementById("category-tabs");
  if (!container) return;

  const currentSection = SECTIONS[state.activeSection] || SECTIONS.myanmar;
  const allCategoryName = currentSection.allCategory;
  const allCategoryCount = state.counts[allCategoryName] || 0;

  const tabs = [
    { name: allCategoryName, label: currentSection.name === "Myanmar Section" ? "All Myanmar" : "All World", count: allCategoryCount },
    { name: "Saved", label: "★ Saved", count: state.counts["Saved"] || 0 },
    ...currentSection.categories.map((cat) => ({
      name: cat,
      label: currentSection.labels[cat] || cat,
      count: state.counts[cat] || 0,
    })),
  ];

  container.innerHTML = tabs
    .map((tab) => {
      const isActive = state.activeCategory === tab.name;
      let btnClasses = "bg-white dark:bg-[#1a1d24] text-slate-700 dark:text-slate-300 border-slate-200 dark:border-[#2a2f3a] hover:border-slate-400 dark:hover:border-slate-500 hover:text-slate-950 dark:hover:text-white shadow-sm";
      let badgeClasses = "text-slate-400 dark:text-slate-500 font-mono";

      if (isActive) {
        if (tab.name === "Saved") {
          btnClasses = "bg-amber-600 dark:bg-amber-400 text-white dark:text-slate-950 border-amber-600 dark:border-amber-400 font-bold shadow-sm";
          badgeClasses = "text-white/80 dark:text-black/80 font-mono font-bold";
        } else if (state.activeSection === "myanmar") {
          btnClasses = "bg-rose-700 dark:bg-rose-600 text-white border-rose-700 dark:border-rose-600 font-bold shadow-sm";
          badgeClasses = "text-white/80 font-mono font-bold";
        } else {
          btnClasses = "bg-slate-900 dark:bg-white text-white dark:text-slate-950 border-slate-900 dark:border-white font-bold shadow-sm";
          badgeClasses = "text-white/80 dark:text-black/80 font-mono font-bold";
        }
      } else if (tab.name === "Saved" && tab.count > 0) {
        btnClasses = "bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border-amber-300 dark:border-amber-800/60 hover:border-amber-400";
        badgeClasses = "text-amber-700 dark:text-amber-400 font-mono font-semibold";
      }

      return `
        <button
          type="button"
          data-category="${escapeHtml(tab.name)}"
          class="category-tab shrink-0 inline-flex items-center gap-1.5 rounded border px-3 py-1.5 font-sans text-xs transition ${btnClasses}"
        >
          <span>${escapeHtml(tab.label)}</span>
          <span class="text-[11px] ${badgeClasses}">
            (${tab.count})
          </span>
        </button>
      `;
    })
    .join("");

  container.querySelectorAll(".category-tab").forEach((btn) => {
    btn.addEventListener("click", () => {
      const selected = btn.getAttribute("data-category") || currentSection.allCategory;
      state.activeCategory = selected;
      try {
        localStorage.setItem("pulsemm_category", selected);
      } catch {}
      updateDismissCategoryButtonLabel();
      renderCategoryTabs();
      loadArticles();
    });
  });
}

/**
 * Update the "Dismiss All Visible" button label based on active category.
 */
function updateDismissCategoryButtonLabel() {
  const btn = document.getElementById("dismiss-category-btn");
  const labelEl = document.getElementById("dismiss-category-label");
  if (!btn || !labelEl) return;

  if (state.activeCategory === "Saved") {
    btn.classList.add("hidden");
  } else {
    btn.classList.remove("hidden");
    if (state.activeCategory === "All" || state.activeCategory === "All Myanmar" || state.activeCategory === "All World") {
      labelEl.textContent = `Dismiss ${state.activeCategory === "All Myanmar" ? "All Myanmar" : state.activeCategory === "All World" ? "All World" : "All Visible"}`;
    } else {
      const currentSection = SECTIONS[state.activeSection] || SECTIONS.myanmar;
      const shortLabel = currentSection.labels[state.activeCategory] || state.activeCategory;
      labelEl.textContent = `Dismiss All in ${shortLabel}`;
    }
  }
}

/**
 * Render the minimalist article cards.
 * Strictly displays ONLY:
 * 1. Category Badge
 * 2. Source Name
 * 3. Article Title
 * 4. Publication Time
 * 5. 2-3 sentence plain-text Brief (max 280 chars)
 * 6. "Read Article" link (new tab)
 * 7. "Skip / Dismiss" button
 */
function renderArticles() {
  const grid = document.getElementById("articles-grid");
  const emptyState = document.getElementById("empty-state");
  if (!grid || !emptyState) return;

  if (state.articles.length === 0) {
    grid.innerHTML = "";
    emptyState.classList.remove("hidden");
    state.focusedArticleId = null;
    return;
  }

  emptyState.classList.add("hidden");

  if (
    !state.focusedArticleId ||
    !state.articles.some((a) => a.id === state.focusedArticleId)
  ) {
    state.focusedArticleId = state.articles[0].id;
  }

  grid.innerHTML = state.articles
    .map((article) => {
      const dotColor =
        CATEGORY_DOT_COLORS[article.category] || "bg-neutral-400";
      const pubTime = formatPubTime(article.published_ts, article.published_at);
      const isFocused = state.focusedArticleId === article.id;
      const isTranslatedSource =
        /^(BBC Burmese|CJ Platform|RFA Burmese|Karen Information Center)/i.test(article.source);
      const translatedBadge = isTranslatedSource
        ? `<span class="shrink-0 rounded bg-sky-50 dark:bg-sky-950/60 border border-sky-200 dark:border-sky-800 px-1.5 py-0.5 font-sans text-[10px] font-semibold text-sky-700 dark:text-sky-300" title="Auto-translated from Burmese to English">Translated</span>`
        : "";

      return `
        <article
          id="card-${escapeHtml(article.id)}"
          data-article-id="${escapeHtml(article.id)}"
          class="card-transition group relative flex flex-col justify-between rounded-lg border border-slate-200/90 dark:border-[#2a2f3a] bg-white dark:bg-[#1a1d24] p-5 hover:border-slate-300 dark:hover:border-[#383f4e] shadow-sm hover:shadow-md ${
            isFocused ? "card-focused" : ""
          }"
        >
          <div>
            <!-- Forbes Eyebrow Meta Header: Category Tag (12px bold), Source (12px), Pub Time -->
            <div class="flex flex-wrap items-center justify-between gap-2 text-xs mb-2.5">
              <div class="flex items-center gap-2 min-w-0">
                <span class="inline-flex items-center gap-1.5 font-sans text-[12px] font-bold tracking-wider uppercase text-rose-700 dark:text-rose-400">
                  <span class="h-2 w-2 rounded-full ${dotColor}"></span>
                  ${escapeHtml(article.category)}
                </span>
                <span class="text-slate-300 dark:text-slate-600 font-mono text-[11px]">/</span>
                <span class="truncate font-sans text-[12px] font-semibold text-slate-500 dark:text-slate-400">
                  ${escapeHtml(article.source)}
                </span>
                ${translatedBadge}
              </div>
              <time class="shrink-0 font-mono text-[11px] text-slate-400 dark:text-slate-500" datetime="${escapeHtml(article.published_at)}">
                ${escapeHtml(pubTime)}
              </time>
            </div>

            <!-- Forbes Article Headline: 20px-22px Bold Editorial Serif -->
            <h2 class="font-serif text-[20px] md:text-[22px] font-bold leading-[1.3] text-slate-900 dark:text-slate-100 group-hover:text-rose-700 dark:group-hover:text-rose-400 transition-colors">
              <a href="${escapeHtml(article.url)}" target="_blank" rel="noopener noreferrer" class="hover:underline decoration-rose-700/50 underline-offset-4">
                ${escapeHtml(article.title)}
              </a>
            </h2>

            <!-- Forbes Brief / Excerpt: 15px with 1.6 Line Height -->
            <p class="mt-2.5 font-sans text-[15px] leading-[1.6] text-slate-600 dark:text-slate-300">
              ${escapeHtml(article.brief)}
            </p>
            ${
              Array.isArray(article.related_sources) && article.related_sources.length > 0
                ? `<p class="mt-2 font-sans text-[11px] text-slate-500 dark:text-slate-400" title="${escapeHtml(article.related_sources.join(", "))}">
                     <span class="font-semibold text-slate-600 dark:text-slate-300">+${article.related_sources.length} more source${article.related_sources.length > 1 ? "s" : ""}:</span>
                     ${escapeHtml(article.related_sources.slice(0, 3).join(" · "))}${article.related_sources.length > 3 ? " …" : ""}
                   </p>`
                : ""
            }
          </div>

          <!-- Forbes Action Footer: Read Link (13px Bold), Save / Bookmark Button & Skip Button -->
          <div class="mt-5 flex items-center justify-between border-t border-slate-100 dark:border-[#242934] pt-3.5">
            <a
              href="${escapeHtml(article.url)}"
              target="_blank"
              rel="noopener noreferrer"
              class="inline-flex items-center gap-1.5 font-sans text-[13px] font-bold text-slate-900 dark:text-slate-200 hover:text-rose-700 dark:hover:text-rose-400 transition"
            >
              <span>Read Full Story</span>
              <span class="text-rose-700 dark:text-rose-400 group-hover:translate-x-1 transition-transform font-bold">→</span>
            </a>

            <div class="flex items-center gap-2">
              <button
                type="button"
                data-save-id="${escapeHtml(article.id)}"
                class="save-btn inline-flex items-center gap-1 rounded border px-2.5 py-1 font-sans text-xs font-semibold transition ${
                  article.saved
                    ? "border-amber-500 bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 hover:bg-amber-100"
                    : "border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#20242d] text-slate-600 dark:text-slate-300 hover:border-amber-400 hover:text-amber-700"
                }"
                title="${article.saved ? "Remove from Saved" : "Save to Read Later (press s)"}"
              >
                <svg class="h-3 w-3 ${article.saved ? "fill-amber-500 text-amber-500" : "fill-none text-slate-400"}" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2">
                  <path stroke-linecap="round" stroke-linejoin="round" d="M5 5a2 2 0 012-2h10a2 2 0 012 2v16l-7-3.5L5 21V5z" />
                </svg>
                <span>${article.saved ? "Saved" : "Save"}</span>
              </button>

              <button
                type="button"
                data-dismiss-id="${escapeHtml(article.id)}"
                class="dismiss-btn inline-flex items-center gap-1 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#20242d] px-2.5 py-1 font-sans text-xs font-medium text-slate-500 dark:text-slate-400 hover:border-rose-300 hover:text-rose-700 transition"
                title="Skip this story (press x)"
              >
                <span>${state.activeCategory === "Saved" ? "Remove" : "Skip"}</span>
              </button>
            </div>
          </div>
        </article>
      `;
    })
    .join("");

  grid.querySelectorAll("article[data-article-id]").forEach((cardEl) => {
    cardEl.addEventListener("mouseenter", () => {
      const id = cardEl.getAttribute("data-article-id");
      if (id) setFocusedCard(id, false);
    });
  });

  grid.querySelectorAll(".save-btn").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const id = btn.getAttribute("data-save-id");
      if (id) toggleSaveArticle(id);
    });
  });

  grid.querySelectorAll(".dismiss-btn").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const id = btn.getAttribute("data-dismiss-id");
      if (id) {
        if (state.activeCategory === "Saved") {
          toggleSaveArticle(id);
        } else {
          dismissSingleArticle(id);
        }
      }
    });
  });
}

/**
 * Highlight the focused article card for keyboard navigation ('x', 'j', 'k').
 * @param {string} articleId
 * @param {boolean} scrollIntoView
 */
function setFocusedCard(articleId, scrollIntoView = false) {
  state.focusedArticleId = articleId;
  document.querySelectorAll("article[data-article-id]").forEach((el) => {
    if (el.getAttribute("data-article-id") === articleId) {
      el.classList.add("card-focused");
      if (scrollIntoView) {
        el.scrollIntoView({ behavior: "smooth", block: "nearest" });
      }
    } else {
      el.classList.remove("card-focused");
    }
  });
}

const STORAGE_KEYS = {
  SAVED: "pulsemm_saved_v1",
  DISMISSED: "pulsemm_dismissed_v1",
};

/** @returns {Set<string>} */
function getLocalSavedIds() {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.SAVED);
    return new Set(raw ? JSON.parse(raw) : []);
  } catch {
    return new Set();
  }
}

/** @param {Set<string>} set */
function persistLocalSavedIds(set) {
  try {
    localStorage.setItem(STORAGE_KEYS.SAVED, JSON.stringify(Array.from(set)));
  } catch {}
}

/** @returns {Set<string>} */
function getLocalDismissedIds() {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.DISMISSED);
    return new Set(raw ? JSON.parse(raw) : []);
  } catch {
    return new Set();
  }
}

/** @param {Set<string>} set */
function persistLocalDismissedIds(set) {
  try {
    localStorage.setItem(STORAGE_KEYS.DISMISSED, JSON.stringify(Array.from(set)));
  } catch {}
}

/**
 * Load non-dismissed articles from GET /api/articles and merge with local device state.
 * @returns {Promise<ArticlesPayload | null>}
 */
async function loadArticles() {
  try {
    const params = new URLSearchParams();
    if (state.activeCategory && state.activeCategory !== "All") {
      params.set("category", state.activeCategory);
    }
    if (state.searchQuery && state.searchQuery.trim()) {
      params.set("q", state.searchQuery.trim());
    }
    const qs = params.toString();
    const res = await fetch(`/api/articles${qs ? `?${qs}` : ""}`);
    if (!res.ok) return null;
    /** @type {ArticlesPayload} */
    const data = await res.json();

    const localSaved = getLocalSavedIds();
    const localDismissed = getLocalDismissedIds();

    const rawList = (data.articles || []).map((art) => ({
      ...art,
      saved: art.saved || localSaved.has(art.id),
    }));

    if (state.activeCategory === "Saved") {
      state.articles = rawList.filter((a) => a.saved || localSaved.has(a.id));
    } else {
      state.articles = rawList.filter((a) => !localDismissed.has(a.id));
    }

    state.counts = { ...(data.counts || {}) };
    state.counts["Saved"] = localSaved.size;
    state.totalUnread = Math.max(0, (data.total_unread || 0) - localDismissed.size);

    renderSectionSwitch();
    renderCategoryTabs();
    renderArticles();
    return data;
  } catch {
    return null;
  }
}

/**
 * Dismiss a single article with smooth fade-out and persist locally on this device.
 * @param {string} articleId
 */
async function dismissSingleArticle(articleId) {
  const card = document.getElementById(`card-${articleId}`);
  if (card) {
    card.classList.add("card-dismissing");
  }

  // Persist dismissal locally on this device so each user's feed stays private
  const localDismissed = getLocalDismissedIds();
  localDismissed.add(articleId);
  persistLocalDismissedIds(localDismissed);

  // Determine the next focused card before removing
  const idx = state.articles.findIndex((a) => a.id === articleId);
  const removedArticle = idx >= 0 ? state.articles[idx] : null;
  const nextCandidate =
    idx >= 0
      ? state.articles[idx + 1] || state.articles[idx - 1] || null
      : null;

  try {
    fetch(`/api/articles/${encodeURIComponent(articleId)}/dismiss`, {
      method: "POST",
    }).catch(() => {});
  } catch {
    // Continue optimistic removal
  }

  setTimeout(() => {
    state.articles = state.articles.filter((a) => a.id !== articleId);
    if (removedArticle) {
      const cat = removedArticle.category;
      if (state.counts[cat] && state.counts[cat] > 0) {
        state.counts[cat] -= 1;
      }
      if (state.totalUnread > 0) {
        state.totalUnread -= 1;
      }
    }
    state.focusedArticleId = nextCandidate ? nextCandidate.id : null;
    renderCategoryTabs();
    renderArticles();
  }, 200);
}

/**
 * Dismiss all visible articles in the currently active category (or All).
 */
async function dismissVisibleCategory() {
  if (state.articles.length === 0) return;

  const targetCategory = state.activeCategory || "All";
  const localDismissed = getLocalDismissedIds();
  state.articles.forEach((a) => localDismissed.add(a.id));
  persistLocalDismissedIds(localDismissed);

  document.querySelectorAll("article[data-article-id]").forEach((el) => {
    el.classList.add("card-dismissing");
  });

  try {
    fetch("/api/articles/dismiss-category", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ category: targetCategory }),
    }).catch(() => {});
  } catch {
    // Continue
  }

  showStatusPill(`Dismissed ${state.articles.length} stories in ${targetCategory}`);
  setTimeout(() => {
    loadArticles();
  }, 220);
}

let refreshCooldownSeconds = 0;
/** @type {any} */
let refreshTimer = null;

function startRefreshCooldown(seconds = 60) {
  refreshCooldownSeconds = seconds;
  const btn = document.getElementById("refresh-btn");
  const label = document.getElementById("refresh-label");
  if (btn) btn.setAttribute("disabled", "true");

  if (refreshTimer) clearInterval(refreshTimer);
  refreshTimer = setInterval(() => {
    refreshCooldownSeconds -= 1;
    if (refreshCooldownSeconds <= 0) {
      clearInterval(refreshTimer);
      if (btn) btn.removeAttribute("disabled");
      if (label) label.textContent = "Refresh Feeds";
    } else {
      if (label) label.textContent = `Wait (${refreshCooldownSeconds}s)`;
    }
  }, 1000);
}

/**
 * Trigger concurrent fetch across all 180 RSS feeds via POST /api/refresh (with 60s cooldown).
 */
async function triggerRefreshFeeds() {
  if (state.isRefreshing) return;
  if (refreshCooldownSeconds > 0) {
    showStatusPill(`Cooldown: please wait ${refreshCooldownSeconds}s before refreshing again.`);
    return;
  }
  state.isRefreshing = true;

  const btn = document.getElementById("refresh-btn");
  const icon = document.getElementById("refresh-icon");
  const label = document.getElementById("refresh-label");

  if (btn) btn.setAttribute("disabled", "true");
  if (icon) icon.classList.add("animate-spin");
  if (label) label.textContent = "Fetching Feeds…";
  showStatusPill("Fetching all 180 RSS feeds concurrently…");

  try {
    const res = await fetch("/api/refresh", { method: "POST" });
    if (res.ok) {
      const summary = await res.json();
      showStatusPill(
        `+${summary.inserted_articles} new briefs (${summary.succeeded_feeds}/${summary.total_feeds} feeds in ${summary.duration_seconds}s)`
      );
      startRefreshCooldown(60);
    } else if (res.status === 429) {
      const err = await res.json();
      showStatusPill(err.detail || "Cooldown active: please wait before refreshing again.");
      startRefreshCooldown(30);
    } else {
      showStatusPill("Feed refresh encountered an error");
    }
  } catch {
    showStatusPill("Network error while refreshing feeds");
  } finally {
    state.isRefreshing = false;
    if (icon) icon.classList.remove("animate-spin");
    if (refreshCooldownSeconds <= 0) {
      if (btn) btn.removeAttribute("disabled");
      if (label) label.textContent = "Refresh Feeds";
    }
    await loadArticles();
    loadWeather();
    loadMarketRates();
  }
}

/**
 * Toggle bookmark/saved status of an article for the Read Later tab (persisted in localStorage).
 * @param {string} articleId
 */
async function toggleSaveArticle(articleId) {
  const article = state.articles.find((a) => a.id === articleId);
  const willSave = article ? !article.saved : true;

  const localSaved = getLocalSavedIds();
  if (willSave) {
    localSaved.add(articleId);
  } else {
    localSaved.delete(articleId);
  }
  persistLocalSavedIds(localSaved);

  if (article) {
    article.saved = willSave;
  }

  if (willSave) {
    state.counts["Saved"] = localSaved.size;
    showStatusPill("★ Saved to Read Later");
  } else {
    state.counts["Saved"] = localSaved.size;
    showStatusPill("Removed from Saved");
  }
  renderCategoryTabs();

  // If in Saved tab and un-saving, smoothly fade out card
  if (state.activeCategory === "Saved" && !willSave) {
    const card = document.getElementById(`card-${articleId}`);
    if (card) {
      card.classList.add("card-dismissing");
    }
    setTimeout(() => {
      state.articles = state.articles.filter((a) => a.id !== articleId);
      renderArticles();
    }, 200);
  } else {
    renderArticles();
  }

  try {
    fetch(`/api/articles/${encodeURIComponent(articleId)}/toggle-save`, {
      method: "POST",
    }).catch(() => {});
  } catch {
    // Continue
  }
}

/**
 * Global keyboard shortcuts:
 * - 's': Save / Bookmark focused (or top visible) article card
 * - 'x': Dismiss focused (or top visible) article card
 * - 'j': Focus next article card
 * - 'k': Focus previous article card
 * - 'r': Refresh feeds
 */
function setupKeyboardShortcuts() {
  window.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      document.getElementById("briefing-modal")?.classList.add("hidden");
      document.getElementById("health-modal")?.classList.add("hidden");
      return;
    }

    const target = /** @type {HTMLElement | null} */ (event.target);
    if (
      target &&
      (target.tagName === "INPUT" ||
        target.tagName === "TEXTAREA" ||
        target.isContentEditable)
    ) {
      return;
    }
    if (event.metaKey || event.ctrlKey || event.altKey) return;

    if (event.key === "/") {
      event.preventDefault();
      const searchEl = document.getElementById("search-input");
      if (searchEl) searchEl.focus();
      return;
    }

    const key = event.key.toLowerCase();
    if (key === "s") {
      if (state.articles.length === 0) return;
      event.preventDefault();
      const targetId = state.focusedArticleId || state.articles[0].id;
      toggleSaveArticle(targetId);
    } else if (key === "x") {
      if (state.articles.length === 0) return;
      event.preventDefault();
      const targetId = state.focusedArticleId || state.articles[0].id;
      if (state.activeCategory === "Saved") {
        toggleSaveArticle(targetId);
      } else {
        dismissSingleArticle(targetId);
      }
    } else if (key === "j") {
      if (state.articles.length === 0) return;
      event.preventDefault();
      const idx = state.articles.findIndex(
        (a) => a.id === state.focusedArticleId
      );
      const nextIdx =
        idx < 0 ? 0 : Math.min(state.articles.length - 1, idx + 1);
      setFocusedCard(state.articles[nextIdx].id, true);
    } else if (key === "k") {
      if (state.articles.length === 0) return;
      event.preventDefault();
      const idx = state.articles.findIndex(
        (a) => a.id === state.focusedArticleId
      );
      const prevIdx = idx <= 0 ? 0 : idx - 1;
      setFocusedCard(state.articles[prevIdx].id, true);
    } else if (key === "r") {
      event.preventDefault();
      triggerRefreshFeeds();
    } else if (key === "1") {
      event.preventDefault();
      switchSection("myanmar");
    } else if (key === "2") {
      event.preventDefault();
      switchSection("world");
    }
  });
}

document.addEventListener("DOMContentLoaded", async () => {
  const myanmarBtn = document.getElementById("section-myanmar-btn");
  if (myanmarBtn) {
    myanmarBtn.addEventListener("click", () => switchSection("myanmar"));
  }

  const worldBtn = document.getElementById("section-world-btn");
  if (worldBtn) {
    worldBtn.addEventListener("click", () => switchSection("world"));
  }

  renderSectionSwitch();
  // Forbes Theme Toggle (Default Light Paper / Soft Charcoal Dark)
  const themeBtn = document.getElementById("toggle-theme-btn");
  const themeIcon = document.getElementById("theme-icon");
  const themeLabel = document.getElementById("theme-label");

  function applyTheme(isDark) {
    if (isDark) {
      document.documentElement.classList.add("dark");
      if (themeIcon) themeIcon.textContent = "☀️";
      if (themeLabel) themeLabel.textContent = "Light";
      localStorage.setItem("pulsemm_theme", "dark");
    } else {
      document.documentElement.classList.remove("dark");
      if (themeIcon) themeIcon.textContent = "🌙";
      if (themeLabel) themeLabel.textContent = "Dark";
      localStorage.setItem("pulsemm_theme", "light");
    }
  }

  const savedTheme = localStorage.getItem("pulsemm_theme");
  applyTheme(savedTheme === "dark");

  if (themeBtn) {
    themeBtn.addEventListener("click", () => {
      const isCurrentlyDark = document.documentElement.classList.contains("dark");
      applyTheme(!isCurrentlyDark);
    });
  }

  const refreshBtn = document.getElementById("refresh-btn");
  if (refreshBtn) {
    refreshBtn.addEventListener("click", () => triggerRefreshFeeds());
  }

  const dismissCatBtn = document.getElementById("dismiss-category-btn");
  if (dismissCatBtn) {
    dismissCatBtn.addEventListener("click", () => dismissVisibleCategory());
  }

  const toggleMarketBtn = document.getElementById("toggle-market-btn");
  const marketCardsContainer = document.getElementById("market-cards-container");
  const toggleMarketIcon = document.getElementById("toggle-market-icon");
  const toggleMarketLabel = document.getElementById("toggle-market-label");
  if (toggleMarketBtn && marketCardsContainer) {
    toggleMarketBtn.addEventListener("click", () => {
      const isHidden = marketCardsContainer.classList.toggle("hidden");
      if (toggleMarketIcon) toggleMarketIcon.textContent = isHidden ? "▼" : "▲";
      if (toggleMarketLabel) toggleMarketLabel.textContent = isHidden ? "Show Market" : "Hide Market";
    });
  }

  const toggleCalBtn = document.getElementById("toggle-calibrate-btn");
  const calDrawer = document.getElementById("calibrate-drawer");
  if (toggleCalBtn && calDrawer) {
    toggleCalBtn.addEventListener("click", () => {
      calDrawer.classList.toggle("hidden");
    });
  }

  const toggleHistBtn = document.getElementById("toggle-market-history-btn");
  const closeHistBtn = document.getElementById("close-market-history-btn");
  const histDrawer = document.getElementById("market-history-drawer");
  if (toggleHistBtn) {
    toggleHistBtn.addEventListener("click", () => openMarketHistory());
  }
  if (closeHistBtn && histDrawer) {
    closeHistBtn.addEventListener("click", () => histDrawer.classList.add("hidden"));
  }
  if (marketCardsContainer) {
    marketCardsContainer.addEventListener("click", (e) => {
      const target = /** @type {HTMLElement | null} */ (e.target);
      if (!target) return;
      const assetCard = target.closest("[data-open-asset]");
      if (assetCard) {
        const code = assetCard.getAttribute("data-open-asset");
        if (code) openMarketHistory(code);
        return;
      }
      const assetBtn = target.closest("[data-market-asset]");
      if (assetBtn) {
        const code = assetBtn.getAttribute("data-market-asset");
        if (code) {
          state.selectedMarketAsset = code;
          renderMarketHistoryDrawer();
        }
        return;
      }
      const dayBtn = target.closest("[data-select-market-date]");
      if (dayBtn) {
        const dStr = dayBtn.getAttribute("data-select-market-date");
        if (dStr) {
          state.selectedMarketDate = dStr;
          renderMarketHistoryDrawer();
        }
      }
    });
  }

  const saveCalBtn = document.getElementById("save-calibrate-btn");
  if (saveCalBtn) {
    saveCalBtn.addEventListener("click", async () => {
      /** @param {string} id */
      const readNum = (id) => {
        const el = /** @type {HTMLInputElement | null} */ (
          document.getElementById(id)
        );
        if (!el || !el.value.trim()) return null;
        const val = Number(el.value.trim());
        return Number.isFinite(val) && val > 0 ? val : null;
      };

      const pinEl = /** @type {HTMLInputElement | null} */ (
        document.getElementById("cal-pin")
      );
      const pinVal = pinEl && pinEl.value.trim() ? pinEl.value.trim() : "$Billionaire3";

      const payload = {
        usd_mmk: readNum("cal-usd"),
        gold_16pae_mmk: readNum("cal-gold")
          ? Math.round(Number(readNum("cal-gold")))
          : null,
        thb_mmk: readNum("cal-thb"),
        sgd_mmk: readNum("cal-sgd"),
        eur_mmk: readNum("cal-eur"),
        pin: pinVal,
      };

      const res = await fetch("/api/market/calibrate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (res.ok) {
        const data = await res.json();
        renderMarketData(data);
        if (calDrawer) calDrawer.classList.add("hidden");
        showStatusPill("✓ Saved Yangon street market calibration");
      } else if (res.status === 403) {
        showStatusPill("❌ Invalid Admin PIN! Authorization failed.");
      } else {
        showStatusPill("Failed to save market calibration");
      }
    });
  }

  const resetCalBtn = document.getElementById("reset-calibrate-btn");
  if (resetCalBtn) {
    resetCalBtn.addEventListener("click", async () => {
      const pinEl = /** @type {HTMLInputElement | null} */ (
        document.getElementById("cal-pin")
      );
      const pinVal = pinEl && pinEl.value.trim() ? pinEl.value.trim() : "$Billionaire3";

      const res = await fetch(`/api/market/calibrate?pin=${encodeURIComponent(pinVal)}`, { method: "DELETE" });
      if (res.ok) {
        const data = await res.json();
        renderMarketData(data);
        ["cal-usd", "cal-gold", "cal-thb", "cal-sgd", "cal-eur"].forEach(
          (id) => {
            const el = /** @type {HTMLInputElement | null} */ (
              document.getElementById(id)
            );
            if (el) el.value = "";
          }
        );
        if (calDrawer) calDrawer.classList.add("hidden");
        showStatusPill("✓ Reverted to live auto Yangon street scraper");
      } else if (res.status === 403) {
        showStatusPill("❌ Invalid Admin PIN! Authorization failed.");
      } else {
        showStatusPill("Failed to reset market rates");
      }
    });
  }

/**
 * Open and populate the 60-second Morning Executive Brief modal.
 */
async function openMorningBrief() {
  const modal = document.getElementById("briefing-modal");
  const metaEl = document.getElementById("briefing-meta");
  const bodyEl = document.getElementById("briefing-body");
  if (!modal || !metaEl || !bodyEl) return;

  modal.classList.remove("hidden");
  metaEl.textContent = "Generating briefing…";
  bodyEl.innerHTML = `<div class="py-6 text-center text-slate-400">Compiling Myanmar, Cybersecurity, AI, Global &amp; Market signals…</div>`;

  try {
    const res = await fetch("/api/briefing");
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const modeLabel = data.mode === "ai" ? "AI Synthesized (Gemini)" : "Instant Executive Digest";
    metaEl.textContent = `${modeLabel} · ${data.generated_at}`;

    const sectionsHtml = (data.sections || [])
      .map(
        (sec) => `
        <div class="rounded-lg border border-slate-200 dark:border-[#2a2f3a] bg-slate-50/70 dark:bg-[#1a1d24] p-3.5">
          <h3 class="font-sans text-xs font-bold uppercase tracking-wider text-rose-700 dark:text-rose-400 mb-2">${escapeHtml(sec.heading)}</h3>
          <ul class="space-y-1.5">
            ${(sec.items || [])
              .map(
                (item) => `
                <li class="text-[13px] leading-snug">
                  <a href="${escapeHtml(item.url)}" target="_blank" rel="noopener noreferrer" class="font-semibold text-slate-900 dark:text-slate-100 hover:text-rose-700 dark:hover:text-rose-400 hover:underline">
                    ${escapeHtml(item.title)}
                  </a>
                  <span class="ml-1 font-mono text-[10px] text-slate-400">(${escapeHtml(item.source)})</span>
                </li>
              `
              )
              .join("")}
          </ul>
        </div>
      `
      )
      .join("");

    bodyEl.innerHTML = `
      <div class="rounded-lg border border-amber-200 dark:border-amber-900/50 bg-amber-50/70 dark:bg-amber-950/30 px-3.5 py-2.5 font-mono text-xs font-semibold text-amber-900 dark:text-amber-200">
        ${escapeHtml(data.market_line)}
      </div>
      <div class="rounded-lg border border-slate-200 dark:border-[#2a2f3a] bg-white dark:bg-[#1a1d24] p-3.5 text-[13.5px] leading-relaxed whitespace-pre-line text-slate-800 dark:text-slate-200">
        ${escapeHtml(data.executive_summary)}
      </div>
      ${sectionsHtml}
    `;
  } catch (err) {
    metaEl.textContent = "Error";
    bodyEl.innerHTML = `<div class="text-rose-600">Failed to generate briefing. Please try again.</div>`;
  }
}

/**
 * Open and populate the Feed Health & Observability modal.
 */
async function openFeedHealth() {
  const modal = document.getElementById("health-modal");
  const metaEl = document.getElementById("health-meta");
  const bodyEl = document.getElementById("health-body");
  if (!modal || !metaEl || !bodyEl) return;

  modal.classList.remove("hidden");
  bodyEl.innerHTML = `<div class="py-6 text-center text-slate-400">Loading feed telemetry…</div>`;

  try {
    const res = await fetch("/api/health/feeds");
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const h = await res.json();
    const intervalMin = Math.round((h.auto_refresh_interval_seconds || 1800) / 60);
    metaEl.textContent = `Last refresh: ${h.last_refresh_at} · Auto-refresh every ${intervalMin} min`;

    const catRows = Object.entries(h.category_summary || {})
      .map(
        ([cat, stats]) => `
        <div class="flex items-center justify-between rounded border border-slate-200 dark:border-[#2a2f3a] px-3 py-1.5 text-xs">
          <span class="font-medium text-slate-800 dark:text-slate-200 truncate pr-2">${escapeHtml(cat)}</span>
          <span class="font-mono shrink-0 ${stats.failed > 0 ? "text-amber-600 dark:text-amber-400" : "text-emerald-600 dark:text-emerald-400"}">
            ${stats.ok}/${stats.total} ok
          </span>
        </div>
      `
      )
      .join("");

    const failedHtml =
      h.failed_details && h.failed_details.length > 0
        ? `
        <div>
          <h3 class="font-sans text-xs font-bold uppercase tracking-wider text-rose-700 dark:text-rose-400 mb-2">Failing Feeds (${h.failed_details.length})</h3>
          <div class="space-y-1.5">
            ${h.failed_details
              .map(
                (f) => `
                <div class="rounded border border-rose-200 dark:border-rose-900/50 bg-rose-50/60 dark:bg-rose-950/20 px-3 py-1.5 text-xs">
                  <div class="font-semibold text-rose-900 dark:text-rose-200">${escapeHtml(f.name)} <span class="font-mono text-[10px]">[${escapeHtml(f.error || String(f.status_code || "ERR"))}]</span></div>
                  <div class="font-mono text-[10px] text-slate-500 truncate">${escapeHtml(f.url)}</div>
                </div>
              `
              )
              .join("")}
          </div>
        </div>
      `
        : `<div class="rounded border border-emerald-200 dark:border-emerald-900/50 bg-emerald-50/60 dark:bg-emerald-950/20 px-3 py-2 text-xs font-semibold text-emerald-800 dark:text-emerald-300">All refreshed feeds are healthy with 0 errors.</div>`;

    bodyEl.innerHTML = `
      <div class="grid grid-cols-3 gap-2.5 text-center">
        <div class="rounded-lg border border-slate-200 dark:border-[#2a2f3a] bg-slate-50 dark:bg-[#1a1d24] p-3">
          <div class="font-mono text-lg font-bold text-emerald-600 dark:text-emerald-400">${h.succeeded_feeds}/${h.total_feeds}</div>
          <div class="text-[11px] text-slate-500">Healthy Feeds (${h.success_rate_pct}%)</div>
        </div>
        <div class="rounded-lg border border-slate-200 dark:border-[#2a2f3a] bg-slate-50 dark:bg-[#1a1d24] p-3">
          <div class="font-mono text-lg font-bold ${h.failed_feeds > 0 ? "text-rose-600" : "text-slate-900 dark:text-white"}">${h.failed_feeds}</div>
          <div class="text-[11px] text-slate-500">Failed Feeds</div>
        </div>
        <div class="rounded-lg border border-slate-200 dark:border-[#2a2f3a] bg-slate-50 dark:bg-[#1a1d24] p-3">
          <div class="font-mono text-lg font-bold text-slate-900 dark:text-white">${h.duration_seconds}s</div>
          <div class="text-[11px] text-slate-500">Refresh Latency</div>
        </div>
      </div>
      ${failedHtml}
      <div>
        <h3 class="font-sans text-xs font-bold uppercase tracking-wider text-slate-500 mb-2">Per-Category Breakdown</h3>
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-1.5">${catRows}</div>
      </div>
    `;
  } catch (err) {
    bodyEl.innerHTML = `<div class="text-rose-600">Failed to load feed health metrics.</div>`;
  }
}

  setupKeyboardShortcuts();

  // Wire FTS5 Instant Search Bar
  const searchInput = /** @type {HTMLInputElement | null} */ (
    document.getElementById("search-input")
  );
  const searchClearBtn = document.getElementById("search-clear-btn");
  /** @type {number | null} */
  let searchTimer = null;
  if (searchInput) {
    searchInput.addEventListener("input", () => {
      state.searchQuery = searchInput.value.trim();
      if (searchClearBtn) {
        searchClearBtn.classList.toggle("hidden", !state.searchQuery);
      }
      if (searchTimer) window.clearTimeout(searchTimer);
      searchTimer = window.setTimeout(() => {
        loadArticles();
      }, 200);
    });
    searchInput.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        searchInput.value = "";
        state.searchQuery = "";
        if (searchClearBtn) searchClearBtn.classList.add("hidden");
        searchInput.blur();
        loadArticles();
      }
    });
  }
  if (searchClearBtn && searchInput) {
    searchClearBtn.addEventListener("click", () => {
      searchInput.value = "";
      state.searchQuery = "";
      searchClearBtn.classList.add("hidden");
      loadArticles();
    });
  }

  // Wire Morning Brief Modal
  const briefingBtn = document.getElementById("briefing-btn");
  const briefingModal = document.getElementById("briefing-modal");
  const closeBriefingBtn = document.getElementById("close-briefing-btn");
  if (briefingBtn) briefingBtn.addEventListener("click", openMorningBrief);
  if (closeBriefingBtn && briefingModal) {
    closeBriefingBtn.addEventListener("click", () => briefingModal.classList.add("hidden"));
  }
  if (briefingModal) {
    briefingModal.addEventListener("click", (e) => {
      if (e.target === briefingModal) briefingModal.classList.add("hidden");
    });
  }

  // Wire Feed Health Modal
  const healthBtn = document.getElementById("health-btn");
  const healthModal = document.getElementById("health-modal");
  const closeHealthBtn = document.getElementById("close-health-btn");
  if (healthBtn) healthBtn.addEventListener("click", openFeedHealth);
  if (closeHealthBtn && healthModal) {
    closeHealthBtn.addEventListener("click", () => healthModal.classList.add("hidden"));
  }
  if (healthModal) {
    healthModal.addEventListener("click", (e) => {
      if (e.target === healthModal) healthModal.classList.add("hidden");
    });
  }

  updateDismissCategoryButtonLabel();

  loadWeather();
  loadMarketRates();

  const initialData = await loadArticles();
  if (initialData && initialData.total_unread === 0) {
    triggerRefreshFeeds();
  }

  // Auto-update Gold, Currency & Weather every 15 minutes
  setInterval(() => {
    loadWeather();
    loadMarketRates();
  }, 15 * 60 * 1000);

  // Sync latest articles from backend every 5 minutes
  setInterval(() => {
    if (!state.isRefreshing) {
      loadArticles();
    }
  }, 5 * 60 * 1000);

  // Also refresh Market, Weather & Articles when returning to the browser tab
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && !state.isRefreshing) {
      loadWeather();
      loadMarketRates();
      loadArticles();
    }
  });
});
