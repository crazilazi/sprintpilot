// Data-layer tests. Run with: npm test
// They drive the real client and store against the built-in demo backend,
// which answers the same REST calls Azure DevOps does.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/renderer/core/store.js';
import { parseDuration, workDays, fmtHours, csvCell, toCsv } from '../src/renderer/core/util.js';
import { AdoClient } from '../src/renderer/core/ado.js';
import { parseUpdates, parseTimeLogComment, timeLogComment } from '../src/renderer/core/history.js';
import { buildMeta, normalizeItem, parsePrLink, identity } from '../src/renderer/core/model.js';

// Thursday 10 Dec 2026, 12:18 local time: the fourth day of the demo sprint.
const NOW = new Date(2026, 11, 10, 12, 18, 0).getTime();

function fakeBridge(initial = { mode: 'demo' }) {
  const notes = [];
  let settings = initial;
  return {
    notes,
    getSettings: async () => settings,
    saveSettings: async (s) => { settings = s; return s; },
    adoRequest: async () => { throw new Error('no network in tests'); },
    notify: (n) => notes.push(n),
    cacheGet: async () => null,
    cacheSet: async () => {},
  };
}

async function demoStore() {
  const bridge = fakeBridge();
  const store = new Store(bridge, { now: () => NOW, demoLatency: [0, 0] });
  await store.init();
  return { store, bridge };
}

test('parseDuration understands the ways people type time', () => {
  assert.equal(parseDuration('1.5'), 1.5);
  assert.equal(parseDuration('1,5'), 1.5);
  assert.equal(parseDuration('90m'), 1.5);
  assert.equal(parseDuration('1h 30m'), 1.5);
  assert.equal(parseDuration('1:30'), 1.5);
  assert.equal(parseDuration('2 hours'), 2);
  assert.equal(parseDuration('45 min'), 0.75);
  assert.equal(parseDuration('0.5d'), 4);
  assert.equal(parseDuration('-1h'), -1);
  assert.ok(Number.isNaN(parseDuration('soon')));
  assert.ok(Number.isNaN(parseDuration('')));
  assert.equal(fmtHours(1.5), '1.5h');
});

test('workDays skips weekends and days off', () => {
  const days = workDays('2026-12-07', '2026-12-18', new Set([1, 2, 3, 4, 5]), [{ start: '2026-12-09', end: '2026-12-09' }]);
  assert.equal(days.length, 9);
  assert.ok(!days.includes('2026-12-12'));
  assert.ok(!days.includes('2026-12-09'));
});

test('time log comments round-trip, including through HTML', () => {
  const c = timeLogComment(1.5, '2026-12-09', 'review  fixes');
  assert.deepEqual(parseTimeLogComment(c), { hours: 1.5, day: '2026-12-09', note: 'review fixes' });
  assert.deepEqual(parseTimeLogComment(`<div>${c}</div>`), { hours: 1.5, day: '2026-12-09', note: 'review fixes' });
  assert.equal(parseTimeLogComment('Looks good to me'), null);
  assert.equal(parseTimeLogComment(timeLogComment(-2, '2026-12-09', '')).hours, -2);
});

