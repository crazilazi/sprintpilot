// Application state and every action the screens can take.
// Screens read `store.state` and derived data from `store.view()`, and call
// methods here; nothing else talks to Azure DevOps.
import { AdoClient } from './ado.js';
import { createDemoBackend, DEMO_ORG } from './demo.js';
import { buildMeta, normalizeItem, normalizeIteration, normalizePr, normalizeCapacity, identity, WRITE_FIELDS, F, byRank } from './model.js';
import { parseUpdates, buildBurndown, entriesInRange, timeLogComment } from './history.js';
import { computeHealth, DEFAULT_THRESHOLDS } from './health.js';
import { pool, localDay, adoDay, addDays, round2, plural, parseYmd, fmtHours } from './util.js';

export const DEFAULT_SETTINGS = {
  mode: null, // 'demo' | 'live'
  orgUrl: '',
  project: '',
  team: '',
  apiVersion: '7.0',
  auth: 'pat', // 'pat' | 'azcli'
  hasPat: false,
  refreshMinutes: 5,
  notifications: true,
  theme: 'system',
  remainingAsTime: false,
  thresholds: { ...DEFAULT_THRESHOLDS },
  mutedAlerts: [],
  timer: null,
  ui: { view: 'overview', swimlane: 'parent', includeChildren: true, reduceRemaining: true, lastSprintId: null, showPastSprint: true, prScope: 'sprint', prFrom: null, prTo: null },
};

/** Pull requests between two dates: nothing chosen or loaded yet. */
const NO_RANGE = { from: null, to: null, loading: false, complete: false, error: null };

/**
 * Why a date range cannot be used, or null when it can.
 * @param {string} from first day, YYYY-MM-DD
 * @param {string} to last day, YYYY-MM-DD
 * @returns {string|null}
 */
export function prRangeError(from, to) {
  const valid = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d || '') && localDay(parseYmd(d)) === d; // rejects 2026-13-01, 2026-02-30
  if (!valid(from) || !valid(to)) return 'Choose a valid start and end date.';
  if (from > to) return 'The start date must be on or before the end date.';
  return null;
}

function mergeSettings(base, patch) {
  const out = { ...base, ...patch };
  out.thresholds = { ...base.thresholds, ...(patch?.thresholds || {}) };
  out.ui = { ...base.ui, ...(patch?.ui || {}) };
  return out;
}

let toastSeq = 1;

/** Names people know for the fields the app writes, for messages. */
const FIELD_LABEL = { title: 'Title', state: 'State', assignedTo: 'Assigned to', iterationPath: 'Sprint', remaining: 'Remaining Work', completed: 'Completed Work', original: 'Original Estimate', tags: 'Tags', history: 'Discussion' };

/** A comparable form of an app field value: people by account, tags as a list. */
function fieldKey(v) {
  if (v == null || v === '') return '';
  if (Array.isArray(v)) return v.join(';');
  if (typeof v === 'object') return String(v.uniqueName || v.name || '').toLowerCase();
  return String(v);
}

export class Store {
  constructor(bridge, { now = () => Date.now(), demoLatency } = {}) {
    this.bridge = bridge;
    this.now = now;
    this.demoLatency = demoLatency;
    this.listeners = new Set();
    this.client = null;
    this.demo = null;
    this.loadToken = 0;
    this.dataVersion = 0;
    this.cache = null;
    this.alertMemory = {};
    this.timerHandle = null;
    this.state = {
      ready: false,
      settings: { ...DEFAULT_SETTINGS },
      phase: 'welcome', // 'welcome' | 'connecting' | 'ready' | 'error'
      error: null,
      me: null,
      meta: null,
      iterations: [],
      members: [],
      sprintId: null,
      items: new Map(),
      histories: new Map(),
      prs: new Map(),
      // Progress of loading every pull request in the project (the "All" option).
      prHistory: { loading: false, complete: false, skip: 0, error: null }, prRange: { ...NO_RANGE },
      capacities: {},
      teamDaysOff: {},
      loading: { sprint: false, history: false, prs: false, planning: false },
      historyProgress: null,
      planningLoaded: false,
      lastSync: null,
      selection: new Set(),
      lastSelected: null,
      toasts: [],
      dialog: null,
      view: 'overview',
      filters: { text: '', people: [], types: [] },
      dragging: null,
    };
  }

  // ---- plumbing ----------------------------------------------------------------

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  emit() {
    if (this.pending) return;
    this.pending = true;
    queueMicrotask(() => {
      this.pending = false;
      this.listeners.forEach((fn) => fn());
    });
  }

  set(patch) {
    Object.assign(this.state, patch);
    this.emit();
  }

  touch() {
    this.dataVersion++;
    this.emit();
  }

  toast(text, { kind = 'ok', action = null, ttl = 5000 } = {}) {
    const id = toastSeq++;
    this.set({ toasts: [...this.state.toasts, { id, text, kind, action }] });
    if (ttl) setTimeout(() => this.dismissToast(id), action ? Math.max(ttl, 8000) : ttl)?.unref?.();
    return id;
  }

