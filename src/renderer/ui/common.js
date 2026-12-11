// Shared building blocks: icons, avatars, type marks, menus, dialogs, toasts.
import { html, useState, useEffect, useRef } from '../vendor/preact-htm.js';
import { initials, hashCode, fmtHours } from '../core/util.js';
import { CATEGORY_LABEL } from '../core/model.js';

const PATHS = {
  overview: '<path d="M4 16a8 8 0 1 1 16 0"/><path d="M12 16l4-5"/><circle cx="12" cy="16" r="1"/>',
  board: '<rect x="3.5" y="4" width="4.5" height="16" rx="1"/><rect x="9.75" y="4" width="4.5" height="10" rx="1"/><rect x="16" y="4" width="4.5" height="13" rx="1"/>',
  sprints: '<rect x="4" y="4" width="16" height="4.5" rx="1"/><rect x="4" y="10" width="16" height="4.5" rx="1"/><rect x="4" y="16" width="10" height="4.5" rx="1"/>',
  pr: '<circle cx="6" cy="6" r="2.2"/><circle cx="6" cy="18" r="2.2"/><circle cx="18" cy="18" r="2.2"/><path d="M6 8.2v7.6M18 15.8V10a3 3 0 0 0-3-3h-3"/><path d="M14 4.5L11.5 7 14 9.5"/>',
  clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
  bell: '<path d="M6 16v-5a6 6 0 1 1 12 0v5l1.5 2h-15z"/><path d="M10 20.5a2 2 0 0 0 4 0"/>',
  settings: '<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>',
  refresh: '<path d="M19 12a7 7 0 1 1-2.05-4.95"/><path d="M19 5v4h-4"/>',
  search: '<circle cx="11" cy="11" r="6"/><path d="M20 20l-4.5-4.5"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  x: '<path d="M6 6l12 12M18 6L6 18"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  down: '<path d="M6 9l6 6 6-6"/>',
  left: '<path d="M15 6l-6 6 6 6"/>',
  right: '<path d="M9 6l6 6-6 6"/>',
  play: '<path d="M8 5.5v13l10-6.5z"/>',
  stop: '<rect x="6.5" y="6.5" width="11" height="11" rx="1.5"/>',
  warn: '<path d="M12 4l9 16H3z"/><path d="M12 10v4.5M12 17.2v.3"/>',
  danger: '<path d="M8.5 3h7L21 8.5v7L15.5 21h-7L3 15.5v-7z"/><path d="M12 8v5M12 16v.3"/>',
  good: '<circle cx="12" cy="12" r="8.5"/><path d="M8 12.5l2.8 2.8L16 9.5"/>',
  info: '<circle cx="12" cy="12" r="8.5"/><path d="M12 11v5M12 8v.3"/>',
  idle: '<circle cx="12" cy="12" r="8.5"/><path d="M8.5 12h7"/>',
  block: '<circle cx="12" cy="12" r="8.5"/><path d="M6 6l12 12"/>',
  external: '<path d="M14 5h5v5M19 5l-8 8M11 6H6a1 1 0 0 0-1 1v11a1 1 0 0 0 1 1h11a1 1 0 0 0 1-1v-5"/>',
  user: '<circle cx="12" cy="8" r="3.5"/><path d="M5 20a7 7 0 0 1 14 0"/>',
  download: '<path d="M12 4v11M7.5 11l4.5 4.5 4.5-4.5M5 20h14"/>',
  bug: '<ellipse cx="12" cy="13.5" rx="4.5" ry="5.5"/><path d="M9.5 8.5a2.5 2.5 0 0 1 5 0M3.5 13h4M16.5 13h4M5 7.5l3 2.5M19 7.5l-3 2.5M5 19.5l3-2M19 19.5l-3-2"/>',
  task: '<path d="M7 12.3l3.2 3.2L17 8.5"/>',
  story: '<path d="M7 8h10M7 12h10M7 16h6"/>',
  flask: '<path d="M10 4h4M10.5 4v5.5L5.5 18a1.5 1.5 0 0 0 1.3 2.2h10.4a1.5 1.5 0 0 0 1.3-2.2l-5-8.5V4"/>',
  calendar: '<rect x="4" y="5.5" width="16" height="14" rx="2"/><path d="M4 10h16M8.5 3.5v4M15.5 3.5v4"/>',
  move: '<path d="M4 12h12M12 7.5l4.5 4.5-4.5 4.5M20 5v14"/>',
  dots: '<circle cx="6" cy="12" r="1.3"/><circle cx="12" cy="12" r="1.3"/><circle cx="18" cy="12" r="1.3"/>',
  timer: '<circle cx="12" cy="13.5" r="7"/><path d="M12 13.5V10M9.5 3.5h5"/>',
  filter: '<path d="M4 6h16l-6 7v5l-4 2v-7z"/>',
  repo: '<circle cx="7" cy="6" r="2.2"/><circle cx="7" cy="18" r="2.2"/><circle cx="17" cy="8" r="2.2"/><path d="M7 8.2v7.6M17 10.2c0 3.6-4.2 3.2-8 5"/>',
  mute: '<path d="M6 16v-5a6 6 0 0 1 9-5.2M18 11v5l1.5 2H8"/><path d="M4 4l16 16"/>',
};

