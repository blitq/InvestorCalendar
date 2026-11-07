// TradingView-style stock chart: candlesticks or line, volume, SMA/EMA, Bollinger bands, RSI, MACD,
// your buys/sells and dividends as markers, and your average cost as a price line.
import { sma, ema, bollinger, rsi, macd } from './indicators.js';
import { splitAdjusted, timeToISO, firstOnOrAfter } from './masterdata.js';
import { addDays } from './engine.js';
import { loadMeta } from './data.js';
import { locale, t as tr } from './i18n.js';
import { $, $$, esc, num, qty, money, pct, cls, fmtDate, cssVar } from './ui.js';

const KEY = 'scrabfree_stock';
const RANGES = [['1M', 30], ['3M', 91], ['6M', 182], ['YTD', 'ytd'], ['1Y', 365], ['3Y', 1096], ['5Y', 1827], ['All', null]];
const INDICATORS = [['sma50', 'SMA 50'], ['sma200', 'SMA 200'], ['ema20', 'EMA 20'], ['bb', 'Bollinger 20'], ['vol', 'Volume'], ['rsi', 'RSI 14'], ['macd', 'MACD'], ['divs', 'Dividends']];
const DEFAULTS = { range: '1Y', type: 'candles', on: { sma50: true, sma200: true, ema20: false, bb: false, vol: true, rsi: false, macd: false, divs: true } };

const loadState = () => { try { const s = JSON.parse(localStorage.getItem(KEY) || '{}'); return { ...DEFAULTS, ...s, on: { ...DEFAULTS.on, ...(s.on || {}) } }; } catch { return structuredClone(DEFAULTS); } };
const saveState = (s) => { try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* ignore */ } };

