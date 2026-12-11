// Sprint board. Columns are state categories (To do, In progress, In review,
// Done) so PBIs, tasks, bugs and custom types can share one board even though
// their state names differ. Drag one card or a whole selection to a column,
// or onto a sprint at the top of the screen.
import { html, useState } from '../vendor/preact-htm.js';
import { CATEGORIES, CATEGORY_LABEL } from '../core/model.js';
import { localDay, previousWorkDay, plural } from '../core/util.js';
import { Icon, Avatar, TypeMark, StatePill, Empty, FilterBar, filterItems, hasFilters, beginDrag, endDrag, hoursSummary, shortType, MenuButton } from '../ui/common.js';
import { BulkBar } from '../ui/ItemPanel.js';

function Strip({ item, store, prs, ordered, staleDay, isParent }) {
  const { selection, meta, dragging } = store.state;
  const sel = selection.has(item.id);
  const active = prs?.filter((p) => p.status === 'active').length || 0;
  const prState = !prs?.length ? '' : active ? 'active' : prs.some((p) => p.status === 'completed') ? 'completed' : '';
  const stale = !isParent && (item.category === 'InProgress' || item.category === 'Resolved') && item.changedDate && localDay(item.changedDate) <= staleDay && !item.blocked;
  const onClick = (e) => {
    if (e.ctrlKey || e.metaKey) store.select(item.id, { additive: true });
    else if (e.shiftKey) store.select(item.id, { range: true, ordered });
    else store.openDialog({ type: 'item', id: item.id });
  };
  return html`
    <div class=${`strip${sel ? ' sel' : ''}${dragging?.ids.includes(item.id) ? ' dragging' : ''}${item.category === 'Completed' ? ' done' : ''}`}
      style=${{ '--type': meta.color(item.type) }} draggable="true" tabindex="0" data-id=${item.id}
      onClick=${onClick}
      onKeyDown=${(e) => { if (e.key === 'Enter') store.openDialog({ type: 'item', id: item.id }); if (e.key === ' ') { e.preventDefault(); store.select(item.id, { additive: true }); } }}
      onDragStart=${(e) => beginDrag(e, store, item.id)} onDragEnd=${() => endDrag(store)}>
      <div class="strip-top">
        <span class="pick" onClick=${(e) => e.stopPropagation()}>
          <${TypeMark} type=${item.type} meta=${meta} />
          <input type="checkbox" title="Select (Ctrl + click also works)" aria-label=${`Select ${item.id}`} checked=${sel} onChange=${() => store.select(item.id, { additive: true })} />
        </span>
        <span class="idnum">${item.id}</span>
        <span class="strip-title" title=${item.title}>${item.title}</span>
      </div>
      <div class="strip-meta">
        <span class="who grow"><${Avatar} user=${item.assignedTo} size=${20} /><span class="clip">${item.assignedTo ? item.assignedTo.name.split(' ')[0] : 'Unassigned'}</span></span>
        ${item.blocked ? html`<span class="flag danger" title="Blocked"><${Icon} name="block" size=${12} />Blocked</span>` : null}
        ${stale ? html`<span class="flag warn" title="No change for several days"><${Icon} name="clock" size=${12} />Stale</span>` : null}
        ${prs?.length ? html`<span class=${`flag pr ${prState}`} title=${prs.map((p) => `!${p.id} ${p.status}`).join(', ')}><${Icon} name="pr" size=${12} />${prs.length}</span>` : null}
        <span class="num">${hoursSummary(item)}</span>
      </div>
      <div class="strip-tools" onClick=${(e) => e.stopPropagation()}>
        <button title="Log time" onClick=${() => store.openDialog({ type: 'log', itemId: item.id })}><${Icon} name="clock" size=${15} /></button>
      </div>
    </div>`;
}