  dismissToast(id) {
    this.set({ toasts: this.state.toasts.filter((t) => t.id !== id) });
  }

  // ---- settings & connection ------------------------------------------------------

  async init() {
    let saved = {};
    try {
      await this.bridge.ready?.();
    } catch {
      /* treated as "no server" */
    }
    try {
      saved = (await this.bridge.getSettings()) || {};
    } catch {
      /* first run */
    }
    const settings = mergeSettings(DEFAULT_SETTINGS, saved);
    this.set({ settings, ready: true, view: settings.ui.view || 'overview' });
    if (settings.mode) await this.connect();
  }

  async saveSettings(patch) {
    const settings = mergeSettings(this.state.settings, patch);
    this.set({ settings });
    this.cache = null;
    try {
      const { hasPat, tokenSource, ...persist } = settings;
      void hasPat;
      void tokenSource;
      await this.bridge.saveSettings(persist);
    } catch (e) {
      this.toast(`Could not save settings: ${e.message}`, { kind: 'error' });
    }
    return settings;
  }

  async setPat(pat) {
    const res = await this.bridge.setPat(pat);
    this.set({ settings: { ...this.state.settings, hasPat: Boolean(res?.hasPat), tokenSource: res?.tokenSource || null } });
  }

  setUi(patch) {
    return this.saveSettings({ ui: patch });
  }

  setView(view) {
    this.set({ view, selection: new Set() });
    this.setUi({ view });
    if (view === 'sprints') this.loadPlanning();
  }

  makeClient(overrides = {}) {
    const s = { ...this.state.settings, ...overrides };
    if (s.mode === 'demo') {
      if (!this.demo) this.demo = createDemoBackend({ now: this.now(), latency: this.demoLatency || [40, 160] });
      return new AdoClient({ transport: this.demo.transport, orgUrl: DEMO_ORG, project: this.demo.project, team: this.demo.team });
    }
    return new AdoClient({ transport: (req) => this.bridge.adoRequest(req), orgUrl: s.orgUrl, project: s.project, team: s.team, apiVersion: s.apiVersion || '7.0' });
  }

  /** True when this session can reach Azure DevOps (desktop app, or the page served by the SprintPilot server). */
  get canConnect() {
    return Boolean(this.bridge.desktop || this.bridge.server);
  }

  get isDemo() {
    return this.state.settings.mode === 'demo';
  }

  async startDemo() {
    await this.saveSettings({ mode: 'demo' });
    await this.connect();
  }

  async disconnect() {
    this.stopAutoRefresh();
    this.demo = null;
    await this.saveSettings({ mode: null });
    this.set({ phase: 'welcome', meta: null, items: new Map(), histories: new Map(), prs: new Map(), prHistory: { loading: false, complete: false, skip: 0, error: null }, prRange: { ...NO_RANGE }, iterations: [], sprintId: null, planningLoaded: false, selection: new Set() });
    this.touch();
  }

  async connect() {
    this.set({ phase: 'connecting', error: null });
    try {
      const client = (this.client = this.makeClient());
      const quiet = (p, fallback) => p.catch(() => fallback);
      const [me, types, backlogConfig, teamSettings, fieldValues, iterations, members] = await Promise.all([
        quiet(client.connectionData(), null),
        client.workItemTypes(),
        quiet(client.backlogConfiguration(), null),
        quiet(client.teamSettings(), null),
        quiet(client.teamFieldValues(), null),
        client.iterations(),
        quiet(client.teamMembers(), []),
      ]);
      const meta = buildMeta({ types, backlogConfig, teamSettings, fieldValues, project: client.project });
      const today = localDay(this.now());
      const its = iterations.map(normalizeIteration).sort((a, b) => (a.start || '9999').localeCompare(b.start || '9999') || a.name.localeCompare(b.name));
      for (const it of its) if (it.start && it.finish) it.timeFrame = it.finish < today ? 'past' : it.start > today ? 'future' : 'current';
      const wanted = this.state.settings.ui.lastSprintId;
      const sprint = its.find((i) => i.id === wanted) || its.find((i) => i.timeFrame === 'current') || [...its].reverse().find((i) => i.timeFrame === 'past') || its[0] || null;
      const histories = new Map();
      if (!this.isDemo) {
        try {
          const cached = await this.bridge.cacheGet(this.cacheKey());
          for (const [id, h] of cached || []) histories.set(Number(id), h);
        } catch {
          /* no cache yet */
        }
      }
      this.set({
        phase: 'ready',
        me: me ? identity({ displayName: me.name, uniqueName: me.uniqueName, id: me.id }) : null,
        meta,
        iterations: its,
        members: members.map(identity).filter(Boolean).sort((a, b) => a.name.localeCompare(b.name)),
        sprintId: sprint?.id || null,
        items: new Map(),
        histories,
        prs: new Map(),
        prHistory: { loading: false, complete: false, skip: 0, error: null }, prRange: { ...NO_RANGE },
        capacities: {},
        teamDaysOff: {},
        planningLoaded: false,
        selection: new Set(),
      });
      this.touch();
      if (!its.length) {
        this.toast('This team has no sprints selected. Add iterations to the team in Azure DevOps project settings.', { kind: 'error', ttl: 0 });
        return;
      }
      await this.loadSprint();
      if (this.state.view === 'sprints') this.loadPlanning();
      this.startAutoRefresh();
    } catch (e) {
      this.set({ phase: 'error', error: e.message || String(e) });
    }
  }