test('parseUpdates finds app logs, field edits and remaining-work burn', () => {
  const by = { displayName: 'Sam Lee', uniqueName: 'sam@x.example' };
  const updates = [
    { id: 1, revisedBy: by, fields: { 'System.ChangedDate': { newValue: '2026-12-07T04:00:00Z' }, 'System.State': { newValue: 'To Do' }, 'Microsoft.VSTS.Scheduling.RemainingWork': { newValue: 8 }, 'System.IterationPath': { newValue: 'P\\S1' } } },
    { id: 2, revisedBy: by, fields: { 'System.ChangedDate': { newValue: '2026-12-08T10:00:00Z' }, 'System.History': { newValue: timeLogComment(2, '2026-12-08', 'api') }, 'Microsoft.VSTS.Scheduling.CompletedWork': { newValue: 2 }, 'Microsoft.VSTS.Scheduling.RemainingWork': { oldValue: 8, newValue: 6 } } },
    { id: 3, revisedBy: by, fields: { 'System.ChangedDate': { newValue: '2026-12-09T10:00:00Z' }, 'Microsoft.VSTS.Scheduling.CompletedWork': { oldValue: 2, newValue: 5 } } },
    { id: 4, revisedBy: by, revisedDate: '9999-01-01T00:00:00Z', fields: { 'System.ChangedDate': { newValue: '2026-12-10T05:00:00Z' }, 'Microsoft.VSTS.Scheduling.RemainingWork': { oldValue: 6, newValue: 4 } } },
  ];
  const plain = parseUpdates(77, updates);
  assert.deepEqual(plain.entries.map((e) => [e.hours, e.source, e.day]), [[2, 'app', '2026-12-08'], [3, 'field', '2026-12-09']]);
  assert.equal(plain.points.length, 4);
  assert.equal(plain.points.at(-1).remaining, 4);
  const burn = parseUpdates(77, updates, { remainingAsTime: true });
  assert.equal(burn.entries.length, 3);
  assert.equal(burn.entries[2].source, 'remaining');
  assert.equal(burn.entries[2].hours, 2);
});

test('model helpers read Azure DevOps shapes', () => {
  assert.deepEqual(parsePrLink('vstfs:///Git/PullRequestId/proj%2Frepo%2F123'), { projectId: 'proj', repoId: 'repo', id: 123 });
  assert.equal(identity('Jamal Hartnett <fabrikamfiber4@hotmail.com>').uniqueName, 'fabrikamfiber4@hotmail.com');
  const meta = buildMeta({ types: [{ name: 'Task', color: 'F2CB1D', states: [{ name: 'To Do', category: 'Proposed' }, { name: 'Done', category: 'Completed' }], fields: [{ referenceName: 'Microsoft.VSTS.Scheduling.RemainingWork' }] }], project: 'P', teamSettings: { backlogIteration: { path: '' }, workingDays: ['monday', 'tuesday'] } });
  assert.equal(meta.backlogPath, 'P');
  assert.equal(meta.workingDays.size, 2);
  assert.equal(meta.hasField('Task', 'Microsoft.VSTS.Scheduling.CompletedWork'), false);
  const item = normalizeItem({ id: 5, rev: 3, fields: { 'System.WorkItemType': 'Task', 'System.State': 'Done', 'System.Title': 'T', 'System.AssignedTo': { displayName: 'A B', uniqueName: 'A@B.C' }, 'System.Tags': 'Blocked; api' }, relations: [{ rel: 'System.LinkTypes.Hierarchy-Reverse', url: 'https://x/_apis/wit/workItems/9' }, { rel: 'ArtifactLink', url: 'vstfs:///Git/PullRequestId/p%2Fr%2F44' }] }, meta, { orgUrl: 'https://dev.azure.com/o', project: 'P' });
  assert.equal(item.category, 'Completed');
  assert.equal(item.parentId, 9);
  assert.equal(item.prRefs[0].id, 44);
  assert.equal(item.blocked, true);
  assert.equal(item.assignedTo.uniqueName, 'a@b.c');
});

test('demo sprint loads with items, history, pull requests and capacity', async () => {
  const { store } = await demoStore();
  assert.equal(store.state.phase, 'ready');
  assert.equal(store.sprint.name, 'Sprint 24');
  const v = store.view();
  assert.ok(v.items.length > 40, `items: ${v.items.length}`);
  assert.ok(v.historyReady);
  assert.ok(v.entries.length > 20, `entries: ${v.entries.length}`);
  assert.ok(v.entries.some((e) => e.source === 'field'), 'someone edited Completed Work directly');
  assert.ok(v.entries.some((e) => e.source === 'app'));
  assert.ok(v.prs.length > 5, `prs: ${v.prs.length}`);
  assert.ok(v.prs.some((p) => p.itemIds.length), 'pull requests link to work items');
  assert.ok(v.burndown.hasData);
  assert.equal(v.burndown.days.length, 10);
  assert.ok(v.burndown.days[3].actual != null && v.burndown.days[4].actual == null);
  assert.ok(v.burndown.days[0].actual > v.burndown.days[3].actual, 'work burns down');
  assert.equal(store.state.capacities[store.sprint.id].length, 7);
});

