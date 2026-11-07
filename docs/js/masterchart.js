// Master chart, TradingView style, built on TradingView's open-source Lightweight Charts.
// Drag to pan, wheel/pinch to zoom, crosshair with a live legend, Value or % (compare) mode,
// a lower pane (dividends / deposits / drawdown), trade and event markers, log scale,
// compare with benchmarks or any tracked ticker, summary of the visible range, PNG / CSV.
import { computePortfolio, addDays, benchmarkSeries, Series } from './engine.js';
import { buildMasterData, toLW, splitAdjusted, snapToTimes, monthlyBars, timeToISO, firstOnOrAfter, monthlyChanges, stackSeries } from './masterdata.js';
import { loadHistories } from './data.js';
import { t as tr, locale } from './i18n.js';
import { $, $$, esc, money, num, pct, cls, fmtDate, cssVar, PALETTE, download, toast } from './ui.js';

const KEY = 'scrabfree_master2';
const RANGES = [['1M', 30], ['3M', 91], ['6M', 182], ['YTD', 'ytd'], ['1Y', 365], ['3Y', 1096], ['5Y', 1827], ['All', null]];
const COMPARE_COLORS = ['#f59e0b', '#ec4899', '#06b6d4', '#84cc16', '#a855f7', '#f97316', '#14b8a6', '#6366f1'];
const VALUE_SERIES = [['value', 'Value'], ['invested', 'Net invested'], ['profit', 'Profit'], ['ret', 'Return %']];
const MARKERS = [['trades', 'Buys & sells'], ['divs', 'Dividends'], ['events', 'Earnings & ex-dividend']];
const PANES = [['none', 'No lower pane'], ['profit', 'Profit (monthly)'], ['dividends', 'Dividends (monthly)'], ['flows', 'Net deposits (monthly)'], ['drawdown', 'Drawdown']];
const MIX_COLORS = ['#3b82f6', '#10b981', '#f59e0b', '#ef4444', '#8b5cf6', '#06b6d4', '#ec4899', '#84cc16', '#64748b'];

const DEFAULTS = {
  range: '1Y', mode: 'value', log: false, lower: 'dividends',
  on: { value: true, invested: true, profit: false, ret: false, trades: true, divs: false, events: false },
  compare: [], assets: [],
};

function loadState() {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) || '{}');
    return { ...DEFAULTS, ...s, on: { ...DEFAULTS.on, ...(s.on || {}) } };
  } catch { return structuredClone(DEFAULTS); }
}
const saveState = (st) => { try { localStorage.setItem(KEY, JSON.stringify(st)); } catch { /* ignore */ } };

function rangeFrom(range, firstDate, today) {
  const r = RANGES.find(([l]) => l === range)?.[1];
  if (r === null || r === undefined) return firstDate;
  if (r === 'ytd') return `${today.slice(0, 4)}-01-01`;
  const d = addDays(today, -r);
  return d < firstDate ? firstDate : d;
}

let chartRef = null;
let abortPrev = null;

