// Charts, drawn as plain SVG and HTML. Marks stay thin, grids recede, every
// chart has a hover readout and a table twin so no value depends on colour.
import { html, useState, useRef } from '../vendor/preact-htm.js';
import { fmtDay, weekdayShort, fmtHours, round2, parseYmd, localDay } from '../core/util.js';
import { todayFraction } from '../core/health.js';
import { Avatar, Icon } from './common.js';

/** A round step so the axis reads 0 / 50 / 100 rather than 0 / 62.5 / 125. */
function niceStep(max, target = 4) {
  const raw = Math.max(max, 1) / target;
  const pow = 10 ** Math.floor(Math.log10(raw));
  for (const m of [1, 2, 5, 10]) if (m * pow >= raw) return m * pow;
  return 10 * pow;
}

export function Burndown({ burndown, now, projected }) {
  const [hover, setHover] = useState(null);
  const [table, setTable] = useState(false);
  const box = useRef(null);
  if (!burndown?.days?.length) return html`<p class="muted">Burndown needs sprint dates and at least one estimated item.</p>`;
  const unit = burndown.unit === 'hours' ? 'h' : '';
  const fmt = (v) => (burndown.unit === 'hours' ? fmtHours(Math.round(v * 10) / 10) : `${Math.round(v)} items`);
  const days = burndown.days;
  const n = days.length;
  const W = 680;
  const H = 250;
  const m = { l: 42, r: 54, t: 14, b: 30 };
  const top = Math.max(burndown.baseline, ...days.map((d) => d.actual || 0));
  const step = niceStep(top);
  const maxV = Math.max(step, Math.ceil(top / step) * step);
  const x = (i) => m.l + (i / n) * (W - m.l - m.r);
  const y = (v) => m.t + (1 - v / maxV) * (H - m.t - m.b);
  const today = days.findIndex((d) => d.day === localDay(now));
  const frac = today >= 0 ? todayFraction(now) : 0;

  const pts = [{ i: 0, v: burndown.baseline }];
  days.forEach((d, i) => {
    if (d.actual == null) return;
    pts.push({ i: i === today ? i + 1 - frac : i + 1, v: d.actual });
  });
  const last = pts[pts.length - 1];
  const line = pts.map((p, k) => `${k ? 'L' : 'M'}${x(p.i).toFixed(1)} ${y(p.v).toFixed(1)}`).join(' ');
  const ticks = Array.from({ length: Math.round(maxV / step) + 1 }, (_, i) => round2(i * step));
  const showForecast = projected != null && last.i < n - 0.05 && pts.length > 1;

  const onMove = (e) => {
    const r = box.current.getBoundingClientRect();
    const px = ((e.clientX - r.left) / r.width) * W;
    const i = Math.max(0, Math.min(n - 1, Math.round(((px - m.l) / (W - m.l - m.r)) * n - 0.5)));
    setHover(i);
  };
  const hd = hover != null ? days[hover] : null;

  return html`
    <div>
      <div class="chart" ref=${box} onMouseMove=${onMove} onMouseLeave=${() => setHover(null)}>
        <svg viewBox=${`0 0 ${W} ${H}`} role="img" aria-label="Sprint burndown: remaining work per day against the ideal line">
          ${ticks.map((t) => html`<g key=${t}><line x1=${m.l} x2=${W - m.r} y1=${y(t)} y2=${y(t)} stroke="var(--grid)" stroke-width="1" /><text x=${m.l - 8} y=${y(t) + 4} text-anchor="end">${t}${unit}</text></g>`)}
          ${days.map((d, i) => html`<text key=${d.day} x=${(x(i) + x(i + 1)) / 2} y=${H - 9} text-anchor="middle" class=${i === today ? 'tick-strong' : ''}>${weekdayShort(d.day).slice(0, 2)} ${parseYmd(d.day).getDate()}</text>`)}
          ${days.slice(0, -1).map((d, i) => (parseYmd(days[i + 1].day).getTime() - parseYmd(d.day).getTime() > 86400000 * 1.5 ? html`<line key=${`w${i}`} x1=${x(i + 1)} x2=${x(i + 1)} y1=${H - m.b} y2=${H - m.b + 6} stroke="var(--ink-3)" stroke-width="1" />` : null))}
          <line x1=${x(0)} y1=${y(burndown.baseline)} x2=${x(n)} y2=${y(0)} stroke="var(--ideal)" stroke-width="1.5" />
          ${showForecast ? html`<line x1=${x(last.i)} y1=${y(last.v)} x2=${x(n)} y2=${y(Math.min(maxV, projected))} stroke="var(--series-1)" stroke-width="1.5" stroke-dasharray="4 4" opacity="0.7" />` : null}
          <path d=${line} fill="none" stroke="var(--series-1)" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" />
          ${hover != null ? html`<line x1=${x(hover + 1)} x2=${x(hover + 1)} y1=${m.t} y2=${H - m.b} stroke="var(--ink-3)" stroke-width="1" />` : null}
          <circle cx=${x(last.i)} cy=${y(last.v)} r="5" fill="var(--series-1)" stroke="var(--surface)" stroke-width="2" />
          <text x=${x(last.i) + 9} y=${y(last.v) - 7} class="tick-strong" style="font-weight:700">${fmt(last.v)}</text>
          ${showForecast && projected > 0.5 ? html`<text x=${x(n) + 5} y=${y(Math.min(maxV, projected)) + 4}>${fmt(projected)}</text>` : null}
        </svg>
        ${hd ? html`<div class="tip" style=${{ left: `${(x(hover + 1) / W) * 100}%`, top: `${(y(hd.actual ?? hd.ideal) / H) * 100}%` }}>
          <div>${fmtDay(hd.day, { weekday: true })}</div>
          ${hd.actual != null ? html`<div><i class="k" style="background:var(--series-1)"></i><b>${fmt(hd.actual)}</b> remaining</div>` : null}
          <div><i class="k" style="background:var(--ideal)"></i><b>${fmt(hd.ideal)}</b> ideal</div>
        </div>` : null}
      </div>
      <div class="row" style="margin-top:6px">
        <div class="legend grow">
          <span><i class="line" style="background:var(--series-1)"></i>Remaining</span>
          <span><i class="line" style="background:var(--ideal)"></i>Ideal</span>
          ${showForecast ? html`<span><i class="line" style="background:repeating-linear-gradient(90deg,var(--series-1) 0 4px,transparent 4px 8px)"></i>At current pace</span>` : null}
        </div>
        <button class="btn quiet small" onClick=${() => setTable(!table)}>${table ? 'Hide table' : 'Show as table'}</button>
      </div>
      ${table ? html`<table class="table" style="margin-top:6px"><thead><tr><th>Day</th><th class="r">Remaining</th><th class="r">Ideal</th></tr></thead><tbody>
        ${days.map((d) => html`<tr key=${d.day}><td>${fmtDay(d.day, { weekday: true })}</td><td class="r">${d.actual == null ? '' : fmt(d.actual)}</td><td class="r">${fmt(d.ideal)}</td></tr>`)}
      </tbody></table>` : null}
    </div>`;
}