export function Icon({ name, size = 16, title }) {
  return html`<svg class="icon" width=${size} height=${size} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden=${title ? null : 'true'} role=${title ? 'img' : null} aria-label=${title || null} dangerouslySetInnerHTML=${{ __html: PATHS[name] || '' }}></svg>`;
}

// Eight quiet hues for people; none of them reads as a status colour.
const PEOPLE_COLORS = ['#3f6fb5', '#7a5ab8', '#2f8f8a', '#9b5a86', '#5c7a3a', '#a0663c', '#4a6687', '#6c5f9e'];

export function Avatar({ user, size = 22 }) {
  const style = { width: `${size}px`, height: `${size}px`, fontSize: `${Math.max(9, Math.round(size * 0.42))}px` };
  if (!user) return html`<span class="avatar none" style=${style} title="Unassigned"><${Icon} name="user" size=${Math.round(size * 0.6)} /></span>`;
  const color = PEOPLE_COLORS[hashCode(user.uniqueName || user.name) % PEOPLE_COLORS.length];
  return html`<span class="avatar" style=${{ ...style, background: color }} title=${user.name}>${initials(user.name)}</span>`;
}

export function typeIcon(type) {
  const t = String(type).toLowerCase();
  if (t.includes('bug') || t.includes('defect')) return 'bug';
  if (t.includes('task')) return 'task';
  if (/research|spike|investigat/.test(t)) return 'flask';
  return 'story';
}

/** Dark or white glyph, whichever reads better on the type's colour. */
function inkOn(hex) {
  const n = parseInt(String(hex).replace('#', ''), 16);
  const lum = (0.2126 * ((n >> 16) & 255) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255)) / 255;
  return lum > 0.6 ? '#14213a' : '#fff';
}

export function TypeMark({ type, meta }) {
  const bg = meta.color(type);
  return html`<span class="typemark" style=${{ background: bg, color: inkOn(bg) }} title=${type}><${Icon} name=${typeIcon(type)} size=${12} /></span>`;
}

export function StatePill({ item }) {
  return html`<span class=${`state ${item.category}`} title=${CATEGORY_LABEL[item.category] || ''}><i></i>${item.state}</span>`;
}

export function shortType(type) {
  if (type === 'Product Backlog Item') return 'PBI';
  if (type === 'User Story') return 'Story';
  return type;
}

export function hoursSummary(item) {
  if (item.category === 'Completed') return item.completed ? `${fmtHours(item.completed)} spent` : '';
  if (item.remaining) return `${fmtHours(item.remaining)} left`;
  if (item.effort != null && !item.isTask) return `${item.effort} pts`;
  return '';
}