export async function masterChart(el, ctx, events = []) {
  abortPrev?.abort();
  abortPrev = new AbortController();
  const sig = { signal: abortPrev.signal };
  chartRef?.remove(); chartRef = null;
  const LW = window.LightweightCharts;
  if (!LW) { el.innerHTML = '<div class="card"><p class="muted">Chart library failed to load.</p></div>'; return; }

  const st = loadState();
  const base = ctx.base;
  const today = ctx.result.today;
  const benchList = ctx.benchmarks.filter((b) => ctx.market.prices[b]?.length);
  const held = ctx.result.holdings.map((h) => h.ticker).filter((t) => ctx.market.prices[t]?.length && !ctx.market.quotes[t]?.bond && !ctx.market.quotes[t]?.custom);
  const tracked = (ctx.meta.tickers || []).filter((t) => !held.includes(t) && !benchList.includes(t));
  const allAssets = [...ctx.result.holdings, ...ctx.result.closed].map((h) => h.ticker).sort();
  st.assets = st.assets.filter((a) => allAssets.includes(a));
  st.compare = st.compare.filter((t) => benchList.includes(t) || ctx.meta.files?.[t]);
  const nameOf = (t) => ctx.meta.benchmarks?.[t] || t;

  el.innerHTML = `
  <div class="card master tv" id="tvCard">
    <div class="tv-toolbar">
      <div class="seg" id="mRange">${RANGES.map(([l]) => `<button data-r="${l}">${l}</button>`).join('')}</div>
      <span class="tv-sep"></span>
      <div class="seg" id="mMode"><button data-m="value" title="Portfolio value in ${base}">${esc(base)}</button><button data-m="pct" title="Compare returns in % from the start of the visible range">%</button><button data-m="mix" title="Value of each holding, stacked">${tr('Mix')}</button></div>
      <details class="dropdown" id="mSeries"><summary class="btn sm-btn">Series ▾</summary><div class="dd-body" id="mSeriesBody"></div></details>
      <details class="dropdown" id="mCompare"><summary class="btn sm-btn">Compare ▾</summary><div class="dd-body wide" id="mCompareBody"></div></details>
      <select id="mLower" class="sm" title="Lower pane">${PANES.map(([k, l]) => `<option value="${k}">${l}</option>`).join('')}</select>
      <details class="dropdown" id="mAssets"><summary class="btn sm-btn" id="mAssetsLbl"></summary>
        <div class="dd-body"><div class="row gap"><button class="btn sm-btn" data-all>All</button><button class="btn sm-btn" data-open>Open only</button></div>
        ${allAssets.map((t) => `<label class="check small"><input type="checkbox" value="${esc(t)}"> ${esc(t)}</label>`).join('')}</div>
      </details>
      <span class="grow"></span>
      <button class="icon-btn tv-btn" id="mLog" title="Logarithmic scale">log</button>
      <button class="icon-btn tv-btn" id="mFit" title="Fit all data (double-click the chart)">⤢</button>
      <button class="icon-btn tv-btn" id="mPng" title="Download PNG">⇩ PNG</button>
      <button class="icon-btn tv-btn" id="mCsv" title="Download visible data as CSV">⇩ CSV</button>
      <button class="icon-btn tv-btn" id="mFull" title="Full screen">⛶</button>
    </div>
    <div class="tv-box" id="mBox"><div class="tv-legend" id="mLegend"></div></div>
    <div class="muted small hint">Drag to pan · scroll or pinch to zoom · drag the price axis to stretch it · double-click to fit</div>
    <div class="summary" id="mSummary"></div>
  </div>`;

  // ---------------------------------------------------------------- data
  const memo = new Map();
  const resultFor = () => {
    if (!st.assets.length || st.assets.length === allAssets.length) return { r: ctx.result, txs: ctx.txs, filtered: false };
    const key = st.assets.join(',');
    if (!memo.has(key)) {
      const set = new Set(st.assets);
      const txs = ctx.txs.filter((t) => t.ticker && set.has(t.ticker));
      memo.set(key, { r: computePortfolio(txs, ctx.market, { base, autoDividends: ctx.settings.autoDividends, estimateWithholding: ctx.settings.estimateWithholding, today }), txs, filtered: true });
    }
    return memo.get(key);
  };
  const extraHist = {}; // histories of compare tickers not in ctx.market
  async function ensureCompareData() {
    const need = st.compare.filter((t) => !ctx.market.prices[t]?.length && !extraHist[t]);
    if (need.length) Object.assign(extraHist, await loadHistories(need));
  }
  /** % compare line for a ticker: split-adjusted close in base currency. */
  function compareData(t, times0) {
    const h = ctx.market.histories[t] || extraHist[t];
    if (!h) return [];
    const ccy = ctx.market.currency(t) || h.currency || 'USD';
    const adj = splitAdjusted(h.dates, h.close, h.splits || []);
    return toLW(h.dates, adj, { map: (v, i) => v * (ctx.market.fxRate(ccy, base, h.dates[i]) ?? 1) }).filter((p) => p.time >= times0);
  }

  // ---------------------------------------------------------------- chart
  const box = $('#mBox', el);
  const theme = () => ({
    layout: { background: { type: 'solid', color: cssVar('--card') }, textColor: cssVar('--muted'), fontFamily: getComputedStyle(document.body).fontFamily, fontSize: 11 },
    grid: { vertLines: { color: cssVar('--border') + '80' }, horzLines: { color: cssVar('--border') + '80' } },
  });
  const axisFmt = (p) => money(p, base, { compact: Math.abs(p) >= 1e4 });
  let chart = null;
  // The chart is rebuilt on every redraw (series, panes and scales change); the visible range is kept.
  function makeChart() {
    chartRef?.remove();
    chart = LW.createChart(box, {
      autoSize: true,
      ...theme(),
      crosshair: { mode: LW.CrosshairMode.Normal, vertLine: { labelBackgroundColor: cssVar('--accent') }, horzLine: { labelBackgroundColor: cssVar('--accent') } },
      rightPriceScale: { borderVisible: false, scaleMargins: { top: 0.08, bottom: 0.05 } },
      leftPriceScale: { borderVisible: false, visible: false },
      timeScale: { borderVisible: false, rightOffset: 3, minBarSpacing: 0.2 },
      localization: { locale: locale() || navigator.language }, // axis formats come from each series' priceFormat
    });
    chartRef = chart;
    chart.subscribeCrosshairMove((p) => renderLegend(p?.time ? timeToISO(p.time) : null));
    chart.timeScale().subscribeVisibleTimeRangeChange(onRange);
    box.appendChild($('#mLegend', el)); // keep the legend above the chart canvas
  }

  let lines = [];      // [{ key, name, color, series, data, fmt }]
  let markerItems = new Map();
  let times = [];       // chart times of the main series
  let current = null;   // { r, filtered }

  function addLine(key, name, color, data, opts = {}, fmt = 'money') {
    const kind = opts.kind || 'line';
    const pane = opts.pane || 0;
    const common = { priceLineVisible: false, lastValueVisible: true, title: '', ...opts.series };
    let series;
    if (kind === 'area') series = chart.addSeries(LW.AreaSeries, { lineColor: color, topColor: color + '55', bottomColor: color + '05', lineWidth: 2, ...common }, pane);
    else if (kind === 'hist') series = chart.addSeries(LW.HistogramSeries, { color, ...common }, pane);
    else series = chart.addSeries(LW.LineSeries, { color, lineWidth: 2, ...common }, pane);
    if (fmt === 'money') series.applyOptions({ priceFormat: { type: 'custom', minMove: 0.01, formatter: axisFmt } });
    if (fmt === 'pct') series.applyOptions({ priceFormat: { type: 'custom', minMove: 0.01, formatter: (p) => `${num(p, Math.abs(p) >= 100 ? 0 : 1)}%` } });
    series.setData(data);
    const shown = opts.legendData || data; // stacked areas plot cumulative tops but list their own values
    lines.push({ key, name, color, series, data: shown, fmt, times: shown.map((p) => p.time) });
    return series;
  }

  // per-holding daily values (memoised per asset selection)
  const mixMemo = new Map();
  function mixSeries(r, txs) {
    const key = st.assets.join(',') || '*';
    if (mixMemo.has(key)) return mixMemo.get(key);
    const s = r.series;
    const groups = new Map();
    for (const t of txs) if (t.ticker) (groups.get(t.ticker) || groups.set(t.ticker, []).get(t.ticker)).push(t);
    const per = [];
    for (const [ticker, list] of groups) {
      const rr = computePortfolio(list, ctx.market, { base, autoDividends: false, today });
      const m = new Map(rr.series.dates.map((d, i) => [d, rr.series.value[i]]));
      per.push({ name: ticker, values: s.dates.map((d) => m.get(d) ?? 0), last: rr.totals.value });
    }
    per.sort((a, b) => b.last - a.last);
    const top = per.slice(0, 8), rest = per.slice(8);
    const out = top.map((x, i) => ({ ...x, color: MIX_COLORS[i % MIX_COLORS.length] }));
    if (rest.length) out.push({ name: tr('Other'), color: '#94a3b8', values: s.dates.map((_, i) => rest.reduce((a, x) => a + x.values[i], 0)) });
    // whatever the positions do not explain is cash (in cash-tracking portfolios)
    const cash = s.dates.map((_, i) => Math.max(0, s.value[i] - out.reduce((a, x) => a + x.values[i], 0)));
    if (cash.some((v) => v > 1)) out.push({ name: tr('Cash'), color: '#cbd5e1', values: cash });
    out.reverse(); // stack bottom-up: cash/other at the bottom, largest holding on top
    mixMemo.set(key, out);
    return out;
  }

  async function draw({ keepRange = false } = {}) {
    syncControls();
    saveState(st);
    const prevRange = keepRange && chart ? chart.timeScale().getVisibleRange() : null;
    lines = [];
    makeChart();
    const { r, txs, filtered } = resultFor();
    current = { r, filtered };
    const s = r.series;
    if (!s.dates.length) { $('#mLegend', el).innerHTML = '<span class="muted">No data for this selection.</span>'; return; }
    const keep = (i) => s.flow[i] !== 0;
    const pctMode = st.mode === 'pct';
    const mixMode = st.mode === 'mix';

    chart.priceScale('right').applyOptions({ mode: pctMode ? LW.PriceScaleMode.Percentage : st.log && !mixMode ? LW.PriceScaleMode.Logarithmic : LW.PriceScaleMode.Normal });
    chart.priceScale('left').applyOptions({ visible: !pctMode && !mixMode && st.on.ret });

    const accent = cssVar('--accent');
    let main;
    if (mixMode) {
      // stacked value per holding (top 8 + other + cash), like Scrab's composition chart
      const per = mixSeries(r, txs);
      const tops = stackSeries(per.map((x) => x.values));
      for (let k = per.length - 1; k >= 0; k--) {
        const color = per[k].color;
        const sr = addLine(`mix:${per[k].name}`, per[k].name, color, toLW(s.dates, tops[k], { keep }),
          { kind: 'area', series: { lineWidth: 1, topColor: color + 'cc', bottomColor: color + 'cc', lineColor: color, lastValueVisible: false }, legendData: toLW(s.dates, per[k].values, { keep }) });
        if (k === per.length - 1) main = sr;
      }
    } else if (!pctMode) {
      if (st.on.value) main = addLine('value', tr('Value'), accent, toLW(s.dates, s.value, { keep }), { kind: 'area' });
      if (st.on.invested) {
        const sr = addLine('invested', tr('Net invested'), cssVar('--muted'), toLW(s.dates, s.invested, { keep }), { series: { lineWidth: 1, lineStyle: LW.LineStyle.Dashed, lineType: LW.LineType.WithSteps } });
        main ??= sr;
      }
      if (st.on.profit && !st.log) { const sr = addLine('profit', tr('Profit'), '#10b981', toLW(s.dates, s.value.map((v, i) => v - s.invested[i]), { keep })); main ??= sr; }
      if (st.on.ret) addLine('ret', tr('Return (TWR)'), '#8b5cf6', toLW(s.dates, s.twr.map((x) => (x - 1) * 100), { keep }), { series: { priceScaleId: 'left', lineWidth: 1.5 } }, 'pct');
      // benchmarks bought with the same money (value mode)
      st.compare.filter((t) => benchList.includes(t) || ctx.market.prices[t]?.length).forEach((t, i) => {
        const b = benchmarkSeries(s, ctx.market, t, base);
        addLine(`cmp:${t}`, `${nameOf(t)} (${tr('same money')})`, COMPARE_COLORS[i % COMPARE_COLORS.length], toLW(s.dates, b.simulated, { keep }), { series: { lineWidth: 1.5 } });
      });
    } else {
      // % mode: every line is rebased by the price scale to the first visible bar (like TradingView compare)
      main = addLine('twr', tr('Portfolio (TWR)'), accent, toLW(s.dates, s.twr, { keep }), { kind: 'area' }, 'index');
      await ensureCompareData();
      st.compare.forEach((t, i) => addLine(`cmp:${t}`, nameOf(t), COMPARE_COLORS[i % COMPARE_COLORS.length], compareData(t, s.dates[0]), { series: { lineWidth: 1.5 } }, 'index'));
    }
    if (!main && lines[0]) main = lines[0].series;
    times = (lines.find((l) => l.series === main) || lines[0])?.times || [];

    // lower pane
    if (st.lower !== 'none') {
      // a real second pane with its own price axis, like a TradingView indicator pane
      const sub = { pane: 1, series: { lastValueVisible: false } };
      if (st.lower === 'profit') addLine('lower', tr('Profit (monthly)'), '#10b981',
        monthlyChanges(s.dates, s.value.map((v, i) => v - s.invested[i]), times).map((p) => ({ ...p, color: p.value >= 0 ? 'rgba(16,185,129,0.75)' : 'rgba(239,68,68,0.75)' })), { kind: 'hist', ...sub });
      if (st.lower === 'dividends') addLine('lower', tr('Dividends (monthly)'), '#0d9488', monthlyBars(times, r.dividends, (d) => d.netBase).map((p) => ({ ...p, color: 'rgba(13,148,136,0.75)' })), { kind: 'hist', ...sub });
      if (st.lower === 'flows') addLine('lower', filtered ? tr('Bought − sold (monthly)') : tr('Net deposits (monthly)'), '#64748b',
        monthlyBars(times, s.dates.map((d, i) => ({ date: d, v: s.flow[i] })).filter((x) => x.v), (x) => x.v).map((p) => ({ ...p, color: p.value >= 0 ? 'rgba(100,116,139,0.65)' : 'rgba(249,115,22,0.75)' })), { kind: 'hist', ...sub });
      if (st.lower === 'drawdown') {
        let peak = 0;
        const dd = s.twr.map((x) => { peak = Math.max(peak, x); return (x / peak - 1) * 100; });
        addLine('lower', tr('Drawdown'), '#ef4444', toLW(s.dates, dd, { keep }), { kind: 'area', pane: 1, series: { lastValueVisible: false, lineWidth: 1, topColor: '#ef444405', bottomColor: '#ef444455', invertFilledArea: true } }, 'pct');
      }
      chart.panes()[1]?.setHeight(Math.round(box.clientHeight * 0.24));
    }

    // markers on the main line
    const heldTickers = new Set([...r.holdings, ...r.closed].map((h) => h.ticker));
    const items = [
      ...(st.on.trades ? txs.filter((t) => t.type === 'BUY' || t.type === 'SELL').map((t) => ({ ...t, kind: t.type === 'BUY' ? 'buy' : 'sell' })) : []),
      ...(st.on.divs ? r.dividends.map((d) => ({ ...d, kind: 'div' })) : []),
      ...(st.on.events ? events.filter((e) => heldTickers.has(e.ticker) && e.date <= today && (e.type === 'earnings' || e.type === 'dividend')).map((e) => ({ ...e, kind: 'event' })) : []),
    ];
    markerItems = snapToTimes(times, items);
    if (main) {
      const ms = [];
      for (const [time, its] of [...markerItems.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
        const nb = its.filter((x) => x.kind === 'buy').length, ns = its.filter((x) => x.kind === 'sell').length;
        const nd = its.filter((x) => x.kind === 'div').length, ne = its.filter((x) => x.kind === 'event').length;
        if (nb) ms.push({ time, position: 'belowBar', color: cssVar('--pos'), shape: 'arrowUp', text: nb > 1 ? `B×${nb}` : 'B' });
        if (ns) ms.push({ time, position: 'aboveBar', color: cssVar('--neg'), shape: 'arrowDown', text: ns > 1 ? `S×${ns}` : 'S' });
        if (nd) ms.push({ time, position: 'belowBar', color: '#0d9488', shape: 'circle', text: 'D' });
        if (ne) ms.push({ time, position: 'aboveBar', color: '#3b82f6', shape: 'square', text: 'E' });
      }
      LW.createSeriesMarkers(main, ms);
    }

    if (prevRange) chart.timeScale().setVisibleRange(prevRange);
    else applyRange();
    renderLegend(null);
  }

  function applyRange() {
    if (!times.length) return;
    const from = rangeFrom(st.range, times[0], today);
    if (st.range === 'All') chart.timeScale().fitContent();
    else chart.timeScale().setVisibleRange({ from: times[Math.max(0, firstOnOrAfter(times, from))], to: times[times.length - 1] });
  }

  // ---------------------------------------------------------------- legend (TradingView style)
  const valueAt = (l, t) => {
    if (l.key === 'lower' && l.fmt === 'money') { const m = l.data.find((p) => p.time.slice(0, 7) === t.slice(0, 7)); return m ? m.value : 0; }
    let k = firstOnOrAfter(l.times, t);
    if (k < 0) k = l.times.length - 1;
    else if (l.times[k] !== t) k -= 1;
    return k >= 0 ? l.data[k].value : null;
  };
  function visibleFrom() { const v = chart.timeScale().getVisibleRange(); return v ? timeToISO(v.from) : times[0]; }

  function renderLegend(time) {
    const t = time || times[times.length - 1];
    if (!t) return;
    const from = visibleFrom();
    const rows = lines.map((l) => {
      const v = valueAt(l, t);
      if (v === null) return '';
      let txt;
      if (l.fmt === 'index') { const v0 = valueAt(l, from) ?? l.data[0]?.value; txt = `<b class="${cls(v / v0 - 1)}">${pct(v / v0 - 1)}</b>`; }
      else if (l.fmt === 'pct') txt = `<b class="${cls(v)}">${num(v, 2, { sign: true })}%</b>`;
      else txt = `<b>${money(v, base)}</b>`;
      return `<div class="tv-row"><i style="background:${l.color}"></i><span>${esc(l.name)}</span>${txt}</div>`;
    }).join('');
    const its = markerItems.get(t) || [];
    const fq = (x) => `${num(x.quantity, 4)} ${esc(x.ticker)} @ ${money(x.price, x.currency)}`;
    const ev = its.slice(0, 6).map((x) => `<div class="tv-ev ${x.kind}">${
      x.kind === 'buy' ? `▲ ${tr('Buy')} ${fq(x)}` : x.kind === 'sell' ? `▼ ${tr('Sell')} ${fq(x)}`
        : x.kind === 'div' ? `● ${esc(x.ticker)} ${tr('dividend')} ${money(x.netBase, base)}${x.estimated ? ' (est.)' : ''}` : `■ ${esc(x.ticker)} ${esc(x.type)}`}</div>`).join('');
    $('#mLegend', el).innerHTML = `<div class="tv-date">${fmtDate(t, { weekday: 'short', year: 'numeric', month: 'short', day: 'numeric' })}</div>${rows}${ev}${its.length > 6 ? `<div class="tv-ev">+${its.length - 6} more</div>` : ''}`;
  }
  // ---------------------------------------------------------------- summary of the visible range
  let sumTimer = null;
  function onRange(rg) {
    clearTimeout(sumTimer);
    sumTimer = setTimeout(() => {
      if (!rg || !current) return;
      const from = timeToISO(rg.from), to = timeToISO(rg.to);
      const d = buildMasterData(current.r.series, { from, to, gran: 'M', dividends: current.r.dividends });
      const sm = d.summary;
      if (!sm) return;
      const item = (label, v, k = '') => `<div><span class="muted small">${label}</span><b class="${k}">${v}</b></div>`;
      $('#mSummary', el).innerHTML = [
        item(`${fmtDate(d.from)} → ${fmtDate(d.to)}`, `${money(sm.startValue, base, { compact: true })} → ${money(sm.endValue, base, { compact: true })}`),
        item(tr('Profit'), money(sm.profit, base, { sign: true }), cls(sm.profit)),
        item(tr('Return (TWR)'), pct(sm.twr), cls(sm.twr)),
        item(tr('XIRR p.a.'), pct(sm.mwr), cls(sm.mwr)),
        item(tr('Net money in'), money(sm.netFlows, base, { sign: true })),
        item(tr('Dividends'), money(sm.dividends, base)),
        item(tr('Max drawdown'), pct(sm.maxDrawdown), sm.maxDrawdown < 0 ? 'neg' : ''),
      ].join('');
      renderLegend(null);
    }, 120);
  }

  // ---------------------------------------------------------------- controls
  function syncControls() {
    $$('#mRange button', el).forEach((b) => b.classList.toggle('on', b.dataset.r === st.range));
    $$('#mMode button', el).forEach((b) => b.classList.toggle('on', b.dataset.m === st.mode));
    $('#mLog', el).classList.toggle('on', st.log);
    $('#mLog', el).disabled = st.mode === 'pct';
    $('#mLower', el).value = st.lower;
    $('#mSeriesBody', el).innerHTML = `${st.mode === 'mix' ? '<p class="muted small">Each holding\'s value, stacked; the top edge is the whole portfolio.</p>' : st.mode === 'pct' ? '<p class="muted small">In % mode the portfolio line is its time-weighted return; add lines under Compare.</p>'
      : VALUE_SERIES.map(([k, l]) => `<label class="check small"><input type="checkbox" data-on="${k}" ${st.on[k] ? 'checked' : ''} ${k === 'profit' && st.log ? 'disabled' : ''}> ${tr(l)}</label>`).join('')}
      <div class="dd-sep"></div>${MARKERS.map(([k, l]) => `<label class="check small"><input type="checkbox" data-on="${k}" ${st.on[k] ? 'checked' : ''}> ${tr(l)}</label>`).join('')}`;
    const opt = (t) => `<label class="check small"><input type="checkbox" data-cmp="${esc(t)}" ${st.compare.includes(t) ? 'checked' : ''}> ${esc(nameOf(t))}</label>`;
    $('#mCompareBody', el).innerHTML = `<div class="dd-title">${tr('Benchmarks')}</div>${benchList.map(opt).join('') || '<span class="muted small">—</span>'}
      ${held.length ? `<div class="dd-title">${tr('Holdings')}</div>${held.map(opt).join('')}` : ''}
      ${tracked.length ? `<div class="dd-title">${tr('Watchlist')}</div>${tracked.map(opt).join('')}` : ''}
      <p class="muted small">${st.mode === 'pct' ? tr('% change from the start of the visible range.') : tr('Value mode shows benchmarks as “same money invested”. Switch to % to compare any line.')}</p>`;
    const sel = st.assets.length && st.assets.length < allAssets.length;
    $('#mAssetsLbl', el).textContent = sel ? `${tr('Assets')}: ${st.assets.length > 3 ? st.assets.length : st.assets.join(', ')}` : `${tr('Assets')}: ${tr('all')}`;
    $$('#mAssets input[type=checkbox]', el).forEach((cb) => { cb.checked = !sel || st.assets.includes(cb.value); });
  }

  $('#mRange', el).addEventListener('click', (e) => { const b = e.target.closest('[data-r]'); if (!b) return; st.range = b.dataset.r; saveState(st); syncControls(); applyRange(); });
  $('#mMode', el).addEventListener('click', (e) => { const b = e.target.closest('[data-m]'); if (b && b.dataset.m !== st.mode) { st.mode = b.dataset.m; draw({ keepRange: true }); } });
  $('#mLower', el).addEventListener('change', (e) => { st.lower = e.target.value; draw({ keepRange: true }); });
  $('#mLog', el).addEventListener('click', () => { st.log = !st.log; draw({ keepRange: true }); });
  $('#mSeries', el).addEventListener('change', (e) => { const c = e.target.closest('[data-on]'); if (c) { st.on[c.dataset.on] = c.checked; draw({ keepRange: true }); } });
  $('#mCompare', el).addEventListener('change', (e) => {
    const c = e.target.closest('[data-cmp]'); if (!c) return;
    st.compare = c.checked ? [...st.compare, c.dataset.cmp] : st.compare.filter((x) => x !== c.dataset.cmp);
    draw({ keepRange: true });
  });
  const assetsBox = $('#mAssets', el);
  assetsBox.addEventListener('change', () => {
    const picked = $$('input[type=checkbox]', assetsBox).filter((cb) => cb.checked).map((cb) => cb.value);
    if (!picked.length) { toast(tr('Pick at least one asset')); st.assets = []; } else st.assets = picked.length === allAssets.length ? [] : picked;
    draw({ keepRange: true });
  });
  assetsBox.addEventListener('click', (e) => {
    if (e.target.closest('[data-all]')) { st.assets = []; draw({ keepRange: true }); }
    if (e.target.closest('[data-open]')) { st.assets = ctx.result.holdings.map((h) => h.ticker).sort(); draw({ keepRange: true }); }
  });
  document.addEventListener('click', (e) => {
    for (const d of $$('details.dropdown[open]', el)) if (!d.contains(e.target)) d.open = false;
  }, sig);
  $('#mFit', el).addEventListener('click', () => { st.range = 'All'; syncControls(); chart.timeScale().fitContent(); });
  box.addEventListener('dblclick', () => { st.range = 'All'; syncControls(); chart.timeScale().fitContent(); });
  $('#mFull', el).addEventListener('click', () => {
    const card = $('#tvCard', el);
    if (document.fullscreenElement) document.exitFullscreen(); else card.requestFullscreen?.();
  });
  $('#mPng', el).addEventListener('click', () => {
    const canvas = chart.takeScreenshot();
    const a = document.createElement('a');
    a.href = canvas.toDataURL('image/png');
    a.download = `portfolio-${today}.png`;
    a.click();
  });
  $('#mCsv', el).addEventListener('click', () => {
    const v = chart.timeScale().getVisibleRange();
    const from = v ? timeToISO(v.from) : '0000', to = v ? timeToISO(v.to) : '9999';
    const ts = [...new Set(lines.flatMap((l) => l.times))].filter((t) => t >= from && t <= to).sort();
    const maps = lines.map((l) => new Map(l.data.map((p) => [p.time, p.value])));
    const rows = [['date', ...lines.map((l) => `"${l.name.replace(/"/g, '""')}"`)].join(',')];
    for (const t of ts) rows.push([t, ...maps.map((m) => (m.has(t) ? +m.get(t).toFixed(4) : ''))].join(','));
    download(`portfolio-${from}-${to}.csv`, rows.join('\n'), 'text/csv');
  });

  await draw();
}
