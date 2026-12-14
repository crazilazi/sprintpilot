// Time: who logged what, on which day, against which item.
// Azure DevOps has no per-person time log of its own; this view is built from
// each item's history (see core/history.js).
import { html, useState } from '../vendor/preact-htm.js';
import { fmtDay, fmtHours, localDay, eachDay, parseYmd, round2, sum, weekdayShort, toCsv, previousWorkDay, inRanges, plural } from '../core/util.js';
import { hoursByUserDay, hoursByItem } from '../core/history.js';
import { Icon, Avatar, TypeMark, StatePill, Empty } from '../ui/common.js';

const SOURCE = { app: 'SprintPilot', field: 'Completed Work edit', remaining: 'Remaining Work burn' };

export function TimeView({ store }) {
  const v = store.view();
  const { meta, items, capacities, loading, historyProgress } = store.state;
  const [tab, setTab] = useState('sheet');
  const [who, setWho] = useState('');
  const [dayFilter, setDayFilter] = useState('');
  if (!v.sprint) return html`<${Empty} title="No sprint selected">Pick a sprint at the top.<//>`;
  const sprint = v.sprint;
  const today = localDay(store.now());
  const entries = v.entries;
  const caps = capacities[sprint.id] || [];
  const capOf = (uniqueName) => caps.find((c) => c.member?.uniqueName === uniqueName);

  // ---- timesheet -----------------------------------------------------------------
  const rows = hoursByUserDay(entries);
  const known = new Set(rows.map((r) => r.user.uniqueName));
  for (const c of caps) if (c.member && c.perDay > 0 && !known.has(c.member.uniqueName)) rows.push({ user: c.member, total: 0, days: {} });
  rows.sort((a, b) => a.user.name.localeCompare(b.user.name));
  const loggedDays = new Set(entries.map((e) => e.day));
  const days = sprint.start ? eachDay(sprint.start, sprint.finish).filter((d) => meta.workingDays.has(parseYmd(d).getDay()) || loggedDays.has(d)) : [...loggedDays].sort();
  const isWork = (d) => meta.workingDays.has(parseYmd(d).getDay()) && !inRanges(d, v.daysOff);
  const dayTotal = (d) => round2(sum(rows, (r) => r.days[d] || 0));
  const grand = round2(sum(rows, (r) => r.total));
  const lastDay = previousWorkDay(today, meta.workingDays, v.daysOff);
  const loggedToday = round2(sum(entries.filter((e) => e.day === today), (e) => e.hours));
  const loggedLast = round2(sum(entries.filter((e) => e.day === lastDay), (e) => e.hours));
  const missing = v.health?.metrics?.missingLogs;
  // Items whose update history was too long to read in full: their newest time entries are missing.
  const cutShort = v.items.filter((i) => store.state.histories.get(i.id)?.complete === false).map((i) => i.id);

  const openEntries = (user, day) => {
    setWho(user?.uniqueName || '');
    setDayFilter(day || '');
    setTab('entries');
  };

  const exportCsv = async () => {
    const header = ['Date', 'Person', 'Email', 'Work item', 'Type', 'Title', 'Parent', 'Parent title', 'Hours', 'Note', 'Source'];
    const body = [...entries].sort((a, b) => a.day.localeCompare(b.day) || a.user.name.localeCompare(b.user.name)).map((e) => {
      const it = items.get(e.workItemId);
      const parent = it?.parentId ? items.get(it.parentId) : null;
      return [e.day, e.user.name, e.user.uniqueName, e.workItemId, it?.type || '', it?.title || '', parent?.id || '', parent?.title || '', e.hours, e.note, SOURCE[e.source] || e.source];
    });
    const res = await store.bridge.saveFile({ defaultName: `${sprint.name.replace(/[^\w-]+/g, '-')}-time-log.csv`, content: toCsv([header, ...body]) });
    if (res?.saved) store.toast(`Saved ${plural(body.length, 'entry', 'entries')}${res.path ? ` to ${res.path}` : ''}`);
  };

  // ---- by work item ----------------------------------------------------------------
  const perItem = hoursByItem(entries);
  const tops = v.items.filter((i) => !(i.parentId && v.ids.has(i.parentId)));
  const kidsOf = (id) => v.items.filter((i) => i.parentId === id);
  const rollup = (it) => {
    const kids = kidsOf(it.id);
    const all = [it, ...kids];
    return {
      original: round2(sum(all, (x) => x.original)),
      completed: round2(sum(all, (x) => x.completed)),
      remaining: round2(sum(all.filter((x) => x.category !== 'Completed'), (x) => x.remaining)),
      logged: round2(sum(all, (x) => perItem.get(x.id)?.total || 0)),
    };
  };
  const people = (id) => Object.entries(perItem.get(id)?.users || {}).sort((a, b) => b[1] - a[1]);

  // ---- entries --------------------------------------------------------------------
  const users = [...new Map(entries.map((e) => [e.user.uniqueName, e.user])).values()].sort((a, b) => a.name.localeCompare(b.name));
  const filtered = entries.filter((e) => (!who || e.user.uniqueName === who) && (!dayFilter || e.day === dayFilter));

  return html`
    <div class="scroll pad" style="padding-top:14px">
      <div class="tiles">
        <div class="tile"><span class="label">Logged this sprint</span><div class="value">${fmtHours(grand)}</div><div class="sub">${plural(entries.length, 'entry', 'entries')} by ${plural(known.size, 'person', 'people')}</div></div>
        <div class="tile"><span class="label">Today</span><div class="value">${fmtHours(loggedToday)}</div><div class="sub">${fmtDay(today, { weekday: true })}</div></div>
        <div class="tile"><span class="label">Last working day</span><div class="value">${fmtHours(loggedLast)}</div><div class="sub">${fmtDay(lastDay, { weekday: true })}</div></div>
        <div class="tile"><span class="label">No time logged on ${missing ? fmtDay(missing.day, { weekday: true }) : 'the last day'}</span><div class="value">${missing ? missing.people.length : 0}</div><div class="sub clip" title=${missing?.people.map((p) => p.name).join(', ')}>${missing?.people.length ? missing.people.map((p) => p.name.split(' ')[0]).join(', ') : 'everyone logged'}</div></div>
      </div>

      <div class="panel" style="margin-top:12px">
        <div class="tabs" role="tablist" style="padding:0 8px">
          ${[['sheet', 'Timesheet'], ['items', 'By work item'], ['entries', 'Entries']].map(([k, label]) => html`<button key=${k} role="tab" aria-selected=${tab === k} onClick=${() => setTab(k)}>${label}</button>`)}
          <span class="grow"></span>
          <div class="row" style="padding:5px 4px">
            ${loading.history && historyProgress ? html`<span class="muted" style="font-size:12px">Reading history, ${historyProgress.done} of ${historyProgress.total}</span>` : null}
            <button class="btn small" onClick=${() => store.openDialog({ type: 'log' })}><${Icon} name="clock" size=${14} />Log time</button>
            <button class="btn small" disabled=${!entries.length} onClick=${exportCsv}><${Icon} name="download" size=${14} />Export CSV</button>
          </div>
        </div>
        ${cutShort.length ? html`<p class="note warn" role="status" style="margin:8px">The history of ${cutShort.map((id) => `#${id}`).join(', ')} is too long to read in full, so time logged on ${cutShort.length === 1 ? 'it' : 'them'} recently may be missing here. Azure DevOps still has it.</p>` : null}

        ${tab === 'sheet' ? (rows.length ? html`
          <div style="overflow-x:auto">
          <table class="table sheet">
            <thead><tr><th>Person</th>${days.map((d) => html`<th key=${d} class=${`h${d === today ? ' today' : ''}${isWork(d) ? '' : ' wkend'}`}>${weekdayShort(d)}<br />${parseYmd(d).getDate()}</th>`)}<th class="h">Total</th><th class="r">Capacity so far</th></tr></thead>
            <tbody>
              ${rows.map((r) => {
                const cap = capOf(r.user.uniqueName);
                const off = (d) => inRanges(d, cap?.daysOff || []);
                const expectedDays = days.filter((d) => isWork(d) && d < today && !off(d)).length;
                return html`<tr key=${r.user.uniqueName}>
                  <td><button class="linkish row" style="gap:7px" onClick=${() => openEntries(r.user, '')}><${Avatar} user=${r.user} size=${22} />${r.user.name}</button></td>
                  ${days.map((d) => {
                    const h = r.days[d] || 0;
                    const miss = !h && isWork(d) && d < today && !off(d) && (cap ? cap.perDay > 0 : r.total > 0);
                    return html`<td key=${d} class=${`h${d === today ? ' today' : ''}${!isWork(d) ? ' wkend' : ''}${miss ? ' miss' : !h ? ' zero' : ''}`} title=${miss ? 'No time logged on a working day' : off(d) ? 'Day off' : null}>
                      ${h ? html`<button onClick=${() => openEntries(r.user, d)}>${round2(h)}</button>` : off(d) ? 'off' : d > today ? '' : miss ? html`<${Icon} name="warn" size=${12} title="No time logged" /> 0` : '–'}
                    </td>`;
                  })}
                  <td class="h"><b>${fmtHours(r.total)}</b></td>
                  <td class="r soft">${cap?.perDay ? fmtHours(cap.perDay * expectedDays) : ''}</td>
                </tr>`;
              })}
            </tbody>
            <tfoot><tr><td>All</td>${days.map((d) => html`<td key=${d} class=${`h${d === today ? ' today' : ''}`}>${dayTotal(d) || ''}</td>`)}<td class="h">${fmtHours(grand)}</td><td></td></tr></tfoot>
          </table></div>
          <p class="muted" style="padding:8px 12px;font-size:12px">Hours come from each item's history: time logged with this app, and direct edits to Completed Work in Azure DevOps. Click a number to see its entries.</p>` : html`<p class="muted" style="padding:28px;text-align:center">${loading.history ? 'Reading item history.' : 'No time has been logged in this sprint yet. Press T to log some.'}</p>`) : null}

        ${tab === 'items' ? html`
          <table class="table">
            <thead><tr><th>Work item</th><th>Owner</th><th>State</th><th class="r">Estimate</th><th class="r">Logged in sprint</th><th class="r">Completed Work</th><th class="r">Remaining</th><th>Logged by</th></tr></thead>
            <tbody>
              ${tops.map((t) => {
                const kids = kidsOf(t.id);
                const r = rollup(t);
                const line = (it, child) => {
                  const own = child || !kids.length ? { original: it.original, completed: it.completed, remaining: it.category === 'Completed' ? null : it.remaining, logged: perItem.get(it.id)?.total || 0 } : r;
                  return html`<tr key=${it.id} class="click" onClick=${() => store.openDialog({ type: 'item', id: it.id })}>
                    <td class=${child ? 'indent' : ''}><div class="row" style="gap:6px"><${TypeMark} type=${it.type} meta=${meta} /><span class="idnum">${it.id}</span><span class="clip" style=${{ fontWeight: child ? 400 : 700, maxWidth: '380px' }}>${it.title}</span></div></td>
                    <td><${Avatar} user=${it.assignedTo} size=${20} /></td>
                    <td><${StatePill} item=${it} /></td>
                    <td class="r">${own.original ? fmtHours(own.original) : ''}</td>
                    <td class="r">${own.logged ? html`<b>${fmtHours(own.logged)}</b>` : ''}</td>
                    <td class="r">${own.completed ? fmtHours(own.completed) : ''}</td>
                    <td class="r">${own.remaining ? fmtHours(own.remaining) : ''}</td>
                    <td class="soft" style="font-size:12px">${child || !kids.length ? people(it.id).map(([n, h]) => `${n.split(' ')[0]} ${fmtHours(h)}`).join(', ') : ''}</td>
                  </tr>`;
                };
                return [line(t, false), ...kids.map((k) => line(k, true))];
              })}
            </tbody>
          </table>` : null}

        ${tab === 'entries' ? html`
          <div class="row" style="padding:8px 12px;gap:10px">
            <select class="input" aria-label="Person" value=${who} onChange=${(e) => setWho(e.target.value)}><option value="">Everyone</option>${users.map((u) => html`<option key=${u.uniqueName} value=${u.uniqueName}>${u.name}</option>`)}</select>
            <select class="input" aria-label="Day" value=${dayFilter} onChange=${(e) => setDayFilter(e.target.value)}><option value="">Whole sprint</option>${[...loggedDays].sort().map((d) => html`<option key=${d} value=${d}>${fmtDay(d, { weekday: true })}</option>`)}</select>
            <span class="soft">${plural(filtered.length, 'entry', 'entries')}, ${fmtHours(round2(sum(filtered, (e) => e.hours)))}</span>
          </div>
          <table class="table">
            <thead><tr><th>Day</th><th>Person</th><th>Work item</th><th class="r">Hours</th><th>Note</th><th>Recorded from</th></tr></thead>
            <tbody>
              ${filtered.slice(0, 400).map((e) => {
                const it = items.get(e.workItemId);
                return html`<tr key=${e.key} class="click" onClick=${() => store.openDialog({ type: 'item', id: e.workItemId })}>
                  <td style="white-space:nowrap">${fmtDay(e.day, { weekday: true })}</td>
                  <td><div class="row" style="gap:6px"><${Avatar} user=${e.user} size=${20} />${e.user.name}</div></td>
                  <td><div class="row" style="gap:6px">${it ? html`<${TypeMark} type=${it.type} meta=${meta} />` : null}<span class="idnum">${e.workItemId}</span><span class="clip" style="max-width:380px">${it?.title || ''}</span></div></td>
                  <td class="r"><b>${fmtHours(e.hours)}</b></td>
                  <td class="soft">${e.note}</td>
                  <td class="muted" style="font-size:12px">${SOURCE[e.source] || e.source}</td>
                </tr>`;
              })}
            </tbody>
          </table>
          ${!filtered.length ? html`<p class="muted" style="padding:24px;text-align:center">No entries match.</p>` : null}` : null}
      </div>
    </div>`;
}
