// Alerts: every check on the sprint, worst first, with the items behind each one.
import { html } from '../vendor/preact-htm.js';
import { ALERT_KINDS } from '../core/health.js';
import { plural } from '../core/util.js';
import { Icon, TypeMark, LEVEL_ICON, Empty, MenuButton } from '../ui/common.js';

const GROUPS = [
  ['danger', 'Danger', 'These can stop the sprint from finishing.'],
  ['warn', 'Needs attention', 'Not critical yet. Worth raising at standup.'],
  ['info', 'For your information', ''],
  ['good', 'Going well', ''],
];

export function Alerts({ store }) {
  const v = store.view();
  const { health } = v;
  const { items, meta, settings, loading } = store.state;
  if (!v.sprint || !health) return html`<${Empty} title="No sprint selected">Pick a sprint at the top.<//>`;
  const showOnBoard = (a) => {
    store.set({ filters: { text: '', people: [], types: [], ids: new Set(a.itemIds) } });
    store.setView('board');
  };
  const prById = new Map(v.prs.map((p) => [p.id, p]));
  return html`
    <div class="scroll pad" style="padding-top:14px"><div style="max-width:980px">
      <div class="row" style="margin-bottom:6px">
        <h1 class="grow">${v.sprint.name}: ${health.headline.toLowerCase()}</h1>
        <button class="btn" onClick=${() => store.setView('settings')}><${Icon} name="settings" />Alert thresholds</button>
      </div>
      <p class="soft" style="max-width:70ch;margin-bottom:16px">${plural(health.counts.danger, 'danger alert')}, ${health.counts.warn} that need attention, ${health.counts.good} going well. ${settings.notifications ? 'New danger alerts also arrive as desktop notifications.' : 'Desktop notifications are off.'}${loading.history ? ' Still reading item history, so some checks may change.' : ''}</p>

      ${GROUPS.map(([level, title, sub]) => {
        const list = health.alerts.filter((a) => a.level === level);
        if (!list.length) return null;
        return html`
          <div key=${level}>
            <div class="group-title"><h2>${title}</h2><span class="muted">${list.length}</span>${sub ? html`<span class="muted" style="font-size:12px">${sub}</span>` : null}</div>
            <div class="panel">
              ${list.map((a) => html`
                <div class=${`alert ${a.level}`} key=${a.id}>
                  <span class="ic"><${Icon} name=${LEVEL_ICON[a.level]} size=${18} /></span>
                  <div>
                    <h3>${a.title}</h3>
                    ${a.detail ? html`<p>${a.detail}</p>` : null}
                    ${a.lines.length ? html`<ul>${a.lines.map((l, i) => html`<li key=${i}>${l}</li>`)}</ul>` : null}
                    ${a.itemIds.length || a.prIds.length ? html`
                      <div class="refs">
                        ${a.itemIds.slice(0, 14).map((id) => {
                          const it = items.get(id);
                          return it ? html`<button key=${id} class="chip" title=${it.title} onClick=${() => store.openDialog({ type: 'item', id })}><${TypeMark} type=${it.type} meta=${meta} />${id} <span class="clip" style="max-width:190px">${it.title}</span></button>` : null;
                        })}
                        ${a.itemIds.length > 14 ? html`<span class="muted">and ${a.itemIds.length - 14} more</span>` : null}
                        ${a.prIds.map((id) => {
                          const pr = prById.get(id);
                          return pr ? html`<button key=${`pr${id}`} class="chip" title="Open in Azure DevOps" onClick=${() => pr.webUrl && store.bridge.openExternal(pr.webUrl)}><${Icon} name="pr" size=${12} />!${id}</button>` : null;
                        })}
                      </div>` : null}
                  </div>
                  <div class="row" style="gap:4px">
                    ${a.itemIds.length ? html`<button class="btn small" onClick=${() => showOnBoard(a)}>Show on board</button>` : null}
                    ${ALERT_KINDS[a.kind] ? html`<${MenuButton} right className="iconbtn" title="More" items=${[{ label: 'Stop checking this', icon: html`<${Icon} name="mute" size=${15} />`, onSelect: () => store.muteAlert(a.kind) }]}><${Icon} name="dots" /><//>` : null}
                  </div>
                </div>`)}
            </div>
          </div>`;
      })}
      ${!health.alerts.length ? html`<${Empty} title="No checks apply yet">${loading.sprint || loading.history ? 'Still loading the sprint.' : 'Add items and dates to this sprint to start tracking it.'}<//>` : null}

      ${settings.mutedAlerts.length ? html`
        <div class="group-title"><h2>Checks you turned off</h2></div>
        <div class="panel"><div class="body row wrap">
          ${settings.mutedAlerts.map((k) => html`<button key=${k} class="chip" onClick=${() => store.muteAlert(k, false)} title="Turn this check back on">${ALERT_KINDS[k] || k} <${Icon} name="plus" size=${12} /></button>`)}
        </div></div>` : null}
    </div></div>`;
}
