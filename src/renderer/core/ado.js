// Azure DevOps REST client. It only builds URLs and reads responses; the actual
// HTTP call is made by a `transport` function so the same client runs against
// the real service (through the desktop app's main process) or the demo backend.
import { F } from './model.js';

export class AdoError extends Error {
  constructor(message, status, code) {
    super(message);
    this.name = 'AdoError';
    this.status = status;
    this.code = code;
  }
}

const enc = encodeURIComponent;
const wiqlStr = (s) => `'${String(s).replace(/'/g, "''")}'`;

function explain(status, body) {
  let msg = '';
  try {
    const j = JSON.parse(body);
    msg = j.message || j.Message || j.value?.Message || '';
  } catch {
    /* not JSON */
  }
  if (status === 401 || status === 203) return 'Azure DevOps rejected the sign-in. Check that the access token is valid, not expired, and created for this organization.';
  if (status === 403) return msg || 'The access token does not have permission for this. It needs Work Items (read & write), Code (read) and Project and Team (read).';
  if (status === 404) return msg || 'Azure DevOps could not find that. Check the organization URL, project and team names.';
  if (status === 0) return msg || 'Could not reach Azure DevOps. Check your network connection or VPN.';
  return msg || `Azure DevOps returned an error (HTTP ${status}).`;
}

export class AdoClient {
  constructor({ transport, orgUrl, project = '', team = '', apiVersion = '7.0' }) {
    this.transport = transport;
    this.orgUrl = String(orgUrl || '').replace(/\/+$/, '');
    this.project = project;
    this.team = team;
    this.apiVersion = apiVersion;
  }

