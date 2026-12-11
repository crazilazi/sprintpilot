// Overview: is the sprint in danger or running smoothly, and why.
import { html } from '../vendor/preact-htm.js';
import { fmtHours, fmtDay, round2, plural, localDay } from '../core/util.js';
import { CATEGORY_LABEL } from '../core/model.js';
import { Icon, Avatar, LEVEL_ICON, Empty } from '../ui/common.js';
import { Burndown, StageBar, Meter, PersonBars } from '../ui/charts.js';
import { prLeaderboard, prByRepo } from '../core/prstats.js';

export { prLeaderboard, prByRepo };

function statusSentence(health) {
  const { danger, warn } = health.counts;
  if (health.status === 'danger') return `${plural(danger, 'problem')} can stop this sprint from finishing${warn ? `, and ${warn} more ${warn === 1 ? 'needs' : 'need'} a look` : ''}.`;
  if (health.status === 'warn') return `Nothing critical, but ${plural(warn, 'thing')} need attention.`;
  if (health.status === 'good') return warn ? 'On course. One thing is worth a look.' : 'On course, with nothing blocked and nothing waiting.';
  return health.headline === 'Sprint closed' ? 'This sprint has ended. Here is how it finished.' : 'Give this sprint dates in Azure DevOps to track its pace.';
}

export const PR_SERIES = [
  { label: 'Merged', color: 'var(--series-3)' },
  { label: 'Open', color: 'var(--series-1)' },
  { label: 'Abandoned', color: 'var(--series-2)' },
];

