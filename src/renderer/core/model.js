// Turns raw Azure DevOps payloads into the plain objects the app works with.
import { adoDay, dowIndex, DEFAULT_WORKING_DAYS } from './util.js';

export const F = {
  title: 'System.Title',
  state: 'System.State',
  type: 'System.WorkItemType',
  assigned: 'System.AssignedTo',
  iteration: 'System.IterationPath',
  area: 'System.AreaPath',
  remaining: 'Microsoft.VSTS.Scheduling.RemainingWork',
  completed: 'Microsoft.VSTS.Scheduling.CompletedWork',
  original: 'Microsoft.VSTS.Scheduling.OriginalEstimate',
  effort: 'Microsoft.VSTS.Scheduling.Effort',
  storyPoints: 'Microsoft.VSTS.Scheduling.StoryPoints',
  size: 'Microsoft.VSTS.Scheduling.Size',
  priority: 'Microsoft.VSTS.Common.Priority',
  backlogPriority: 'Microsoft.VSTS.Common.BacklogPriority',
  stackRank: 'Microsoft.VSTS.Common.StackRank',
  tags: 'System.Tags',
  changed: 'System.ChangedDate',
  created: 'System.CreatedDate',
  stateChanged: 'Microsoft.VSTS.Common.StateChangeDate',
  parent: 'System.Parent',
  blocked: 'Microsoft.VSTS.CMMI.Blocked',
  history: 'System.History',
  description: 'System.Description',
  rev: 'System.Rev',
};

/** App field name → ADO reference name, for writes. */
export const WRITE_FIELDS = {
  title: F.title,
  state: F.state,
  assignedTo: F.assigned,
  iterationPath: F.iteration,
  remaining: F.remaining,
  completed: F.completed,
  original: F.original,
  history: F.history,
  tags: F.tags,
};

export const CATEGORIES = ['Proposed', 'InProgress', 'Resolved', 'Completed'];
export const CATEGORY_LABEL = {
  Proposed: 'To do',
  InProgress: 'In progress',
  Resolved: 'In review',
  Completed: 'Done',
  Removed: 'Removed',
};

const TEST_TYPES = new Set([
  'Test Case', 'Test Plan', 'Test Suite', 'Shared Steps', 'Shared Parameter',
  'Code Review Request', 'Code Review Response', 'Feedback Request', 'Feedback Response',
]);

export function identity(v) {
  if (!v) return null;
  if (typeof v === 'string') {
    const m = v.match(/^(.*?)\s*<(.+)>$/);
    if (m) return { name: m[1].trim(), uniqueName: m[2].trim().toLowerCase(), id: null };
    return { name: v, uniqueName: v.toLowerCase(), id: null };
  }
  let name = v.displayName || v.name || v.providerDisplayName || v.uniqueName || 'Unknown';
  let uniqueName = v.uniqueName || '';
  const m = String(name).match(/^(.*?)\s*<(.+)>$/);
  if (m) {
    name = m[1].trim();
    uniqueName = uniqueName || m[2].trim();
  }
  return { name, uniqueName: String(uniqueName || name).toLowerCase(), id: v.id || null };
}

function guessCategory(state) {
  const s = String(state || '').toLowerCase();
  if (/removed|cut|cancel/.test(s)) return 'Removed';
  if (/done|closed|complete/.test(s)) return 'Completed';
  if (/resolved|review|test|verify|qa/.test(s)) return 'Resolved';
  if (/progress|active|committed|doing|develop/.test(s)) return 'InProgress';
  return 'Proposed';
}