  cacheKey() {
    const s = this.state.settings;
    return `history|${s.orgUrl}|${s.project}|${s.remainingAsTime ? 'r' : 'n'}`;
  }

  startAutoRefresh() {
    this.stopAutoRefresh();
    const minutes = Number(this.state.settings.refreshMinutes) || 0;
    if (!minutes || typeof setInterval === 'undefined') return;
    this.refreshHandle = setInterval(() => {
      if (this.state.phase === 'ready' && !this.state.dragging && !this.state.dialog) this.refresh({ silent: true });
    }, minutes * 60000);
    this.refreshHandle?.unref?.();
  }

  stopAutoRefresh() {
    if (this.refreshHandle) clearInterval(this.refreshHandle);
    this.refreshHandle = null;
  }

  // ---- reading -------------------------------------------------------------------

  get sprint() {
    return this.state.iterations.find((i) => i.id === this.state.sprintId) || null;
  }

  sprintByPath(path) {
    return this.state.iterations.find((i) => i.path === path) || null;
  }

  itemsIn(path) {
    const { items, meta } = this.state;
    const out = [];
    for (const it of items.values()) if (it.iterationPath === path && !meta.isHidden(it.type) && it.category !== 'Removed') out.push(it);
    return out.sort(byRank);
  }

  childrenOf(id) {
    const out = [];
    for (const it of this.state.items.values()) if (it.parentId === id) out.push(it);
    return out.sort(byRank);
  }

  /** Sprints shown in the planning view: the last finished one, the current one and what is ahead. */
  planningSprints() {
    const its = this.state.iterations;
    const past = its.filter((i) => i.timeFrame === 'past');
    const rest = its.filter((i) => i.timeFrame !== 'past').slice(0, 6);
    const list = this.state.settings.ui.showPastSprint && past.length ? [past[past.length - 1], ...rest] : rest;
    const sel = this.sprint;
    if (sel && !list.includes(sel)) list.unshift(sel);
    return list;
  }

  /** Everything the screens need about the selected sprint, computed once per data change. */
  view() {
    const st = this.state;
    const sprint = this.sprint;
    const stamp = `${this.dataVersion}|${st.sprintId}|${Math.floor(this.now() / 60000)}`;
    if (this.cache?.stamp === stamp) return this.cache.value;
    if (!sprint || !st.meta) return { sprint: null, items: [], entries: [], prs: [], allPrs: [], people: new Map(), health: null, burndown: null, burndownCount: null, historyReady: false };
    const items = this.itemsIn(sprint.path);
    const ids = new Set(items.map((i) => i.id));
    const daysOff = st.teamDaysOff[sprint.id] || [];
    const now = this.now();
    const withHistory = items.filter((i) => st.histories.has(i.id)).length;
    const historyReady = items.length === 0 || withHistory >= items.length * 0.9;
    const entries = entriesInRange(st.histories, sprint.start, sprint.finish, ids);
    const base = { sprint, items, histories: st.histories, meta: st.meta, daysOff, now };
    const burndown = buildBurndown({ ...base, mode: 'hours' });
    const burndownCount = buildBurndown({ ...base, mode: 'count' });
    // Pull requests count for the sprint when their author works in it, or when they are
    // linked to one of its items. `allPrs` keeps everything raised in the project in the
    // sprint's dates, for the "Everyone in the project" switch.
    const allPrs = this.sprintPrs(sprint, items);
    const people = this.sprintPeople(sprint, items, entries);
    for (const pr of allPrs) pr.inSprintTeam = pr.itemIds.length > 0 || Boolean(pr.author && people.has(pr.author.uniqueName));
    const prs = allPrs.filter((p) => p.inSprintTeam);
    const health = computeHealth({
      sprint, items, histories: st.histories, entries, prs,
      capacities: st.capacities[sprint.id] || [], teamDaysOff: daysOff, meta: st.meta, now,
      thresholds: st.settings.thresholds, muted: st.settings.mutedAlerts,
      burndown: historyReady ? burndown : null, burndownCount: historyReady ? burndownCount : null,
    });
    const prsByItem = new Map();
    for (const pr of prs) for (const id of pr.itemIds) {
      if (!prsByItem.has(id)) prsByItem.set(id, []);
      prsByItem.get(id).push(pr);
    }
    const value = { sprint, items, ids, entries, prs, allPrs, people, prsByItem, health, burndown, burndownCount, historyReady, daysOff };
    this.cache = { stamp, value };
    return value;
  }