/**
 * Ranked horizontal bars, one row per person or per named thing (a repository),
 * split into up to three parts.
 * rows: [{ user } or { label, icon }, plus parts: [n, n, n] and total]; series: [{ label, color }]
 */
export function SplitBars({ rows, series, unit = '', onPick, active = null, empty = 'Nothing to show for this sprint yet.' }) {
  const [tip, setTip] = useState(null);
  const max = Math.max(1, ...rows.map((r) => r.total));
  if (!rows.length) return html`<p class="muted">${empty}</p>`;
  const nameOf = (r) => (r.user ? r.user.name : r.label);
  const keyOf = (r) => (r.user ? r.user.uniqueName : r.label);
  return html`
    <div class="chart">
      <div class="bars">
        ${rows.map((r) => html`
          <button key=${keyOf(r)} class="name linkish" style=${active === keyOf(r) ? { fontWeight: 700 } : null} aria-pressed=${onPick ? active === keyOf(r) : null} onClick=${() => onPick?.(r)} title=${onPick ? `Show only ${nameOf(r)}` : null}>
            ${r.user ? html`<${Avatar} user=${r.user} size=${20} />` : html`<${Icon} name=${r.icon || 'repo'} size=${16} />`}<span class="clip">${nameOf(r)}</span>
          </button>
          <div class="bar-track" style=${{ width: `${Math.max(2, (r.total / max) * 100)}%` }}>
            ${r.parts.map((v, i) => (v > 0 ? html`<span key=${i} tabindex="0" style=${{ flex: `${v} 0 0`, background: series[i].color }}
              aria-label=${`${nameOf(r)}: ${v}${unit} ${series[i].label}`}
              onMouseEnter=${(e) => setTip({ r, i, x: e.currentTarget.offsetLeft + e.currentTarget.offsetWidth / 2, y: e.currentTarget.offsetTop })}
              onFocus=${(e) => setTip({ r, i, x: e.currentTarget.offsetLeft + e.currentTarget.offsetWidth / 2, y: e.currentTarget.offsetTop })}
              onMouseLeave=${() => setTip(null)} onBlur=${() => setTip(null)}></span>` : null))}
          </div>
          <span class="bar-val">${round2(r.total)}${unit}</span>`)}
      </div>
      ${tip ? html`<div class="tip" style=${{ left: `${tip.x}px`, top: `${tip.y}px` }}><div>${nameOf(tip.r)}</div>${tip.r.parts.map((v, i) => html`<div key=${i} style=${{ opacity: i === tip.i ? 1 : 0.75 }}><i class="k" style=${{ background: series[i].color }}></i><b>${round2(v)}${unit}</b> ${series[i].label}</div>`)}</div>` : null}
      ${series.length > 1 ? html`<div class="legend" style="margin-top:12px">${series.map((s) => html`<span key=${s.label}><i style=${{ background: s.color }}></i>${s.label}</span>`)}</div>` : null}
    </div>`;
}

