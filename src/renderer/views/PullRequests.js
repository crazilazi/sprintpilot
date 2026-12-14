// Pull requests: who raised how many, in which repository, what is still
// open, and which work item each one belongs to.
//
// Three ways to look, chosen at the top of the screen:
//   - people working in the selected sprint (the default; see Store.sprintPeople)
//   - everyone in the project during the sprint's dates
//   - between two dates: every pull request created in that range, no sprint or people filter
//   - all: every pull request since the project began, no sprint or people filter
import { html, useState, useEffect } from '../vendor/preact-htm.js';
import { fmtDay, localDay, ageLabel, plural, addDays } from '../core/util.js';
import { Icon, Avatar, TypeMark, StatePill, Empty } from '../ui/common.js';
import { SplitBars } from '../ui/charts.js';
import { prLeaderboard, prByRepo, PR_SERIES } from './Overview.js';
import { prRangeError } from '../core/store.js';

const STATUS_LABEL = { completed: 'Merged', active: 'Open', abandoned: 'Abandoned' };
const WHO_COUNTS = 'Anyone who owns an item in this sprint, has logged time on one, or has capacity set for it. A pull request linked to one of the sprint’s items always counts, whoever raised it.';
const PAGE = 200; // rows shown before "Show more"
const GROUP_ROWS = 100; // rows shown inside one group
const TOP = 12; // bars shown in the chart when looking at everything