  /** Who is working in this sprint: anyone who owns one of its items, logged time on one, or has capacity set for it. */
  sprintPeople(sprint, items, entries) {
    const people = new Map();
    const add = (u) => {
      if (u?.uniqueName && !people.has(u.uniqueName)) people.set(u.uniqueName, u);
    };
    for (const it of items) add(it.assignedTo);
    for (const e of entries) add(e.user);
    for (const c of this.state.capacities[sprint.id] || []) if (c.perDay > 0) add(c.member);
    return people;
  }

  sprintPrs(sprint, items) {
    const linked = new Map();
    for (const it of items) for (const ref of it.prRefs) {
      if (!linked.has(ref.id)) linked.set(ref.id, []);
      linked.get(ref.id).push(it.id);
    }
    const inRange = (iso) => {
      if (!iso || !sprint.start) return false;
      const d = localDay(iso);
      return d >= sprint.start && d <= sprint.finish;
    };
    const out = [];
    for (const pr of this.state.prs.values()) {
      const itemIds = linked.get(pr.id) || [];
      const inWindow = inRange(pr.created);
      if (inWindow || itemIds.length) out.push({ ...pr, itemIds, inWindow, closedInWindow: inRange(pr.closed) });
    }
    return out.sort((a, b) => (a.created < b.created ? 1 : -1));
  }

  // ---- loading -------------------------------------------------------------------

  async selectSprint(id) {
    if (id === this.state.sprintId) return;
    this.set({ sprintId: id, selection: new Set() });
    this.touch();
    this.setUi({ lastSprintId: id });
    await this.loadSprint();
  }

  stepSprint(delta) {
    const its = this.state.iterations;
    const i = its.findIndex((x) => x.id === this.state.sprintId);
    const next = its[i + delta];
    if (next) this.selectSprint(next.id);
  }

  refresh(opts) {
    return this.loadSprint(opts);
  }

  normalize(raw) {
    return normalizeItem(raw, this.state.meta, { orgUrl: this.client.orgUrl, project: this.client.project });
  }

  async loadSprint({ silent = false } = {}) {
    const sprint = this.sprint;
    if (!sprint || !this.client) return;
    const token = ++this.loadToken;
    const { meta } = this.state;
    this.set({ loading: { ...this.state.loading, sprint: !silent, planning: this.state.planningLoaded && !silent } });
    try {
      const planning = this.state.planningLoaded;
      const paths = planning ? [...new Set([sprint.path, ...this.planningSprints().map((s) => s.path)])] : [sprint.path];
      const [ids, backlogIds] = await Promise.all([this.client.sprintItemIds(paths, meta), planning ? this.client.backlogItemIds(meta) : []]);
      const raws = await this.client.workItems([...new Set([...ids, ...backlogIds])]);
      if (token !== this.loadToken) return;
      const refreshed = new Set(paths);
      if (planning) refreshed.add(meta.backlogPath);
      const items = new Map();
      for (const [id, it] of this.state.items) if (!refreshed.has(it.iterationPath)) items.set(id, it);
      for (const raw of raws) items.set(raw.id, this.normalize(raw));
      // Parents that live outside the loaded sprints, so tasks can still be grouped under them.
      const missing = [...new Set([...items.values()].map((i) => i.parentId).filter((p) => p && !items.has(p)))];
      if (missing.length) {
        try {
          for (const raw of await this.client.workItems(missing)) items.set(raw.id, this.normalize(raw));
        } catch {
          /* parents are a nicety */
        }
      }
      if (token !== this.loadToken) return;
      const selection = new Set([...this.state.selection].filter((id) => items.has(id)));
      this.set({ items, selection, lastSync: this.now(), loading: { ...this.state.loading, sprint: false, planning: false } });
      this.touch();
      await Promise.all([this.loadHistories(token), this.loadPrs(token), this.loadCapacity(token)]);
      if (token === this.loadToken) this.announceHealth();
    } catch (e) {
      if (token !== this.loadToken) return;
      this.set({ loading: { ...this.state.loading, sprint: false, planning: false } });
      this.toast(e.message || String(e), { kind: 'error', ttl: 9000 });
    }
  }

  async loadPlanning() {
    if (this.state.planningLoaded || !this.client) return;
    this.set({ planningLoaded: true });
    await this.loadSprint();
  }

  historyOptions() {
    const { meta, settings } = this.state;
    return { remainingAsTime: !!settings.remainingAsTime, isDone: (state) => meta.doneStates().includes(state) };
  }

