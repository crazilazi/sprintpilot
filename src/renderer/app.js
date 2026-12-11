// App shell: navigation rail, sprint bar, the current view, and dialogs.
import { html, render, useState, useEffect } from './vendor/preact-htm.js';
import { Store } from './core/store.js';
import { getBridge } from './core/bridge.js';
import { fmtDay, relTime, parseYmd } from './core/util.js';
import { Icon, Toasts, StatusPill, MenuButton, SprintDropBar, Empty } from './ui/common.js';
import { LogTimeDialog } from './ui/LogTime.js';
import { ItemPanel } from './ui/ItemPanel.js';
import { Overview } from './views/Overview.js';
import { Board } from './views/Board.js';
import { Sprints } from './views/Sprints.js';
import { PullRequests } from './views/PullRequests.js';
import { TimeView } from './views/Time.js';
import { Alerts } from './views/Alerts.js';
import { Settings, Welcome } from './views/Settings.js';

const VIEWS = [
  ['overview', 'Overview', 'overview', Overview],
  ['board', 'Board', 'board', Board],
  ['sprints', 'Sprints', 'sprints', Sprints],
  ['prs', 'Pull requests', 'pr', PullRequests],
  ['time', 'Time', 'clock', TimeView],
  ['alerts', 'Alerts', 'bell', Alerts],
];

const store = new Store(getBridge());
window.sprintpilot = store; // handy in DevTools

function useStoreUpdates() {
  const [, force] = useState(0);
  useEffect(() => {
    const stop = store.subscribe(() => force((n) => n + 1));
    force((n) => n + 1); // catch anything that changed before this subscription existed
    return stop;
  }, []);
}

function useTheme(theme) {
  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const apply = () => {
      document.documentElement.dataset.theme = theme === 'system' ? (mq.matches ? 'dark' : 'light') : theme;
    };
    apply();
    mq.addEventListener('change', apply);
    return () => mq.removeEventListener('change', apply);
  }, [theme]);
}

function useShortcuts() {
  useEffect(() => {
    const onKey = (e) => {
      const st = store.state;
      if (st.phase !== 'ready') return;
      const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || e.target.isContentEditable;
      if (e.key === 'Escape' && !st.dialog && !typing) return store.clearSelection();
      if (typing || st.dialog || e.ctrlKey || e.metaKey || e.altKey) return undefined;
      const k = e.key.toLowerCase();
      if (k >= '1' && k <= '6') store.setView(VIEWS[Number(k) - 1][0]);
      else if (k === 't') {
        const sel = [...st.selection];
        store.openDialog({ type: 'log', itemId: sel.length === 1 ? sel[0] : undefined });
      } else if (k === 'r') store.refresh();
      else if (k === '[') store.stepSprint(-1);
      else if (k === ']') store.stepSprint(1);
      else if (k === '/') {
        const el = document.getElementById('search');
        if (el) el.focus();
      } else return undefined;
      e.preventDefault();
      return undefined;
    };
    document.addEventListener('keydown', onKey);
    const onFocus = () => {
      if (store.state.phase === 'ready' && store.state.lastSync && Date.now() - store.state.lastSync > 120000 && !store.state.dialog) store.refresh({ silent: true });
    };
    window.addEventListener('focus', onFocus);
    return () => {
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('focus', onFocus);
    };
  }, []);
}

function Ribbon({ sprint, clock }) {
  if (!sprint?.start || !clock) return html`<div class="ribbon"><span class="ribbon-text">No dates set for this sprint</span></div>`;
  const text = clock.phase === 'current'
    ? `Day ${Math.min(clock.total, clock.days.filter((d) => d <= clock.today).length)} of ${clock.total}, ${fmtDay(sprint.start)} to ${fmtDay(sprint.finish)}`
    : clock.phase === 'past' ? `Finished ${fmtDay(sprint.finish, { weekday: true })}` : `Starts ${fmtDay(sprint.start, { weekday: true })}, ${clock.total} working days`;
  return html`
    <div class="ribbon" title=${`${fmtDay(sprint.start, { weekday: true })} to ${fmtDay(sprint.finish, { weekday: true })}`}>
      <div class="ribbon-days" aria-hidden="true">
        ${clock.days.map((d, i) => html`
          ${i > 0 && parseYmd(d).getTime() - parseYmd(clock.days[i - 1]).getTime() > 86400000 * 1.5 ? html`<i class="gap"></i>` : null}
          <i key=${d} class=${d < clock.today ? 'past' : d === clock.today ? 'today' : ''}></i>`)}
      </div>
      <span class="ribbon-text">${text}</span>
    </div>`;
}

