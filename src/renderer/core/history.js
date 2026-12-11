// Reads a work item's update history and derives what Azure DevOps does not
// keep on its own: who logged how much time on which day, and how remaining
// work, state and sprint changed over time (for burndown and scope change).
import { F, identity } from './model.js';
import { localDay, round2, stripHtml, workDays, endOfDayMs, startOfDayMs } from './util.js';

export const TIMELOG_PREFIX = 'Time logged:';
const TIMELOG_RE = /Time logged:\s*(-?\d*\.?\d+)\s*h(?:\s+on\s+(\d{4}-\d{2}-\d{2}))?(?:\s*[-–—:]\s*([\s\S]*))?/i;

/** The comment this app writes to a work item's discussion when time is logged. */
export function timeLogComment(hours, day, note) {
  const clean = String(note || '').replace(/\s+/g, ' ').trim();
  return `${TIMELOG_PREFIX} ${round2(hours)}h on ${day}${clean ? ` - ${clean}` : ''}`;
}

export function parseTimeLogComment(html) {
  const text = stripHtml(html);
  const m = text.match(TIMELOG_RE);
  if (!m) return null;
  const hours = parseFloat(m[1]);
  if (!Number.isFinite(hours) || hours === 0) return null;
  return { hours, day: m[2] || null, note: (m[3] || '').trim() };
}

function updateTime(u) {
  const f = u.fields || {};
  const candidates = [f[F.changed]?.newValue, f['System.AuthorizedDate']?.newValue, u.revisedDate];
  for (const c of candidates) {
    if (c && !String(c).startsWith('9999')) return c;
  }
  return null;
}

/**
 * updates: the raw list from GET .../workItems/{id}/updates (oldest first).
 * Returns { entries, points }:
 *  - entries: time log entries { key, workItemId, user, day, at, hours, note, source }
 *      source 'app'   = logged with this app (comment marker)
 *      source 'field' = someone changed Completed Work directly in Azure DevOps
 *      source 'remaining' = Remaining Work went down (only when that option is on)
 *  - points: [{ t, remaining, completed, state, iteration }] each time one of them changed
 */
export function parseUpdates(workItemId, updates, { remainingAsTime = false, isDone = () => false } = {}) {
  const entries = [];
  const points = [];
  const cur = { remaining: null, completed: null, state: null, iteration: null };
  let lastTime = null;

  for (const u of updates || []) {
    const f = u.fields || {};
    const at = updateTime(u) || lastTime;
    if (!at) continue;
    lastTime = at;
    const who = identity(u.revisedBy) || { name: 'Unknown', uniqueName: 'unknown', id: null };

    let changed = false;
    const track = (ref, key, cast) => {
      if (f[ref] && 'newValue' in f[ref]) {
        cur[key] = f[ref].newValue == null ? null : cast(f[ref].newValue);
        changed = true;
      } else if (f[ref]) {
        cur[key] = null;
        changed = true;
      }
    };
    const beforeCompleted = cur.completed || 0;
    const beforeRemaining = cur.remaining;
    track(F.remaining, 'remaining', Number);
    track(F.completed, 'completed', Number);
    track(F.state, 'state', String);
    track(F.iteration, 'iteration', String);
    if (changed) points.push({ t: new Date(at).getTime(), ...cur });

    const marker = f[F.history]?.newValue ? parseTimeLogComment(f[F.history].newValue) : null;
    if (marker) {
      entries.push({
        key: `${workItemId}:${u.id ?? u.rev}`,
        workItemId,
        user: who,
        day: marker.day || localDay(at),
        at,
        hours: round2(marker.hours),
        note: marker.note,
        source: 'app',
      });
    } else if (f[F.completed]) {
      const delta = round2((cur.completed || 0) - beforeCompleted);
      if (delta !== 0) {
        entries.push({
          key: `${workItemId}:${u.id ?? u.rev}`,
          workItemId,
          user: who,
          day: localDay(at),
          at,
          hours: delta,
          note: delta < 0 ? 'Completed Work reduced in Azure DevOps' : '',
          source: 'field',
        });
      }
    } else if (remainingAsTime && f[F.remaining] && beforeRemaining != null && !f[F.iteration]) {
      // Optional: a team that only burns down Remaining Work. Closing a task
      // clears the field, which is not time spent, so that case is skipped.
      const burned = round2(beforeRemaining - (cur.remaining || 0));
      const closing = f[F.state] && isDone(cur.state);
      if (burned > 0 && !closing) {
        entries.push({ key: `${workItemId}:${u.id ?? u.rev}`, workItemId, user: who, day: localDay(at), at, hours: burned, note: 'Remaining Work reduced', source: 'remaining' });
      }
    }
  }
  return { entries, points };
}