  async loadHistories(token = this.loadToken, onlyIds = null) {
    const sprint = this.sprint;
    if (!sprint) return;
    const items = onlyIds ? onlyIds.map((id) => this.state.items.get(id)).filter(Boolean) : this.itemsIn(sprint.path);
    const stale = items.filter((it) => this.state.histories.get(it.id)?.rev !== it.rev);
    if (!stale.length) return;
    if (!onlyIds) this.set({ loading: { ...this.state.loading, history: true }, historyProgress: { done: 0, total: stale.length } });
    let done = 0;
    const opts = this.historyOptions();
    await pool(stale, 6, async (it) => {
      try {
        const { updates, complete } = await this.client.updates(it.id);
        if (token !== this.loadToken && !onlyIds) return;
        const parsed = parseUpdates(it.id, updates, opts);
        const histories = new Map(this.state.histories);
        // An incomplete history misses the newest updates; the Time view lists these items.
        histories.set(it.id, { rev: it.rev, complete, ...parsed });
        this.state.histories = histories;
      } catch {
        /* one item's history failing should not stop the rest */
      }
      done++;
      if (!onlyIds && (done % 8 === 0 || done === stale.length)) {
        this.state.historyProgress = { done, total: stale.length };
        this.touch();
      }
    });
    if (!onlyIds) this.set({ loading: { ...this.state.loading, history: false }, historyProgress: null });
    this.touch();
    if (!this.isDemo) {
      try {
        const keep = [...this.state.histories.entries()].slice(-1500);
        await this.bridge.cacheSet(this.cacheKey(), keep);
      } catch {
        /* cache is optional */
      }
    }
  }

  async loadPrs(token = this.loadToken) {
    const sprint = this.sprint;
    if (!sprint) return;
    this.set({ loading: { ...this.state.loading, prs: true } });
    try {
      const sinceDay = sprint.start ? addDays(sprint.start, -21) : addDays(localDay(this.now()), -60);
      const raws = await this.client.pullRequests(parseYmd(sinceDay).toISOString());
      if (token !== this.loadToken) return;
      const prs = new Map(this.state.prs);
      for (const raw of raws) prs.set(raw.pullRequestId, normalizePr(raw, this.client.orgUrl));
      const refs = new Map();
      for (const it of this.itemsIn(sprint.path)) for (const ref of it.prRefs) if (!prs.has(ref.id)) refs.set(ref.id, ref);
      if (refs.size) {
        const fetched = await pool([...refs.values()].slice(0, 150), 4, (ref) => this.client.pullRequest(ref));
        for (const r of fetched) if (r.ok && r.value?.pullRequestId) prs.set(r.value.pullRequestId, normalizePr(r.value, this.client.orgUrl));
      }
      if (token !== this.loadToken) return;
      this.set({ prs, loading: { ...this.state.loading, prs: false } });
      this.touch();
    } catch (e) {
      this.set({ loading: { ...this.state.loading, prs: false } });
      if (!this.prWarned) {
        this.prWarned = true;
        this.toast(`Pull requests could not be loaded: ${e.message}`, { kind: 'error', ttl: 9000 });
      }
    }
  }

  /**
   * Loads every pull request in the project, newest first, with no sprint or date limit.
   * Works in batches so a very large project does not arrive all at once: call again to
   * fetch the next batch of older ones. `reload` starts over.
   */
  async loadAllPrs({ reload = false, pageSize = 500, batch = 5000 } = {}) {
    let h = this.state.prHistory;
    if (h.loading || !this.client) return;
    if (reload) h = { loading: false, complete: false, skip: 0, error: null };
    if (h.complete) return;
    const client = this.client;
    let { skip } = h;
    const stopAt = skip + batch;
    let complete = false;
    this.set({ prHistory: { loading: true, complete: false, skip, error: null } });
    try {
      while (skip < stopAt) {
        const page = await client.pullRequestsPage(skip, pageSize);
        if (client !== this.client) return; // reconnected in the meantime
        if (!page.length) {
          complete = true;
          break;
        }
        const prs = new Map(this.state.prs);
        for (const raw of page) prs.set(raw.pullRequestId, normalizePr(raw, client.orgUrl));
        skip += page.length;
        this.set({ prs, prHistory: { loading: true, complete: false, skip, error: null } });
        this.touch();
      }
      this.set({ prHistory: { loading: false, complete, skip, error: null } });
    } catch (e) {
      this.set({ prHistory: { loading: false, complete: false, skip, error: e.message || String(e) } });
    }
    this.touch();
  }

  /** Every pull request loaded so far, newest first, with links to any loaded work items. */
  allTimePrs() {
    if (this.allPrCache?.version === this.dataVersion) return this.allPrCache.list;
    const linked = new Map();
    for (const it of this.state.items.values()) for (const ref of it.prRefs) {
      if (!linked.has(ref.id)) linked.set(ref.id, []);
      linked.get(ref.id).push(it.id);
    }
    const list = [...this.state.prs.values()]
      .map((pr) => ({ ...pr, itemIds: linked.get(pr.id) || [], inWindow: true, inSprintTeam: true, allTime: true }))
      .sort((a, b) => (a.created < b.created ? 1 : -1));
    this.allPrCache = { version: this.dataVersion, list };
    return list;
  }