test('health finds the problems planted in the demo sprint', async () => {
  const { store, bridge } = await demoStore();
  const { health } = store.view();
  const kinds = (level) => health.alerts.filter((a) => a.level === level).map((a) => a.kind);
  assert.equal(health.status, 'danger');
  assert.ok(kinds('danger').includes('blocked'));
  assert.ok(kinds('danger').includes('capacity'), `danger: ${kinds('danger')}`);
  for (const k of ['stale', 'unassigned', 'noEstimate', 'prReview', 'prAuthor', 'timeMissing']) assert.ok(kinds('warn').includes(k), `expected warn ${k}; got ${kinds('warn')}`);
  assert.ok(health.alerts.some((a) => a.kind === 'scope'));
  assert.ok(health.alerts.find((a) => a.kind === 'timeMissing').detail.includes('Daniel Okafor'));
  assert.ok(health.counts.good >= 1);
  assert.ok(bridge.notes.length === 1 && /danger/.test(bridge.notes[0].title), 'one desktop notification on first load');
});

test('bulk move takes open children along and can be undone', async () => {
  const { store } = await demoStore();
  const next = store.state.iterations.find((i) => i.name === 'Sprint 25');
  const v = store.view();
  const parent = v.items.find((i) => !i.isTask && store.childrenOf(i.id).some((c) => c.category !== 'Completed') && store.childrenOf(i.id).length >= 3);
  const kids = store.childrenOf(parent.id);
  const openKids = kids.filter((c) => c.category !== 'Completed');
  const bug = v.items.find((i) => i.type === 'Bug');
  const res = await store.moveToSprint([parent.id, bug.id], next.path);
  assert.equal(res.failed, 0);
  assert.equal(res.ok, 2 + openKids.length);
  assert.equal(store.state.items.get(parent.id).iterationPath, next.path);
  for (const k of openKids) assert.equal(store.state.items.get(k.id).iterationPath, next.path);
  for (const k of kids.filter((c) => c.category === 'Completed')) assert.equal(store.state.items.get(k.id).iterationPath, store.sprint.path);
  // the server really has it
  const raw = store.demo.db.items.get(bug.id);
  assert.equal(raw.fields['System.IterationPath'], next.path);
  const toast = store.state.toasts.at(-1);
  assert.match(toast.text, /Moved \d+ items to Sprint 25/);
  await toast.action.run();
  assert.equal(store.state.items.get(parent.id).iterationPath, store.sprint.path);
  assert.equal(store.demo.db.items.get(bug.id).fields['System.IterationPath'], store.sprint.path);
});

test('board column moves map to each type\'s own state', async () => {
  const { store } = await demoStore();
  const v = store.view();
  const task = v.items.find((i) => i.type === 'Task' && i.state === 'To Do' && i.assignedTo);
  const pbi = v.items.find((i) => i.type === 'Product Backlog Item' && i.state === 'Approved');
  await store.setCategory([task.id, pbi.id], 'InProgress');
  assert.equal(store.state.items.get(task.id).state, 'In Progress');
  assert.equal(store.state.items.get(pbi.id).state, 'Committed');
  await store.setCategory([task.id, pbi.id], 'Resolved');
  assert.equal(store.state.items.get(task.id).state, 'In Review');
  assert.equal(store.state.items.get(pbi.id).state, 'Committed', 'PBIs have no review state, so they stay put');
  const bad = await store.applyChanges([{ id: task.id, fields: { state: 'Nonsense' } }]);
  assert.equal(bad.failed, 1);
  assert.equal(store.state.items.get(task.id).state, 'In Review', 'failed change rolls back');
});

test('assigning and unassigning in bulk', async () => {
  const { store } = await demoStore();
  const loose = store.view().items.filter((i) => !i.assignedTo && i.isTask).map((i) => i.id);
  assert.ok(loose.length >= 2);
  const mei = store.state.members.find((m) => m.name === 'Mei Lin Chen');
  await store.assign(loose, mei);
  for (const id of loose) assert.equal(store.state.items.get(id).assignedTo.name, 'Mei Lin Chen');
  await store.assign([loose[0]], null);
  assert.equal(store.state.items.get(loose[0]).assignedTo, null);
});