/** A button that opens a small menu. items: [{ label, onSelect, icon, checked, disabled } | 'sep' | { head }] */
export function MenuButton({ label, items, up = false, right = false, className = 'btn', title, children }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const onDown = (e) => {
      if (ref.current && !ref.current.contains(e.target)) setOpen(false);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [open]);
  const list = typeof items === 'function' ? (open ? items() : []) : items;
  return html`
    <span class="menu-wrap" ref=${ref}>
      <button class=${className} title=${title || null} aria-haspopup="menu" aria-expanded=${open} onClick=${(e) => { e.stopPropagation(); setOpen(!open); }}>
        ${children || label}
      </button>
      ${open && html`
        <div class=${`menu${up ? ' up' : ''}${right ? ' right' : ''}`} role="menu">
          ${list.map((it, i) => {
            if (it === 'sep') return html`<div class="sep" key=${i}></div>`;
            if (it.head) return html`<div class="head" key=${i}>${it.head}</div>`;
            return html`<button key=${i} role="menuitemradio" aria-checked=${it.checked ? 'true' : 'false'} disabled=${it.disabled} onClick=${(e) => { e.stopPropagation(); setOpen(false); it.onSelect(); }}>
              ${it.icon || null}<span class="grow clip">${it.label}</span>${it.hint ? html`<span class="muted">${it.hint}</span>` : null}${it.checked ? html`<${Icon} name="check" size=${14} />` : null}
            </button>`;
          })}
          ${!list.length && html`<div class="head">Nothing to choose</div>`}
        </div>`}
    </span>`;
}

export function Dialog({ title, onClose, children, footer, width }) {
  const ref = useRef(null);
  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);
  return html`
    <div class="scrim" onMouseDown=${(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div class="dialog" role="dialog" aria-modal="true" aria-label=${title} ref=${ref} style=${width ? { width: `min(${width}px, calc(100vw - 40px))` } : null}>
        <header><h2 class="grow">${title}</h2><button class="iconbtn" onClick=${onClose} title="Close"><${Icon} name="x" /></button></header>
        <div class="body">${children}</div>
        ${footer ? html`<footer>${footer}</footer>` : null}
      </div>
    </div>`;
}

export function Toasts({ store }) {
  const { toasts } = store.state;
  if (!toasts.length) return null;
  return html`
    <div class="toasts" role="status" aria-live="polite">
      ${toasts.slice(-3).map((t) => html`
        <div class=${`toast ${t.kind}`} key=${t.id}>
          <span class="grow">${t.text}</span>
          ${t.action ? html`<button class="btn small" onClick=${() => { store.dismissToast(t.id); t.action.run(); }}>${t.action.label}</button>` : null}
          <button class="x" title="Dismiss" onClick=${() => store.dismissToast(t.id)}><${Icon} name="x" size=${14} /></button>
        </div>`)}
    </div>`;
}

export function Empty({ title, children }) {
  return html`<div class="center-msg"><div><h2>${title}</h2><div>${children}</div></div></div>`;
}

export const LEVEL_ICON = { danger: 'danger', warn: 'warn', good: 'good', info: 'info', idle: 'idle' };

export function StatusPill({ health, onClick }) {
  if (!health) return null;
  const cls = health.status === 'idle' ? '' : health.status;
  return html`<button class=${`pill ${cls}`} onClick=${onClick} title="Open alerts"><${Icon} name=${LEVEL_ICON[health.status]} size=${15} />${health.headline}</button>`;
}

/** Drag payload helpers shared by the board and the sprint list. */
export function beginDrag(e, store, id) {
  const ids = store.state.selection.has(id) ? [...store.state.selection] : [id];
  e.dataTransfer.effectAllowed = 'move';
  e.dataTransfer.setData('text/plain', ids.join(','));
  if (ids.length > 1) {
    const ghost = document.createElement('div');
    ghost.textContent = `${ids.length} items`;
    ghost.style.cssText = 'position:fixed;top:-100px;left:-100px;padding:6px 12px;border-radius:6px;font:700 13px B612,Segoe UI,sans-serif;background:#b5137a;color:#fff;';
    document.body.appendChild(ghost);
    e.dataTransfer.setDragImage(ghost, 12, 12);
    setTimeout(() => ghost.remove(), 0);
  }
  // Let the browser snapshot the element before the screen changes.
  setTimeout(() => store.set({ dragging: { ids } }), 0);
}

export function endDrag(store) {
  if (store.state.dragging) store.set({ dragging: null });
}