  url(scope, path, query = {}, { preview = false } = {}) {
    let base = this.orgUrl;
    if (scope === 'project' || scope === 'team') base += `/${enc(this.project)}`;
    if (scope === 'team') base += `/${enc(this.team)}`;
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(query)) if (v != null && v !== '') q.set(k, String(v));
    q.set('api-version', preview ? `${this.apiVersion}-preview` : this.apiVersion);
    return `${base}${path}?${q.toString().replace(/%24/g, '$')}`;
  }

  async send(method, url, body, contentType) {
    let res;
    try {
      res = await this.transport({ method, url, body: body == null ? undefined : JSON.stringify(body), contentType });
    } catch (e) {
      throw new AdoError(explain(0, JSON.stringify({ message: e?.message })), 0);
    }
    const text = res.body || '';
    const looksHtml = /^\s*</.test(text);
    if (res.status < 200 || res.status >= 300 || res.status === 203 || looksHtml) {
      throw new AdoError(explain(looksHtml && res.status < 400 ? 203 : res.status, text), res.status);
    }
    if (!text) return null;
    try {
      return JSON.parse(text);
    } catch {
      throw new AdoError('Azure DevOps sent a response this app could not read.', res.status);
    }
  }

  get(scope, path, query, opts) {
    return this.send('GET', this.url(scope, path, query, opts));
  }

  post(scope, path, body, query, opts) {
    return this.send('POST', this.url(scope, path, query, opts), body, 'application/json');
  }

  // ---- identity, projects, teams -------------------------------------------------

  async connectionData() {
    const d = await this.get('org', '/_apis/connectionData', {}, { preview: true });
    const u = d?.authenticatedUser || {};
    return {
      id: u.id || null,
      name: u.customDisplayName || u.providerDisplayName || u.displayName || 'You',
      uniqueName: String(u.properties?.Account?.$value || u.uniqueName || u.providerDisplayName || '').toLowerCase(),
    };
  }

  async projects() {
    const d = await this.get('org', '/_apis/projects', { $top: 500, stateFilter: 'wellFormed' });
    return (d?.value || []).map((p) => ({ id: p.id, name: p.name })).sort((a, b) => a.name.localeCompare(b.name));
  }

  async teams(project = this.project) {
    const d = await this.get('org', `/_apis/projects/${enc(project)}/teams`, { $top: 500 });
    return (d?.value || []).map((t) => ({ id: t.id, name: t.name })).sort((a, b) => a.name.localeCompare(b.name));
  }

  async teamMembers() {
    const d = await this.get('org', `/_apis/projects/${enc(this.project)}/teams/${enc(this.team)}/members`, { $top: 300 });
    return (d?.value || []).map((m) => m.identity || m).filter((m) => m && !m.isContainer);
  }

  // ---- process and team configuration -------------------------------------------

  async workItemTypes() {
    const d = await this.get('project', '/_apis/wit/workitemtypes');
    return d?.value || [];
  }

  backlogConfiguration() {
    return this.get('team', '/_apis/work/backlogconfiguration');
  }

  teamSettings() {
    return this.get('team', '/_apis/work/teamsettings');
  }

  teamFieldValues() {
    return this.get('team', '/_apis/work/teamsettings/teamfieldvalues');
  }

  async iterations() {
    const d = await this.get('team', '/_apis/work/teamsettings/iterations');
    return d?.value || [];
  }

  capacities(iterationId) {
    return this.get('team', `/_apis/work/teamsettings/iterations/${enc(iterationId)}/capacities`);
  }

  teamDaysOff(iterationId) {
    return this.get('team', `/_apis/work/teamsettings/iterations/${enc(iterationId)}/teamdaysoff`);
  }

  // ---- work items ----------------------------------------------------------------

  async wiql(query, top) {
    const d = await this.post('team', '/_apis/wit/wiql', { query }, { $top: top });
    return (d?.workItems || []).map((w) => w.id);
  }

  /** Builds the WHERE clause shared by sprint and backlog queries. */
  baseClauses(meta) {
    const clauses = ['[System.TeamProject] = @project'];
    const removed = meta.removedStates();
    if (removed.length) clauses.push(`[System.State] NOT IN (${removed.map(wiqlStr).join(', ')})`);
    if (meta.areas.length) {
      const parts = meta.areas.map((a) => `[System.AreaPath] ${a.includeChildren ? 'UNDER' : '='} ${wiqlStr(a.value)}`);
      clauses.push(`(${parts.join(' OR ')})`);
    }
    return clauses;
  }

  async sprintItemIds(paths, meta) {
    if (!paths.length) return [];
    const clauses = this.baseClauses(meta);
    clauses.push(`[System.IterationPath] IN (${paths.map(wiqlStr).join(', ')})`);
    return this.wiql(`SELECT [System.Id] FROM WorkItems WHERE ${clauses.join(' AND ')}`);
  }

  async backlogItemIds(meta, top = 300) {
    const clauses = this.baseClauses(meta);
    clauses.push(`[System.IterationPath] = ${wiqlStr(meta.backlogPath)}`);
    const done = meta.doneStates();
    if (done.length) clauses.push(`[System.State] NOT IN (${done.map(wiqlStr).join(', ')})`);
    const skip = [...meta.taskTypes, ...meta.portfolioTypes];
    if (skip.length) clauses.push(`[System.WorkItemType] NOT IN (${skip.map(wiqlStr).join(', ')})`);
    const order = meta.rankField ? ` ORDER BY [${meta.rankField}] ASC, [System.Id] ASC` : '';
    return this.wiql(`SELECT [System.Id] FROM WorkItems WHERE ${clauses.join(' AND ')}${order}`, top);
  }

  async workItems(ids) {
    const out = [];
    for (let i = 0; i < ids.length; i += 200) {
      const chunk = ids.slice(i, i + 200);
      const d = await this.post('project', '/_apis/wit/workitemsbatch', { ids: chunk, $expand: 'Relations', errorPolicy: 'Omit' });
      for (const w of d?.value || []) if (w) out.push(w);
    }
    return out;
  }

  /** fields: { 'System.State': 'Done', ... }. A null value clears the field. */
  updateWorkItem(id, fields, rev) {
    const ops = [];
    if (rev != null) ops.push({ op: 'test', path: '/rev', value: rev });
    for (const [ref, value] of Object.entries(fields)) {
      if (value === null && ref !== F.assigned) ops.push({ op: 'remove', path: `/fields/${ref}` });
      else ops.push({ op: 'add', path: `/fields/${ref}`, value: value === null ? '' : value });
    }
    return this.send('PATCH', this.url('project', `/_apis/wit/workitems/${id}`, { $expand: 'Relations' }), ops, 'application/json-patch+json');
  }

  /**
   * A work item's update history, oldest first, read 200 at a time up to `cap`.
   * @param {number} id work item id
   * @param {number} [cap=2000] most updates to read; bounds the requests per item
   * @returns {Promise<{updates: object[], complete: boolean}>} complete is false when
   *   the item has more updates than `cap`, so the newest ones were not read
   */
  async updates(id, cap = 2000) {
    const PAGE = 200;
    const out = [];
    for (let skip = 0; skip < cap; skip += PAGE) {
      const d = await this.get('project', `/_apis/wit/workItems/${id}/updates`, { $top: PAGE, $skip: skip });
      const page = d?.value || [];
      out.push(...page);
      if (page.length < PAGE) return { updates: out, complete: true };
    }
    return { updates: out, complete: false };
  }

  // ---- pull requests -------------------------------------------------------------

  /** Pull requests in the project created on or after `since` (ISO), newest first. */
  async pullRequests(since, cap = 1500) {
    const out = [];
    const sinceMs = since ? new Date(since).getTime() : 0;
    let skip = 0;
    while (skip < cap) {
      const d = await this.get('project', '/_apis/git/pullrequests', {
        'searchCriteria.status': 'all',
        'searchCriteria.minTime': since || undefined,
        'searchCriteria.queryTimeRangeType': since ? 'created' : undefined,
        $top: 100,
        $skip: skip,
      });
      const page = d?.value || [];
      const fresh = page.filter((p) => !sinceMs || new Date(p.creationDate).getTime() >= sinceMs);
      out.push(...fresh);
      // Older servers ignore minTime; the list is newest-first, so stop once a page is all old.
      if (page.length < 100 || fresh.length === 0) break;
      skip += page.length;
    }
    return out;
  }

  /**
   * Pull requests in the project created in [fromIso, toIso), newest first.
   *
   * The server is asked to filter by creation date (searchCriteria.minTime /
   * maxTime, documented from API 7.1). Earlier versions may ignore that, so the
   * range is also applied here: pages newer than the range are skipped, and the
   * scan stops at the first page that is entirely older than it.
   *
   * @param {string} fromIso start, inclusive (ISO date-time)
   * @param {string} toIso end, exclusive (ISO date-time)
   * @param {{pageSize?: number, cap?: number}} [opts] cap bounds how many pull requests are scanned
   * @returns {Promise<{prs: object[], complete: boolean}>} complete is false when the cap was reached
   */
  async pullRequestsCreatedBetween(fromIso, toIso, { pageSize = 100, cap = 10000 } = {}) {
    const fromMs = new Date(fromIso).getTime();
    const toMs = new Date(toIso).getTime();
    const prs = [];
    for (let skip = 0; skip < cap; ) {
      const d = await this.get('project', '/_apis/git/pullrequests', {
        'searchCriteria.status': 'all',
        'searchCriteria.minTime': fromIso,
        'searchCriteria.maxTime': toIso,
        'searchCriteria.queryTimeRangeType': 'created',
        $top: pageSize,
        $skip: skip,
      });
      const page = d?.value || [];
      const created = (p) => new Date(p.creationDate).getTime();
      prs.push(...page.filter((p) => created(p) >= fromMs && created(p) < toMs));
      if (page.length < pageSize || page.every((p) => created(p) < fromMs)) return { prs, complete: true };
      skip += page.length;
    }
    return { prs, complete: false };
  }

  /**
   * One page of every pull request in the project, newest first, with no date limit.
   * The server may return fewer than `top`; an empty page means there are no more.
   */
  async pullRequestsPage(skip, top = 500) {
    const d = await this.get('project', '/_apis/git/pullrequests', { 'searchCriteria.status': 'all', $top: top, $skip: skip });
    return d?.value || [];
  }

  pullRequest(ref) {
    const url = `${this.orgUrl}/${enc(ref.projectId)}/_apis/git/repositories/${enc(ref.repoId)}/pullrequests/${ref.id}?api-version=${this.apiVersion}`;
    return this.send('GET', url);
  }
}