test('logging time updates fields, history and the timesheet', async () => {
  const { store } = await demoStore();
  const me = store.state.me;
  const task = store.view().items.find((i) => i.type === 'Task' && i.category === 'InProgress' && i.remaining > 3 && i.completed > 0);
  const before = { completed: task.completed, remaining: task.remaining, mine: store.view().entries.filter((e) => e.workItemId === task.id && e.user.uniqueName === me.uniqueName).length };
  assert.ok(await store.logTime({ id: task.id, hours: 1.5, day: '2026-12-10', note: 'pairing' }));
  const after = store.state.items.get(task.id);
  assert.equal(after.completed, before.completed + 1.5);
  assert.equal(after.remaining, before.remaining - 1.5);
  const mine = store.view().entries.filter((e) => e.workItemId === task.id && e.user.uniqueName === me.uniqueName);
  assert.equal(mine.length, before.mine + 1);
  assert.deepEqual([mine[0].hours, mine[0].day, mine[0].note, mine[0].source], [1.5, '2026-12-10', 'pairing', 'app']);
  // undo writes a matching correction
  await store.state.toasts.at(-1).action.run();
  assert.equal(store.state.items.get(task.id).completed, before.completed);
  const total = store.view().entries.filter((e) => e.workItemId === task.id && e.user.uniqueName === me.uniqueName).reduce((t, e) => t + e.hours, 0);
  assert.equal(total, 0);
});

test('time on a type without Completed Work is kept as a comment', async () => {
  const { store } = await demoStore();
  const research = store.view().items.find((i) => i.type === 'Research');
  assert.ok(await store.logTime({ id: research.id, hours: 2, day: '2026-12-09' }));
  const e = store.view().entries.find((x) => x.workItemId === research.id && x.user.uniqueName === store.state.me.uniqueName);
  assert.equal(e.hours, 2);
  assert.equal(e.day, '2026-12-09');
  assert.equal(store.state.items.get(research.id).completed, null);
});

test('planning view loads other sprints and the backlog', async () => {
  const { store } = await demoStore();
  await store.loadPlanning();
  const names = store.planningSprints().map((s) => s.name);
  assert.deepEqual(names, ['Sprint 23', 'Sprint 24', 'Sprint 25', 'Sprint 26']);
  assert.ok(store.itemsIn(store.state.iterations.find((i) => i.name === 'Sprint 25').path).length > 10);
  const backlog = store.itemsIn(store.state.meta.backlogPath);
  assert.ok(backlog.length >= 12, `backlog: ${backlog.length}`);
  assert.ok(backlog.every((i) => !i.isTask));
  // pull two backlog items into the current sprint
  const ids = backlog.slice(0, 2).map((i) => i.id);
  const res = await store.moveToSprint(ids, store.sprint.path);
  assert.equal(res.ok, 2);
  assert.ok(store.view().items.some((i) => i.id === ids[0]));
});

test('past sprint shows a wrap-up, and switching sprints reloads', async () => {
  const { store } = await demoStore();
  const s23 = store.state.iterations.find((i) => i.name === 'Sprint 23');
  await store.selectSprint(s23.id);
  const v = store.view();
  assert.equal(v.sprint.name, 'Sprint 23');
  assert.equal(v.health.status, 'idle');
  assert.ok(v.health.alerts.some((a) => a.kind === 'carryOver'));
  assert.ok(v.prs.filter((p) => p.inWindow).length > 15);
  assert.ok(v.entries.length > 80);
});

test('time is still recorded when Azure DevOps rejects the hour fields', async () => {
  const { store } = await demoStore();
  const task = store.view().items.find((i) => i.type === 'Task' && i.category === 'InProgress' && i.remaining > 2);
  // Pretend this process has no Completed Work on tasks, without the app knowing.
  const real = store.client.updateWorkItem.bind(store.client);
  let calls = 0;
  store.client.updateWorkItem = (id, fields, rev) => {
    calls++;
    if ('Microsoft.VSTS.Scheduling.CompletedWork' in fields) return Promise.reject(Object.assign(new Error('TF51535: Cannot find field'), { status: 400 }));
    return real(id, fields, rev);
  };
  assert.ok(await store.logTime({ id: task.id, hours: 1, day: '2026-12-10' }));
  assert.equal(calls, 2);
  const after = store.state.items.get(task.id);
  assert.equal(after.completed, task.completed, 'Completed Work untouched');
  assert.equal(after.remaining, task.remaining - 1, 'Remaining Work still reduced');
  assert.ok(store.view().entries.some((e) => e.workItemId === task.id && e.hours === 1 && e.source === 'app' && e.user.uniqueName === store.state.me.uniqueName));
});

