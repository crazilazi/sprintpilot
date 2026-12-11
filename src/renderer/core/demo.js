// Demo backend: an in-memory stand-in for the Azure DevOps REST API.
// It answers the same URLs the real client calls, so the whole app (including
// drag-and-drop moves and time logging) works without a connection.
// The data is generated around today's date so the "current" sprint is always
// mid-flight, with a few deliberate problems for the alerts to find.
import { F } from './model.js';
import { timeLogComment } from './history.js';
import { ymd, parseYmd, addDays, workDays, round2 } from './util.js';

export const DEMO_ORG = 'https://dev.azure.com/northwind-demo';
const PROJECT = { id: '6f1d2c1e-0000-4000-8000-00000000d001', name: 'Customer Portal' };
const TEAM = { id: '6f1d2c1e-0000-4000-8000-00000000d002', name: 'Atlas' };
const REPOS = [
  { id: '6f1d2c1e-0000-4000-8000-00000000a001', name: 'portal-web' },
  { id: '6f1d2c1e-0000-4000-8000-00000000a002', name: 'portal-api' },
  { id: '6f1d2c1e-0000-4000-8000-00000000a003', name: 'platform-infra' },
];
const AREA = 'Customer Portal\\Atlas';
const ROOT = 'Customer Portal';

const PEOPLE = {
  asha: { name: 'Asha Nair', role: 'sm', perDay: 2, activity: 'Requirements' },
  vikram: { name: 'Vikram Rao', role: 'dev', perDay: 6, activity: 'Development' },
  priya: { name: 'Priya Menon', role: 'dev', perDay: 6, activity: 'Development' },
  daniel: { name: 'Daniel Okafor', role: 'dev', perDay: 6, activity: 'Development' },
  mei: { name: 'Mei Lin Chen', role: 'dev', perDay: 6, activity: 'Development' },
  arjun: { name: 'Arjun Patel', role: 'dev', perDay: 6, activity: 'Development' },
  sofia: { name: 'Sofia Alvarez', role: 'qa', perDay: 6, activity: 'Testing' },
};
const DEVS = ['vikram', 'priya', 'daniel', 'mei', 'arjun'];
Object.entries(PEOPLE).forEach(([key, p], i) => {
  p.key = key;
  p.id = `6f1d2c1e-0000-4000-8000-0000000000${String(i + 10)}`;
  p.uniqueName = `${p.name.toLowerCase().replace(/\s+/g, '.')}@northwind.example`;
});
// People from another team in the same project. They raise pull requests but own nothing in Atlas's sprints.
const OUTSIDERS = ['Kavya Iyer', 'Tom Becker', 'Lucia Romano'].map((name, i) => ({ displayName: name, uniqueName: `${name.toLowerCase().replace(/\s+/g, '.')}@northwind.example`, id: `6f1d2c1e-0000-4000-8000-00000000090${i}`, imageUrl: '' }));
const OUTSIDE_WORK = ['Rotate storage account keys', 'Pipeline: parallel test stages', 'Upgrade base container image', 'Add health probes to gateway', 'Terraform module for queues', 'Tighten network rules for staging', 'Shared logging library 3.2'];
const ident = (key) => {
  if (key && typeof key === 'object') return key;
  const p = PEOPLE[key];
  return { displayName: p.name, uniqueName: p.uniqueName, id: p.id, imageUrl: '' };
};

const baseFields = ['System.Title', 'System.State', 'System.AssignedTo', 'System.IterationPath', 'System.AreaPath', 'System.Tags', 'System.History', 'System.Description', 'System.Parent', F.backlogPriority, F.priority];
const st = (name, category) => ({ name, category, color: 'b2b2b2' });
const TYPES = [
  { name: 'Epic', color: 'FF7B00', level: 'portfolio', states: [st('New', 'Proposed'), st('In Progress', 'InProgress'), st('Done', 'Completed'), st('Removed', 'Removed')], extra: [] },
  { name: 'Feature', color: '773B93', level: 'portfolio', states: [st('New', 'Proposed'), st('In Progress', 'InProgress'), st('Done', 'Completed'), st('Removed', 'Removed')], extra: [] },
  { name: 'Product Backlog Item', color: '009CCC', level: 'requirement', states: [st('New', 'Proposed'), st('Approved', 'Proposed'), st('Committed', 'InProgress'), st('Done', 'Completed'), st('Removed', 'Removed')], extra: [F.effort] },
  { name: 'Bug', color: 'CC293D', level: 'requirement', states: [st('New', 'Proposed'), st('Approved', 'Proposed'), st('Committed', 'InProgress'), st('Done', 'Completed'), st('Removed', 'Removed')], extra: [F.effort, F.remaining, F.completed] },
  { name: 'Research', color: '8C6BD1', level: 'requirement', states: [st('New', 'Proposed'), st('In Progress', 'InProgress'), st('Done', 'Completed'), st('Removed', 'Removed')], extra: [F.effort] },
  { name: 'Task', color: 'F2CB1D', level: 'task', states: [st('To Do', 'Proposed'), st('In Progress', 'InProgress'), st('In Review', 'Resolved'), st('Done', 'Completed'), st('Removed', 'Removed')], extra: [F.remaining, F.completed, F.original, 'Microsoft.VSTS.Common.Activity'] },
];
const typeOf = (name) => TYPES.find((t) => t.name === name);

// Task templates: [title, who (0 = lead dev, 1 = second dev, 'qa'), hours, opens a pull request]
const TEMPLATES = {
  full: [['API endpoint', 0, 8, true], ['UI screens', 1, 8, true], ['Automated tests', 0, 4, true], ['QA verification', 'qa', 3, false]],
  back: [['Data model and migration', 0, 5, true], ['Service logic', 0, 8, true], ['Integration tests', 1, 4, true], ['QA verification', 'qa', 3, false]],
  front: [['Component build', 0, 7, true], ['State and validation', 1, 5, true], ['Accessibility pass', 0, 3, true], ['QA verification', 'qa', 3, false]],
  small: [['Implementation', 0, 6, true], ['QA verification', 'qa', 2, false]],
};