function DropLayer({ store, cats }) {
  const { dragging, items, meta } = store.state;
  const [over, setOver] = useState(null);
  if (!dragging) return null;
  const types = [...new Set(dragging.ids.map((id) => items.get(id)?.type).filter(Boolean))];
  const drop = (cat, state) => (e) => {
    e.preventDefault();
    const ids = dragging.ids;
    setOver(null);
    endDrag(store);
    store.setCategory(ids, cat, state);
  };
  return html`
    <div class="drop-layer" style=${{ '--cols': cats.length, top: '41px' }}>
      ${cats.map((cat) => {
        const states = [...new Set(types.flatMap((t) => meta.statesIn(t, cat)))];
        const zones = states.length > 1 ? states.map((s) => ({ key: `${cat}:${s}`, label: s, state: s })) : [{ key: cat, label: states[0] || CATEGORY_LABEL[cat], state: states[0] || null }];
        return html`
          <div class="drop-col" key=${cat}>
            ${!states.length ? html`<div class="drop-zone na">${types.map(shortType).join(', ')} ${types.length === 1 ? 'has' : 'have'} no state in this column</div>` : zones.map((z) => html`
              <div key=${z.key} class=${`drop-zone${over === z.key ? ' over' : ''}`}
                onDragOver=${(e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; if (over !== z.key) setOver(z.key); }}
                onDragLeave=${() => setOver(null)} onDrop=${drop(cat, z.state)}>${z.label}</div>`)}
          </div>`;
      })}
    </div>`;
}