/** Sprint targets pinned to the top while something is being dragged. */
export function SprintDropBar({ store }) {
  const { dragging, meta, items } = store.state;
  const [over, setOver] = useState(null);
  if (!dragging) return null;
  const from = new Set(dragging.ids.map((id) => items.get(id)?.iterationPath));
  const targets = [...store.planningSprints().map((s) => ({ path: s.path, label: s.name, tag: s.timeFrame === 'current' ? 'current' : '' })), { path: meta.backlogPath, label: 'Backlog', tag: '' }]
    .filter((t) => !(from.size === 1 && from.has(t.path)));
  return html`
    <div class="sprint-drop">
      <${Icon} name="move" /><span>Drop on a sprint to move ${dragging.ids.length === 1 ? 'this item' : `${dragging.ids.length} items`}</span>
      <span class="grow"></span>
      ${targets.map((t) => html`
        <div key=${t.path} class=${`target${over === t.path ? ' over' : ''}`}
          onDragOver=${(e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; if (over !== t.path) setOver(t.path); }}
          onDragLeave=${() => setOver(null)}
          onDrop=${(e) => { e.preventDefault(); const ids = dragging.ids; setOver(null); endDrag(store); store.moveToSprint(ids, t.path); }}>
          ${t.label}${t.tag ? html` <span style="font-weight:400">(${t.tag})</span>` : null}
        </div>`)}
    </div>`;
}

export function filterItems(items, filters) {
  const text = (filters.text || '').trim().toLowerCase();
  return items.filter((i) => {
    if (filters.ids && !filters.ids.has(i.id)) return false;
    if (filters.people.length && !filters.people.includes(i.assignedTo?.uniqueName || '__none__')) return false;
    if (filters.types.length && !filters.types.includes(i.type)) return false;
    if (text && !(i.title.toLowerCase().includes(text) || String(i.id).includes(text) || i.tags.some((t) => t.toLowerCase().includes(text)) || (i.assignedTo?.name || '').toLowerCase().includes(text))) return false;
    return true;
  });
}

export const hasFilters = (f) => Boolean((f.text || '').trim() || f.people.length || f.types.length || f.ids);

/** Search, people and type filters. Shared by the board and the sprint list. */
export function FilterBar({ store, items, children }) {
  const { filters, meta } = store.state;
  const set = (patch) => store.set({ filters: { ...filters, ...patch } });
  const people = new Map();
  let unassigned = false;
  for (const i of items) {
    if (i.assignedTo) people.set(i.assignedTo.uniqueName, i.assignedTo);
    else unassigned = true;
  }
  const types = [...new Set(items.map((i) => i.type))].sort();
  const toggle = (list, v) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);
  return html`
    <div class="toolbar">
      <label class="search"><${Icon} name="search" size=${15} /><input class="input" id="search" type="search" placeholder="Search items" title="Search by title, ID, tag or person" value=${filters.text} onInput=${(e) => set({ text: e.target.value })} /></label>
      <div class="avatars" role="group" aria-label="Filter by person">
        ${[...people.values()].sort((a, b) => a.name.localeCompare(b.name)).map((u) => html`
          <button key=${u.uniqueName} class=${filters.people.includes(u.uniqueName) ? 'on' : ''} title=${u.name} aria-pressed=${filters.people.includes(u.uniqueName)} onClick=${() => set({ people: toggle(filters.people, u.uniqueName) })}><${Avatar} user=${u} size=${26} /></button>`)}
        ${unassigned ? html`<button class=${filters.people.includes('__none__') ? 'on' : ''} title="Unassigned" onClick=${() => set({ people: toggle(filters.people, '__none__') })}><${Avatar} user=${null} size=${26} /></button>` : null}
      </div>
      <div class="row" role="group" aria-label="Filter by type" style="gap:5px">
        ${types.map((t) => html`<button key=${t} class=${`chip${filters.types.includes(t) ? ' on' : ''}`} aria-pressed=${filters.types.includes(t)} onClick=${() => set({ types: toggle(filters.types, t) })}><${TypeMark} type=${t} meta=${meta} />${shortType(t)}</button>`)}
      </div>
      ${filters.ids ? html`<button class="chip on" onClick=${() => set({ ids: null })}>${filters.ids.size} from an alert <${Icon} name="x" size=${12} /></button>` : null}
      ${hasFilters(filters) ? html`<button class="btn quiet small" onClick=${() => store.set({ filters: { text: '', people: [], types: [], ids: null } })}>Clear filters</button>` : null}
      <span class="grow"></span>
      ${children}
    </div>`;
}
