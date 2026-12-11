// Sprints: every sprint and the backlog stacked on one screen, the way a Jira
// backlog works. Tick or Ctrl/Shift-click items, then drag them to another
// sprint (open child tasks follow their parent) or use the bar at the bottom.
import { html, useState } from '../vendor/preact-htm.js';
import { fmtDay, fmtHours, sum, plural, round2 } from '../core/util.js';
import { Icon, Avatar, TypeMark, StatePill, FilterBar, filterItems, hasFilters, beginDrag, endDrag, Empty } from '../ui/common.js';
import { BulkBar } from '../ui/ItemPanel.js';

function Row({ item, store, child, kids, open, onToggle, ordered }) {
  const { selection, meta, dragging } = store.state;
  const sel = selection.has(item.id);
  const onClick = (e) => {
    if (e.ctrlKey || e.metaKey) store.select(item.id, { additive: true });
    else if (e.shiftKey) store.select(item.id, { range: true, ordered });
    else store.openDialog({ type: 'item', id: item.id });
  };
  return html`
    <div class=${`irow${child ? ' child' : ''}${sel ? ' sel' : ''}${dragging?.ids.includes(item.id) ? ' dragging' : ''}`} draggable="true" data-id=${item.id}
      onClick=${onClick} onDragStart=${(e) => beginDrag(e, store, item.id)} onDragEnd=${() => endDrag(store)}>
      <input type="checkbox" class="check" style="accent-color:var(--accent);width:15px;height:15px" aria-label=${`Select ${item.id}`} checked=${sel} onClick=${(e) => e.stopPropagation()} onChange=${() => store.select(item.id, { additive: true })} />
      <${TypeMark} type=${item.type} meta=${meta} />
      <span class="idnum">${item.id}</span>
      <span class="row" style="min-width:0;gap:6px">
        <span class="clip" title=${item.title}>${item.title}</span>
        ${item.blocked ? html`<span class="flag danger"><${Icon} name="block" size=${12} />Blocked</span>` : null}
        ${kids ? html`<button class="twist" title=${open ? 'Hide tasks' : 'Show tasks'} aria-expanded=${open} onClick=${(e) => { e.stopPropagation(); onToggle(); }}><${Icon} name=${open ? 'down' : 'right'} size=${13} />${kids.done}/${kids.total} tasks</button>` : null}
      </span>
      <${StatePill} item=${item} />
      <span class="row" style="gap:6px;min-width:0"><${Avatar} user=${item.assignedTo} size=${20} /><span class="clip who-name soft">${item.assignedTo?.name || 'Unassigned'}</span></span>
      <span class="r">${!item.isTask && item.effort != null ? `${item.effort} pts` : ''}</span>
      <span class="r">${item.remaining && item.category !== 'Completed' ? fmtHours(item.remaining) : kids?.remaining ? fmtHours(kids.remaining) : ''}</span>
      <button class="iconbtn" style="width:24px;height:24px" title="Log time" onClick=${(e) => { e.stopPropagation(); store.openDialog({ type: 'log', itemId: item.id }); }}><${Icon} name="clock" size=${15} /></button>
    </div>`;
}