// [title, short name, template, effort]
const PBI_POOL = [
  ['Customers can export an invoice as PDF', 'Invoice PDF', 'full', 8],
  ['Customers can save a payment method', 'Saved cards', 'full', 8],
  ['Finance users get role-based access', 'Finance roles', 'back', 5],
  ['Admins can see an audit log of account changes', 'Audit log', 'back', 8],
  ['Admins can import users in bulk from CSV', 'Bulk import', 'full', 8],
  ['Customers can set notification preferences', 'Notification prefs', 'front', 5],
  ['Staff sign in with single sign-on', 'SSO login', 'back', 8],
  ['Dashboard loads in under two seconds', 'Dashboard speed', 'front', 5],
  ['Invoices support multiple currencies', 'Multi-currency', 'full', 13],
  ['Customers can schedule statement emails', 'Statement emails', 'back', 5],
  ['Search across invoices and customers', 'Global search', 'full', 8],
  ['Failed card payments retry automatically', 'Payment retry', 'back', 5],
  ['Partners receive webhooks for payment events', 'Payment webhooks', 'back', 8],
  ['Customers can download a usage report', 'Usage report', 'full', 5],
  ['Users are warned before their session times out', 'Session warning', 'small', 3],
  ['Checkout validates the billing address', 'Address check', 'front', 5],
  ['Signup captures the company tax ID', 'Tax ID', 'small', 3],
  ['Refunds need a two-step approval', 'Refund approval', 'full', 8],
  ['Ops can see API rate-limit dashboards', 'Rate-limit dashboards', 'front', 5],
  ['Admins can archive inactive customers', 'Archive customers', 'back', 5],
  ['Portal is available in Hindi and Spanish', 'Localisation', 'front', 8],
  ['New tenants get an onboarding checklist', 'Onboarding checklist', 'front', 5],
  ['Customers can attach files to support tickets', 'Ticket attachments', 'full', 8],
  ['Invoices show a payment timeline', 'Payment timeline', 'front', 5],
  ['Admins can set a custom invoice footer', 'Invoice footer', 'small', 2],
  ['Customers can dispute a charge online', 'Charge disputes', 'full', 13],
  ['Password rules follow the new security policy', 'Password policy', 'small', 3],
  ['Statements can be exported to Excel', 'Excel export', 'back', 5],
  ['Team owners can transfer ownership', 'Ownership transfer', 'full', 5],
  ['Customers see their plan limits on the dashboard', 'Plan limits', 'front', 3],
  ['Billing contacts can be different from admins', 'Billing contacts', 'back', 5],
  ['Receipts are emailed after each payment', 'Payment receipts', 'small', 3],
  ['Card expiry reminders are sent 30 days ahead', 'Expiry reminders', 'small', 3],
  ['Admins can impersonate a user for support', 'Impersonation', 'back', 8],
  ['Usage alerts fire at 80% of quota', 'Usage alerts', 'back', 5],
  ['Customers can pay by bank transfer', 'Bank transfer', 'full', 13],
  ['Reports can be scheduled weekly', 'Scheduled reports', 'back', 5],
  ['Mobile layout for the invoice list', 'Mobile invoices', 'front', 5],
  ['Support can add internal notes to an account', 'Internal notes', 'small', 3],
  ['Customers can change their billing cycle', 'Billing cycle', 'full', 8],
];
const BUG_POOL = [
  'Invoice total rounds wrongly for three-decimal currencies',
  'Password reset link expires immediately',
  'CSV export drops names with accented letters',
  'Statement dates shift by one day in some time zones',
  'Webhook is delivered twice after a retry',
  'Pagination skips the last page of invoices',
  'Saved card shows the wrong expiry year',
  'Dashboard chart overlaps on small screens',
  'Audit log misses changes made through the API',
  'Session warning appears behind the modal',
  'Bulk import fails silently on duplicate emails',
  'Search returns archived customers',
];
const RESEARCH_POOL = [
  'Compare PDF rendering libraries',
  'Find the limits of directory group sync',
  'Evaluate search engines for invoice search',
  'Investigate flaky checkout end-to-end tests',
  'Assess effort to support bank transfers',
  'Review options for scheduled report delivery',
  'Measure dashboard query times under load',
];
const NOTES = ['', '', '', 'pairing session', 'review fixes', 'edge cases', 'refactor', 'debugging', 'tests', 'wiring up', 'first pass'];

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function mondayOf(day) {
  const dow = (parseYmd(day).getDay() + 6) % 7;
  return addDays(day, -dow);
}