test('pull requests count only for people working in the sprint; everyone is one switch away', async () => {
  const { prLeaderboard, prByRepo } = await import('../src/renderer/core/prstats.js');
  const { store } = await demoStore();
  const v = store.view();
  const otherTeam = new Set(['kavya.iyer@northwind.example', 'tom.becker@northwind.example', 'lucia.romano@northwind.example']);
  const theirs = v.allPrs.filter((p) => otherTeam.has(p.author.uniqueName));
  assert.ok(theirs.length >= 3, `the other team raised pull requests too: ${theirs.length}`);
  assert.equal(v.people.size, 7, 'the seven people with work in the sprint');
  assert.ok(![...otherTeam].some((u) => v.people.has(u)));

  // sprint scope: the author works in the sprint, or the pull request is linked to one of its items
  assert.ok(v.prs.length < v.allPrs.length);
  for (const p of v.prs) assert.ok(v.people.has(p.author.uniqueName) || p.itemIds.length > 0, `!${p.id} by ${p.author.name}`);
  const linked = theirs.filter((p) => p.itemIds.length);
  assert.equal(linked.length, 1, 'one of theirs is linked to a sprint item');
  assert.ok(v.prs.includes(linked[0]), 'so it counts');
  assert.equal(theirs.filter((p) => v.prs.includes(p)).length, 1);

  // their unreviewed pull request is old enough to alert on, but it is not this sprint's problem
  const stuck = theirs.find((p) => p.status === 'active' && p.approvals === 0 && NOW - new Date(p.created).getTime() > 48 * 3600000);
  assert.ok(stuck, 'the other team has a pull request waiting');
  assert.ok(!v.health.alerts.find((a) => a.kind === 'prReview').prIds.includes(stuck.id));
  assert.ok(!v.prsByItem.get(linked[0].itemIds[0]).some((p) => p.id === stuck.id));

  // roll-ups by person and by repository
  const people = prLeaderboard(v.prs);
  assert.ok(people.every((r) => r.total === r.parts[0] + r.parts[1] + r.parts[2]));
  assert.equal(people.reduce((t, r) => t + r.total, 0), v.prs.filter((p) => p.inWindow).length);
  const sprintRepos = prByRepo(v.prs).map((r) => r.label);
  const allRepos = prByRepo(v.allPrs);
  assert.ok(sprintRepos.includes('portal-web') && sprintRepos.includes('portal-api'));
  assert.ok(allRepos.some((r) => r.label === 'platform-infra' && r.total >= 2));
  assert.equal(allRepos.reduce((t, r) => t + r.total, 0), v.allPrs.filter((p) => p.inWindow).length);
  assert.ok(allRepos[0].total >= allRepos.at(-1).total, 'busiest repository first');
});

