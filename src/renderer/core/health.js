// Sprint health: turns the sprint's data into a short list of alerts
// ("danger", "warn") and reassurances ("good"), plus one overall status.
import { localDay, workDays, previousWorkDay, fmtDay, fmtHours, round2, sum, plural, listNames, clamp, ageLabel, startOfDayMs } from './util.js';
import { enteredSprintAt } from './history.js';

export const DEFAULT_THRESHOLDS = {
  staleDays: 3, // an in-progress item nobody touched for this many days
  prStaleHours: 48, // an open pull request with no approval for this long
  burnWarnPct: 10, // remaining work above the ideal line, as % of the sprint plan
  burnDangerPct: 20,
  capacityWarnPct: 10, // assigned work above a person's remaining capacity
  capacityDangerPct: 25,
  scopeWarnPct: 15, // items added after the sprint started, as % of all items
};

export const ALERT_KINDS = {
  burndown: 'Burndown against the ideal line',
  notStarted: 'Work not started late in the sprint',
  blocked: 'Blocked items',
  capacity: 'People over capacity',
  stale: 'In-progress items that stopped moving',
  unassigned: 'Unassigned items',
  noEstimate: 'Open tasks without remaining hours',
  readyToClose: 'Items whose tasks are all done',
  scope: 'Items added after the sprint started',
  prReview: 'Pull requests waiting for review',
  prAuthor: 'Pull requests waiting on the author',
  timeMissing: 'People who logged no time',
  carryOver: 'Unfinished items in a past sprint',
};

const WORK_START = 9;
const WORK_END = 18;

/** How much of today's working day is still ahead (1 at 09:00, 0 at 18:00). */
export function todayFraction(now) {
  const d = new Date(now);
  const h = d.getHours() + d.getMinutes() / 60;
  return clamp((WORK_END - h) / (WORK_END - WORK_START), 0, 1);
}

export function sprintClock(sprint, meta, teamDaysOff = [], now = Date.now()) {
  const days = workDays(sprint?.start, sprint?.finish, meta.workingDays, teamDaysOff);
  const today = localDay(now);
  const total = days.length;
  let phase = 'undated';
  if (sprint?.start && sprint?.finish) phase = today < sprint.start ? 'future' : today > sprint.finish ? 'past' : 'current';
  const before = days.filter((d) => d < today).length;
  const isWorkToday = days.includes(today);
  const frac = isWorkToday ? todayFraction(now) : 0;
  const elapsed = phase === 'past' ? total : phase === 'future' ? 0 : before + (isWorkToday ? 1 - frac : 0);
  return { days, total, today, phase, elapsed, left: Math.max(0, total - elapsed), isWorkToday, wholeDaysLeft: days.filter((d) => d > today).length + (isWorkToday ? 1 : 0) };
}

export function capacityFor(cap, sprint, meta, teamDaysOff, now, { whole = false } = {}) {
  const off = [...(teamDaysOff || []), ...(cap.daysOff || [])];
  const today = localDay(now);
  const from = whole || today < sprint.start ? sprint.start : today;
  const days = workDays(from, sprint.finish, meta.workingDays, off);
  let n = days.length;
  if (!whole && days[0] === today) n -= 1 - todayFraction(now);
  return round2(cap.perDay * Math.max(0, n));
}

/** Per-person workload: remaining hours on open items against capacity left. */
export function workload({ sprint, items, capacities, teamDaysOff, meta, now }) {
  const people = new Map();
  const get = (u) => {
    if (!people.has(u.uniqueName)) people.set(u.uniqueName, { user: u, remaining: 0, open: 0, capacityLeft: null, capacityTotal: null, perDay: null });
    return people.get(u.uniqueName);
  };
  for (const c of capacities || []) {
    if (!c.member) continue;
    const p = get(c.member);
    p.perDay = c.perDay;
    p.capacityLeft = capacityFor(c, sprint, meta, teamDaysOff, now);
    p.capacityTotal = capacityFor(c, sprint, meta, teamDaysOff, now, { whole: true });
  }
  for (const it of items) {
    if (it.category === 'Completed' || it.category === 'Removed' || !it.assignedTo) continue;
    const p = get(it.assignedTo);
    p.remaining = round2(p.remaining + (it.remaining || 0));
    p.open++;
  }
  return [...people.values()].filter((p) => p.open > 0 || p.perDay > 0).sort((a, b) => a.user.name.localeCompare(b.user.name));
}