function buildDb(now) {
  const rnd = mulberry32(24);
  const pick = (arr) => arr[Math.floor(rnd() * arr.length)];
  const today = ymd(new Date(now));
  const dow = parseYmd(today).getDay();
  const thisMonday = mondayOf(today);
  const currentStart = dow >= 1 && dow <= 3 ? addDays(thisMonday, -7) : thisMonday;

  const db = { items: new Map(), updates: new Map(), prs: [], iterations: [], capacities: {}, daysOff: {}, nextId: 4101, nextPr: 1801, rank: 1000 };

  // ---- sprints ---------------------------------------------------------------
  for (let n = 22; n <= 26; n++) {
    const start = addDays(currentStart, (n - 24) * 14);
    const finish = addDays(start, 11);
    db.iterations.push({
      id: `6f1d2c1e-0000-4000-8000-0000000000${n}`,
      name: `Sprint ${n}`,
      path: `${ROOT}\\Sprint ${n}`,
      attributes: { startDate: `${start}T00:00:00Z`, finishDate: `${finish}T00:00:00Z`, timeFrame: finish < today ? 'past' : start > today ? 'future' : 'current' },
      start,
      finish,
    });
  }
  const sprint = (n) => db.iterations.find((i) => i.name === `Sprint ${n}`);

  // ---- low-level writes --------------------------------------------------------
  const iso = (day, hour) => {
    const d = parseYmd(day);
    d.setHours(Math.floor(hour), Math.round((hour % 1) * 60), Math.floor(rnd() * 50), 0);
    return d.toISOString();
  };
  const same = (a, b) => (a && b && typeof a === 'object' && typeof b === 'object' ? a.uniqueName === b.uniqueName : a === b);

  function commit(id, fields, by, at, relationsAdded) {
    const item = db.items.get(id);
    const ups = db.updates.get(id);
    const rev = item.rev + 1;
    const upd = { id: rev, workItemId: id, rev, revisedBy: ident(by), revisedDate: '9999-01-01T00:00:00Z', fields: {}, url: `${DEMO_ORG}/_apis/wit/workItems/${id}/updates/${rev}` };
    if (ups.length) ups[ups.length - 1].revisedDate = at;
    const set = (ref, value) => {
      const old = item.fields[ref];
      if (same(old, value)) return;
      if (value === undefined || value === null || value === '') {
        if (old === undefined) return;
        upd.fields[ref] = { oldValue: old };
        delete item.fields[ref];
      } else {
        upd.fields[ref] = old === undefined ? { newValue: value } : { oldValue: old, newValue: value };
        item.fields[ref] = value;
      }
    };
    const stateBefore = item.fields[F.state];
    for (const [ref, value] of Object.entries(fields)) {
      if (ref === F.history) upd.fields[ref] = { newValue: value };
      else set(ref, value);
    }
    if (item.fields[F.state] !== stateBefore) set(F.stateChanged, at);
    set(F.rev, rev);
    set(F.changed, at);
    set('System.ChangedBy', ident(by));
    item.rev = rev;
    if (relationsAdded?.length) {
      item.relations.push(...relationsAdded);
      upd.relations = { added: relationsAdded };
    }
    ups.push(upd);
    return item;
  }

  function create(type, fields, by, at, parentId) {
    const id = db.nextId++;
    const item = { id, rev: 0, fields: {}, relations: [], url: `${DEMO_ORG}/_apis/wit/workItems/${id}` };
    db.items.set(id, item);
    db.updates.set(id, []);
    const all = {
      'System.Id': id,
      'System.TeamProject': PROJECT.name,
      [F.type]: type,
      [F.area]: AREA,
      [F.created]: at,
      'System.CreatedBy': ident(by),
      [F.backlogPriority]: (db.rank += 100),
      ...fields,
    };
    const rels = [];
    if (parentId) {
      all[F.parent] = parentId;
      rels.push({ rel: 'System.LinkTypes.Hierarchy-Reverse', url: `${DEMO_ORG}/_apis/wit/workItems/${parentId}`, attributes: { isLocked: false, name: 'Parent' } });
      db.items.get(parentId).relations.push({ rel: 'System.LinkTypes.Hierarchy-Forward', url: `${DEMO_ORG}/_apis/wit/workItems/${id}`, attributes: { isLocked: false, name: 'Child' } });
    }
    commit(id, all, by, at, rels);
    return id;
  }

  function createPr({ title, author, createdAt, repo, branch, workItemId }) {
    const pr = {
      pullRequestId: db.nextPr++,
      title,
      description: '',
      status: 'active',
      isDraft: false,
      createdBy: ident(author),
      creationDate: createdAt,
      sourceRefName: `refs/heads/${branch}`,
      targetRefName: 'refs/heads/main',
      mergeStatus: 'succeeded',
      repository: { id: repo.id, name: repo.name, project: { id: PROJECT.id, name: PROJECT.name } },
      reviewers: [],
      url: `${DEMO_ORG}/${PROJECT.id}/_apis/git/repositories/${repo.id}/pullRequests/${db.nextPr - 1}`,
    };
    db.prs.push(pr);
    if (workItemId) {
      commit(workItemId, {}, author, createdAt, [{ rel: 'ArtifactLink', url: `vstfs:///Git/PullRequestId/${PROJECT.id}%2F${repo.id}%2F${pr.pullRequestId}`, attributes: { name: 'Pull Request' } }]);
    }
    return pr;
  }

  // ---- sprint simulation -------------------------------------------------------
  let pbiCursor = 0;
  let bugCursor = 0;
  let researchCursor = 0;
  const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 28);

  function simulateSprint(n, opts = {}) {
    const sp = sprint(n);
    const days = workDays(sp.start, sp.finish);
    const planDay = addDays(sp.start, -3);
    const isCurrent = sp.attributes.timeFrame === 'current';
    const tasks = [];
    const queue = Object.fromEntries(Object.keys(PEOPLE).map((k) => [k, []]));
    const events = [];

    const addTask = (parent, title, who, hours, needsPr, extra = {}) => {
      const fields = { [F.title]: title, [F.state]: 'To Do', [F.iteration]: sp.path, 'Microsoft.VSTS.Common.Activity': who && PEOPLE[who] ? PEOPLE[who].activity : 'Development' };
      if (hours != null) {
        fields[F.remaining] = hours;
        fields[F.original] = hours;
      }
      if (who) fields[F.assigned] = ident(who);
      const id = create('Task', fields, 'asha', extra.createdAt || iso(planDay, 15 + rnd()), parent.id);
      const t = { id, kind: 'task', who, rem: hours || 0, needsPr, deps: [], state: 'todo', doneAt: null, parent, title, ...extra };
      tasks.push(t);
      parent.children.push(t);
      if (who && hours) queue[who].push(t);
      return t;
    };

    const addPbi = (spec, lead, second, extra = {}) => {
      const [title, short, tpl, effort] = spec;
      const createdAt = iso(addDays(sp.start, -(6 + Math.floor(rnd() * 8))), 10 + rnd() * 6);
      const id = create('Product Backlog Item', { [F.title]: title, [F.state]: 'Approved', [F.iteration]: ROOT, [F.effort]: effort, [F.assigned]: ident(lead), [F.tags]: tpl === 'front' ? 'frontend' : tpl === 'back' ? 'backend' : undefined }, 'asha', createdAt);
      commit(id, { [F.iteration]: sp.path }, 'asha', extra.movedAt || iso(planDay, 14 + rnd() * 0.8));
      const pbi = { id, short, children: [], state: 'Approved', ...extra };
      const devTasks = [];
      for (const [tTitle, whoRef, hours, needsPr] of TEMPLATES[tpl]) {
        const who = whoRef === 'qa' ? 'sofia' : whoRef === 0 ? lead : second;
        const t = addTask(pbi, `${tTitle}: ${short}`, who, hours, needsPr, extra.movedAt ? { createdAt: extra.movedAt } : {});
        if (whoRef === 'qa') t.deps = [...devTasks];
        else devTasks.push(t);
      }
      return pbi;
    };

    const addLeaf = (type, title, who, hours, effort, extra = {}) => {
      const createdAt = extra.createdAt || iso(addDays(sp.start, -(4 + Math.floor(rnd() * 6))), 10 + rnd() * 6);
      const fields = { [F.title]: title, [F.state]: type === 'Bug' ? 'Approved' : 'New', [F.iteration]: extra.createdAt ? sp.path : ROOT, [F.effort]: effort, [F.priority]: type === 'Bug' ? 1 + Math.floor(rnd() * 3) : undefined };
      if (type === 'Bug') fields[F.remaining] = hours;
      if (who) fields[F.assigned] = ident(who);
      const id = create(type, fields, 'asha', createdAt);
      if (!extra.createdAt) commit(id, { [F.iteration]: sp.path }, 'asha', iso(planDay, 14 + rnd() * 0.8));
      const t = { id, kind: type === 'Bug' ? 'bug' : 'research', who, rem: hours, needsPr: type === 'Bug', deps: [], state: 'todo', doneAt: null, parent: null, title, ...extra };
      tasks.push(t);
      if (who) queue[who].splice(type === 'Bug' ? 0 : Math.min(2, queue[who].length), 0, t);
      return t;
    };

    // The plan: PBIs spread across the developers, a few bugs and research items.
    const pbiCount = opts.pbis ?? 9;
    const pbis = [];
    for (let i = 0; i < pbiCount; i++) {
      const lead = DEVS[(i + n) % DEVS.length];
      const second = DEVS[(i + n + 2) % DEVS.length];
      pbis.push(addPbi(PBI_POOL[pbiCursor++ % PBI_POOL.length], lead, second));
    }
    for (let i = 0; i < (opts.bugs ?? 3); i++) addLeaf('Bug', BUG_POOL[bugCursor++ % BUG_POOL.length], DEVS[(i * 2 + n + 1) % DEVS.length], 4 + Math.floor(rnd() * 3), 2);
    for (let i = 0; i < (opts.research ?? 2); i++) addLeaf('Research', RESEARCH_POOL[researchCursor++ % RESEARCH_POOL.length], DEVS[(i * 3 + n + 3) % DEVS.length], 6 + Math.floor(rnd() * 4), 3);

    // Standing work for the scrum master and QA so everyone has something to log against.
    const house = { id: create('Product Backlog Item', { [F.title]: `Team housekeeping for Sprint ${n}`, [F.state]: 'Committed', [F.iteration]: sp.path, [F.effort]: 2, [F.assigned]: ident('asha') }, 'asha', iso(planDay, 13.5)), short: 'Housekeeping', children: [], state: 'Committed', keepOpen: true };
    addTask(house, `Sprint ceremonies: Sprint ${n}`, 'asha', 10, false, { daily: 1 });
    addTask(house, `Backlog refinement for Sprint ${n + 1}`, 'asha', 6, false, { daily: 0.5 });
    addTask(house, 'Regression suite upkeep', 'sofia', 16, false);
    addTask(house, `Test plan for Sprint ${n}`, 'sofia', 8, false);
    pbis.push(house);

    // Deliberate problems in the current sprint, for the alerts to find.
    const elapsedDays = days.filter((d) => d <= today);
    const lastFullDay = [...days].reverse().find((d) => d < today) || null;
    if (isCurrent) {
      const stuck = pbis[1].children[0];
      stuck.blockOnDay = 1;
      stuck.oncePerDay = true;
      const stale = pbis[3].children.filter((c) => c.needsPr).pop();
      stale.freezeAfterDay = 0;
      stale.oncePerDay = true;
      queue[stale.who] = [stale, ...queue[stale.who].filter((t) => t !== stale)];
      pbis[0].keepOpen = true; // all tasks done, PBI left open ("ready to close")
      addTask(pbis[4], `Load test: ${pbis[4].short}`, 'arjun', 10, true);
      addTask(pbis[6], `Error handling: ${pbis[6].short}`, 'arjun', 9, true);
      addTask(pbis[2], `Performance tuning: ${pbis[2].short}`, 'arjun', 8, true);
      addTask(pbis[7], `Release notes: ${pbis[7].short}`, null, 2, false);
      addTask(pbis[8], `Telemetry events: ${pbis[8].short}`, null, 4, true);
      addTask(pbis[5], `Exploratory testing: ${pbis[5].short}`, 'sofia', null, false);
    }

    const flush = (untilMs) => {
      events.sort((a, b) => a.t - b.t);
      while (events.length && events[0].t <= untilMs) events.shift().run();
    };
    const nextWorkingTime = (ms) => {
      const d = new Date(ms);
      for (let i = 0; i < 10; i++) {
        const h = d.getHours() + d.getMinutes() / 60;
        const wd = d.getDay() >= 1 && d.getDay() <= 5;
        if (wd && h >= 9.5 && h <= 18.5) break;
        if (!wd || h > 18.5) d.setDate(d.getDate() + 1);
        d.setHours(10, Math.floor(rnd() * 50), 0, 0);
      }
      return d.getTime();
    };

    const closeParentIfDone = (t, atMs) => {
      const p = t.parent;
      if (!p || p.keepOpen || p.state === 'Done') return;
      if (p.children.every((c) => c.state === 'done')) {
        p.state = 'Done';
        commit(p.id, { [F.state]: 'Done' }, 'asha', new Date(atMs + 20 * 60000).toISOString());
      }
    };

    const finishTask = (t, atMs) => {
      const at = new Date(atMs).toISOString();
      t.state = 'done';
      t.doneAt = atMs;
      commit(t.id, { [F.state]: 'Done', [F.remaining]: undefined }, t.who, at);
      closeParentIfDone(t, atMs);
    };

    const openPr = (t, atMs) => {
      const repo = /UI|Component|State|Accessib|Mobile/.test(t.title) ? REPOS[0] : REPOS[1];
      const author = t.who;
      const pr = createPr({ title: t.kind === 'bug' ? `Fix: ${t.title}` : t.title, author, createdAt: new Date(atMs).toISOString(), repo, branch: `${t.kind === 'bug' ? 'bugfix' : 'feature'}/${t.id}-${slug(t.title)}`, workItemId: t.id });
      const others = DEVS.filter((d) => d !== author);
      const r1 = pick(others);
      const r2 = pick(others.filter((d) => d !== r1));
      pr.reviewers = [r1, r2].map((r, i) => ({ ...ident(r), vote: 0, isRequired: i === 0 }));
      const special = opts.prScript?.shift?.();
      if (special === 'ignored') {
        // Nobody reviews it. Keep it old enough to count as waiting.
        const floor = Math.max(parseYmd(sp.start).getTime() + 10 * 3600000, now - 60 * 3600000);
        if (atMs > floor) pr.creationDate = new Date(floor).toISOString();
        return;
      }
      if (special === 'changes') {
        events.push({ t: nextWorkingTime(atMs + 5 * 3600000), run: () => { pr.reviewers[0].vote = -5; } });
        return;
      }
      const delay = (2 + rnd() * rnd() * 30) * 3600000;
      const doneMs = nextWorkingTime(atMs + delay);
      if (rnd() < 0.08) {
        // Abandoned, then reopened as a fresh pull request.
        const dropMs = nextWorkingTime(atMs + 2 * 3600000);
        events.push({ t: dropMs, run: () => { pr.status = 'abandoned'; pr.closedDate = new Date(dropMs).toISOString(); } });
        events.push({ t: dropMs + 40 * 60000, run: () => openPr(t, dropMs + 40 * 60000) });
        return;
      }
      events.push({ t: atMs + (doneMs - atMs) * 0.6, run: () => { pr.reviewers[0].vote = 10; } });
      events.push({ t: atMs + (doneMs - atMs) * 0.9, run: () => { if (rnd() < 0.7) pr.reviewers[1].vote = rnd() < 0.8 ? 10 : 5; } });
      events.push({ t: doneMs, run: () => { pr.status = 'completed'; pr.closedDate = new Date(doneMs).toISOString(); finishTask(t, doneMs + 60000); } });
    };

    const startTask = (t, atMs) => {
      const at = new Date(atMs).toISOString();
      t.state = 'doing';
      commit(t.id, { [F.state]: t.kind === 'task' ? 'In Progress' : t.kind === 'bug' ? 'Committed' : 'In Progress' }, t.who, at);
      const p = t.parent;
      if (p && p.state === 'Approved') {
        p.state = 'Committed';
        commit(p.id, { [F.state]: 'Committed' }, t.who, new Date(atMs + 60000).toISOString());
      }
    };

    const logWork = (t, hours, atMs, day) => {
      const who = t.who;
      const burn = Math.min(t.rem, Math.round(hours * (0.8 + rnd() * 0.25) * 4) / 4);
      t.rem = round2(Math.max(0, t.rem - burn));
      if (t.rem < 0.75) t.rem = 0;
      const at = new Date(atMs).toISOString();
      const item = db.items.get(t.id);
      const fields = {};
      const usesApp = who !== 'priya'; // Priya edits Completed Work straight in Azure DevOps
      if (usesApp || t.kind === 'research') fields[F.history] = timeLogComment(hours, day, pick(NOTES));
      if (t.kind !== 'research') {
        fields[F.completed] = round2((item.fields[F.completed] || 0) + hours);
        fields[F.remaining] = t.rem;
      }
      commit(t.id, fields, who, at);
    };

    for (let di = 0; di < days.length; di++) {
      const day = days[di];
      if (day > today) break;
      for (const who of Object.keys(PEOPLE)) {
        if (isCurrent && who === 'daniel' && day === lastFullDay) continue; // forgot to log
        if (!isCurrent && rnd() < 0.04) continue; // the odd day off
        let clock = 9.4 + rnd() * 0.6;
        let budget = PEOPLE[who].perDay * (0.8 + rnd() * 0.25);
        const ms = () => {
          const d = parseYmd(day);
          return d.getTime() + clock * 3600000;
        };
        let guard = 0;
        while (budget > 0.4 && guard++ < 12) {
          if (ms() > now) break;
          flush(ms());
          const t = queue[who].find((x) => x.state !== 'done' && x.state !== 'review' && !x.blocked && !((x.daily || x.oncePerDay) && x.loggedDay === day) && !(x.freezeAfterDay != null && di > x.freezeAfterDay) && x.deps.every((d) => d.doneAt && d.doneAt <= ms()));
          if (!t) break;
          if (t.blockOnDay != null && di >= t.blockOnDay && t.state === 'doing') {
            t.blocked = true;
            commit(t.id, { [F.tags]: 'Blocked', [F.history]: 'Blocked: waiting for sandbox credentials from the payment provider.' }, who, new Date(ms()).toISOString());
            continue;
          }
          if (t.state === 'todo') startTask(t, ms());
          let chunk = t.daily ? t.daily : Math.min(budget, Math.max(0.5, Math.round((1.5 + rnd() * 3) * 2) / 2));
          if (t.oncePerDay) chunk = Math.min(chunk, 1.5);
          chunk = Math.min(chunk, Math.max(0.5, Math.ceil(t.rem * 2) / 2 + 0.5));
          chunk = Math.max(0.25, Math.round(chunk * 4) / 4);
          clock += chunk + (clock < 13 && clock + chunk >= 13 ? 0.75 : 0) + rnd() * 0.2;
          if (ms() > now) break;
          logWork(t, chunk, ms(), day);
          budget -= chunk;
          t.loggedDay = day;
          if (t.daily) {
            if (t.rem <= 0) finishTask(t, ms());
            continue;
          }
          if (t.rem <= 0) {
            if (t.needsPr) {
              t.state = 'review';
              if (t.kind === 'task') commit(t.id, { [F.state]: 'In Review', [F.remaining]: 0 }, who, new Date(ms() + 120000).toISOString());
              openPr(t, ms() + 180000);
            } else finishTask(t, ms());
          }
        }
      }
    }
    flush(now);
    if (opts.finishAll) {
      // An older sprint: whatever was left got wrapped up on the last day.
      const lastMs = parseYmd(sp.finish).getTime() + 16 * 3600000;
      tasks.filter((t) => t.state !== 'done' && t.who).forEach((t, i) => {
        if (t.state === 'todo') startTask(t, lastMs - 3600000 + i * 60000);
        finishTask(t, lastMs + i * 120000);
      });
      pbis.filter((p) => p.state !== 'Done').forEach((p, i) => {
        p.state = 'Done';
        commit(p.id, { [F.state]: 'Done' }, 'asha', new Date(lastMs + 3600000 + i * 60000).toISOString());
      });
    }

    // Chores that never had a work item, so "unlinked" pull requests show up too.
    const chores = ['chore: bump dependencies', 'ci: cache node modules', 'docs: update API examples', 'chore: tidy lint warnings'];
    for (let i = 0; i < 3; i++) {
      const day = days[Math.min(days.length - 1, 1 + i * 3)];
      if (day > today) break;
      const createdMs = parseYmd(day).getTime() + (11 + i) * 3600000;
      if (createdMs > now) break;
      const author = i === 1 ? 'mei' : 'vikram';
      const pr = createPr({ title: chores[(i + n) % chores.length], author, createdAt: new Date(createdMs).toISOString(), repo: REPOS[i % 2], branch: `chore/${slug(chores[(i + n) % chores.length])}` });
      const doneMs = createdMs + 5 * 3600000;
      pr.reviewers = [{ ...ident('priya'), vote: doneMs <= now ? 10 : 0, isRequired: true }];
      if (doneMs <= now) {
        pr.status = 'completed';
        pr.closedDate = new Date(doneMs).toISOString();
      }
    }

    // The other team's pull requests. Its own generator, so the team's simulated days above stay as they are.
    const other = mulberry32(700 + n);
    for (let i = 0; i < 7; i++) {
      const who = OUTSIDERS[i % OUTSIDERS.length];
      const linkTo = i === 4 ? tasks.find((t) => t.kind === 'task' && t.state === 'done' && t.doneAt) : null;
      const day = i === 1 ? elapsedDays[0] : elapsedDays[(i * 3 + n) % elapsedDays.length];
      const createdMs = linkTo ? linkTo.doneAt + 2 * 3600000 : parseYmd(day).getTime() + (10 + other() * 6) * 3600000;
      if (createdMs > now || (i === 4 && !linkTo)) continue;
      const title = linkTo ? `Deployment settings for ${linkTo.parent?.short || 'release'}` : OUTSIDE_WORK[(i + n) % OUTSIDE_WORK.length];
      const pr = createPr({ title, author: who, createdAt: new Date(createdMs).toISOString(), repo: i % 3 === 0 ? REPOS[1] : REPOS[2], branch: `platform/${slug(title)}`, workItemId: linkTo?.id });
      const reviewer = OUTSIDERS[(i + 1) % OUTSIDERS.length];
      const doneMs = createdMs + (5 + other() * 30) * 3600000;
      const stays = i === 1; // one of theirs sits unreviewed; not this team's problem
      pr.reviewers = [{ ...reviewer, vote: !stays && doneMs <= now ? 10 : 0, isRequired: true }];
      if (!stays && doneMs <= now) {
        pr.status = 'completed';
        pr.closedDate = new Date(doneMs).toISOString();
      }
    }

    // Capacity, with upcoming leave for one person in the current sprint.
    db.capacities[sp.id] = Object.keys(PEOPLE).map((k) => ({ teamMember: ident(k), activities: [{ capacityPerDay: PEOPLE[k].perDay, name: PEOPLE[k].activity }], daysOff: [] }));
    db.daysOff[sp.id] = [];
    if (isCurrent) {
      const upcoming = days.filter((d) => d > today).slice(0, 2);
      if (upcoming.length) db.capacities[sp.id].find((c) => c.teamMember.uniqueName === PEOPLE.arjun.uniqueName).daysOff = [{ start: `${upcoming[0]}T00:00:00Z`, end: `${upcoming[upcoming.length - 1]}T00:00:00Z` }];
    }
    return { sp, days, pbis, addPbi, addLeaf, elapsedDays };
  }

  db.commit = commit;
  simulateSprint(22, { finishAll: true });
  simulateSprint(23);
  // Scope added mid-sprint: created before the simulation so the work shows up in history.
  const cur = sprint(24);
  const curDays = workDays(cur.start, cur.finish).filter((d) => d <= today);
  const s24 = simulateSprint(24, { prScript: ['ok', 'ignored', 'ok', 'changes'] });
  if (curDays.length >= 3) {
    const lateDay = curDays[Math.min(2, curDays.length - 1)];
    const lateAt = iso(lateDay, 11.2);
    if (new Date(lateAt).getTime() < now) {
      const bugId = create('Bug', { [F.title]: 'Production: card payments fail for cards with a middle name', [F.state]: 'Committed', [F.iteration]: cur.path, [F.effort]: 3, [F.remaining]: 6, [F.priority]: 1, [F.assigned]: ident('vikram'), [F.tags]: 'hotfix' }, 'asha', lateAt);
      commit(bugId, { [F.completed]: 2, [F.remaining]: 4, [F.history]: timeLogComment(2, lateDay, 'reproduced, root cause found') }, 'vikram', iso(lateDay, 16.5));
      const spec = PBI_POOL[pbiCursor++ % PBI_POOL.length];
      const pbiId = create('Product Backlog Item', { [F.title]: spec[0], [F.state]: 'Approved', [F.iteration]: ROOT, [F.effort]: spec[3] }, 'asha', iso(addDays(cur.start, -9), 11));
      commit(pbiId, { [F.iteration]: cur.path, [F.history]: 'Pulled in at the request of the product owner.' }, 'asha', lateAt);
      create('Task', { [F.title]: `Implementation: ${spec[1]}`, [F.state]: 'To Do', [F.iteration]: cur.path, [F.remaining]: 6, [F.original]: 6, [F.assigned]: ident('mei') }, 'asha', lateAt, pbiId);
      create('Task', { [F.title]: `QA verification: ${spec[1]}`, [F.state]: 'To Do', [F.iteration]: cur.path, [F.remaining]: 2, [F.original]: 2, [F.assigned]: ident('sofia') }, 'asha', lateAt, pbiId);
    }
  }
  void s24;

  // ---- future sprints and the backlog -----------------------------------------
  const planned = (n, count, withTasks) => {
    const sp = sprint(n);
    const at = iso(addDays(today, -2), 15);
    for (let i = 0; i < count; i++) {
      const spec = PBI_POOL[pbiCursor++ % PBI_POOL.length];
      const id = create('Product Backlog Item', { [F.title]: spec[0], [F.state]: i < count - 1 ? 'Approved' : 'New', [F.iteration]: sp.path, [F.effort]: spec[3] }, 'asha', at);
      if (withTasks && i < 3) {
        TEMPLATES[spec[2]].forEach(([tTitle, whoRef, hours]) => {
          const who = whoRef === 'qa' ? 'sofia' : DEVS[(i + (whoRef === 0 ? 0 : 2)) % DEVS.length];
          create('Task', { [F.title]: `${tTitle}: ${spec[1]}`, [F.state]: 'To Do', [F.iteration]: sp.path, [F.remaining]: hours, [F.original]: hours, [F.assigned]: ident(who) }, 'asha', at, id);
        });
      }
    }
    db.capacities[sp.id] = Object.keys(PEOPLE).map((k) => ({ teamMember: ident(k), activities: [{ capacityPerDay: PEOPLE[k].perDay, name: PEOPLE[k].activity }], daysOff: [] }));
    db.daysOff[sp.id] = [];
  };
  planned(25, 5, true);
  create('Bug', { [F.title]: BUG_POOL[bugCursor++ % BUG_POOL.length], [F.state]: 'Approved', [F.iteration]: sprint(25).path, [F.effort]: 2, [F.remaining]: 4, [F.priority]: 2 }, 'asha', iso(addDays(today, -2), 15.5));
  planned(26, 2, false);
  for (let i = 0; i < 9; i++) {
    const spec = PBI_POOL[pbiCursor++ % PBI_POOL.length];
    create('Product Backlog Item', { [F.title]: spec[0], [F.state]: i < 4 ? 'Approved' : 'New', [F.iteration]: ROOT, [F.effort]: i < 6 ? spec[3] : undefined }, 'asha', iso(addDays(today, -(3 + i)), 11));
  }
  for (let i = 0; i < 3; i++) create('Bug', { [F.title]: BUG_POOL[bugCursor++ % BUG_POOL.length], [F.state]: 'New', [F.iteration]: ROOT, [F.priority]: 2 + (i % 2) }, 'sofia', iso(addDays(today, -(1 + i)), 12));
  for (let i = 0; i < 2; i++) create('Research', { [F.title]: RESEARCH_POOL[researchCursor++ % RESEARCH_POOL.length], [F.state]: 'New', [F.iteration]: ROOT, [F.effort]: 3 }, 'asha', iso(addDays(today, -(2 + i)), 14));

  return db;
}