export function Overview({ store }) {
  const v = store.view();
  const { health, sprint } = v;
  const { settings, loading, historyProgress } = store.state;
  if (!sprint || !health) return html`<${Empty} title="No sprint selected">Pick a sprint at the top.<//>`;
  const m = health.metrics;
  const top = health.alerts.filter((a) => a.level === 'danger' || a.level === 'warn').slice(0, 4);
  const goods = health.alerts.filter((a) => a.level === 'good').slice(0, top.length ? 2 : 4);
  const bd = m.usesHours && v.burndown?.hasData ? v.burndown : v.burndownCount;
  const today = localDay(store.now());
  const loggedToday = round2(v.entries.filter((e) => e.day === today).reduce((t, e) => t + e.hours, 0));
  const openPrs = v.prs.filter((p) => p.status === 'active').length;
  const th = settings.thresholds;
  const load = (m.workload || []).map((p) => {
    const pct = p.capacityLeft == null ? null : p.capacityLeft > 0 ? ((p.remaining - p.capacityLeft) / p.capacityLeft) * 100 : p.remaining > 0 ? 999 : 0;
    return { ...p, pct, level: pct == null ? '' : pct >= th.capacityDangerPct ? 'danger' : pct >= th.capacityWarnPct ? 'warn' : '' };
  }).sort((a, b) => (b.pct ?? -1e9) - (a.pct ?? -1e9));
  const stages = ['Proposed', 'InProgress', 'Resolved', 'Completed'].map((c) => ({ label: CATEGORY_LABEL[c], value: v.items.filter((i) => i.category === c).length }));
  const leaders = prLeaderboard(v.prs).slice(0, 6);
  const go = (view) => () => store.setView(view);

  return html`
    <div class="scroll pad" style="padding-top:14px">
      <div class="grid" style="grid-template-columns:minmax(300px,5fr) minmax(380px,7fr);align-items:start">
        <div class=${`status-block ${health.status}`} style="flex-direction:column;gap:12px">
          <div class="row" style="gap:12px;align-items:flex-start">
            <${Icon} name=${LEVEL_ICON[health.status]} size=${34} />
            <div><div class="status-word">${health.headline}</div><p class="soft" style="margin-top:4px;max-width:46ch">${statusSentence(health)}</p></div>
          </div>
          <div style="border:1px solid var(--line-soft);border-radius:5px">
            ${[...top, ...goods].map((a) => html`
              <div class=${`alert ${a.level}`} key=${a.id} style="padding:8px 10px">
                <span class="ic"><${Icon} name=${LEVEL_ICON[a.level]} size=${17} /></span>
                <div><h3>${a.title}</h3>${a.detail ? html`<p>${a.detail}</p>` : null}</div>
              </div>`)}
            ${!top.length && !goods.length ? html`<p class="muted" style="padding:10px">${loading.history ? 'Reading history to check the sprint.' : 'No checks apply to this sprint yet.'}</p>` : null}
          </div>
          <div class="row"><button class="btn" onClick=${go('alerts')}>See all ${health.alerts.length} checks</button>${loading.history && historyProgress ? html`<span class="muted" style="font-size:12px">Reading history, ${historyProgress.done} of ${historyProgress.total}</span>` : null}</div>
        </div>

        <div class="panel">
          <header><h2>Burndown</h2><p>${bd?.unit === 'hours' ? 'Remaining hours on open items, end of each day' : 'Open items, end of each day'}</p></header>
          <div class="body">${v.historyReady ? html`<${Burndown} burndown=${bd} now=${store.now()} projected=${m.clock.phase === 'current' ? m.burn?.projected : null} />` : html`<p class="muted" style="padding:40px 0;text-align:center">Reading item history to draw the burndown.</p>`}</div>
        </div>
      </div>

      <div class="tiles" style="margin-top:12px">
        <div class="tile"><span class="label">Items done</span><div class="value">${m.done}<span class="sub"> of ${m.total}</span></div><div class="sub">${m.inProgress} in progress, ${m.todo} to do</div></div>
        <div class="tile"><span class="label">Remaining work</span><div class="value">${fmtHours(Math.round(m.remaining))}</div><div class="sub">${m.burn ? `ideal for now is ${fmtHours(Math.round(m.burn.idealNow))}` : m.usesHours ? ' ' : 'no hour estimates'}</div></div>
        <div class="tile"><span class="label">Time logged this sprint</span><div class="value">${fmtHours(Math.round(m.loggedInSprint * 10) / 10)}</div><div class="sub">${fmtHours(loggedToday)} today</div></div>
        <div class="tile"><span class="label">Working days left</span><div class="value">${m.clock.phase === 'current' ? m.clock.wholeDaysLeft : m.clock.phase === 'future' ? m.clock.total : 0}<span class="sub"> of ${m.clock.total}</span></div><div class="sub">${sprint.finish ? `ends ${fmtDay(sprint.finish, { weekday: true })}` : 'no end date'}</div></div>
        <div class="tile"><span class="label">Open pull requests</span><div class="value">${openPrs}</div><div class="sub">${v.prs.filter((p) => p.inWindow).length} created this sprint</div></div>
        <div class="tile"><span class="label">Added after start</span><div class="value">${m.scopeAdded ?? 0}</div><div class="sub">items of scope change</div></div>
      </div>

      <div class="grid" style="grid-template-columns:repeat(2,minmax(0,1fr));margin-top:12px;align-items:start">
        <div class="panel">
          <header><h2>Workload</h2><p>${m.clock.phase === 'past' ? 'Hours left on unfinished items' : 'Remaining hours against capacity left in the sprint'}</p></header>
          <div class="body">
            ${load.length ? html`<div class="bars" style="grid-template-columns:minmax(120px,max-content) minmax(0,1fr) max-content">
              ${load.map((p) => html`
                <div class="name" key=${p.user.uniqueName}><${Avatar} user=${p.user} size=${20} /><span class="clip">${p.user.name}</span></div>
                <${Meter} value=${p.remaining} max=${p.capacityLeft ?? p.remaining} level=${p.level} />
                <span class="num soft" style="font-size:12px;text-align:right">${p.level ? html`<${Icon} name=${p.level === 'danger' ? 'danger' : 'warn'} size=${13} /> ` : null}${fmtHours(p.remaining)}${p.capacityLeft != null ? ` of ${fmtHours(p.capacityLeft)}` : ''}</span>`)}
            </div>` : html`<p class="muted">Nobody has open work in this sprint.</p>`}
            ${load.length && m.clock.phase !== 'past' && load.every((p) => p.capacityLeft == null) ? html`<p class="muted" style="margin-top:10px;font-size:12px">No capacity is set for this sprint in Azure DevOps, so only assigned hours are shown.</p>` : null}
          </div>
        </div>
        <div class="grid">
          <div class="panel">
            <header><h2>Items by stage</h2><p>${m.total} items in ${sprint.name}</p></header>
            <div class="body"><${StageBar} parts=${stages} /></div>
          </div>
          <div class="panel">
            <header><h2>Pull requests created</h2><p>by people working in this sprint</p><span class="grow"></span><button class="btn small quiet" onClick=${go('prs')}>See all</button></header>
            <div class="body"><${PersonBars} rows=${leaders} series=${PR_SERIES} /></div>
          </div>
        </div>
      </div>
    </div>`;
}
