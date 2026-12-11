// The work item side panel and the bar that appears when items are selected.
import { html, useState, useEffect } from '../vendor/preact-htm.js';
import { fmtHours, fmtDay, relTime, stripHtml, round2, localDay } from '../core/util.js';
import { Icon, Avatar, TypeMark, StatePill, MenuButton, shortType } from './common.js';

function sprintTargets(store) {
  const { meta } = store.state;
  return [...store.planningSprints().map((s) => ({ path: s.path, label: s.name, hint: s.timeFrame === 'current' ? 'current' : s.timeFrame })), { path: meta.backlogPath, label: 'Backlog', hint: '' }];
}

export function BulkBar({ store }) {
  const { selection, items, meta, members, settings } = store.state;
  const ids = [...selection].filter((id) => items.has(id));
  if (!ids.length) return null;
  const picked = ids.map((id) => items.get(id));
  const stateNames = [];
  for (const cat of ['Proposed', 'InProgress', 'Resolved', 'Completed']) {
    for (const t of new Set(picked.map((i) => i.type))) for (const s of meta.statesIn(t, cat)) if (!stateNames.includes(s)) stateNames.push(s);
  }
  const kids = store.withOpenChildren(ids).size - ids.length;
  return html`
    <div class="bulkbar" role="toolbar" aria-label="Actions for selected items">
      <span class="count">${ids.length} selected</span>
      <${MenuButton} up label="Move to sprint" items=${() => [
        ...sprintTargets(store).map((t) => ({ label: t.label, hint: t.hint, onSelect: () => store.moveToSprint(ids, t.path) })),
        'sep',
        { label: 'Take open child tasks along', checked: settings.ui.includeChildren, onSelect: () => store.setUi({ includeChildren: !settings.ui.includeChildren }) },
      ]}><${Icon} name="move" />Move to sprint${kids > 0 ? html`<span style="opacity:.7"> +${kids} tasks</span>` : null}<//>
      <${MenuButton} up label="Set state" items=${() => stateNames.map((s) => ({ label: s, onSelect: () => store.setState(ids, s) }))}>Set state<//>
      <${MenuButton} up label="Assign" items=${() => [
        ...members.map((m) => ({ label: m.name, icon: html`<${Avatar} user=${m} size=${18} />`, onSelect: () => store.assign(ids, m) })),
        'sep',
        { label: 'Unassigned', icon: html`<${Avatar} user=${null} size=${18} />`, onSelect: () => store.assign(ids, null) },
      ]}>Assign<//>
      ${ids.length === 1 ? html`<button class="btn" onClick=${() => store.openDialog({ type: 'log', itemId: ids[0] })}><${Icon} name="clock" />Log time</button>` : null}
      <button class="btn" title="Clear selection (Esc)" onClick=${() => store.clearSelection()}><${Icon} name="x" /></button>
    </div>`;
}

function NumberField({ value, onSave, label }) {
  const [text, setText] = useState(value == null ? '' : String(value));
  useEffect(() => setText(value == null ? '' : String(value)), [value]);
  const commit = () => {
    const n = text.trim() === '' ? null : Number(text.replace(',', '.'));
    if (n === value || (n == null && value == null)) return;
    if (n != null && (!Number.isFinite(n) || n < 0)) return setText(value == null ? '' : String(value));
    onSave(n == null ? 0 : round2(n));
  };
  return html`<input class="input" style="width:84px" inputmode="decimal" aria-label=${label} value=${text} onInput=${(e) => setText(e.target.value)} onBlur=${commit} onKeyDown=${(e) => e.key === 'Enter' && e.target.blur()} />`;
}