/** SplitBars for people; onPick receives the person. */
export function PersonBars({ onPick, ...rest }) {
  return html`<${SplitBars} ...${rest} onPick=${onPick ? (r) => onPick(r.user) : undefined} />`;
}

const ORDINAL = ['var(--ord-1)', 'var(--ord-2)', 'var(--ord-3)', 'var(--ord-4)'];
const ORDINAL_INK = ['var(--ord-ink-1)', 'var(--ord-ink-2)', 'var(--ord-ink-3)', 'var(--ord-ink-4)'];

/** One whole split into ordered parts (for example items by state). */
export function StageBar({ parts }) {
  const total = parts.reduce((t, p) => t + p.value, 0);
  if (!total) return html`<p class="muted">No items yet.</p>`;
  return html`
    <div>
      <div class="segbar" role="img" aria-label=${parts.map((p) => `${p.label}: ${p.value}`).join(', ')}>
        ${parts.map((p, i) => (p.value > 0 ? html`<div key=${p.label} title=${`${p.label}: ${p.value} (${Math.round((p.value / total) * 100)}%)`} style=${{ flex: `${p.value} 0 0`, background: ORDINAL[i], color: ORDINAL_INK[i] }}>${p.value / total > 0.07 ? p.value : ''}</div>` : null))}
      </div>
      <div class="legend" style="margin-top:8px">${parts.map((p, i) => html`<span key=${p.label}><i style=${{ background: ORDINAL[i] }}></i>${p.label}${p.value / total > 0.07 ? '' : ` ${p.value}`}</span>`)}</div>
    </div>`;
}

export function Meter({ value, max, level = '' }) {
  const pct = max > 0 ? Math.min(100, (value / max) * 100) : value > 0 ? 100 : 0;
  return html`<div class=${`meter ${level}`} role="img" aria-label=${`${round2(value)} of ${round2(max)}`}><i style=${{ width: `${pct}%` }}></i></div>`;
}