export function buildMeta({ types = [], backlogConfig = null, teamSettings = null, fieldValues = null, project = '' }) {
  const names = (lvl) => (lvl?.workItemTypes || []).map((t) => t.name);
  const taskTypes = new Set(names(backlogConfig?.taskBacklog));
  const requirementTypes = new Set(names(backlogConfig?.requirementBacklog));
  const portfolioTypes = new Set((backlogConfig?.portfolioBacklogs || []).flatMap(names));
  if (!backlogConfig) {
    taskTypes.add('Task');
    ['Epic', 'Feature'].forEach((t) => portfolioTypes.add(t));
  }
  const mapped = {};
  for (const m of backlogConfig?.workItemTypeMappedStates || []) mapped[m.workItemTypeName] = m.states || {};

  const typeMap = {};
  for (const t of types) {
    if (t.isDisabled) continue;
    const states = (t.states || []).map((s) => ({
      name: s.name,
      category: s.category || mapped[t.name]?.[s.name] || guessCategory(s.name),
    }));
    typeMap[t.name] = {
      name: t.name,
      color: t.color ? `#${String(t.color).replace(/^#/, '').slice(-6)}` : '#8592A6',
      states,
      fields: new Set((t.fields || []).map((f) => f.referenceName)),
      fieldsKnown: (t.fields || []).length > 0,
      level: taskTypes.has(t.name) ? 'task' : portfolioTypes.has(t.name) ? 'portfolio' : requirementTypes.has(t.name) ? 'requirement' : 'other',
    };
  }

  const workingDays = new Set((teamSettings?.workingDays || []).map(dowIndex).filter((i) => i >= 0));
  let backlogPath = teamSettings?.backlogIteration?.path ?? '';
  backlogPath = String(backlogPath).replace(/^\\+/, '');
  if (!backlogPath) backlogPath = project;
  else if (backlogPath !== project && !backlogPath.startsWith(`${project}\\`)) backlogPath = `${project}\\${backlogPath}`;

  const areas = fieldValues?.field?.referenceName === 'System.AreaPath' ? fieldValues.values || [] : [];
  const allFields = new Set();
  Object.values(typeMap).forEach((t) => t.fields.forEach((f) => allFields.add(f)));

  const meta = {
    types: typeMap,
    taskTypes,
    portfolioTypes,
    workingDays: workingDays.size ? workingDays : DEFAULT_WORKING_DAYS,
    backlogPath,
    areas,
    bugsBehavior: backlogConfig?.bugsBehavior || teamSettings?.bugsBehavior || 'asRequirements',
    rankField: allFields.has(F.backlogPriority) ? F.backlogPriority : allFields.has(F.stackRank) ? F.stackRank : null,

    categoryOf(type, state) {
      const found = typeMap[type]?.states.find((s) => s.name === state);
      return found?.category || mapped[type]?.[state] || guessCategory(state);
    },
    statesIn(type, category) {
      return (typeMap[type]?.states || []).filter((s) => s.category === category).map((s) => s.name);
    },
    /** True when the type has the field, or when we could not read the type's field list. */
    hasField(type, ref) {
      const t = typeMap[type];
      if (!t || !t.fieldsKnown) return ref !== F.completed || type === 'Task';
      return t.fields.has(ref);
    },
    isTask: (type) => taskTypes.has(type),
    isHidden: (type) => TEST_TYPES.has(type) || portfolioTypes.has(type),
    color: (type) => typeMap[type]?.color || '#8592A6',
    removedStates() {
      const set = new Set(['Removed']);
      Object.values(typeMap).forEach((t) => t.states.forEach((s) => s.category === 'Removed' && set.add(s.name)));
      return [...set];
    },
    doneStates() {
      const set = new Set();
      Object.values(typeMap).forEach((t) => t.states.forEach((s) => s.category === 'Completed' && set.add(s.name)));
      if (!set.size) ['Done', 'Closed'].forEach((s) => set.add(s));
      return [...set];
    },
  };
  return meta;
}

const idFromUrl = (url) => {
  const m = String(url || '').match(/\/(\d+)\s*$/);
  return m ? Number(m[1]) : null;
};

export function parsePrLink(url) {
  const m = String(url || '').match(/PullRequestId\/(.+)$/i);
  if (!m) return null;
  const parts = decodeURIComponent(m[1]).split('/');
  if (parts.length < 3) return null;
  return { projectId: parts[0], repoId: parts[1], id: Number(parts[2]) };
}