export function ItemPanel({ store, id }) {
  const { items, meta, members, settings, histories } = store.state;
  const item = items.get(id);
  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'Escape') store.closeDialog();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);
  useEffect(() => {
    if (item && histories.get(id)?.rev !== item.rev) store.loadHistories(store.loadToken, [id]);
  }, [id, item?.rev]);
  if (!item) return null;
  const v = store.view();
  const type = meta.types[item.type];
  const parent = item.parentId ? items.get(item.parentId) : null;
  const children = store.childrenOf(id);
  const prs = v.prsByItem?.get(id) || [...store.state.prs.values()].filter((p) => item.prRefs.some((r) => r.id === p.id));
  const entries = [...(histories.get(id)?.entries || [])].sort((a, b) => (a.at < b.at ? 1 : -1));
  const logged = round2(entries.reduce((t, e) => t + e.hours, 0));
  const has = (ref) => meta.hasField(item.type, ref);
  const timer = settings.timer;
  const sprintName = store.sprintByPath(item.iterationPath)?.name || (item.iterationPath === meta.backlogPath ? 'Backlog' : item.iterationPath.split('\\').pop());
  const open = (itemId) => store.openDialog({ type: 'item', id: itemId });
  const desc = stripHtml(item.description);

  return html`
    <aside class="drawer" role="dialog" aria-label=${`Work item ${id}`}>
      <header>
        <div class="row" style="margin-bottom:6px">
          <${TypeMark} type=${item.type} meta=${meta} /><span class="soft">${shortType(item.type)} ${id}</span>
          ${item.blocked ? html`<span class="flag danger"><${Icon} name="block" size=${12} />Blocked</span>` : null}
          <span class="grow"></span>
          <button class="btn small quiet" onClick=${() => store.bridge.openExternal(item.webUrl)} title="Open in Azure DevOps"><${Icon} name="external" size=${14} />Open in Azure DevOps</button>
          <button class="iconbtn" onClick=${() => store.closeDialog()} title="Close (Esc)"><${Icon} name="x" /></button>
        </div>
        <h2>${item.title}</h2>
        ${parent ? html`<button class="linkish soft" style="margin-top:4px;font-size:12px" onClick=${() => open(parent.id)}>Part of ${shortType(parent.type)} ${parent.id}: ${parent.title}</button>` : null}
      </header>
      <div class="body">
        <section>
          <div class="kv">
            <span>State</span>
            <select class="input" value=${item.state} onChange=${(e) => store.updateItem(id, { state: e.target.value }, `#${id} set to ${e.target.value}`)}>
              ${(type?.states || [{ name: item.state }]).filter((s) => s.category !== 'Removed' || s.name === item.state).map((s) => html`<option key=${s.name} value=${s.name}>${s.name}</option>`)}
            </select>
            <span>Assigned to</span>
            <select class="input" value=${item.assignedTo?.uniqueName || ''} onChange=${(e) => store.assign([id], members.find((m) => m.uniqueName === e.target.value) || null)}>
              <option value="">Unassigned</option>
              ${item.assignedTo && !members.some((m) => m.uniqueName === item.assignedTo.uniqueName) ? html`<option value=${item.assignedTo.uniqueName}>${item.assignedTo.name}</option>` : null}
              ${members.map((m) => html`<option key=${m.uniqueName} value=${m.uniqueName}>${m.name}</option>`)}
            </select>
            <span>Sprint</span>
            <select class="input" value=${item.iterationPath} onChange=${(e) => store.moveToSprint([id], e.target.value)}>
              ${!sprintTargets(store).some((t) => t.path === item.iterationPath) ? html`<option value=${item.iterationPath}>${sprintName}</option>` : null}
              ${sprintTargets(store).map((t) => html`<option key=${t.path} value=${t.path}>${t.label}${t.hint === 'current' ? ' (current)' : ''}</option>`)}
            </select>
            ${has('Microsoft.VSTS.Scheduling.RemainingWork') ? html`<span>Remaining</span><div class="row"><${NumberField} label="Remaining hours" value=${item.remaining} onSave=${(n) => store.updateItem(id, { remaining: n }, `Remaining set to ${fmtHours(n)}`)} /><span class="muted">hours</span></div>` : null}
            ${has('Microsoft.VSTS.Scheduling.OriginalEstimate') ? html`<span>Estimate</span><div class="row"><${NumberField} label="Original estimate" value=${item.original} onSave=${(n) => store.updateItem(id, { original: n }, `Estimate set to ${fmtHours(n)}`)} /><span class="muted">hours</span></div>` : null}
            ${item.effort != null ? html`<span>Effort</span><span>${item.effort} points</span>` : null}
            ${item.tags.length ? html`<span>Tags</span><div class="row wrap" style="gap:4px">${item.tags.map((t) => html`<span class="chip" key=${t}>${t}</span>`)}</div>` : null}
            <span>Last change</span><span class="soft">${relTime(item.changedDate, store.now())}</span>
          </div>
        </section>

        <section>
          <h3>Time <span class="muted" style="font-weight:400">${fmtHours(logged)} logged${item.completed != null ? `, ${fmtHours(item.completed)} in Completed Work` : ''}</span></h3>
          <div class="row" style="margin-bottom:8px">
            <button class="btn primary" onClick=${() => store.openDialog({ type: 'log', itemId: id })}><${Icon} name="clock" />Log time</button>
            ${timer?.id === id
              ? html`<button class="btn" onClick=${() => store.stopTimer()}><${Icon} name="stop" />Stop timer</button>`
              : html`<button class="btn" onClick=${() => store.startTimer(id)}><${Icon} name="play" />Start timer</button>`}
          </div>
          ${entries.length ? html`
            <table class="table"><tbody>
              ${entries.slice(0, 12).map((e) => html`<tr key=${e.key}><td style="width:78px" class="soft">${fmtDay(e.day)}</td><td><div class="row" style="gap:6px"><${Avatar} user=${e.user} size=${18} /><span class="clip">${e.user.name}</span></div></td><td class="soft clip" style="max-width:120px">${e.note}</td><td class="r"><b>${fmtHours(e.hours)}</b></td></tr>`)}
            </tbody></table>
            ${entries.length > 12 ? html`<p class="muted" style="margin-top:4px">And ${entries.length - 12} earlier entries. See the Time view for all of them.</p>` : null}`
            : html`<p class="muted">No time logged yet.</p>`}
        </section>

        ${children.length ? html`
          <section>
            <h3>Tasks <span class="muted" style="font-weight:400">${children.filter((c) => c.category === 'Completed').length} of ${children.length} done</span></h3>
            <table class="table"><tbody>
              ${children.map((c) => html`<tr key=${c.id} class="click" onClick=${() => open(c.id)}><td style="width:22px"><${TypeMark} type=${c.type} meta=${meta} /></td><td>${c.title}</td><td style="width:26px"><${Avatar} user=${c.assignedTo} size=${18} /></td><td style="width:96px"><${StatePill} item=${c} /></td><td class="r soft" style="width:52px">${c.remaining != null && c.category !== 'Completed' ? fmtHours(c.remaining) : ''}</td></tr>`)}
            </tbody></table>
          </section>` : null}

        <section>
          <h3>Pull requests <span class="muted" style="font-weight:400">${prs.length || 'none linked'}</span></h3>
          ${prs.map((p) => html`
            <div class="row" key=${p.id} style="padding:5px 0;border-top:1px solid var(--line-soft)">
              <span class=${`flag pr ${p.status}`}><${Icon} name="pr" size=${12} />${p.status}</span>
              <button class="linkish clip grow" title=${p.title} onClick=${() => p.webUrl && store.bridge.openExternal(p.webUrl)}>!${p.id} ${p.title}</button>
              <${Avatar} user=${p.author} size=${18} />
            </div>`)}
          ${!prs.length && item.prRefs.length ? html`<p class="muted">${item.prRefs.length} linked, still loading.</p>` : null}
        </section>

        ${desc ? html`<section><h3>Description</h3><p class="soft" style="white-space:pre-wrap;max-width:62ch">${desc.length > 900 ? `${desc.slice(0, 900)}…` : desc}</p></section>` : null}
        <p class="muted" style="font-size:12px">Created ${item.createdDate ? fmtDay(localDay(item.createdDate), { year: true }) : ''}. Sprint: ${sprintName}.</p>
      </div>
    </aside>`;
}