  /**
   * Loads the pull requests created from `from` to `to` (both included, local
   * days, YYYY-MM-DD), with no sprint or people filter, and remembers the dates.
   * Progress and problems go to state.prRange.
   * @param {string} from first day
   * @param {string} to last day
   */
  async loadPrRange(from, to) {
    const error = prRangeError(from, to);
    if (error || !this.client) {
      this.set({ prRange: { ...NO_RANGE, from, to, error: error || 'Not connected.', invalid: Boolean(error) } });
      this.touch();
      return;
    }
    this.setUi({ prFrom: from, prTo: to });
    const client = this.client;
    const token = (this.prRangeToken = (this.prRangeToken || 0) + 1);
    this.set({ prRange: { from, to, loading: true, complete: false, error: null } });
    this.touch();
    try {
      // Local midnight at the start of `from` up to local midnight after `to`.
      const r = await client.pullRequestsCreatedBetween(parseYmd(from).toISOString(), parseYmd(addDays(to, 1)).toISOString());
      if (token !== this.prRangeToken || client !== this.client) return; // other dates chosen, or reconnected
      const prs = new Map(this.state.prs);
      for (const raw of r.prs) prs.set(raw.pullRequestId, normalizePr(raw, client.orgUrl));
      this.set({ prs, prRange: { from, to, loading: false, complete: r.complete, error: null } });
    } catch (e) {
      if (token !== this.prRangeToken) return;
      this.set({ prRange: { from, to, loading: false, complete: false, error: e.message || String(e) } });
    }
    this.touch();
  }

  /** Loaded pull requests created from `from` to `to` (local days, both included), newest first. */
  rangePrs(from, to) {
    if (prRangeError(from, to)) return [];
    return this.allTimePrs().filter((pr) => {
      const day = localDay(pr.created);
      return day >= from && day <= to;
    });
  }

  async loadCapacity(token = this.loadToken) {
    const sprint = this.sprint;
    if (!sprint) return;
    try {
      const [cap, off] = await Promise.all([this.client.capacities(sprint.id).catch(() => null), this.client.teamDaysOff(sprint.id).catch(() => null)]);
      if (token !== this.loadToken) return;
      const capacities = { ...this.state.capacities, [sprint.id]: normalizeCapacity(cap) };
      const teamDaysOff = { ...this.state.teamDaysOff, [sprint.id]: (off?.daysOff || []).map((d) => ({ start: adoDay(d.start), end: adoDay(d.end) })) };
      this.set({ capacities, teamDaysOff });
      this.touch();
    } catch {
      /* capacity is optional */
    }
  }

  announceHealth() {
    const sprint = this.sprint;
    const { health } = this.view();
    if (!sprint || !health || sprint.timeFrame !== 'current') return;
    const danger = health.alerts.filter((a) => a.level === 'danger');
    const prev = this.alertMemory[sprint.id];
    this.alertMemory[sprint.id] = { ids: new Set(danger.map((a) => a.id)), status: health.status };
    if (!this.state.settings.notifications) return;
    try {
      if (!prev) {
        if (danger.length) this.bridge.notify({ title: `${sprint.name} is in danger`, body: danger.map((a) => a.title).join('\n') });
        return;
      }
      const fresh = danger.filter((a) => !prev.ids.has(a.id));
      if (fresh.length) this.bridge.notify({ title: `${sprint.name}: ${plural(fresh.length, 'new danger alert')}`, body: fresh.map((a) => a.title).join('\n') });
      else if (prev.status !== 'good' && health.status === 'good') this.bridge.notify({ title: `${sprint.name} is running smoothly again`, body: 'No danger alerts and nothing that needs attention.' });
    } catch {
      /* notifications are best-effort */
    }
  }

  // ---- selection -----------------------------------------------------------------

  select(id, { additive = false, range = false, ordered = null } = {}) {
    let selection = new Set(this.state.selection);
    if (range && this.state.lastSelected != null && ordered) {
      const a = ordered.indexOf(this.state.lastSelected);
      const b = ordered.indexOf(id);
      if (a >= 0 && b >= 0) for (let i = Math.min(a, b); i <= Math.max(a, b); i++) selection.add(ordered[i]);
      else selection.add(id);
    } else if (additive) {
      if (selection.has(id)) selection.delete(id);
      else selection.add(id);
    } else {
      selection = new Set([id]);
    }
    this.set({ selection, lastSelected: id });
  }

  selectMany(ids, on = true) {
    const selection = new Set(this.state.selection);
    ids.forEach((id) => (on ? selection.add(id) : selection.delete(id)));
    this.set({ selection });
  }

  clearSelection() {
    if (this.state.selection.size) this.set({ selection: new Set(), lastSelected: null });
  }

  // ---- writing -------------------------------------------------------------------