/** The item's tracked values as they were at time t (ms), or null if it did not exist yet. */
export function valueAt(points, t) {
  let found = null;
  for (const p of points) {
    if (p.t <= t) found = p;
    else break;
  }
  return found;
}

/** When the item entered this sprint path (ms), or null if unknown. */
export function enteredSprintAt(points, path) {
  let entered = null;
  let prev = null;
  for (const p of points) {
    if (p.iteration === path && prev !== path) entered = p.t;
    prev = p.iteration;
  }
  return entered;
}

/**
 * Burndown for one sprint.
 * mode 'hours' sums Remaining Work of open items; mode 'count' counts open items.
 * Returns { days: [{ day, ideal, actual }], baseline, unit, hasData }.
 * `actual` is null for days that have not happened yet.
 */
export function buildBurndown({ sprint, items, histories, meta, daysOff = [], now = Date.now(), mode = 'hours' }) {
  if (!sprint?.start || !sprint?.finish) return { days: [], baseline: 0, unit: mode, hasData: false };
  const days = workDays(sprint.start, sprint.finish, meta.workingDays, daysOff);
  if (!days.length) return { days: [], baseline: 0, unit: mode, hasData: false };
  const today = localDay(now);

  const totalAt = (t) => {
    let total = 0;
    for (const item of items) {
      const h = histories.get(item.id);
      let v;
      if (h?.points?.length) {
        v = valueAt(h.points, t);
        if (!v) continue;
        if (v.iteration && v.iteration !== sprint.path) continue;
      } else {
        v = { remaining: item.remaining, state: item.state };
      }
      const cat = meta.categoryOf(item.type, v.state);
      if (cat === 'Completed' || cat === 'Removed') continue;
      total += mode === 'hours' ? v.remaining || 0 : 1;
    }
    return round2(total);
  };

  const startMs = startOfDayMs(days[0]);
  const firstEvening = endOfDayMs(days[0]);
  const baseline = Math.max(totalAt(startMs), days[0] <= today ? totalAt(Math.min(firstEvening, now)) : 0, 0);
  const n = days.length;
  const out = days.map((day, i) => {
    const ideal = round2(baseline * (1 - (i + 1) / n));
    let actual = null;
    if (day < today) actual = totalAt(endOfDayMs(day));
    else if (day === today) actual = totalAt(now);
    return { day, ideal, actual };
  });
  const planned = baseline > 0 ? baseline : totalAt(now);
  return {
    days: out,
    baseline: planned,
    start: { day: days[0], value: planned },
    unit: mode,
    hasData: planned > 0 || out.some((d) => d.actual),
  };
}

/** Time entries whose work day falls inside the sprint (or any range). */
export function entriesInRange(histories, from, to, itemIds = null) {
  const out = [];
  for (const [id, h] of histories) {
    if (itemIds && !itemIds.has(id)) continue;
    for (const e of h.entries || []) if ((!from || e.day >= from) && (!to || e.day <= to)) out.push(e);
  }
  return out.sort((a, b) => (a.at < b.at ? 1 : -1));
}

export function hoursByUserDay(entries) {
  const users = new Map();
  for (const e of entries) {
    const k = e.user.uniqueName;
    if (!users.has(k)) users.set(k, { user: e.user, total: 0, days: {} });
    const u = users.get(k);
    u.total = round2(u.total + e.hours);
    u.days[e.day] = round2((u.days[e.day] || 0) + e.hours);
  }
  return [...users.values()].sort((a, b) => a.user.name.localeCompare(b.user.name));
}

export function hoursByItem(entries) {
  const map = new Map();
  for (const e of entries) {
    if (!map.has(e.workItemId)) map.set(e.workItemId, { total: 0, users: {} });
    const m = map.get(e.workItemId);
    m.total = round2(m.total + e.hours);
    m.users[e.user.name] = round2((m.users[e.user.name] || 0) + e.hours);
  }
  return map;
}