test('"All" loads every pull request in the project, in batches, with no sprint or people filter', async () => {
  const { prLeaderboard } = await import('../src/renderer/core/prstats.js');
  const { store } = await demoStore();
  const everything = store.demo.db.prs.length;
  const inSprintWindow = store.view().allPrs.length;
  assert.ok(everything > inSprintWindow * 2, `${everything} in the project, ${inSprintWindow} in the sprint's dates`);

  // a first batch stops early and says there is more
  await store.loadAllPrs({ pageSize: 20, batch: 40 });
  assert.deepEqual([store.state.prHistory.loading, store.state.prHistory.complete, store.state.prHistory.skip], [false, false, 40]);
  // asking again carries on from where it stopped, to the end
  await store.loadAllPrs({ pageSize: 20, batch: 5000 });
  assert.equal(store.state.prHistory.complete, true);
  assert.equal(store.state.prHistory.skip, everything);

  const all = store.allTimePrs();
  assert.equal(all.length, everything);
  assert.ok(all.every((p) => p.inWindow && p.allTime), 'nothing is filtered out by date');
  assert.ok(all[0].created > all.at(-1).created, 'newest first');
  const oldest = store.state.iterations.find((i) => i.name === 'Sprint 22');
  assert.ok(all.at(-1).created.slice(0, 10) <= oldest.finish, 'reaches back to the first sprint');
  assert.ok(all.some((p) => p.author.name === 'Kavya Iyer'), 'other teams are included');
  assert.ok(all.some((p) => p.itemIds.length), 'links to loaded work items are kept');
  assert.equal(prLeaderboard(all).reduce((t, r) => t + r.total, 0), everything);

  // the sprint views are untouched by the extra pull requests now in memory
  const v = store.view();
  assert.equal(v.allPrs.length, inSprintWindow);
  assert.ok(v.prs.length < inSprintWindow);

  // loading again is a no-op once complete; reload starts over
  const before = store.dataVersion;
  await store.loadAllPrs();
  assert.equal(store.dataVersion, before);
  await store.loadAllPrs({ reload: true });
  assert.equal(store.allTimePrs().length, everything);
});

test('CSV export keeps spreadsheet formulas from running', () => {
  // A work item title is typed by anyone in the project; Excel would run it as a formula.
  for (const evil of ['=HYPERLINK("http://x","y")', '+1+1', '-2+3', '@SUM(A1)', '\t=1', '\r=1', '＝1+1', '＋1', '－1', '＠A1']) {
    const cell = csvCell(evil);
    assert.ok(cell.startsWith('"\t'), `${JSON.stringify(evil)} -> ${JSON.stringify(cell)}`);
  }
  // Numbers stay numbers, including the negative hours an undo writes.
  assert.equal(csvCell(-1.5), '-1.5');
  assert.equal(csvCell(4101), '4101');
  assert.equal(csvCell('2026-12-10'), '2026-12-10');
  assert.equal(csvCell('a "b", c'), '"a ""b"", c"');
  assert.equal(csvCell('line\rbreak'), '"line\rbreak"');
  assert.equal(toCsv([['=1', 2]]), '"\t=1",2');
});

test('a move does not overwrite a change someone else just made', async () => {
  const { store } = await demoStore();
  const next = store.state.iterations.find((i) => i.name === 'Sprint 25');
  const [a, b] = store.view().items.filter((i) => i.type === 'Bug' || (i.isTask && i.category === 'Proposed')).slice(0, 2);
  // Someone else edits both items in Azure DevOps; this app has not refreshed yet.
  await store.client.updateWorkItem(a.id, { 'System.Title': `${a.title} (edited)` });
  await store.client.updateWorkItem(b.id, { 'System.IterationPath': store.state.meta.backlogPath });
  assert.equal(store.state.items.get(a.id).title, a.title, 'the app still shows the old values');

  const res = await store.moveToSprint([a.id, b.id], next.path);
  // a: the other person changed a different field, so the move goes ahead and keeps their title
  assert.equal(store.demo.db.items.get(a.id).fields['System.IterationPath'], next.path);
  assert.equal(store.demo.db.items.get(a.id).fields['System.Title'], `${a.title} (edited)`);
  // b: the other person moved it already; theirs stays and the app shows it
  assert.equal(res.failed, 1);
  assert.equal(store.demo.db.items.get(b.id).fields['System.IterationPath'], store.state.meta.backlogPath);
  assert.equal(store.state.items.get(b.id).iterationPath, store.state.meta.backlogPath, 'reloaded from Azure DevOps');
  assert.match(store.state.toasts.at(-1).text, /changed by someone else/);
});