export function Sprints({ store }) {
  const { meta, filters, loading, planningLoaded, dragging, settings, sprintId } = store.state;
  const [opened, setOpened] = useState(() => new Set());
  const [collapsed, setCollapsed] = useState(() => new Set());
  const [over, setOver] = useState(null);
  const filtering = hasFilters(filters);

  const sections = [
    ...store.planningSprints().map((s) => ({ key: s.id, sprint: s, path: s.path, title: s.name })),
    { key: 'backlog', sprint: null, path: meta.backlogPath, title: 'Backlog' },
  ].map((sec) => {
    const items = store.itemsIn(sec.path);
    const inSec = new Set(items.map((i) => i.id));
    const shown = new Set(filterItems(items, filters).map((i) => i.id));
    const childrenOf = new Map();
    for (const i of items) if (i.parentId != null && inSec.has(i.parentId)) {
      if (!childrenOf.has(i.parentId)) childrenOf.set(i.parentId, []);
      childrenOf.get(i.parentId).push(i);
    }
    const tops = items.filter((i) => !(i.parentId != null && inSec.has(i.parentId)))
      .filter((i) => shown.has(i.id) || (childrenOf.get(i.id) || []).some((c) => shown.has(c.id)));
    return { ...sec, items, tops, childrenOf, shown };
  });
  const allItems = sections.flatMap((s) => s.items);
  const toggle = (set, setter, key) => {
    const next = new Set(set);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    setter(next);
  };
  const isCollapsed = (sec) => collapsed.has(sec.key) !== (sec.sprint?.timeFrame === 'past' && sec.sprint.id !== sprintId);
  const isOpen = (id, sec) => opened.has(id) || (filtering && (sec.childrenOf.get(id) || []).some((c) => sec.shown.has(c.id)));

  const ordered = sections.flatMap((sec) => (isCollapsed(sec) ? [] : sec.tops.flatMap((t) => [t.id, ...(isOpen(t.id, sec) ? (sec.childrenOf.get(t.id) || []).map((c) => c.id) : [])])));

  return html`
    <${FilterBar} store=${store} items=${allItems}>
      <label class="check" title="When a parent moves, its open tasks in the same sprint move too"><input type="checkbox" checked=${settings.ui.includeChildren} onChange=${(e) => store.setUi({ includeChildren: e.target.checked })} />Move open tasks with their parent</label>
      <label class="check"><input type="checkbox" checked=${settings.ui.showPastSprint} onChange=${(e) => { store.setUi({ showPastSprint: e.target.checked }).then(() => store.refresh({ silent: true })); }} />Show last sprint</label>
    <//>
    <div class="scroll" style="padding-bottom:90px" onClick=${(e) => { if (e.target === e.currentTarget) store.clearSelection(); }}>
      ${!planningLoaded || (loading.planning && !allItems.length) ? html`<${Empty} title="Loading sprints and backlog"><//>` : sections.map((sec) => {
        const sp = sec.sprint;
        const closed = isCollapsed(sec);
        const open = sec.items.filter((i) => i.category !== 'Completed');
        const pts = sum(sec.items.filter((i) => !i.isTask), (i) => i.effort);
        const hours = round2(sum(open, (i) => i.remaining));
        const topIds = sec.tops.map((t) => t.id);
        const dropHere = dragging && !(dragging.ids.every((id) => store.state.items.get(id)?.iterationPath === sec.path));
        return html`
          <section key=${sec.key} class=${`sprint-sec${over === sec.key && dropHere ? ' over' : ''}`}
            onDragOver=${(e) => { if (!dropHere) return; e.preventDefault(); e.dataTransfer.dropEffect = 'move'; if (over !== sec.key) setOver(sec.key); }}
            onDragLeave=${(e) => { const r = e.currentTarget.getBoundingClientRect(); if (e.clientX <= r.left || e.clientX >= r.right || e.clientY <= r.top || e.clientY >= r.bottom) setOver(null); }}
            onDrop=${(e) => { if (!dropHere) return; e.preventDefault(); const ids = dragging.ids; setOver(null); endDrag(store); store.moveToSprint(ids, sec.path); }}>
            <header>
              <button class="iconbtn" style="width:24px;height:24px" aria-expanded=${!closed} title=${closed ? 'Expand' : 'Collapse'} onClick=${() => toggle(collapsed, setCollapsed, sec.key)}><${Icon} name=${closed ? 'right' : 'down'} /></button>
              <h2>${sec.title}${sp?.timeFrame === 'current' ? html`<span class="pill demo" style="font-size:11.5px">current</span>` : null}${sp?.timeFrame === 'past' ? html`<span class="pill" style="font-size:11.5px;font-weight:400">finished</span>` : null}</h2>
              ${sp?.start ? html`<span class="soft">${fmtDay(sp.start)} to ${fmtDay(sp.finish)}</span>` : sp ? html`<span class="muted">no dates</span>` : html`<span class="muted">not in any sprint, by priority</span>`}
              <span class="grow"></span>
              <span class="soft" style="font-size:12px">${plural(sec.tops.length, 'item')}${sec.items.length > sec.tops.length ? `, ${sec.items.length - sec.tops.length} tasks` : ''}${pts ? `, ${pts} pts` : ''}${hours ? `, ${fmtHours(hours)} remaining` : ''}</span>
              ${topIds.length ? html`<button class="btn small quiet" onClick=${() => store.selectMany(topIds, !topIds.every((id) => store.state.selection.has(id)))}>Select all</button>` : null}
              ${sp && sp.id !== sprintId ? html`<button class="btn small" onClick=${() => { store.selectSprint(sp.id); store.setView('board'); }}>Open board</button>` : null}
            </header>
            ${closed ? null : sec.tops.length ? sec.tops.map((t) => {
              const kidsAll = sec.childrenOf.get(t.id) || [];
              const kids = kidsAll.length ? { total: kidsAll.length, done: kidsAll.filter((c) => c.category === 'Completed').length, remaining: round2(sum(kidsAll.filter((c) => c.category !== 'Completed'), (c) => c.remaining)) } : null;
              const open2 = isOpen(t.id, sec);
              return html`
                <div key=${t.id}>
                  <${Row} item=${t} store=${store} kids=${kids} open=${open2} onToggle=${() => toggle(opened, setOpened, t.id)} ordered=${ordered} />
                  ${open2 ? kidsAll.filter((c) => !filtering || sec.shown.has(c.id) || sec.shown.has(t.id)).map((c) => html`<${Row} key=${c.id} item=${c} store=${store} child ordered=${ordered} />`) : null}
                </div>`;
            }) : html`<div class="empty-drop">${filtering && sec.items.length ? 'Nothing here matches the filters.' : sp ? 'Nothing planned yet. Drag items here from the backlog or another sprint.' : 'The backlog is empty.'}</div>`}
          </section>`;
      })}
    </div>
    <${BulkBar} store=${store} />`;
}