export function normalizeItem(raw, meta, { orgUrl = '', project = '' } = {}) {
  const f = raw.fields || {};
  const type = f[F.type] || 'Unknown';
  const state = f[F.state] || '';
  let parentId = f[F.parent] ?? null;
  const childIds = [];
  const prRefs = [];
  let commitCount = 0;
  for (const r of raw.relations || []) {
    if (r.rel === 'System.LinkTypes.Hierarchy-Reverse') parentId = parentId ?? idFromUrl(r.url);
    else if (r.rel === 'System.LinkTypes.Hierarchy-Forward') {
      const id = idFromUrl(r.url);
      if (id) childIds.push(id);
    } else if (r.rel === 'ArtifactLink') {
      const pr = parsePrLink(r.url);
      if (pr) prRefs.push(pr);
      else if (/\/Git\/Commit\//i.test(r.url || '')) commitCount++;
    }
  }
  const tags = String(f[F.tags] || '').split(';').map((t) => t.trim()).filter(Boolean);
  const num = (v) => (v == null || v === '' ? null : Number(v));
  const teamProject = f['System.TeamProject'] || project;
  return {
    id: raw.id,
    rev: raw.rev ?? f[F.rev] ?? 0,
    type,
    title: f[F.title] || '(untitled)',
    state,
    category: meta.categoryOf(type, state),
    assignedTo: identity(f[F.assigned]),
    iterationPath: f[F.iteration] || '',
    areaPath: f[F.area] || '',
    remaining: num(f[F.remaining]),
    completed: num(f[F.completed]),
    original: num(f[F.original]),
    effort: num(f[F.effort] ?? f[F.storyPoints] ?? f[F.size]),
    priority: num(f[F.priority]),
    rank: num(f[F.backlogPriority] ?? f[F.stackRank]),
    tags,
    blocked: f[F.blocked] === 'Yes' || tags.some((t) => /block/i.test(t)),
    changedDate: f[F.changed] || null,
    createdDate: f[F.created] || null,
    stateChangedDate: f[F.stateChanged] || null,
    description: f[F.description] || '',
    parentId: parentId ?? null,
    childIds,
    prRefs,
    commitCount,
    isTask: meta.isTask(type),
    webUrl: `${orgUrl}/${encodeURIComponent(teamProject)}/_workitems/edit/${raw.id}`,
  };
}

export function normalizeIteration(raw) {
  const a = raw.attributes || {};
  return {
    id: raw.id,
    name: raw.name,
    path: raw.path,
    start: adoDay(a.startDate),
    finish: adoDay(a.finishDate),
    timeFrame: a.timeFrame || 'future',
  };
}

export function normalizePr(raw, orgUrl = '') {
  const repo = raw.repository || {};
  const projectName = repo.project?.name || '';
  const reviewers = (raw.reviewers || [])
    .filter((r) => !r.isContainer)
    .map((r) => ({ ...identity(r), vote: r.vote || 0, required: !!r.isRequired }));
  const branch = (ref) => String(ref || '').replace(/^refs\/heads\//, '');
  return {
    id: raw.pullRequestId,
    title: raw.title || '',
    status: raw.status || 'active',
    isDraft: !!raw.isDraft,
    author: identity(raw.createdBy),
    created: raw.creationDate || null,
    closed: raw.closedDate || null,
    source: branch(raw.sourceRefName),
    target: branch(raw.targetRefName),
    repo: repo.name || '',
    repoId: repo.id || '',
    projectId: repo.project?.id || '',
    project: projectName,
    reviewers,
    approvals: reviewers.filter((r) => r.vote >= 5).length,
    rejections: reviewers.filter((r) => r.vote < 0).length,
    webUrl: projectName && repo.name
      ? `${orgUrl}/${encodeURIComponent(projectName)}/_git/${encodeURIComponent(repo.name)}/pullrequest/${raw.pullRequestId}`
      : '',
  };
}

export function normalizeCapacity(raw) {
  const list = Array.isArray(raw) ? raw : raw?.value || raw?.teamMembers || [];
  return list.map((c) => ({
    member: identity(c.teamMember),
    perDay: (c.activities || []).reduce((t, a) => t + (Number(a.capacityPerDay) || 0), 0),
    daysOff: (c.daysOff || []).map((d) => ({ start: adoDay(d.start), end: adoDay(d.end) })),
  }));
}

export const sameUser = (a, b) => !!a && !!b && a.uniqueName === b.uniqueName;

export const byRank = (a, b) => (a.rank ?? 1e15) - (b.rank ?? 1e15) || a.id - b.id;