  /**
   * changes: [{ id, fields }] where fields uses app names
   * (state, iterationPath, assignedTo, remaining, completed, original, title).
   * Applies optimistically, sends to Azure DevOps, rolls back what fails.
   */
  async applyChanges(changes, { label = 'Updated', undoable = true } = {}) {
    const { meta } = this.state;
    changes = changes.filter((c) => this.state.items.has(c.id) && Object.keys(c.fields).length);
    if (!changes.length) return { ok: 0, failed: 0 };
    const before = new Map();
    const items = new Map(this.state.items);
    for (const c of changes) {
      const it = items.get(c.id);
      const snap = {};
      for (const k of Object.keys(c.fields)) snap[k] = it[k];
      before.set(c.id, { item: it, snap });
      const next = { ...it, ...c.fields };
      next.category = meta.categoryOf(next.type, next.state);
      items.set(c.id, next);
    }
    this.set({ items });
    this.touch();

    const toAdo = (fields) => {
      const out = {};
      for (const [k, v] of Object.entries(fields)) {
        const ref = WRITE_FIELDS[k];
        if (!ref) continue;
        if (k === 'assignedTo') out[ref] = v ? v.uniqueName || v.name : '';
        else if (k === 'tags') out[ref] = (v || []).join('; ');
        else out[ref] = v;
      }
      return out;
    };
    const results = await pool(changes, 6, (c) => this.sendChange(c.id, toAdo(c.fields), before.get(c.id)));
    const next = new Map(this.state.items);
    const okChanges = [];
    const errors = [];
    results.forEach((r, i) => {
      const c = changes[i];
      if (r.ok && r.value?.id) {
        next.set(c.id, this.normalize(r.value));
        okChanges.push(c);
      } else if (r.ok) {
        okChanges.push(c);
      } else {
        // Show what Azure DevOps has now when it was read during the attempt, else what was shown before.
        next.set(c.id, r.error?.fresh || before.get(c.id).item);
        errors.push({ id: c.id, message: r.error?.message || 'Update failed' });
      }
    });
    this.set({ items: next, lastSync: this.now() });
    this.touch();
    if (okChanges.length) {
      const undo = undoable
        ? { label: 'Undo', run: () => this.applyChanges(okChanges.map((c) => ({ id: c.id, fields: before.get(c.id).snap })), { label: 'Change undone', undoable: false }) }
        : null;
      this.toast(typeof label === 'function' ? label(okChanges.length) : label, { action: undo });
      this.loadHistories(this.loadToken, okChanges.map((c) => c.id));
    }
    if (errors.length) {
      const first = errors[0];
      this.toast(`${errors.length === 1 ? `#${first.id} was not updated` : `${errors.length} items were not updated`}: ${first.message}`, { kind: 'error', ttl: 10000 });
    }
    return { ok: okChanges.length, failed: errors.length, errors };
  }

  /**
   * Sends one item's change only if nobody else changed the same fields since
   * this app read it. The write carries the revision this app saw, so Azure
   * DevOps refuses it if the item changed in the meantime. The item is then read
   * again: if the other change touched different fields, the write is repeated
   * on the new revision; if it touched the same fields, theirs is kept.
   * @param {number} id work item id
   * @param {object} adoFields fields by Azure DevOps reference name
   * @param {{item: object, snap: object}} seen the item as shown, and the values of the changed fields
   * @returns {Promise<object>} the updated work item
   * @throws {Error} with `fresh` set to the current item when someone else changed the same fields
   */
  async sendChange(id, adoFields, seen) {
    try {
      return await this.client.updateWorkItem(id, adoFields, seen.item.rev);
    } catch (e) {
      // Azure DevOps does not document the status of a failed revision test, so
      // read the item instead of trusting a status code: a newer revision means a conflict.
      let raw = null;
      try {
        [raw] = await this.client.workItems([id]);
      } catch {
        /* the original error is the useful one */
      }
      if (!raw) throw e;
      const fresh = this.normalize(raw);
      if (fresh.rev === seen.item.rev) throw e;
      const theirs = Object.keys(seen.snap).filter((k) => fieldKey(fresh[k]) !== fieldKey(seen.snap[k]));
      if (theirs.length) {
        throw Object.assign(new Error(`it was changed by someone else (${theirs.map((k) => FIELD_LABEL[k] || k).join(', ')}). Their change was kept and is shown now.`), { fresh });
      }
      return this.client.updateWorkItem(id, adoFields, fresh.rev);
    }
  }

  /** Children that should travel with a parent when it changes sprint. */
  withOpenChildren(ids) {
    const all = new Set(ids);
    if (!this.state.settings.ui.includeChildren) return all;
    for (const id of ids) {
      const parent = this.state.items.get(id);
      if (!parent) continue;
      for (const child of this.childrenOf(id)) {
        if (child.iterationPath === parent.iterationPath && child.category !== 'Completed' && child.category !== 'Removed') all.add(child.id);
      }
    }
    return all;
  }

  moveToSprint(ids, path) {
    const target = this.sprintByPath(path);
    const name = target ? target.name : 'the backlog';
    const all = this.withOpenChildren(ids);
    const changes = [...all].filter((id) => this.state.items.get(id)?.iterationPath !== path).map((id) => ({ id, fields: { iterationPath: path } }));
    if (!changes.length) return Promise.resolve({ ok: 0, failed: 0 });
    this.clearSelection();
    return this.applyChanges(changes, { label: (n) => `Moved ${plural(n, 'item')} to ${name}` });
  }

  /** Move items to a board column. stateName picks a specific state when a column has several. */
  setCategory(ids, category, stateName = null) {
    const { meta, items } = this.state;
    const changes = [];
    let skipped = 0;
    for (const id of ids) {
      const it = items.get(id);
      if (!it) continue;
      const options = meta.statesIn(it.type, category);
      const state = stateName && options.includes(stateName) ? stateName : options[0];
      if (!state) skipped++;
      else if (state !== it.state) changes.push({ id, fields: { state } });
    }
    if (skipped && !changes.length) this.toast(`${plural(skipped, 'item')} cannot go to that column: the work item type has no matching state.`, { kind: 'error' });
    return this.applyChanges(changes, { label: (n) => `${plural(n, 'item')} moved to ${stateName || changes[0]?.fields.state}` });
  }

  setState(ids, state) {
    const { meta, items } = this.state;
    const changes = ids.filter((id) => {
      const it = items.get(id);
      return it && it.state !== state && meta.types[it.type]?.states.some((s) => s.name === state);
    }).map((id) => ({ id, fields: { state } }));
    if (!changes.length) {
      this.toast(`None of the selected items can be set to ${state}.`, { kind: 'error' });
      return Promise.resolve({ ok: 0, failed: 0 });
    }
    return this.applyChanges(changes, { label: (n) => `${plural(n, 'item')} set to ${state}` });
  }

  assign(ids, member) {
    const changes = ids.filter((id) => (this.state.items.get(id)?.assignedTo?.uniqueName || null) !== (member?.uniqueName || null)).map((id) => ({ id, fields: { assignedTo: member || null } }));
    return this.applyChanges(changes, { label: (n) => (member ? `${plural(n, 'item')} assigned to ${member.name}` : `${plural(n, 'item')} unassigned`) });
  }

  updateItem(id, fields, label = 'Saved') {
    return this.applyChanges([{ id, fields }], { label });
  }

  /** Logs time against a work item. Returns true when it was saved. */
  async logTime({ id, hours, day, note = '', reduceRemaining = this.state.settings.ui.reduceRemaining, quiet = false }) {
    const { meta } = this.state;
    hours = round2(hours);
    if (!hours || !Number.isFinite(hours)) return false;
    day = day || localDay(this.now());
    // level 0: Completed Work + Remaining Work + comment; 1: Remaining Work + comment; 2: comment only.
    // If Azure DevOps rejects a field (the type does not have it, or a rule blocks it) step down a level,
    // so the time is always recorded.
    const attempt = async (level) => {
      const raw = (await this.client.workItems([id]))[0];
      if (!raw) throw new Error(`Work item #${id} was not found.`);
      const fresh = this.normalize(raw);
      const fields = { [F.history]: timeLogComment(hours, day, note) };
      if (level === 0 && meta.hasField(fresh.type, F.completed)) fields[F.completed] = round2(Math.max(0, (fresh.completed || 0) + hours));
      if (level <= 1 && reduceRemaining && meta.hasField(fresh.type, F.remaining) && fresh.remaining != null && fresh.category !== 'Completed') fields[F.remaining] = round2(Math.max(0, fresh.remaining - hours));
      return this.client.updateWorkItem(id, fields, fresh.rev);
    };
    let saved;
    try {
      let level = 0;
      let retried = false;
      for (;;) {
        try {
          saved = await attempt(level);
          break;
        } catch (e) {
          if ((e.status === 412 || e.status === 409) && !retried) retried = true; // someone else just edited it: read again
          else if (e.status === 400 && level < 2) level++;
          else throw e;
        }
      }
    } catch (e) {
      this.toast(`Time was not logged on #${id}: ${e.message}`, { kind: 'error', ttl: 10000 });
      return false;
    }
    const items = new Map(this.state.items);
    if (saved?.id) items.set(id, this.normalize(saved));
    this.set({ items, lastSync: this.now() });
    this.touch();
    await this.loadHistories(this.loadToken, [id]);
    if (!quiet) {
      const undo = hours > 0 ? { label: 'Undo', run: () => this.logTime({ id, hours: -hours, day, note: 'correction', reduceRemaining, quiet: true }).then((ok) => ok && this.toast(`Removed ${fmtHours(hours)} from #${id}`)) } : null;
      this.toast(`Logged ${fmtHours(hours)} on #${id} for ${day === localDay(this.now()) ? 'today' : day}`, { action: undo });
    }
    return true;
  }

  // ---- timer ---------------------------------------------------------------------

  startTimer(id) {
    this.saveSettings({ timer: { id, startedAt: this.now() } });
    this.toast(`Timer started on #${id}`);
  }

  stopTimer({ discard = false } = {}) {
    const t = this.state.settings.timer;
    if (!t) return;
    this.saveSettings({ timer: null });
    if (discard) return;
    const hours = Math.max(0.25, Math.ceil(((this.now() - t.startedAt) / 3600000) * 4) / 4);
    this.set({ dialog: { type: 'log', itemId: t.id, hours, fromTimer: true } });
  }

  openDialog(dialog) {
    this.set({ dialog });
  }

  closeDialog() {
    this.set({ dialog: null });
  }

  muteAlert(kind, on = true) {
    const set = new Set(this.state.settings.mutedAlerts);
    if (on) set.add(kind);
    else set.delete(kind);
    return this.saveSettings({ mutedAlerts: [...set] });
  }
}
