// Log time: pick a work item (your open tasks come first), tap a duration or
// type one, and it is saved. The +30m / +1h / +2h buttons on each row log in one click.
import { html, useState, useEffect, useRef, useMemo } from '../vendor/preact-htm.js';
import { parseDuration, fmtHours, localDay, previousWorkDay, fmtDay, round2 } from '../core/util.js';
import { sameUser } from '../core/model.js';
import { Dialog, Icon, TypeMark, StatePill } from './common.js';

const PRESETS = [['15m', 0.25], ['30m', 0.5], ['1h', 1], ['2h', 2], ['4h', 4], ['8h', 8]];

export function LogTimeDialog({ store, dialog }) {
  const { meta, me, settings } = store.state;
  const v = store.view();
  const today = localDay(store.now());
  const yesterday = previousWorkDay(today, meta.workingDays);
  const [itemId, setItemId] = useState(dialog.itemId || null);
  const [query, setQuery] = useState('');
  const [time, setTime] = useState(dialog.hours ? String(dialog.hours) : '');
  const [day, setDay] = useState(today);
  const [note, setNote] = useState('');
  const [reduce, setReduce] = useState(settings.ui.reduceRemaining);
  const [keepOpen, setKeepOpen] = useState(!dialog.itemId);
  const [busy, setBusy] = useState(false);
  const timeRef = useRef(null);
  const searchRef = useRef(null);

  useEffect(() => {
    (itemId ? timeRef : searchRef).current?.focus();
  }, []);

  const candidates = useMemo(() => {
    const q = query.trim().toLowerCase();
    const pool = q ? [...store.state.items.values()] : v.items.filter((i) => i.category !== 'Completed');
    const hasKids = new Set(pool.map((i) => i.parentId).filter(Boolean));
    const list = pool.filter((i) => !meta.isHidden(i.type) && (q ? i.title.toLowerCase().includes(q) || String(i.id).includes(q) : !hasKids.has(i.id)));
    const rank = (i) => (sameUser(i.assignedTo, me) ? 0 : 2) + (i.category === 'InProgress' ? 0 : 1);
    return list.sort((a, b) => rank(a) - rank(b) || a.id - b.id).slice(0, 60);
  }, [query, store.dataVersion, v.items]);

  const item = itemId ? store.state.items.get(itemId) : null;
  const hours = parseDuration(time);
  const valid = item && Number.isFinite(hours) && hours !== 0 && Math.abs(hours) <= 24;
  const mineToday = (id) => round2(v.entries.filter((e) => e.workItemId === id && e.day === day && sameUser(e.user, me)).reduce((t, e) => t + e.hours, 0));

  const save = async (id, h, quick = false) => {
    if (busy) return;
    setBusy(true);
    const ok = await store.logTime({ id, hours: h, day, note: quick ? '' : note, reduceRemaining: reduce });
    setBusy(false);
    if (!ok) return;
    if (reduce !== settings.ui.reduceRemaining) store.setUi({ reduceRemaining: reduce });
    if (dialog.fromTimer || (!keepOpen && !quick)) store.closeDialog();
    else {
      setTime('');
      setNote('');
    }
  };

  const onKey = (e) => {
    if (e.key === 'Enter' && valid) {
      e.preventDefault();
      save(item.id, hours);
    }
  };

  const mineCount = candidates.filter((i) => sameUser(i.assignedTo, me)).length;

  return html`
    <${Dialog} title="Log time" onClose=${() => store.closeDialog()} width=${720}
      footer=${html`
        <label class="check"><input type="checkbox" checked=${keepOpen} onChange=${(e) => setKeepOpen(e.target.checked)} />Keep open to log more</label>
        <span class="grow"></span>
        <button class="btn" onClick=${() => store.closeDialog()}>Close</button>
        <button class="btn primary" disabled=${!valid || busy} onClick=${() => save(item.id, hours)}>${busy ? 'Saving' : valid ? `Log ${fmtHours(hours)}` : 'Log time'}</button>`}>
      <div class="row" style="margin-bottom:8px">
        <label class="search grow"><${Icon} name="search" size=${15} /><input ref=${searchRef} class="input" style="width:100%" type="search" placeholder="Find a work item by title or ID" value=${query} onInput=${(e) => setQuery(e.target.value)} /></label>
        <span class="muted" style="font-size:12px">${query ? `${candidates.length} found` : mineCount ? `Your ${mineCount} open ${mineCount === 1 ? 'item' : 'items'} first` : 'Open items in this sprint'}</span>
      </div>
      <div style="max-height:250px;overflow:auto;border:1px solid var(--line);border-radius:6px;padding:4px" role="listbox" aria-label="Work items">
        ${candidates.map((i) => {
          const logged = mineToday(i.id);
          return html`
          <div key=${i.id} class=${`logrow${i.id === itemId ? ' on' : ''}`} role="option" aria-selected=${i.id === itemId} onClick=${() => { setItemId(i.id); setTimeout(() => timeRef.current?.focus(), 0); }}>
            <${TypeMark} type=${i.type} meta=${meta} />
            <span class="idnum">${i.id}</span>
            <span class="clip" title=${i.title}>${i.title}${logged ? html` <span class="muted">(${fmtHours(logged)} logged)</span>` : null}</span>
            <span class="muted num" style="text-align:right;font-size:12px">${i.remaining ? `${fmtHours(i.remaining)} left` : ''}</span>
            <span class="quick" onClick=${(e) => e.stopPropagation()}>
              ${[['+30m', 0.5], ['+1h', 1], ['+2h', 2]].map(([label, h]) => html`<button key=${label} disabled=${busy} title=${`Log ${label.slice(1)} on #${i.id} for ${day === today ? 'today' : fmtDay(day)}`} onClick=${() => save(i.id, h, true)}>${label}</button>`)}
            </span>
          </div>`;
        })}
        ${!candidates.length ? html`<p class="muted" style="padding:14px;text-align:center">${query ? 'No work item matches that search.' : 'No open items in this sprint.'}</p>` : null}
      </div>

      <div style="margin-top:14px;padding:12px;border-radius:6px;background:var(--sunken)">
        ${item ? html`<div class="row" style="margin-bottom:10px"><${TypeMark} type=${item.type} meta=${meta} /><span class="idnum">${item.id}</span><b class="clip grow">${item.title}</b><${StatePill} item=${item} /></div>` : html`<p class="muted" style="margin-bottom:10px">Choose a work item above, or use the quick buttons on its row.</p>`}
        <div class="row wrap" style="gap:10px;align-items:flex-end">
          <label class="field"><span>Time spent</span><input ref=${timeRef} class="input" style="width:120px" placeholder="e.g. 1h 30m" value=${time} onInput=${(e) => setTime(e.target.value)} onKeyDown=${onKey} aria-invalid=${time && !Number.isFinite(hours)} /></label>
          <div class="row" style="gap:4px;padding-bottom:4px">${PRESETS.map(([label, h]) => html`<button key=${label} class=${`chip${hours === h ? ' on' : ''}`} onClick=${() => { setTime(label); timeRef.current?.focus(); }}>${label}</button>`)}</div>
          <span class="grow"></span>
          <div class="field"><span>Day</span>
            <div class="row" style="gap:4px">
              <button class=${`chip${day === today ? ' on' : ''}`} onClick=${() => setDay(today)}>Today</button>
              <button class=${`chip${day === yesterday ? ' on' : ''}`} onClick=${() => setDay(yesterday)}>${fmtDay(yesterday, { weekday: true })}</button>
              <input class="input" style="height:24px;width:132px;font-size:12px" type="date" value=${day} max=${today} onChange=${(e) => e.target.value && setDay(e.target.value)} />
            </div>
          </div>
        </div>
        <div class="row" style="margin-top:10px;gap:14px">
          <label class="field grow"><span>Note (optional)</span><input class="input" value=${note} maxlength="200" placeholder="What was done" onInput=${(e) => setNote(e.target.value)} onKeyDown=${onKey} /></label>
          <label class="check" style="padding-top:18px"><input type="checkbox" checked=${reduce} onChange=${(e) => setReduce(e.target.checked)} />Reduce remaining work</label>
        </div>
        ${time && !Number.isFinite(hours) ? html`<p class="note error" style="margin-top:8px">That is not a duration. Try 45m, 1.5, 1h 30m or 1:30.</p>` : null}
        ${item && !meta.hasField(item.type, 'Microsoft.VSTS.Scheduling.CompletedWork') ? html`<p class="muted" style="margin-top:8px;font-size:12px">${item.type} has no Completed Work field, so this is saved as a comment on the item and counted from there.</p>` : null}
      </div>
    <//>`;
}