test('a history too long to read in full is flagged, not silently cut', async () => {
  const pages = [];
  const client = new AdoClient({
    orgUrl: 'https://dev.azure.com/x',
    project: 'p',
    transport: async ({ url }) => {
      pages.push(url);
      const skip = Number(new URL(url).searchParams.get('$skip'));
      return { status: 200, body: JSON.stringify({ value: Array.from({ length: 200 }, (_, i) => ({ id: skip + i + 1 })) }) };
    },
  });
  const r = await client.updates(7);
  assert.equal(r.complete, false);
  assert.equal(r.updates.length, 2000);
  const short = new AdoClient({ orgUrl: 'https://dev.azure.com/x', project: 'p', transport: async () => ({ status: 200, body: JSON.stringify({ value: [{ id: 1 }] }) }) });
  assert.deepEqual(await short.updates(7), { updates: [{ id: 1 }], complete: true });
});

test('pull requests created between two dates: the client keeps only that range, even when the server ignores it', async () => {
  // Newest first, 2 per day from 20 Dec back to 1 Dec, like a server that ignores minTime and maxTime (API 7.0).
  const all = [];
  for (let d = 20; d >= 1; d--) for (const h of [15, 9]) all.push({ pullRequestId: d * 10 + h, creationDate: new Date(Date.UTC(2026, 11, d, h)).toISOString() });
  const asked = [];
  const client = new AdoClient({
    orgUrl: 'https://dev.azure.com/x',
    project: 'p',
    apiVersion: '7.1',
    transport: async ({ url }) => {
      const q = new URL(url).searchParams;
      asked.push(q);
      const skip = Number(q.get('$skip'));
      return { status: 200, body: JSON.stringify({ value: all.slice(skip, skip + Number(q.get('$top'))) }) };
    },
  });
  const from = '2026-12-10T00:00:00.000Z';
  const to = '2026-12-12T00:00:00.000Z';
  const r = await client.pullRequestsCreatedBetween(from, to, { pageSize: 5 });
  assert.equal(r.complete, true);
  assert.deepEqual(r.prs.map((p) => p.creationDate.slice(0, 10)), ['2026-12-11', '2026-12-11', '2026-12-10', '2026-12-10']);
  // It asks the server to filter too, and stops once a whole page is older than the range.
  assert.equal(asked[0].get('searchCriteria.minTime'), from);
  assert.equal(asked[0].get('searchCriteria.maxTime'), to);
  assert.equal(asked[0].get('searchCriteria.queryTimeRangeType'), 'created');
  assert.equal(asked[0].get('searchCriteria.status'), 'all');
  assert.ok(asked.length < all.length / 5, `read ${asked.length} pages`);
  // A cap stops a scan that would go on too long, and says so.
  const capped = await client.pullRequestsCreatedBetween('2026-12-01T00:00:00.000Z', '2026-12-02T00:00:00.000Z', { pageSize: 5, cap: 10 });
  assert.equal(capped.complete, false);
});

test('the Pull requests view can show the ones created between two dates', async () => {
  const { store } = await demoStore();
  const { localDay } = await import('../src/renderer/core/util.js');
  const days = store.demo.db.prs.map((p) => localDay(p.creationDate)).sort();
  const from = days[Math.floor(days.length / 3)];
  const to = days[Math.floor((days.length * 2) / 3)];
  const expected = store.demo.db.prs.filter((p) => localDay(p.creationDate) >= from && localDay(p.creationDate) <= to).map((p) => p.pullRequestId).sort();
  assert.ok(expected.length >= 5, `${expected.length} in ${from}..${to}`);

  await store.loadPrRange(from, to);
  assert.deepEqual(store.state.prRange, { from, to, loading: false, complete: true, error: null });
  const list = store.rangePrs(from, to);
  assert.deepEqual(list.map((p) => p.id).sort(), expected);
  assert.ok(list.every((p, i) => i === 0 || list[i - 1].created >= p.created), 'newest first');
  assert.ok(list.every((p) => p.inWindow && p.inSprintTeam), 'no sprint or people filter');
  assert.deepEqual([store.state.settings.ui.prFrom, store.state.settings.ui.prTo], [from, to], 'remembered');

  // A backwards or malformed range is refused without asking Azure DevOps.
  const before = store.state.prs.size;
  await store.loadPrRange(to, from);
  assert.match(store.state.prRange.error, /on or before/);
  await store.loadPrRange('2026-13-01', to);
  assert.match(store.state.prRange.error, /date/);
  assert.equal(store.state.prs.size, before);
});