function TimerChip() {
  const timer = store.state.settings.timer;
  const [, tick] = useState(0);
  useEffect(() => {
    if (!timer) return undefined;
    const h = setInterval(() => tick((n) => n + 1), 20000);
    return () => clearInterval(h);
  }, [timer?.id]);
  if (!timer) return null;
  const mins = Math.max(0, Math.floor((Date.now() - timer.startedAt) / 60000));
  const label = `${Math.floor(mins / 60)}:${String(mins % 60).padStart(2, '0')}`;
  return html`
    <span class="pill info" title=${`Timer running on #${timer.id}`}>
      <${Icon} name="timer" size=${15} /><button class="linkish" onClick=${() => store.openDialog({ type: 'item', id: timer.id })}>#${timer.id}</button><span class="num">${label}</span>
      <button class="linkish" title="Stop and log" onClick=${() => store.stopTimer()}><${Icon} name="stop" size=${14} /></button>
      <button class="linkish" title="Discard" onClick=${() => store.stopTimer({ discard: true })}><${Icon} name="x" size=${13} /></button>
    </span>`;
}

function TopBar({ v }) {
  const st = store.state;
  const sprint = v.sprint;
  const its = st.iterations;
  const idx = its.findIndex((i) => i.id === st.sprintId);
  const busy = st.loading.sprint || st.loading.history || st.loading.prs;
  return html`
    <div class="topbar">
      <div class="sprint-switch">
        <button class="iconbtn" disabled=${idx <= 0} title="Previous sprint ([)" onClick=${() => store.stepSprint(-1)}><${Icon} name="left" /></button>
        <${MenuButton} className="sprint-name" title="Choose a sprint" items=${() => its.map((i) => ({ label: i.name, hint: i.timeFrame === 'current' ? 'current' : i.start ? fmtDay(i.start) : '', checked: i.id === st.sprintId, onSelect: () => store.selectSprint(i.id) }))}>
          ${sprint ? sprint.name : 'No sprint'} <${Icon} name="down" size=${14} />
        <//>
        <button class="iconbtn" disabled=${idx < 0 || idx >= its.length - 1} title="Next sprint (])" onClick=${() => store.stepSprint(1)}><${Icon} name="right" /></button>
      </div>
      <${Ribbon} sprint=${sprint} clock=${v.health?.metrics?.clock} />
      <${StatusPill} health=${v.health} onClick=${() => store.setView('alerts')} />
      ${store.isDemo ? html`<span class="pill demo" title="You are looking at built-in demo data">Demo data</span>` : null}
      <span class="grow"></span>
      <${TimerChip} />
      <span class="sync">${st.loading.history && st.historyProgress ? `Reading history ${st.historyProgress.done}/${st.historyProgress.total}` : st.lastSync ? `Updated ${relTime(st.lastSync, Date.now())}` : ''}</span>
      <button class=${`iconbtn${busy ? ' spin' : ''}`} title="Refresh (R)" onClick=${() => store.refresh()}><${Icon} name="refresh" /></button>
      <button class="btn primary" onClick=${() => store.openDialog({ type: 'log' })} title="Log time (T)"><${Icon} name="clock" />Log time</button>
    </div>`;
}

function App() {
  useStoreUpdates();
  const st = store.state;
  useTheme(st.settings.theme);
  useShortcuts();
  // The window or tab title carries the sprint and any danger count, so it shows in the taskbar or tab strip.
  const titleView = st.phase === 'ready' ? store.view() : null;
  const dangerCount = titleView?.health?.counts?.danger || 0;
  useEffect(() => {
    document.title = `${dangerCount ? `(${dangerCount}) ` : ''}${titleView?.sprint ? `${titleView.sprint.name} - ` : ''}SprintPilot`;
  }, [dangerCount, titleView?.sprint?.name]);
  if (!st.ready) return null;
  if (st.phase === 'welcome') return html`<${Welcome} store=${store} /><${Toasts} store=${store} />`;

  const v = st.phase === 'ready' ? store.view() : { sprint: null, health: null };
  const current = st.view;
  const View = VIEWS.find((x) => x[0] === current)?.[3];
  const counts = v.health?.counts;
  return html`
    <div class="app">
      <nav class="rail" aria-label="Views">
        <div class="brand" title="SprintPilot"><svg viewBox="0 0 512 512" aria-hidden="true"><path d="M112 150 L112 372 L400 372" fill="none" stroke="#5a6b88" stroke-width="26" stroke-linecap="round" stroke-linejoin="round"/><path d="M112 168 L196 206 L262 284 L330 304 L392 362" fill="none" stroke="#fff" stroke-width="40" stroke-linecap="round" stroke-linejoin="round"/><circle cx="262" cy="284" r="46" fill="#ff6ec0" stroke="#14213a" stroke-width="16"/></svg></div>
        ${VIEWS.map(([key, label, icon], i) => html`
          <button key=${key} aria-current=${current === key ? 'page' : null} title=${`${label} (${i + 1})`} onClick=${() => store.setView(key)}>
            <${Icon} name=${icon} size=${20} /><span>${label}</span>
            ${key === 'alerts' && counts && (counts.danger || counts.warn) ? html`<span class=${`badge${counts.danger ? '' : ' warn'}`}>${counts.danger || counts.warn}</span>` : null}
          </button>`)}
        <span class="spacer"></span>
        <button aria-current=${current === 'settings' ? 'page' : null} title="Settings" onClick=${() => store.setView('settings')}><${Icon} name="settings" size=${20} /><span>Settings</span></button>
      </nav>
      <div class="main">
        ${st.phase === 'ready' ? html`<${TopBar} v=${v} />` : html`<div class="topbar"><b>SprintPilot</b></div>`}
        <div class="content">
          ${st.loading.sprint ? html`<div class="loadbar"></div>` : null}
          ${st.phase === 'connecting' ? html`<${Empty} title="Connecting">Reading your team, sprints and work item types.<//>` : null}
          ${st.phase === 'error' && current !== 'settings' ? html`
            <${Empty} title="Could not connect">
              <p style="max-width:60ch;margin:0 auto 14px">${st.error}</p>
              <div class="row" style="justify-content:center"><button class="btn primary" onClick=${() => store.connect()}>Try again</button><button class="btn" onClick=${() => store.setView('settings')}>Open settings</button><button class="btn" onClick=${() => store.startDemo()}>Use demo data</button></div>
            <//>` : null}
          ${st.phase === 'ready' && current !== 'settings' && View ? html`<${View} store=${store} />` : null}
          ${current === 'settings' && st.phase !== 'connecting' ? html`<${Settings} store=${store} />` : null}
          ${st.phase === 'ready' && (current === 'board' || current === 'sprints') ? html`<${SprintDropBar} store=${store} />` : null}
        </div>
      </div>
      ${st.dialog?.type === 'item' && st.phase === 'ready' ? html`<${ItemPanel} key=${st.dialog.id} store=${store} id=${st.dialog.id} />` : null}
      ${st.dialog?.type === 'log' && st.phase === 'ready' ? html`<${LogTimeDialog} store=${store} dialog=${st.dialog} />` : null}
      <${Toasts} store=${store} />
    </div>`;
}

// Width of a vertical scrollbar, so the board's column headers line up with its scrolling body.
{
  const probe = document.createElement('div');
  probe.style.cssText = 'position:absolute;top:-999px;width:80px;height:80px;overflow-y:scroll';
  document.body.appendChild(probe);
  document.documentElement.style.setProperty('--sbw', `${probe.offsetWidth - probe.clientWidth}px`);
  probe.remove();
}

const bridge = store.bridge;
bridge.onRefresh?.(() => store.refresh());
bridge.onShowAlerts?.(() => store.setView('alerts'));
render(html`<${App} />`, document.getElementById('root'));
store.init();
