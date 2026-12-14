// Welcome screen, connection form and settings.
import { html, useState } from '../vendor/preact-htm.js';
import { DEFAULT_THRESHOLDS, ALERT_KINDS } from '../core/health.js';
import { Icon } from '../ui/common.js';

function cleanOrgUrl(text) {
  let s = String(text || '').trim().replace(/\/+$/, '');
  if (!s) return '';
  if (!/^https?:\/\//i.test(s)) s = /[./]/.test(s) ? `https://${s}` : `https://dev.azure.com/${s}`;
  // A pasted project link works too: keep only the organization part for dev.azure.com.
  const m = s.match(/^(https:\/\/dev\.azure\.com\/[^/]+)/i);
  return m ? m[1] : s;
}

export function ConnectForm({ store, onDone }) {
  const s = store.state.settings;
  const canConnect = store.canConnect;
  const fromEnv = s.tokenSource === 'env';
  const [orgUrl, setOrgUrl] = useState(s.orgUrl || '');
  const [auth, setAuth] = useState(s.auth || 'pat');
  const [pat, setPat] = useState('');
  const [apiVersion, setApiVersion] = useState(s.apiVersion || '7.0');
  const [projects, setProjects] = useState(null);
  const [teams, setTeams] = useState(null);
  const [project, setProject] = useState(s.project || '');
  const [team, setTeam] = useState(s.team || '');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const url = cleanOrgUrl(orgUrl);
  const client = () => store.makeClient({ mode: 'live', orgUrl: url, apiVersion, project: '', team: '' });

  const loadTeams = async (name) => {
    setProject(name);
    setTeams(null);
    setTeam('');
    if (!name) return;
    try {
      const list = await client().teams(name);
      setTeams(list);
      const keep = list.find((t) => t.name === s.team && name === s.project) || list.find((t) => t.name === `${name} Team`) || list[0];
      setTeam(keep?.name || '');
    } catch (e) {
      setError(e.message);
    }
  };

  const check = async () => {
    setError('');
    if (!url) return setError('Enter your organization URL, for example https://dev.azure.com/contoso.');
    if (auth === 'pat' && !pat.trim() && !store.state.settings.hasPat) return setError('Paste a personal access token.');
    setBusy('check');
    try {
      await store.saveSettings({ orgUrl: url, auth, apiVersion });
      if (auth === 'pat' && pat.trim()) await store.setPat(pat.trim());
      if (auth === 'azcli') {
        const r = await store.bridge.checkAzCli();
        if (!r.ok) throw new Error(r.message);
      }
      const list = await client().projects();
      if (!list.length) throw new Error('Signed in, but no projects are visible to this account.');
      setProjects(list);
      setPat('');
      const keep = list.find((p) => p.name === s.project) || (list.length === 1 ? list[0] : null);
      if (keep) await loadTeams(keep.name);
    } catch (e) {
      setProjects(null);
      setError(e.message);
    }
    setBusy('');
  };

  const connect = async () => {
    setBusy('connect');
    store.demo = null;
    await store.saveSettings({ mode: 'live', orgUrl: url, auth, apiVersion, project, team });
    await store.connect();
    setBusy('');
    if (store.state.phase === 'ready') onDone?.();
    else setError(store.state.error || 'Could not connect.');
  };

  return html`
    <div class="setgrid">
      ${!canConnect ? html`<p class="note warn wide">This page is not being served by SprintPilot’s own server, so it can only show the demo data. To connect to Azure DevOps in the browser, start it with <b>npm run web</b>.</p>` : null}
      <label class="field wide"><span>Organization URL</span>
        <input class="input" placeholder="https://dev.azure.com/your-organization" value=${orgUrl} onInput=${(e) => { setOrgUrl(e.target.value); setProjects(null); }} />
        <span class="muted">Azure DevOps Server works too: use the collection URL, such as https://server/tfs/DefaultCollection.</span>
      </label>
      <div class="field wide"><span>Sign in with</span>
        <div class="row" style="gap:16px">
          <label class="check"><input type="radio" name="auth" checked=${auth === 'pat'} onChange=${() => { setAuth('pat'); setProjects(null); }} />Personal access token</label>
          <label class="check"><input type="radio" name="auth" checked=${auth === 'azcli'} onChange=${() => { setAuth('azcli'); setProjects(null); }} />Azure CLI sign-in (Microsoft Entra)</label>
        </div>
      </div>
      ${auth === 'pat' && fromEnv ? html`
        <p class="note wide">Using the access token from the SPRINTPILOT_PAT or AZURE_DEVOPS_EXT_PAT environment variable. Nothing is saved by this app.</p>` : auth === 'pat' ? html`
        <label class="field wide"><span>Personal access token${s.tokenForOtherOrg ? ' (the saved one is for another organization URL; paste one for this organization)' : s.tokenSource === 'saved' ? ' (one is saved; leave empty to keep it)' : s.tokenSource === 'memory' ? ' (one is in use until SprintPilot is closed)' : ''}</span>
          <input class="input" type="password" autocomplete="off" placeholder=${s.hasPat ? 'Token in use' : 'Paste the token'} value=${pat} onInput=${(e) => setPat(e.target.value)} onKeyDown=${(e) => e.key === 'Enter' && check()} />
          <span class="muted">Scopes needed: Work Items (read and write), Code (read), Project and Team (read). Create it for this organization only. ${s.tokenSource === 'memory' ? 'It is' : 'It is kept encrypted on this computer,'} never shown to these screens, and sent only to your organization URL.
            ${url ? html` <button class="linkish" style="color:var(--info-ink)" onClick=${() => store.bridge.openExternal(`${url}/_usersSettings/tokens`)}>Open the token page</button>` : null}</span>
          ${s.tokenSource === 'memory' ? html`<span class="note warn">This computer would not encrypt the token, so it is kept in memory only and you will be asked for it again after a restart. To avoid that, use Azure CLI sign-in or set the SPRINTPILOT_PAT environment variable.</span>` : null}
        </label>` : html`
        <p class="note wide">Uses the account you signed in with through the Azure CLI. Run <b>az login</b> in a terminal once; no token is stored by this app.</p>`}
      <label class="field"><span>REST API version</span>
        <select class="input" value=${apiVersion} onChange=${(e) => setApiVersion(e.target.value)}>
          <option value="7.1">7.1 (Azure DevOps Services)</option>
          <option value="7.0">7.0 (Services, Server 2022)</option>
          <option value="6.0">6.0 (Server 2020)</option>
          <option value="5.1">5.1 (Server 2019)</option>
        </select>
      </label>
      <div class="field" style="justify-content:flex-end"><button class="btn" disabled=${Boolean(busy) || !canConnect} onClick=${check}>${busy === 'check' ? 'Checking' : projects ? 'Check again' : 'Check and load projects'}</button></div>
      ${projects ? html`
        <label class="field"><span>Project</span>
          <select class="input" value=${project} onChange=${(e) => loadTeams(e.target.value)}><option value="">Choose a project</option>${projects.map((p) => html`<option key=${p.id} value=${p.name}>${p.name}</option>`)}</select>
        </label>
        <label class="field"><span>Team</span>
          <select class="input" value=${team} disabled=${!teams} onChange=${(e) => setTeam(e.target.value)}>${!teams ? html`<option value="">${project ? 'Loading teams' : 'Choose a project first'}</option>` : teams.map((t) => html`<option key=${t.id} value=${t.name}>${t.name}</option>`)}</select>
        </label>
        <div class="wide"><button class="btn primary" disabled=${!project || !team || Boolean(busy)} onClick=${connect}>${busy === 'connect' ? 'Connecting' : `Connect to ${team || 'team'}`}</button></div>` : null}
      ${error ? html`<p class="note error wide" role="alert">${error}</p>` : null}
    </div>`;
}

export function Welcome({ store }) {
  return html`
    <div class="welcome">
      <div class="lead">
        <svg viewBox="0 0 512 512" width="52" height="52" aria-hidden="true"><path d="M112 150 L112 372 L400 372" fill="none" stroke="#5a6b88" stroke-width="22" stroke-linecap="round" stroke-linejoin="round"/><path d="M112 168 L196 206 L262 284 L330 304 L392 362" fill="none" stroke="#fff" stroke-width="34" stroke-linecap="round" stroke-linejoin="round"/><circle cx="262" cy="284" r="40" fill="#ff6ec0" stroke="#14213a" stroke-width="14"/></svg>
        <h1>SprintPilot</h1>
        <p>A sprint cockpit for Azure DevOps. It reads and updates your existing work items, so there is nothing to migrate and nothing new for the team to install.</p>
        <ul>
          <li><${Icon} name="check" />One board for PBIs, tasks, bugs and custom types</li>
          <li><${Icon} name="check" />Drag one item or twenty to another sprint or state</li>
          <li><${Icon} name="check" />Time logged per person and per day, from two clicks</li>
          <li><${Icon} name="check" />Pull requests by person and by work item</li>
          <li><${Icon} name="check" />Alerts when the sprint is in danger, and when it is not</li>
        </ul>
      </div>
      <div class="form">
        <div><h1>Connect your organization</h1><p class="soft" style="margin-top:4px">Or look around first with built-in demo data. You can switch at any time in Settings.</p></div>
        <${ConnectForm} store=${store} />
        <div class="row" style="border-top:1px solid var(--line);padding-top:16px">
          <button class="btn" onClick=${() => store.startDemo()}><${Icon} name="play" />Explore with demo data</button>
          <span class="muted" style="font-size:12px">A simulated team, five sprints, nothing leaves this computer.</span>
        </div>
      </div>
    </div>`;
}

const THRESHOLD_FIELDS = [
  ['staleDays', 'Flag in-progress items untouched for', 'working days'],
  ['prStaleHours', 'Flag pull requests with no approval after', 'hours'],
  ['burnWarnPct', 'Burndown: needs attention when behind by', '% of the plan'],
  ['burnDangerPct', 'Burndown: danger when behind by', '% of the plan'],
  ['capacityWarnPct', 'Capacity: needs attention when over by', '%'],
  ['capacityDangerPct', 'Capacity: danger when over by', '%'],
  ['scopeWarnPct', 'Scope: needs attention when items added exceed', '% of the sprint'],
];

export function Settings({ store }) {
  const { settings, me, phase } = store.state;
  const [showForm, setShowForm] = useState(false);
  const live = settings.mode === 'live';
  const save = (patch) => store.saveSettings(patch);
  const saveThreshold = (key, value) => {
    const n = Number(value);
    if (Number.isFinite(n) && n > 0) save({ thresholds: { [key]: n } });
  };
  return html`
    <div class="scroll pad" style="padding-top:14px">
      <div class="grid" style="max-width:900px">
        <div class="panel">
          <header><h2>Connection</h2></header>
          <div class="body">
            <div class="row wrap" style="margin-bottom:12px">
              ${settings.mode === 'demo' ? html`<span class="pill demo">Demo data</span><span class="soft">A simulated team. Changes you make stay in memory and reset when ${store.bridge.desktop ? 'the app restarts' : 'the page reloads'}.</span>` : html`<span class="pill good"><${Icon} name="good" size=${14} />Connected</span><span class="soft">${settings.orgUrl}, ${settings.project}, ${settings.team}${me ? `, signed in as ${me.name}` : ''}</span>`}
              <span class="grow"></span>
              ${live ? html`<button class="btn" onClick=${() => store.startDemo()}>Switch to demo data</button>` : null}
              <button class="btn" onClick=${() => setShowForm(!showForm)}>${showForm ? 'Hide connection form' : live ? 'Change connection' : 'Connect to Azure DevOps'}</button>
              ${live ? html`<button class="btn danger" onClick=${async () => { await store.setPat(''); await store.disconnect(); }}>Disconnect and forget token</button>` : null}
            </div>
            ${showForm || phase !== 'ready' ? html`<${ConnectForm} store=${store} onDone=${() => { setShowForm(false); store.setView('overview'); }} />` : null}
          </div>
        </div>

        <div class="panel">
          <header><h2>Preferences</h2></header>
          <div class="body setgrid">
            <label class="field"><span>Appearance</span>
              <select class="input" value=${settings.theme} onChange=${(e) => save({ theme: e.target.value })}><option value="system">Match the system</option><option value="light">Light</option><option value="dark">Dark</option></select>
            </label>
            <label class="field"><span>Refresh from Azure DevOps</span>
              <select class="input" value=${String(settings.refreshMinutes)} onChange=${(e) => save({ refreshMinutes: Number(e.target.value) }).then(() => store.startAutoRefresh())}>
                <option value="0">Only when I press refresh</option><option value="2">Every 2 minutes</option><option value="5">Every 5 minutes</option><option value="10">Every 10 minutes</option><option value="15">Every 15 minutes</option><option value="30">Every 30 minutes</option>
              </select>
            </label>
            <div class="field wide">
              <label class="check"><input type="checkbox" checked=${settings.notifications} onChange=${(e) => save({ notifications: e.target.checked })} />Desktop notification when a new danger alert appears, and when the sprint is back on course</label>
              <div class="row"><button class="btn small" onClick=${async () => { const shown = await store.bridge.notify({ title: 'SprintPilot test', body: 'Notifications are working.', ask: true }); if (shown === false) store.toast('Notifications are blocked for this page. Allow them in the browser’s site settings.', { kind: 'error' }); }}>Send a test notification</button>${store.bridge.server ? html`<span class="muted">In the browser, press this once so it asks for permission.</span>` : null}</div>
            </div>
            <label class="check wide"><input type="checkbox" checked=${settings.ui.reduceRemaining} onChange=${(e) => store.setUi({ reduceRemaining: e.target.checked })} />When logging time, reduce the item's Remaining Work by the same amount</label>
            <label class="check wide"><input type="checkbox" checked=${settings.ui.includeChildren} onChange=${(e) => store.setUi({ includeChildren: e.target.checked })} />When moving a parent to another sprint, take its open tasks along</label>
            <div class="field wide">
              <label class="check"><input type="checkbox" checked=${settings.remainingAsTime} onChange=${(e) => save({ remainingAsTime: e.target.checked }).then(() => { store.set({ histories: new Map() }); store.refresh({ silent: true }); })} />Count reductions of Remaining Work as time spent</label>
              <span class="muted">For teams whose tasks have no Completed Work field and who burn down Remaining Work in Azure DevOps directly. It is an estimate: a re-estimate downward looks the same as work done.</span>
            </div>
          </div>
        </div>

        <div class="panel">
          <header><h2>Alert thresholds</h2><span class="grow"></span><button class="btn small quiet" onClick=${() => save({ thresholds: { ...DEFAULT_THRESHOLDS } })}>Reset to defaults</button></header>
          <div class="body">
            <div class="kv" style="grid-template-columns:minmax(0,340px) 90px 1fr">
              ${THRESHOLD_FIELDS.map(([key, label, unit]) => html`
                <span style="font-size:13px;color:var(--ink)">${label}</span>
                <input class="input num" type="number" min="1" value=${settings.thresholds[key]} aria-label=${label} onChange=${(e) => saveThreshold(key, e.target.value)} />
                <span class="muted">${unit}</span>`)}
            </div>
            ${settings.mutedAlerts.length ? html`<p class="soft" style="margin-top:12px">Turned off: ${settings.mutedAlerts.map((k) => ALERT_KINDS[k] || k).join('; ')}. Turn them back on from the Alerts view.</p>` : null}
          </div>
        </div>

        <div class="panel">
          <header><h2>Keyboard</h2></header>
          <div class="body row wrap" style="gap:8px 22px">
            ${[['1 to 6', 'Switch view'], ['T', 'Log time'], ['R', 'Refresh'], ['/', 'Search'], ['[ and ]', 'Previous and next sprint'], ['Ctrl + click', 'Add to selection'], ['Shift + click', 'Select a range'], ['Esc', 'Close or clear selection']].map(([k, what]) => html`<span key=${k}><span class="kbd">${k}</span> ${what}</span>`)}
          </div>
        </div>
      </div>
    </div>`;
}