function median(nums) {
  if (!nums.length) return null;
  const s = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

const tally = (prs) => `${plural(prs.length, 'pull request')}: ${prs.filter((p) => p.status === 'completed').length} merged, ${prs.filter((p) => p.status === 'active').length} open, ${prs.filter((p) => p.status === 'abandoned').length} abandoned`;
const num = (n) => Number(n).toLocaleString('en');

function Votes({ pr }) {
  if (!pr.reviewers.length) return html`<span class="muted">none</span>`;
  return html`<span class="row" style="gap:3px">${pr.reviewers.map((r) => html`
    <span key=${r.uniqueName} title=${`${r.name}: ${r.vote >= 10 ? 'approved' : r.vote >= 5 ? 'approved with suggestions' : r.vote <= -10 ? 'rejected' : r.vote < 0 ? 'waiting for author' : 'no vote yet'}`} style="position:relative;display:inline-flex">
      <${Avatar} user=${r} size=${20} />
      ${r.vote !== 0 ? html`<span style=${{ position: 'absolute', right: '-3px', bottom: '-3px', width: '11px', height: '11px', borderRadius: '50%', display: 'grid', placeItems: 'center', color: '#fff', background: r.vote > 0 ? 'var(--good)' : 'var(--danger)', boxShadow: '0 0 0 1.5px var(--surface)' }}><${Icon} name=${r.vote > 0 ? 'check' : 'x'} size=${8} /></span>` : null}
    </span>`)}</span>`;
}

function PrRow({ pr, store, now, thisYear }) {
  const { items, meta } = store.state;
  const age = pr.status === 'active' ? now - new Date(pr.created).getTime() : pr.closed ? new Date(pr.closed).getTime() - new Date(pr.created).getTime() : null;
  const slow = pr.status === 'active' && !pr.isDraft && pr.approvals === 0 && age > (store.state.settings.thresholds.prStaleHours || 48) * 3600000;
  const day = localDay(pr.created);
  return html`
    <tr>
      <td class="idnum" style="width:60px">!${pr.id}</td>
      <td><button class="linkish" title="Open in Azure DevOps" onClick=${() => pr.webUrl && store.bridge.openExternal(pr.webUrl)}>${pr.title}</button>${pr.isDraft ? html` <span class="chip">draft</span>` : null}<div class="muted" style="font-size:12px">${pr.repo}, ${pr.source} into ${pr.target}</div></td>
      <td><div class="row" style="gap:6px"><${Avatar} user=${pr.author} size=${20} /><span class="clip">${pr.author?.name || 'Unknown'}</span></div>${!pr.inSprintTeam ? html`<div class="muted" style="font-size:11.5px">not in this sprint</div>` : null}</td>
      <td><span class=${`flag pr ${pr.status}`}><${Icon} name="pr" size=${12} />${STATUS_LABEL[pr.status] || pr.status}</span>${pr.rejections ? html` <span class="flag warn">changes asked</span>` : null}</td>
      <td class="soft" style="white-space:nowrap">${fmtDay(day, { weekday: !pr.allTime, year: Boolean(pr.allTime) && day.slice(0, 4) !== thisYear })}${!pr.inWindow ? html`<div class="muted" style="font-size:11.5px">before this sprint</div>` : null}</td>
      <td style="white-space:nowrap">${age == null ? '' : pr.status === 'active' ? html`<span class=${slow ? 'flag warn' : 'soft'}>${slow ? html`<${Icon} name="clock" size=${12} />` : null}open ${ageLabel(age)}</span>` : html`<span class="soft">${pr.status === 'completed' ? 'merged' : 'closed'} in ${ageLabel(age)}</span>`}</td>
      <td><${Votes} pr=${pr} /></td>
      <td>${pr.itemIds.length ? html`<div class="row wrap" style="gap:4px">${pr.itemIds.map((id) => {
        const it = items.get(id);
        return it ? html`<button key=${id} class="chip" title=${it.title} onClick=${() => store.openDialog({ type: 'item', id })}><${TypeMark} type=${it.type} meta=${meta} />${id}</button>` : null;
      })}</div>` : html`<span class="muted">${pr.allTime ? '' : 'no sprint item'}</span>`}</td>
    </tr>`;
}

export function PullRequests({ store }) {
  const v = store.view();
  const { meta, loading, items, settings, prHistory } = store.state;
  const [tab, setTab] = useState('all');
  const [chart, setChart] = useState('person');
  const [person, setPerson] = useState(null);
  const [repo, setRepo] = useState(null);
  const [status, setStatus] = useState('all');
  const [more, setMore] = useState({ sig: '', n: PAGE });
  const [flipped, setFlipped] = useState({ sig: '', keys: new Set() });
  const scope = ['project', 'range', 'all'].includes(settings.ui.prScope) ? settings.ui.prScope : 'sprint';
  const all = scope === 'all';
  const range = scope === 'range';
  // Both modes list the whole project, possibly thousands of rows: charts show the top few and groups start closed.
  const wide = all || range;
  const now = store.now();
  const today = localDay(now);
  // The dates last chosen, else the current sprint's start (or the last 30 days) up to today.
  const from = settings.ui.prFrom || v.sprint?.start || addDays(today, -30);
  const to = settings.ui.prTo || today;
  const prRange = store.state.prRange;
  useEffect(() => {
    if (all) store.loadAllPrs();
  }, [all, store.client]);
  useEffect(() => {
    if (range) store.loadPrRange(from, to);
  }, [range, from, to, store.client]);
  if (!v.sprint) return html`<${Empty} title="No sprint selected">Pick a sprint at the top.<//>`;

  // ---- which pull requests --------------------------------------------------------
  const prs = all ? store.allTimePrs() : range ? store.rangePrs(from, to) : scope === 'sprint' ? v.prs : v.allPrs;
  const outside = v.allPrs.length - v.prs.length;
  const setScope = (next) => {
    if (next === scope) return;
    setPerson(null);
    setRepo(null);
    store.setUi({ prScope: next });
  };
  const thisYear = today.slice(0, 4);
  const rangeBad = range && Boolean(prRangeError(from, to));
  const rangeLabel = rangeBad ? 'no valid dates chosen' : `${fmtDay(from, { year: true })} to ${fmtDay(to, { year: true })}`;
  const emptyChart = range ? (rangeBad ? 'Choose a start date on or before the end date.' : 'No pull requests were created in these dates.') : all ? 'No pull requests loaded yet.' : undefined;

  const created = prs.filter((p) => p.inWindow);
  const merged = created.filter((p) => p.status === 'completed');
  const open = prs.filter((p) => p.status === 'active');
  const abandoned = created.filter((p) => p.status === 'abandoned');
  const med = median(merged.filter((p) => p.closed).map((p) => new Date(p.closed).getTime() - new Date(p.created).getTime()));
  const unlinked = created.filter((p) => !p.itemIds.length);
  const leaders = prLeaderboard(prs);
  const repos = prByRepo(prs);
  const first = all && prs.length ? prs[prs.length - 1] : null;
  const since = first ? fmtDay(localDay(first.created), { year: true }) : '';

  const reviews = new Map();
  for (const p of created) for (const r of p.reviewers) {
    if (!reviews.has(r.uniqueName)) reviews.set(r.uniqueName, { user: r, approved: 0, changes: 0, pending: 0 });
    const row = reviews.get(r.uniqueName);
    if (r.vote > 0) row.approved++;
    else if (r.vote < 0) row.changes++;
    else if (p.status === 'active') row.pending++;
  }
  const reviewRows = [...reviews.values()].sort((a, b) => b.approved + b.changes - (a.approved + a.changes));

  // ---- the list, its filters, and how much of it is drawn ---------------------------
  const list = prs.filter((p) => (!person || p.author?.uniqueName === person.uniqueName) && (!repo || p.repo === repo) && (status === 'all' || p.status === status));
  const sig = [scope, from, to, tab, person?.uniqueName, repo, status].join('|');
  const limit = more.sig === sig ? more.n : PAGE;
  // Groups start open for a sprint (a handful of rows) and closed for dates or "All" (possibly thousands).
  const openByDefault = !wide;
  const flips = flipped.sig === sig ? flipped.keys : new Set();
  const isOpen = (key) => flips.has(key) !== openByDefault;
  const flip = (key) => {
    const keys = new Set(flips);
    if (keys.has(key)) keys.delete(key);
    else keys.add(key);
    setFlipped({ sig, keys });
  };

  const head = html`<thead><tr><th>ID</th><th>Pull request</th><th>Author</th><th>Status</th><th>Created</th><th>Time</th><th>Reviewers</th><th>Work items</th></tr></thead>`;
  const row = (p) => html`<${PrRow} key=${p.id} pr=${p} store=${store} now=${now} thisYear=${thisYear} />`;
  const group = (key, label, prsInGroup, extra, showAll) => html`
    <tbody key=${key}>
      <tr class="click" onClick=${() => flip(key)}><td colspan="8" style="background:var(--sunken)"><div class="row"><${Icon} name=${isOpen(key) ? 'down' : 'right'} size=${15} />${label}<span class="soft">${tally(prsInGroup)}${extra || ''}</span></div></td></tr>
      ${isOpen(key) ? prsInGroup.slice(0, GROUP_ROWS).map(row) : null}
      ${isOpen(key) && prsInGroup.length > GROUP_ROWS ? html`<tr><td colspan="8" style="text-align:center"><span class="muted">The newest ${GROUP_ROWS} of ${num(prsInGroup.length)}.</span> <button class="btn small" onClick=${showAll}>List all ${num(prsInGroup.length)}</button></td></tr>` : null}
    </tbody>`;

  const byPerson = () => {
    const groups = new Map();
    for (const p of list) {
      const k = p.author?.uniqueName || '?';
      if (!groups.has(k)) groups.set(k, { user: p.author, prs: [] });
      groups.get(k).prs.push(p);
    }
    return [...groups.values()].sort((a, b) => b.prs.length - a.prs.length);
  };

  const byRepo = () => {
    const groups = new Map();
    for (const p of list) {
      const k = p.repo || 'Unknown repository';
      if (!groups.has(k)) groups.set(k, { repo: k, prs: [] });
      groups.get(k).prs.push(p);
    }
    return [...groups.values()].sort((a, b) => b.prs.length - a.prs.length || a.repo.localeCompare(b.repo));
  };

  const byItem = () => {
    const perItem = new Map();
    for (const p of list) for (const id of p.itemIds) {
      if (!perItem.has(id)) perItem.set(id, []);
      perItem.get(id).push(p);
    }
    const parents = new Map();
    for (const id of perItem.keys()) {
      const it = items.get(id);
      if (!it) continue;
      const pid = it.parentId && items.get(it.parentId) ? it.parentId : it.id;
      if (!parents.has(pid)) parents.set(pid, []);
      if (pid !== it.id) parents.get(pid).push(it);
    }
    const rows = [];
    for (const [pid, kids] of parents) {
      const own = perItem.get(pid) || [];
      const total = new Set([...own, ...kids.flatMap((k) => perItem.get(k.id) || [])].map((p) => p.id)).size;
      rows.push({ kind: 'parent', item: items.get(pid), total });
      own.forEach((p) => rows.push({ kind: 'pr', pr: p }));
      for (const k of kids) {
        rows.push({ kind: 'child', item: k });
        (perItem.get(k.id) || []).forEach((p) => rows.push({ kind: 'pr', pr: p }));
      }
    }
    return { rows, loose: list.filter((p) => !p.itemIds.length) };
  };

  const chartRows = chart === 'person' ? leaders : repos;
  const shownRows = wide ? chartRows.slice(0, TOP) : chartRows;

  return html`
    <div class="scroll pad" style="padding-top:12px">
      <div class="row wrap" style="margin-bottom:10px" role="group" aria-label="Which pull requests to show">
        <span class="soft">Pull requests from</span>
        <button class=${`chip${scope === 'sprint' ? ' on' : ''}`} aria-pressed=${scope === 'sprint'} title=${WHO_COUNTS} onClick=${() => setScope('sprint')}><${Icon} name="user" size=${13} />People working in ${v.sprint.name} (${v.people.size})</button>
        <button class=${`chip${scope === 'project' ? ' on' : ''}`} aria-pressed=${scope === 'project'} title="Every pull request raised in the project during the sprint's dates" onClick=${() => setScope('project')}>Everyone during ${v.sprint.name}</button>
        <button class=${`chip${range ? ' on' : ''}`} aria-pressed=${range} title="Every pull request created in the project between two dates. No sprint or people filter." onClick=${() => setScope('range')}><${Icon} name="clock" size=${13} />Between dates</button>
        <button class=${`chip${all ? ' on' : ''}`} aria-pressed=${all} title="Every pull request in the project since it began. No sprint, date or people filter." onClick=${() => setScope('all')}>All, since the beginning</button>
        ${range ? html`
          <label class="row" style="gap:4px"><span class="soft">from</span><input class="input" style="height:26px;width:140px;font-size:12px" type="date" aria-label="Created on or after" value=${from} max=${to} onChange=${(e) => e.target.value && store.setUi({ prFrom: e.target.value })} /></label>
          <label class="row" style="gap:4px"><span class="soft">to</span><input class="input" style="height:26px;width:140px;font-size:12px" type="date" aria-label="Created on or before" value=${to} min=${from} onChange=${(e) => e.target.value && store.setUi({ prTo: e.target.value })} /></label>
          <span class=${prRange.error ? 'note error' : 'muted'} style=${prRange.error ? 'padding:4px 9px' : 'font-size:12px'} role=${prRange.error ? 'alert' : 'status'}>${prRange.error ? prRange.error
            : prRange.loading ? 'Loading pull requests created in these dates.'
            : prRange.complete ? `${plural(prs.length, 'pull request')} created ${rangeLabel}, both days included. No sprint or people filter.`
            : `Showing ${num(prs.length)}: the list was cut short. Choose fewer days to see them all.`}</span>
          ${!prRange.loading && prRange.error && !prRange.invalid ? html`<button class="btn small" onClick=${() => store.loadPrRange(from, to)}>Try again</button>` : null}`
        : all ? html`
          <span class="muted" style="font-size:12px">${prHistory.loading ? `Loading every pull request in the project, ${num(prHistory.skip)} so far.`
            : prHistory.error ? `Stopped after ${num(prs.length)}: ${prHistory.error}`
            : prHistory.complete ? `${num(prs.length)} pull requests${since ? ` since ${since}` : ''}. No sprint or people filter.`
            : `Showing the newest ${num(prs.length)}${since ? `, back to ${since}` : ''}.`}</span>
          ${!prHistory.loading && !prHistory.complete ? html`<button class="btn small" onClick=${() => store.loadAllPrs()}>${prHistory.error ? 'Try again' : 'Load older ones'}</button>` : null}
          ${!prHistory.loading ? html`<button class="btn small quiet" title="Fetch the whole list again" onClick=${() => store.loadAllPrs({ reload: true })}><${Icon} name="refresh" size=${13} />Reload</button>` : null}`
        : html`<span class="muted" style="font-size:12px">${scope === 'sprint'
          ? outside ? `${plural(outside, 'pull request')} by people with no work in this sprint ${outside === 1 ? 'is' : 'are'} left out.` : 'Nobody outside the sprint raised a pull request in these dates.'
          : outside ? `Includes ${outside} by people with no work in this sprint.` : ''}${loading.prs ? ' Loading.' : ''}</span>`}
      </div>

      <div class="tiles">
        ${range
          ? html`<div class="tile"><span class="label">Created in these dates</span><div class="value">${num(created.length)}</div><div class="sub">${rangeLabel}</div></div>`
          : all
          ? html`<div class="tile"><span class="label">All pull requests</span><div class="value">${num(created.length)}</div><div class="sub">${since ? `since ${since}` : ' '}</div></div>`
          : html`<div class="tile"><span class="label">Created this sprint</span><div class="value">${created.length}</div><div class="sub">by ${plural(leaders.length, 'person', 'people')} in ${plural(repos.length, 'repository', 'repositories')}</div></div>`}
        <div class="tile"><span class="label">Merged</span><div class="value">${num(merged.length)}</div><div class="sub">${created.length ? `${Math.round((merged.length / created.length) * 100)}% of ${all ? 'all' : 'those created'}` : ' '}</div></div>
        <div class="tile"><span class="label">Open now</span><div class="value">${num(open.length)}</div><div class="sub">${open.filter((p) => p.approvals === 0).length} without an approval</div></div>
        <div class="tile"><span class="label">Abandoned</span><div class="value">${num(abandoned.length)}</div><div class="sub"> </div></div>
        <div class="tile"><span class="label">Typical time to merge</span><div class="value">${med == null ? '–' : ageLabel(med)}</div><div class="sub">median of merged</div></div>
        ${wide
          ? html`<div class="tile"><span class="label">People</span><div class="value">${leaders.length}</div><div class="sub">in ${plural(repos.length, 'repository', 'repositories')}</div></div>`
          : html`<div class="tile"><span class="label">Without a sprint item</span><div class="value">${unlinked.length}</div><div class="sub">not linked to work in this sprint</div></div>`}
      </div>

      <div class="grid" style="grid-template-columns:minmax(0,3fr) minmax(0,2fr);margin-top:12px;align-items:start">
        <div class="panel">
          <header>
            <h2>Pull requests created</h2><p>${all ? 'since the project began' : range ? rangeLabel : v.sprint.name}</p><span class="grow"></span>
            <div class="row" style="gap:5px" role="group" aria-label="Split the chart by">
              <button class=${`chip${chart === 'person' ? ' on' : ''}`} aria-pressed=${chart === 'person'} onClick=${() => setChart('person')}>By person</button>
              <button class=${`chip${chart === 'repo' ? ' on' : ''}`} aria-pressed=${chart === 'repo'} onClick=${() => setChart('repo')}>By repository</button>
            </div>
          </header>
          <div class="body">
            ${chart === 'person'
              ? html`<${SplitBars} rows=${shownRows} series=${PR_SERIES} empty=${emptyChart} active=${person?.uniqueName} onPick=${(r) => { setPerson(person?.uniqueName === r.user.uniqueName ? null : r.user); setTab('all'); }} />`
              : html`<${SplitBars} rows=${shownRows} series=${PR_SERIES} empty=${emptyChart} active=${repo} onPick=${(r) => { setRepo(repo === r.label ? null : r.label); setTab('all'); }} />`}
            <p class="muted" style="margin-top:10px;font-size:12px">${chartRows.length > shownRows.length ? `The top ${shownRows.length} of ${chartRows.length}. The tabs below list everyone. ` : ''}Click a name to filter the list below.</p>
          </div>
        </div>
        <div class="panel">
          <header><h2>Reviews given</h2><p>${all ? 'on all pull requests' : range ? (rangeBad ? rangeLabel : `on pull requests created ${rangeLabel}`) : 'on pull requests created this sprint'}</p></header>
          <div class="body" style="padding-top:4px">
            ${reviewRows.length ? html`<table class="table"><thead><tr><th>Reviewer</th><th class="r">Approved</th><th class="r">Asked for changes</th><th class="r">Still to review</th></tr></thead><tbody>
              ${reviewRows.slice(0, wide ? TOP : reviewRows.length).map((r) => html`<tr key=${r.user.uniqueName}><td><div class="row" style="gap:6px"><${Avatar} user=${r.user} size=${20} />${r.user.name}</div></td><td class="r">${num(r.approved)}</td><td class="r">${r.changes || ''}</td><td class="r">${r.pending || ''}</td></tr>`)}
            </tbody></table>${wide && reviewRows.length > TOP ? html`<p class="muted" style="font-size:12px;padding:6px 10px 0">The top ${TOP} of ${reviewRows.length} reviewers.</p>` : null}` : html`<p class="muted">No reviews yet.</p>`}
          </div>
        </div>
      </div>

      <div class="panel" style="margin-top:12px">
        <div class="tabs" role="tablist" style="padding:0 8px">
          ${[['all', 'All pull requests'], ['person', 'By person'], ['repo', 'By repository'], ['item', 'By work item']].map(([k, label]) => html`<button key=${k} role="tab" aria-selected=${tab === k} onClick=${() => setTab(k)}>${label}</button>`)}
          <span class="grow"></span>
          <div class="row wrap" style="gap:5px;padding:6px 4px">
            ${person ? html`<button class="chip on" title="Remove this filter" onClick=${() => setPerson(null)}><${Avatar} user=${person} size=${16} />${person.name} <${Icon} name="x" size=${12} /></button>` : null}
            ${repo ? html`<button class="chip on" title="Remove this filter" onClick=${() => setRepo(null)}><${Icon} name="repo" size=${13} />${repo} <${Icon} name="x" size=${12} /></button>` : null}
            ${[['all', 'All'], ['active', 'Open'], ['completed', 'Merged'], ['abandoned', 'Abandoned']].map(([k, label]) => html`<button key=${k} class=${`chip${status === k ? ' on' : ''}`} aria-pressed=${status === k} onClick=${() => setStatus(k)}>${label}</button>`)}
          </div>
        </div>
        ${!list.length ? html`<p class="muted" style="padding:24px;text-align:center">${loading.prs || prHistory.loading || (range && prRange.loading) ? 'Loading pull requests.' : scope === 'sprint' && outside && !person && !repo && status === 'all' ? 'Nobody working in this sprint has raised a pull request yet. Choose "Everyone" or "All" at the top to see the rest.' : 'No pull requests match.'}</p>` : tab === 'all' ? html`
          <table class="table">${head}<tbody>${list.slice(0, limit).map(row)}</tbody></table>
          ${list.length > limit ? html`<div class="row" style="justify-content:center;padding:12px"><span class="muted">Showing ${num(limit)} of ${num(list.length)}.</span><button class="btn small" onClick=${() => setMore({ sig, n: limit + PAGE * 2 })}>Show ${num(Math.min(PAGE * 2, list.length - limit))} more</button></div>` : null}` : tab === 'person' ? html`
          <table class="table">${head}${byPerson().map((g) => group(g.user?.uniqueName || '?', html`<${Avatar} user=${g.user} size=${22} /><b>${g.user?.name || 'Unknown'}</b>`, g.prs, '', () => { setPerson(g.user); setTab('all'); }))}</table>` : tab === 'repo' ? html`
          <table class="table">${head}${byRepo().map((g) => group(g.repo, html`<${Icon} name="repo" size=${17} /><b>${g.repo}</b>`, g.prs, `, by ${plural(new Set(g.prs.map((p) => p.author?.uniqueName)).size, 'person', 'people')}`, () => { setRepo(g.repo); setTab('all'); }))}</table>` : (() => {
          const { rows, loose } = byItem();
          return html`
            ${wide ? html`<p class="muted" style="padding:10px 12px 0;font-size:12px">Links to work items are known only for the sprints opened in this session, so this tab covers those.</p>` : null}
            <table class="table">${head}<tbody>
              ${rows.slice(0, limit * 2).map((r, i) => (r.kind === 'pr' ? html`<${PrRow} key=${`pr${r.pr.id}-${i}`} pr=${r.pr} store=${store} now=${now} thisYear=${thisYear} />` : html`
                <tr key=${`${r.kind}${r.item.id}`} class="click" onClick=${() => store.openDialog({ type: 'item', id: r.item.id })}>
                  <td colspan="8" style=${{ background: r.kind === 'parent' ? 'var(--sunken)' : 'transparent', paddingLeft: r.kind === 'child' ? '30px' : null }}>
                    <div class="row"><${TypeMark} type=${r.item.type} meta=${meta} /><span class="idnum">${r.item.id}</span><span style=${{ fontWeight: r.kind === 'parent' ? 700 : 400 }} class="clip">${r.item.title}</span><${StatePill} item=${r.item} />${r.kind === 'parent' ? html`<span class="soft">${plural(r.total, 'pull request')}</span>` : null}<span class="grow"></span><${Avatar} user=${r.item.assignedTo} size=${20} /></div>
                  </td>
                </tr>`))}
              ${!wide && loose.length ? html`<tr><td colspan="8" style="background:var(--sunken)"><b>Not linked to a work item in this sprint</b> <span class="soft">${plural(loose.length, 'pull request')}</span></td></tr>${loose.map(row)}` : null}
              ${wide && loose.length ? html`<tr><td colspan="8" class="muted" style="text-align:center">${num(loose.length)} more are not linked to a work item loaded here. They are on the other tabs.</td></tr>` : null}
            </tbody></table>`;
        })()}
      </div>
    </div>`;
}