export function computeHealth(ctx) {
  const { sprint, items, histories, entries = [], prs = [], capacities = [], teamDaysOff = [], meta, burndown, burndownCount } = ctx;
  const now = ctx.now || Date.now();
  const th = { ...DEFAULT_THRESHOLDS, ...(ctx.thresholds || {}) };
  const muted = new Set(ctx.muted || []);
  const alerts = [];
  const add = (kind, level, title, detail, extra = {}) => alerts.push({ id: `${kind}:${extra.key ?? level}`, kind, level, title, detail, itemIds: [], prIds: [], lines: [], ...extra });

  const clock = sprintClock(sprint, meta, teamDaysOff, now);
  const open = items.filter((i) => i.category !== 'Completed' && i.category !== 'Removed');
  const done = items.filter((i) => i.category === 'Completed');
  const hasChildren = new Set(items.filter((i) => i.parentId != null).map((i) => i.parentId));
  const leaves = items.filter((i) => !hasChildren.has(i.id));
  const openLeaves = leaves.filter((i) => i.category !== 'Completed' && i.category !== 'Removed');
  const remaining = round2(sum(open, (i) => i.remaining));
  const completedHours = round2(sum(items, (i) => i.completed));
  const usesHours = leaves.filter((i) => i.isTask && (i.remaining || i.original || i.completed)).length >= Math.max(1, leaves.filter((i) => i.isTask).length * 0.3);

  const metrics = {
    total: items.length,
    done: done.length,
    inProgress: items.filter((i) => i.category === 'InProgress' || i.category === 'Resolved').length,
    todo: items.filter((i) => i.category === 'Proposed').length,
    remaining,
    completedHours,
    usesHours,
    clock,
    loggedInSprint: round2(sum(entries, (e) => e.hours)),
  };

  if (clock.phase === 'undated') {
    add('dates', 'info', 'This sprint has no dates', 'Set start and end dates for the iteration in Azure DevOps to get burndown, capacity and pace checks.');
  }

  // ---- past sprint: a short wrap-up only ----------------------------------------
  if (clock.phase === 'past') {
    metrics.workload = workload({ sprint, items, capacities: [], teamDaysOff, meta, now });
    if (open.length) add('carryOver', 'warn', `${plural(open.length, 'item')} did not finish in this sprint`, 'Move them to the next sprint from the Sprints view, or close them.', { itemIds: open.map((i) => i.id), key: open.length });
    else if (items.length) add('carryOver', 'good', 'Everything in this sprint was finished', `${plural(done.length, 'item')} done.`);
    return finish(alerts, metrics, muted, 'past');
  }

  // ---- burndown -------------------------------------------------------------------
  const bd = burndown?.hasData && usesHours ? burndown : burndownCount?.hasData ? burndownCount : null;
  if (bd && clock.phase === 'current' && clock.elapsed >= Math.min(1, clock.total * 0.1)) {
    const unit = bd.unit === 'hours' ? 'h' : ' items';
    const idx = bd.days.findIndex((d) => d.day === clock.today);
    const lastIdx = idx >= 0 ? idx : bd.days.filter((d) => d.actual != null).length - 1;
    if (lastIdx >= 0) {
      const actual = bd.days[lastIdx].actual ?? 0;
      const idealEnd = bd.days[lastIdx].ideal;
      const idealStart = lastIdx > 0 ? bd.days[lastIdx - 1].ideal : bd.baseline;
      const frac = idx >= 0 ? todayFraction(now) : 0;
      const idealNow = round2(idealEnd + (idealStart - idealEnd) * frac);
      const gap = round2(actual - idealNow);
      const pct = bd.baseline ? (gap / bd.baseline) * 100 : 0;
      const pace = clock.elapsed > 0 ? (bd.baseline - actual) / clock.elapsed : 0;
      const projected = Math.max(0, round2(actual - pace * clock.left));
      metrics.burn = { actual, idealNow, gap, pct: round2(pct), projected, unit: bd.unit };
      const fmt = (v) => (bd.unit === 'hours' ? fmtHours(Math.round(v)) : `${Math.round(v)}${unit}`);
      const forecast = projected > 0.5 ? ` At the current pace about ${fmt(projected)} will be left when the sprint ends.` : '';
      if (pct >= th.burnDangerPct) add('burndown', 'danger', `Burndown is ${fmt(gap)} behind the ideal line`, `${fmt(actual)} remaining; the ideal for now is ${fmt(idealNow)}.${forecast}`);
      else if (pct >= th.burnWarnPct) add('burndown', 'warn', `Burndown is ${fmt(gap)} behind the ideal line`, `${fmt(actual)} remaining; the ideal for now is ${fmt(idealNow)}.${forecast}`);
      else add('burndown', 'good', gap <= 0 ? `Burndown is on track, ${fmt(-gap)} ahead of the ideal line` : 'Burndown is on track', `${fmt(actual)} remaining against an ideal of ${fmt(idealNow)}.`);
    }
  }

  // ---- work not started ---------------------------------------------------------
  if (clock.phase === 'current') {
    const notStarted = openLeaves.filter((i) => i.category === 'Proposed');
    if (notStarted.length && clock.wholeDaysLeft <= 2) {
      add('notStarted', 'danger', `${plural(notStarted.length, 'item')} not started with ${plural(clock.wholeDaysLeft, 'working day')} left`, 'Decide now what moves to the next sprint.', { itemIds: notStarted.map((i) => i.id), key: notStarted.length });
    } else if (leaves.length && clock.elapsed >= clock.total / 2 && notStarted.length / leaves.length > 0.4) {
      add('notStarted', 'warn', `${plural(notStarted.length, 'item')} still not started past the halfway point`, `That is ${Math.round((notStarted.length / leaves.length) * 100)}% of the sprint's items.`, { itemIds: notStarted.map((i) => i.id), key: notStarted.length });
    }
  }

  // ---- blocked ------------------------------------------------------------------
  const blocked = open.filter((i) => i.blocked);
  if (blocked.length) add('blocked', 'danger', `${plural(blocked.length, 'item')} blocked`, 'Blocked work does not burn down. Clear the blocker or re-plan.', { itemIds: blocked.map((i) => i.id), key: blocked.map((i) => i.id).join(',') });
  else if (clock.phase === 'current' && items.length) add('blocked', 'good', 'Nothing is blocked', 'No open item carries a Blocked tag or flag.');

  // ---- capacity -----------------------------------------------------------------
  if (clock.phase !== 'undated') {
    const load = workload({ sprint, items, capacities, teamDaysOff, meta, now });
    metrics.workload = load;
    const withCap = load.filter((p) => p.capacityLeft != null && p.perDay > 0);
    if (!withCap.length && usesHours && items.length) {
      add('capacity', 'info', 'Capacity is not set for this sprint', 'Add capacity per person in Azure DevOps (Sprints, Capacity) to get workload checks.');
    } else if (withCap.length) {
      const over = withCap.map((p) => ({ ...p, over: round2(p.remaining - p.capacityLeft), pct: p.capacityLeft > 0 ? ((p.remaining - p.capacityLeft) / p.capacityLeft) * 100 : p.remaining > 0 ? 999 : 0 }));
      const danger = over.filter((p) => p.pct >= th.capacityDangerPct);
      const warn = over.filter((p) => p.pct >= th.capacityWarnPct && p.pct < th.capacityDangerPct);
      const line = (p) => `${p.user.name}: ${fmtHours(p.remaining)} of work, ${fmtHours(p.capacityLeft)} of capacity left (over by ${fmtHours(p.over)})`;
      if (danger.length) add('capacity', 'danger', danger.length === 1 ? `${danger[0].user.name} is over capacity by ${fmtHours(danger[0].over)}` : `${danger.length} people are well over capacity`, 'Move work to someone with room, or out of the sprint.', { lines: danger.map(line), people: danger.map((p) => p.user.uniqueName), key: danger.map((p) => p.user.uniqueName).join(',') });
      if (warn.length) add('capacity', 'warn', warn.length === 1 ? `${warn[0].user.name} is slightly over capacity` : `${warn.length} people are slightly over capacity`, 'Worth a look at standup.', { lines: warn.map(line), people: warn.map((p) => p.user.uniqueName), key: `w${warn.map((p) => p.user.uniqueName).join(',')}` });
      if (!danger.length && !warn.length) add('capacity', 'good', 'Workload fits everyone’s capacity', `${fmtHours(sum(withCap, (p) => p.remaining))} of work against ${fmtHours(sum(withCap, (p) => p.capacityLeft))} of capacity left.`);
    }
  }

  // ---- pull requests ------------------------------------------------------------
  const activePrs = prs.filter((p) => p.status === 'active' && !p.isDraft);
  const waiting = activePrs.filter((p) => p.approvals === 0 && p.rejections === 0 && now - new Date(p.created).getTime() > th.prStaleHours * 3600000);
  const onAuthor = activePrs.filter((p) => p.rejections > 0);
  if (waiting.length) {
    add('prReview', 'warn', `${plural(waiting.length, 'pull request')} ${waiting.length === 1 ? 'has' : 'have'} waited over ${th.prStaleHours} hours for a review`, 'Unreviewed code holds finished work back from Done.', {
      prIds: waiting.map((p) => p.id),
      lines: waiting.slice(0, 6).map((p) => `!${p.id} ${p.title} (${p.author?.name || 'unknown'}, open ${ageLabel(now - new Date(p.created).getTime())})`),
      key: waiting.map((p) => p.id).join(','),
    });
  } else if (activePrs.length && clock.phase === 'current') {
    add('prReview', 'good', 'No pull request is stuck waiting for review', `${plural(activePrs.length, 'pull request')} open, all recent or already reviewed.`);
  }
  if (onAuthor.length) {
    add('prAuthor', 'warn', `${plural(onAuthor.length, 'pull request')} ${onAuthor.length === 1 ? 'is' : 'are'} waiting on the author`, 'A reviewer asked for changes.', {
      prIds: onAuthor.map((p) => p.id),
      lines: onAuthor.slice(0, 6).map((p) => `!${p.id} ${p.title} (${p.author?.name || 'unknown'})`),
      key: onAuthor.map((p) => p.id).join(','),
    });
  }

  // ---- stale in-progress work ---------------------------------------------------
  if (clock.phase === 'current') {
    const cutoffDay = (() => {
      let d = clock.today;
      for (let i = 0; i < th.staleDays; i++) d = previousWorkDay(d, meta.workingDays, teamDaysOff);
      return d;
    })();
    const flaggedByPr = new Set([...waiting, ...onAuthor].flatMap((p) => p.itemIds || []));
    const stale = openLeaves.filter((i) => (i.category === 'InProgress' || i.category === 'Resolved') && i.changedDate && localDay(i.changedDate) <= cutoffDay && !i.blocked && !flaggedByPr.has(i.id));
    if (stale.length) add('stale', 'warn', `${plural(stale.length, 'in-progress item')} ${stale.length === 1 ? 'has' : 'have'} not moved in ${th.staleDays}+ days`, 'No update, comment or time logged since then.', { itemIds: stale.map((i) => i.id), key: stale.map((i) => i.id).join(',') });
  }

  // ---- unassigned, unestimated, ready to close -----------------------------------
  const unassigned = openLeaves.filter((i) => !i.assignedTo);
  if (unassigned.length) add('unassigned', 'warn', `${plural(unassigned.length, 'open item')} ${unassigned.length === 1 ? 'has' : 'have'} no owner`, 'Assign them from the board: select the cards, then Assign.', { itemIds: unassigned.map((i) => i.id), key: unassigned.length });
  else if (clock.phase === 'current' && openLeaves.length) add('unassigned', 'good', 'Every open item has an owner', '');

  if (usesHours) {
    const noEst = openLeaves.filter((i) => i.isTask && !i.remaining && i.category !== 'Resolved');
    if (noEst.length) add('noEstimate', 'warn', `${plural(noEst.length, 'open task')} ${noEst.length === 1 ? 'has' : 'have'} no remaining hours`, 'They are invisible to burndown and capacity.', { itemIds: noEst.map((i) => i.id), key: noEst.length });
  }

  const ready = items.filter((i) => {
    if (i.category === 'Completed' || !hasChildren.has(i.id)) return false;
    const kids = items.filter((c) => c.parentId === i.id);
    return kids.length > 0 && kids.every((c) => c.category === 'Completed');
  });
  if (ready.length) add('readyToClose', 'info', `${plural(ready.length, 'item')} ${ready.length === 1 ? 'has' : 'have'} all tasks done but ${ready.length === 1 ? 'is' : 'are'} still open`, 'Close them if they meet the definition of done.', { itemIds: ready.map((i) => i.id), key: ready.map((i) => i.id).join(',') });

  // ---- scope change -------------------------------------------------------------
  if (clock.phase === 'current' && sprint.start) {
    const grace = startOfDayMs(sprint.start) + 36 * 3600000;
    const added = items.filter((i) => {
      const h = histories?.get(i.id);
      const t = h?.points?.length ? enteredSprintAt(h.points, sprint.path) : null;
      return t != null && t > grace;
    });
    metrics.scopeAdded = added.length;
    if (added.length) {
      const pct = (added.length / items.length) * 100;
      add('scope', pct >= th.scopeWarnPct ? 'warn' : 'info', `${plural(added.length, 'item')} ${added.length === 1 ? 'was' : 'were'} added after the sprint started`, `That is ${Math.round(pct)}% of the sprint. Added work: ${fmtHours(sum(added, (i) => (i.remaining || 0) + (i.completed || 0)))}.`, { itemIds: added.map((i) => i.id), key: added.map((i) => i.id).join(',') });
    }
  }

  // ---- time logging -------------------------------------------------------------
  if (clock.phase === 'current' && entries.length) {
    const lastDay = previousWorkDay(clock.today, meta.workingDays, teamDaysOff);
    if (lastDay >= sprint.start) {
      const logged = new Set(entries.filter((e) => e.day === lastDay && e.hours > 0).map((e) => e.user.uniqueName));
      const expected = new Map();
      for (const i of items) {
        if (!i.assignedTo || !i.isTask) continue;
        if (i.category === 'InProgress' || i.category === 'Resolved') expected.set(i.assignedTo.uniqueName, i.assignedTo);
      }
      for (const e of entries) if (!expected.has(e.user.uniqueName) && items.some((i) => i.assignedTo?.uniqueName === e.user.uniqueName && i.category !== 'Completed')) expected.set(e.user.uniqueName, e.user);
      const offThatDay = new Set((capacities || []).filter((c) => (c.daysOff || []).some((r) => lastDay >= r.start && lastDay <= r.end)).map((c) => c.member?.uniqueName));
      const missing = [...expected.values()].filter((u) => !logged.has(u.uniqueName) && !offThatDay.has(u.uniqueName));
      metrics.missingLogs = { day: lastDay, people: missing };
      if (missing.length) add('timeMissing', 'warn', `${plural(missing.length, 'person', 'people')} logged no time on ${fmtDay(lastDay, { weekday: true })}`, listNames(missing.map((u) => u.name), 5), { people: missing.map((u) => u.uniqueName), key: `${lastDay}:${missing.map((u) => u.uniqueName).join(',')}` });
      else if (expected.size) add('timeMissing', 'good', `Everyone logged time on ${fmtDay(lastDay, { weekday: true })}`, '');
    }
  }

  // ---- momentum -----------------------------------------------------------------
  if (clock.phase === 'current') {
    const since = startOfDayMs(previousWorkDay(clock.today, meta.workingDays, teamDaysOff));
    const recent = done.filter((i) => i.stateChangedDate && new Date(i.stateChangedDate).getTime() >= since);
    if (recent.length) add('momentum', 'good', `${plural(recent.length, 'item')} finished since ${fmtDay(localDay(since), { weekday: true })}`, '', { itemIds: recent.map((i) => i.id), key: 'recent' });
  }

  return finish(alerts, metrics, muted, clock.phase);
}

function finish(all, metrics, muted, phase) {
  const alerts = all.filter((a) => !muted.has(a.kind));
  const order = { danger: 0, warn: 1, info: 2, good: 3 };
  alerts.sort((a, b) => order[a.level] - order[b.level]);
  const danger = alerts.filter((a) => a.level === 'danger').length;
  const warn = alerts.filter((a) => a.level === 'warn').length;
  const score = clamp(100 - danger * 22 - warn * 8, 0, 100);
  let status = 'good';
  if (phase === 'past' || phase === 'undated') status = 'idle';
  else if (danger) status = 'danger';
  else if (warn >= 2) status = 'warn';
  const headline = {
    danger: 'In danger',
    warn: 'Needs attention',
    good: phase === 'future' ? 'Ready to start' : 'Running smoothly',
    idle: phase === 'past' ? 'Sprint closed' : 'No dates set',
  }[status];
  return { status, score, headline, alerts, metrics, counts: { danger, warn, good: alerts.filter((a) => a.level === 'good').length }, mutedCount: all.length - alerts.length };
}