export function Board({ store }) {
  const v = store.view();
  const { meta, filters, settings, items: allItems, loading } = store.state;
  if (!v.sprint) return html`<${Empty} title="No sprint selected">Pick a sprint at the top.<//>`;
  const swim = settings.ui.swimlane || 'parent';
  const all = v.items;
  const shown = filterItems(all, filters);
  const shownIds = new Set(shown.map((i) => i.id));
  const cats = CATEGORIES.filter((c) => c !== 'Resolved' || all.some((i) => meta.statesIn(i.type, 'Resolved').length));
  const filtering = hasFilters(filters);
  let staleDay = localDay(store.now());
  for (let i = 0; i < (settings.thresholds.staleDays || 3); i++) staleDay = previousWorkDay(staleDay, meta.workingDays);

  // ---- lanes -------------------------------------------------------------------
  const inSprint = new Set(all.map((i) => i.id));
  const parentIdsInSprint = new Set(all.map((i) => i.parentId).filter((p) => p != null));
  const lanes = [];
  if (swim === 'none') {
    lanes.push({ key: 'all', head: null, cards: shown });
  } else if (swim === 'person') {
    const groups = new Map();
    for (const i of shown) {
      const k = i.assignedTo?.uniqueName || '';
      if (!groups.has(k)) groups.set(k, { key: k || 'none', user: i.assignedTo, cards: [] });
      groups.get(k).cards.push(i);
    }
    lanes.push(...[...groups.values()].sort((a, b) => (a.user ? 0 : 1) - (b.user ? 0 : 1) || (a.user?.name || '').localeCompare(b.user?.name || '')));
  } else {
    const byParent = new Map();
    const loose = [];
    for (const i of all) {
      if (i.parentId != null && (inSprint.has(i.parentId) || allItems.has(i.parentId))) {
        if (!byParent.has(i.parentId)) byParent.set(i.parentId, []);
        byParent.get(i.parentId).push(i);
      }
    }
    for (const i of all) {
      if (byParent.has(i.id)) continue; // shown as a lane header
      if (i.parentId != null && byParent.has(i.parentId)) continue; // shown inside its parent's lane
      loose.push(i);
    }
    const parentIds = [...byParent.keys()].sort((a, b) => (allItems.get(a)?.rank ?? 1e15) - (allItems.get(b)?.rank ?? 1e15) || a - b);
    for (const pid of parentIds) {
      const head = allItems.get(pid);
      const kids = byParent.get(pid);
      const headShown = shownIds.has(pid);
      const cards = kids.filter((k) => shownIds.has(k.id) || (headShown && filtering && !filters.people.length && !filters.types.length));
      if (cards.length || (headShown && !filtering)) lanes.push({ key: `p${pid}`, head, cards, total: kids.length, done: kids.filter((k) => k.category === 'Completed').length, external: !inSprint.has(pid) });
    }
    const looseShown = loose.filter((i) => shownIds.has(i.id));
    if (looseShown.length) lanes.push({ key: 'loose', head: null, title: parentIds.length ? 'Items without tasks' : null, cards: looseShown });
  }
  const ordered = lanes.flatMap((l) => cats.flatMap((c) => l.cards.filter((i) => i.category === c).map((i) => i.id)));
  const visibleCards = lanes.flatMap((l) => l.cards);
  const count = (c) => visibleCards.filter((i) => i.category === c).length;

  const swimLabel = { parent: 'Parent item', person: 'Person', none: 'No grouping' };
  return html`
    <${FilterBar} store=${store} items=${all}>
      <${MenuButton} right className="btn" items=${Object.entries(swimLabel).map(([k, label]) => ({ label, checked: swim === k, onSelect: () => store.setUi({ swimlane: k }) }))}>Group by: ${swimLabel[swim]} <${Icon} name="down" size=${14} /><//>
    <//>
    <div class="board" style=${{ '--cols': cats.length }}>
      <div class="board-head">
        ${cats.map((c) => html`<div class="col-head" key=${c}>${CATEGORY_LABEL[c]}<span>${count(c)}</span></div>`)}
      </div>
      <div class="board-body" onClick=${(e) => { if (e.target === e.currentTarget) store.clearSelection(); }}>
        ${lanes.map((lane) => html`
          <div key=${lane.key}>
            ${lane.head ? html`
              <div class="lane-head">
                <input type="checkbox" class="check" style="accent-color:var(--accent)" aria-label=${`Select ${lane.head.id}`} checked=${store.state.selection.has(lane.head.id)} onChange=${() => store.select(lane.head.id, { additive: true })} />
                <button class="lane-open" draggable="true" onDragStart=${(e) => beginDrag(e, store, lane.head.id)} onDragEnd=${() => endDrag(store)} onClick=${() => store.openDialog({ type: 'item', id: lane.head.id })}>
                  <${TypeMark} type=${lane.head.type} meta=${meta} /><span class="idnum">${lane.head.id}</span><span class="lane-title clip">${lane.head.title}</span>
                </button>
                <${StatePill} item=${lane.head} />
                ${lane.head.blocked ? html`<span class="flag danger"><${Icon} name="block" size=${12} />Blocked</span>` : null}
                ${lane.external ? html`<span class="chip" title="This parent is not in the selected sprint">${store.sprintByPath(lane.head.iterationPath)?.name || 'Backlog'}</span>` : null}
                <span class="muted" style="font-size:12px">${lane.done} of ${lane.total} tasks done</span>
                <span class="grow"></span>
                <${Avatar} user=${lane.head.assignedTo} size=${20} />
              </div>` : lane.user !== undefined ? html`
              <div class="lane-head"><${Avatar} user=${lane.user} size=${22} /><span class="lane-title">${lane.user ? lane.user.name : 'Unassigned'}</span><span class="muted" style="font-size:12px">${plural(lane.cards.length, 'item')}</span></div>` : lane.title ? html`
              <div class="lane-head"><span class="lane-title">${lane.title}</span><span class="muted" style="font-size:12px">${lane.cards.length}</span></div>` : html`<div style="height:4px"></div>`}
            <div class="board-row">
              ${cats.map((c) => html`
                <div class="cell" key=${c}>
                  ${lane.cards.filter((i) => i.category === c).map((i) => html`<${Strip} key=${i.id} item=${i} store=${store} prs=${v.prsByItem.get(i.id)} ordered=${ordered} staleDay=${staleDay} isParent=${parentIdsInSprint.has(i.id)} />`)}
                </div>`)}
            </div>
          </div>`)}
        ${!lanes.length ? html`<${Empty} title=${loading.sprint ? 'Loading the sprint' : filtering ? 'Nothing matches these filters' : 'This sprint has no items yet'}>${loading.sprint ? '' : filtering ? 'Clear the filters to see everything.' : 'Open the Sprints view and drag items in from the backlog.'}<//>` : null}
      </div>
      <${DropLayer} store=${store} cats=${cats} />
      <${BulkBar} store=${store} />
    </div>`;
}