const cache = new Map();
async function loadOhlc(ticker) {
  if (cache.has(ticker)) return cache.get(ticker);
  const meta = await loadMeta();
  const f = meta.files?.[ticker]?.replace(/^history\//, 'ohlc/');
  const p = f ? fetch(`data/${f}`, { cache: 'no-cache' }).then((r) => (r.ok ? r.json() : null)).catch(() => null) : Promise.resolve(null);
  cache.set(ticker, p);
  return p;
}

/**
 * Render into `host`. opts: { ticker, currency, history (close history from the market, fallback),
 * trades: [{date, type, quantity, price}], avgPrice, height }
 */
export async function stockChart(host, { ticker, currency, history, trades = [], avgPrice = null, height = 420 }) {
  const LW = window.LightweightCharts;
  if (!LW) { host.innerHTML = '<p class="muted">Chart library failed to load.</p>'; return; }
  const st = loadState();
  host.innerHTML = `
    <div class="tv-toolbar">
      <div class="seg" data-k="range">${RANGES.map(([l]) => `<button data-r="${l}">${l}</button>`).join('')}</div>
      <span class="tv-sep"></span>
      <div class="seg" data-k="type"><button data-t="candles" title="Candlesticks">▮▯</button><button data-t="line" title="Line">╱</button></div>
      <details class="dropdown"><summary class="btn sm-btn">${tr('Indicators')} ▾</summary><div class="dd-body" data-k="ind">
        ${INDICATORS.map(([k, l]) => `<label class="check small"><input type="checkbox" data-on="${k}"> ${l}</label>`).join('')}</div></details>
      <span class="grow"></span>
      <button class="icon-btn tv-btn" data-k="fit" title="Fit">⤢</button>
    </div>
    <div class="tv-box" style="height:${height}px"><div class="tv-legend"></div></div>`;
  const box = $('.tv-box', host), legend = $('.tv-legend', box);

  const raw = await loadOhlc(ticker);
  let bars;
  if (raw?.dates?.length) {
    bars = raw.dates.map((d, i) => ({ time: d, open: raw.o[i], high: raw.h[i], low: raw.l[i], close: raw.c[i], volume: raw.v[i] }));
  } else if (history?.dates?.length) { // no OHLC file: close-only, split-adjusted
    const adj = splitAdjusted(history.dates, history.close, history.splits || []);
    bars = history.dates.map((d, i) => ({ time: d, open: adj[i], high: adj[i], low: adj[i], close: adj[i], volume: 0 })).filter((b) => b.close !== null);
  } else { box.innerHTML = '<p class="muted">No price history for this ticker.</p>'; return; }
  const times = bars.map((b) => b.time);
  const closes = bars.map((b) => b.close);
  const fmtP = (p) => money(p, currency, { digits: Math.abs(p) > 0 && Math.abs(p) < 1 ? 4 : 2 });
  const priceFormat = { type: 'custom', minMove: 0.0001, formatter: fmtP };
  const up = cssVar('--pos') || '#059669', down = cssVar('--neg') || '#dc2626';

  let chart = null, lines = [], mainSeries = null;
  const indicatorData = (vals) => vals.map((v, i) => (v === null ? null : { time: times[i], value: v })).filter(Boolean);

  function draw(keepRange) {
    const prev = keepRange && chart ? chart.timeScale().getVisibleRange() : null;
    chart?.remove();
    lines = [];
    chart = LW.createChart(box, {
      autoSize: true,
      layout: { background: { type: 'solid', color: cssVar('--card') }, textColor: cssVar('--muted'), fontFamily: getComputedStyle(document.body).fontFamily, fontSize: 11 },
      grid: { vertLines: { color: cssVar('--border') + '80' }, horzLines: { color: cssVar('--border') + '80' } },
      crosshair: { mode: LW.CrosshairMode.Normal },
      rightPriceScale: { borderVisible: false },
      timeScale: { borderVisible: false, rightOffset: 3 },
      localization: { locale: locale() || navigator.language },
    });
    box.appendChild(legend);
    // price
    if (st.type === 'candles') {
      mainSeries = chart.addSeries(LW.CandlestickSeries, { upColor: up, downColor: down, borderVisible: false, wickUpColor: up, wickDownColor: down, priceFormat, priceLineVisible: true });
      mainSeries.setData(bars.map(({ time, open, high, low, close }) => ({ time, open, high, low, close })));
    } else {
      mainSeries = chart.addSeries(LW.AreaSeries, { lineColor: cssVar('--accent'), topColor: cssVar('--accent') + '44', bottomColor: cssVar('--accent') + '05', lineWidth: 2, priceFormat });
      mainSeries.setData(bars.map((b) => ({ time: b.time, value: b.close })));
    }
    const overlay = (key, name, color, vals, opts = {}) => {
      const s = chart.addSeries(LW.LineSeries, { color, lineWidth: 1.5, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false, priceFormat, ...opts });
      s.setData(indicatorData(vals));
      lines.push({ key, name, color, vals });
    };
    if (st.on.sma50) overlay('sma50', 'SMA 50', '#f59e0b', sma(closes, 50));
    if (st.on.sma200) overlay('sma200', 'SMA 200', '#8b5cf6', sma(closes, 200));
    if (st.on.ema20) overlay('ema20', 'EMA 20', '#06b6d4', ema(closes, 20));
    if (st.on.bb) {
      const b = bollinger(closes, 20, 2);
      overlay('bbu', 'BB upper', '#94a3b8', b.upper, { lineStyle: LW.LineStyle.Dotted });
      overlay('bbm', 'BB mid', '#94a3b8', b.mid, { lineWidth: 1 });
      overlay('bbl', 'BB lower', '#94a3b8', b.lower, { lineStyle: LW.LineStyle.Dotted });
    }
    if (avgPrice) mainSeries.createPriceLine({ price: avgPrice, color: cssVar('--accent'), lineWidth: 1, lineStyle: LW.LineStyle.Dashed, axisLabelVisible: true, title: tr('avg cost') });

    // markers: your trades and dividends
    const ms = [];
    const at = (d) => { const k = firstOnOrAfter(times, d); return k < 0 ? null : times[k]; };
    for (const t of trades) {
      const time = at(t.date); if (!time) continue;
      if (t.type === 'BUY') ms.push({ time, position: 'belowBar', color: up, shape: 'arrowUp', text: `B ${qty(t.quantity)}` });
      if (t.type === 'SELL') ms.push({ time, position: 'aboveBar', color: down, shape: 'arrowDown', text: `S ${qty(t.quantity)}` });
    }
    if (st.on.divs) for (const [d, v] of history?.dividends || []) { const time = at(d); if (time) ms.push({ time, position: 'belowBar', color: '#0d9488', shape: 'circle', text: 'D', size: 0.6 }); }
    ms.sort((a, b) => a.time.localeCompare(b.time));
    LW.createSeriesMarkers(mainSeries, ms);

    // lower panes
    let pane = 0;
    if (st.on.vol && bars.some((b) => b.volume)) {
      pane++;
      const v = chart.addSeries(LW.HistogramSeries, { priceFormat: { type: 'volume' }, priceLineVisible: false, lastValueVisible: false }, pane);
      v.setData(bars.map((b, i) => ({ time: b.time, value: b.volume, color: (i && b.close < bars[i - 1].close ? down : up) + '99' })));
    }
    if (st.on.rsi) {
      pane++;
      const r = chart.addSeries(LW.LineSeries, { color: '#8b5cf6', lineWidth: 1.5, priceLineVisible: false, priceFormat: { type: 'custom', minMove: 0.1, formatter: (p) => num(p, 0) } }, pane);
      const vals = rsi(closes, 14);
      r.setData(indicatorData(vals));
      r.createPriceLine({ price: 70, color: down, lineStyle: LW.LineStyle.Dashed, lineWidth: 1, axisLabelVisible: false });
      r.createPriceLine({ price: 30, color: up, lineStyle: LW.LineStyle.Dashed, lineWidth: 1, axisLabelVisible: false });
      lines.push({ key: 'rsi', name: 'RSI 14', color: '#8b5cf6', vals, plain: true });
    }
    if (st.on.macd) {
      pane++;
      const m = macd(closes);
      const pf = { type: 'custom', minMove: 0.0001, formatter: (p) => num(p, 2) };
      const h = chart.addSeries(LW.HistogramSeries, { priceLineVisible: false, lastValueVisible: false, priceFormat: pf }, pane);
      h.setData(m.hist.map((v, i) => (v === null ? null : { time: times[i], value: v, color: (v >= 0 ? up : down) + '88' })).filter(Boolean));
      const l = chart.addSeries(LW.LineSeries, { color: '#3b82f6', lineWidth: 1.5, priceLineVisible: false, lastValueVisible: false, priceFormat: pf }, pane);
      l.setData(indicatorData(m.line));
      const s = chart.addSeries(LW.LineSeries, { color: '#f59e0b', lineWidth: 1, priceLineVisible: false, lastValueVisible: false, priceFormat: pf }, pane);
      s.setData(indicatorData(m.signal));
      lines.push({ key: 'macd', name: 'MACD', color: '#3b82f6', vals: m.line, plain: true });
    }
    const panes = chart.panes();
    for (let i = 1; i < panes.length; i++) panes[i].setHeight(Math.round(box.clientHeight * (panes.length > 2 ? 0.16 : 0.22)));

    chart.subscribeCrosshairMove((p) => renderLegend(p?.time ? timeToISO(p.time) : null));
    if (prev) chart.timeScale().setVisibleRange(prev); else applyRange();
    renderLegend(null);
  }

  function applyRange() {
    const r = RANGES.find(([l]) => l === st.range)?.[1];
    const last = times[times.length - 1];
    if (r === null || r === undefined) { chart.timeScale().fitContent(); return; }
    const from = r === 'ytd' ? `${last.slice(0, 4)}-01-01` : addDays(last, -r);
    chart.timeScale().setVisibleRange({ from: times[Math.max(0, firstOnOrAfter(times, from))], to: last });
  }

  function renderLegend(time) {
    const k = time ? Math.max(0, firstOnOrAfter(times, time)) : times.length - 1;
    const b = bars[k], prev = bars[k - 1];
    if (!b) return;
    const ch = prev ? b.close / prev.close - 1 : null;
    const ohlc = st.type === 'candles'
      ? `<span>O <b>${fmtP(b.open)}</b></span><span>H <b>${fmtP(b.high)}</b></span><span>L <b>${fmtP(b.low)}</b></span><span>C <b>${fmtP(b.close)}</b></span>`
      : `<span><b>${fmtP(b.close)}</b></span>`;
    legend.innerHTML = `<div class="tv-date">${esc(ticker)} · ${fmtDate(b.time, { weekday: 'short', year: 'numeric', month: 'short', day: 'numeric' })}</div>
      <div class="tv-ohlc">${ohlc}<span class="${cls(ch)}">${pct(ch)}</span>${b.volume ? `<span>Vol <b>${num(b.volume, 0)}</b></span>` : ''}</div>
      ${(history?.dividends || []).filter(([d]) => d === b.time).map(([, v]) => `<div class="tv-ev div">● ${tr('dividend')} ${money(v, currency, { digits: 4 })}</div>`).join('')}
      ${lines.filter((l) => l.vals[k] !== null && l.vals[k] !== undefined).map((l) => `<div class="tv-row"><i style="background:${l.color}"></i><span>${l.name}</span><b>${l.plain ? num(l.vals[k], 2) : fmtP(l.vals[k])}</b></div>`).join('')}`;
  }

  function sync() {
    $$('[data-k="range"] button', host).forEach((b) => b.classList.toggle('on', b.dataset.r === st.range));
    $$('[data-k="type"] button', host).forEach((b) => b.classList.toggle('on', b.dataset.t === st.type));
    $$('[data-k="ind"] input', host).forEach((c) => { c.checked = !!st.on[c.dataset.on]; });
  }
  $('[data-k="range"]', host).addEventListener('click', (e) => { const b = e.target.closest('[data-r]'); if (!b) return; st.range = b.dataset.r; saveState(st); sync(); applyRange(); });
  $('[data-k="type"]', host).addEventListener('click', (e) => { const b = e.target.closest('[data-t]'); if (!b) return; st.type = b.dataset.t; saveState(st); sync(); draw(true); });
  $('[data-k="ind"]', host).addEventListener('change', (e) => { const c = e.target.closest('[data-on]'); if (!c) return; st.on[c.dataset.on] = c.checked; saveState(st); draw(true); });
  $('[data-k="fit"]', host).addEventListener('click', () => { st.range = 'All'; saveState(st); sync(); chart.timeScale().fitContent(); });
  box.addEventListener('dblclick', () => chart.timeScale().fitContent());
  // close the indicators menu on any click outside it (the listener removes itself once the chart is gone)
  const closeMenus = (e) => {
    if (!host.isConnected) { document.removeEventListener('click', closeMenus); return; }
    for (const d of $$('details.dropdown[open]', host)) if (!d.contains(e.target)) d.open = false;
  };
  document.addEventListener('click', closeMenus);
  sync();
  draw(false);
  return { remove: () => chart?.remove() };
}