// ---- HTTP-shaped front door ---------------------------------------------------------

const json = (status, data) => ({ status, body: JSON.stringify(data) });
const fail = (status, message) => json(status, { $id: '1', message, typeKey: 'DemoException', errorCode: 0 });
const quoted = (s) => [...String(s).matchAll(/'((?:[^']|'')*)'/g)].map((m) => m[1].replace(/''/g, "'"));

export function createDemoBackend({ now = Date.now(), latency = [40, 160] } = {}) {
  const db = buildDb(now);
  const me = 'asha';
  const clone = (x) => JSON.parse(JSON.stringify(x));
  const paths = () => new Set([ROOT, ...db.iterations.map((i) => i.path)]);

  function wiql(query, top) {
    let list = [...db.items.values()];
    let m = query.match(/\[System\.IterationPath\]\s+IN\s+\(([^)]*)\)/i);
    if (m) {
      const set = new Set(quoted(m[1]));
      list = list.filter((i) => set.has(i.fields[F.iteration]));
    } else if ((m = query.match(/\[System\.IterationPath\]\s*=\s*('(?:[^']|'')*')/i))) {
      const p = quoted(m[1])[0];
      list = list.filter((i) => i.fields[F.iteration] === p);
    }
    for (const mm of query.matchAll(/\[System\.State\]\s+NOT IN\s+\(([^)]*)\)/gi)) {
      const set = new Set(quoted(mm[1]));
      list = list.filter((i) => !set.has(i.fields[F.state]));
    }
    m = query.match(/\[System\.WorkItemType\]\s+NOT IN\s+\(([^)]*)\)/i);
    if (m) {
      const set = new Set(quoted(m[1]));
      list = list.filter((i) => !set.has(i.fields[F.type]));
    }
    list.sort((a, b) => (a.fields[F.backlogPriority] || 0) - (b.fields[F.backlogPriority] || 0) || a.id - b.id);
    if (top) list = list.slice(0, Number(top));
    return { queryType: 'flat', workItems: list.map((i) => ({ id: i.id, url: i.url })) };
  }

  function patch(id, ops) {
    const item = db.items.get(id);
    if (!item) return fail(404, `TF401232: Work item ${id} does not exist, or you do not have permissions to read it.`);
    const type = typeOf(item.fields[F.type]);
    const allowed = new Set([...baseFields, ...type.extra]);
    const fields = {};
    for (const op of ops) {
      if (op.op === 'test') {
        if (op.path === '/rev' && op.value !== item.rev) return fail(412, 'VS403351: Test Operation for path /rev failed. The work item was changed by someone else.');
        continue;
      }
      const m = String(op.path).match(/^\/fields\/(.+)$/);
      if (!m) return fail(400, `Unsupported patch path ${op.path}`);
      const ref = m[1];
      if (!allowed.has(ref)) return fail(400, `TF51535: Cannot find field ${ref}.`);
      let value = op.op === 'remove' ? undefined : op.value;
      if (ref === F.state && !type.states.some((s) => s.name === value)) return fail(400, `TF401320: Rule Error for field State. The value '${value}' is not in the list of supported values.`);
      if (ref === F.iteration && !paths().has(value)) return fail(400, "TF401347: Invalid tree name given for work item, field 'System.IterationPath'.");
      if (ref === F.assigned) {
        if (value === '' || value == null) value = undefined;
        else {
          const needle = String(typeof value === 'object' ? value.uniqueName || value.displayName : value).toLowerCase();
          const person = Object.values(PEOPLE).find((p) => p.uniqueName === needle || p.name.toLowerCase() === needle);
          if (!person) return fail(400, `The identity value '${needle}' for field 'Assigned To' is an unknown identity.`);
          value = ident(person.key);
        }
      }
      if ((ref === F.remaining || ref === F.completed || ref === F.original) && value != null && value !== '') {
        if (!Number.isFinite(Number(value)) || Number(value) < 0) return fail(400, `TF401326: Invalid field status 'InvalidType' for field '${ref}'.`);
        value = Number(value);
      }
      fields[ref] = value;
    }
    if (fields[F.state] && type.states.find((s) => s.name === fields[F.state])?.category === 'Completed' && type.name === 'Task') fields[F.remaining] = undefined;
    if (F.history in fields && !fields[F.history]) delete fields[F.history];
    db.commit(id, fields, me, new Date().toISOString());
    return json(200, clone(item));
  }

  function route(method, url, body) {
    const u = new URL(url);
    const q = u.searchParams;
    let path = decodeURIComponent(u.pathname).replace(/^\/northwind-demo/, '');
    const P = `/${PROJECT.name}`;
    const T = `${P}/${TEAM.name}`;
    const isProject = (p) => p === PROJECT.name || p === PROJECT.id;
    let m;

    if (path === '/_apis/connectionData') return json(200, { authenticatedUser: { id: PEOPLE[me].id, providerDisplayName: PEOPLE[me].name, properties: { Account: { $type: 'System.String', $value: PEOPLE[me].uniqueName } } } });
    if (path === '/_apis/projects') return json(200, { count: 1, value: [{ id: PROJECT.id, name: PROJECT.name, state: 'wellFormed' }] });
    if ((m = path.match(/^\/_apis\/projects\/([^/]+)\/teams$/)) && isProject(m[1])) return json(200, { count: 1, value: [{ id: TEAM.id, name: TEAM.name }] });
    if ((m = path.match(/^\/_apis\/projects\/([^/]+)\/teams\/([^/]+)\/members$/))) return json(200, { count: 7, value: Object.keys(PEOPLE).map((k) => ({ identity: ident(k), isTeamAdmin: k === me })) });

    if (path === `${P}/_apis/wit/workitemtypes`) {
      return json(200, { count: TYPES.length, value: TYPES.map((t) => ({ name: t.name, referenceName: `Demo.${t.name.replace(/\s/g, '')}`, color: t.color, isDisabled: false, states: t.states, fields: [...baseFields, ...t.extra].map((f) => ({ referenceName: f, name: f.split('.').pop() })) })) });
    }
    if (path === `${T}/_apis/work/backlogconfiguration`) {
      const lvl = (level) => ({ workItemTypes: TYPES.filter((t) => t.level === level).map((t) => ({ name: t.name })) });
      return json(200, { taskBacklog: lvl('task'), requirementBacklog: lvl('requirement'), portfolioBacklogs: [lvl('portfolio')], bugsBehavior: 'asRequirements', workItemTypeMappedStates: TYPES.map((t) => ({ workItemTypeName: t.name, states: Object.fromEntries(t.states.map((s) => [s.name, s.category])) })) });
    }
    if (path === `${T}/_apis/work/teamsettings`) return json(200, { backlogIteration: { id: 'root', name: PROJECT.name, path: '' }, bugsBehavior: 'asRequirements', workingDays: ['monday', 'tuesday', 'wednesday', 'thursday', 'friday'] });
    if (path === `${T}/_apis/work/teamsettings/teamfieldvalues`) return json(200, { field: { referenceName: 'System.AreaPath' }, defaultValue: AREA, values: [{ value: AREA, includeChildren: true }] });
    if (path === `${T}/_apis/work/teamsettings/iterations`) return json(200, { count: db.iterations.length, value: db.iterations.map((i) => ({ id: i.id, name: i.name, path: i.path, attributes: i.attributes })) });
    if ((m = path.match(/\/_apis\/work\/teamsettings\/iterations\/([^/]+)\/capacities$/))) return json(200, { teamMembers: clone(db.capacities[m[1]] || []), totalCapacityPerDay: 0, totalDaysOff: 0 });
    if ((m = path.match(/\/_apis\/work\/teamsettings\/iterations\/([^/]+)\/teamdaysoff$/))) return json(200, { daysOff: clone(db.daysOff[m[1]] || []) });

    if (path === `${T}/_apis/wit/wiql` && method === 'POST') return json(200, wiql(JSON.parse(body).query, q.get('$top')));
    if (path === `${P}/_apis/wit/workitemsbatch` && method === 'POST') {
      const ids = JSON.parse(body).ids || [];
      const value = ids.map((id) => db.items.get(id)).filter(Boolean).map(clone);
      return json(200, { count: value.length, value });
    }
    if ((m = path.match(/\/_apis\/wit\/workitems\/(\d+)$/i)) && method === 'PATCH') return patch(Number(m[1]), JSON.parse(body));
    if ((m = path.match(/\/_apis\/wit\/workItems\/(\d+)\/updates$/i))) {
      const all = db.updates.get(Number(m[1]));
      if (!all) return fail(404, 'Work item not found.');
      const skip = Number(q.get('$skip') || 0);
      const top = Number(q.get('$top') || 200);
      const value = all.slice(skip, skip + top).map(clone);
      return json(200, { count: value.length, value });
    }

    if (path === `${P}/_apis/git/pullrequests`) {
      const min = q.get('searchCriteria.minTime');
      const status = q.get('searchCriteria.status') || 'active';
      let list = db.prs.filter((p) => status === 'all' || p.status === status);
      if (min) list = list.filter((p) => p.creationDate >= min);
      list = [...list].sort((a, b) => (a.creationDate < b.creationDate ? 1 : -1));
      const skip = Number(q.get('$skip') || 0);
      const top = Number(q.get('$top') || 100);
      const value = list.slice(skip, skip + top).map(clone);
      return json(200, { count: value.length, value });
    }
    if ((m = path.match(/\/_apis\/git\/repositories\/[^/]+\/pullrequests\/(\d+)$/i))) {
      const pr = db.prs.find((p) => p.pullRequestId === Number(m[1]));
      return pr ? json(200, clone(pr)) : fail(404, 'Pull request not found.');
    }
    return fail(404, `Demo backend has no route for ${method} ${path}`);
  }

  async function transport({ method = 'GET', url, body }) {
    const [lo, hi] = latency;
    if (hi > 0) await new Promise((r) => setTimeout(r, lo + Math.random() * (hi - lo)));
    try {
      return route(method, url, body);
    } catch (e) {
      return fail(500, `Demo backend error: ${e.message}`);
    }
  }

  return { transport, db, me: PEOPLE[me], project: PROJECT.name, team: TEAM.name, orgUrl: DEMO_ORG };
}
