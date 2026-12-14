# SprintPilot

A desktop sprint cockpit for Azure DevOps, built with Electron. It works on top
of your existing work items through the Azure DevOps REST API, so there is
nothing to migrate and nothing for the rest of the team to install.

## What it does

| Need | Where |
|---|---|
| See a sprint at a glance | **Overview**: status, burndown with forecast, workload against capacity |
| One board for PBIs, tasks, bugs and custom types (Research) | **Board**: columns are To do / In progress / In review / Done, mapped to each type's own states |
| Move one item or many in one go | Tick or Ctrl/Shift-click items, then drag to a column or to a sprint, or use the bar at the bottom. Open child tasks follow their parent. Every move has Undo. |
| All sprints and the backlog on one screen | **Sprints**: drag between sprints the way a Jira backlog works |
| Pull requests by person, repository, PBI, task, bug | **Pull requests**: who raised how many this sprint, merged / open / abandoned, reviews given; grouped by person, by repository or by work item. Counts only the people working in the selected sprint by default; one click shows everyone during the sprint, every pull request created **between two dates**, or **All**: every pull request since the project began, with no sprint or people filter. |
| Time logged per person, per day, per item | **Time**: timesheet grid, roll-up by work item, full entry list, CSV export |
| Log time quickly | Press **T**, then one click on +30m / +1h / +2h, or type `1h 30m`. There is also a start/stop timer on every item. |
| Know when the sprint is in danger, or fine | **Alerts** plus desktop notifications: burndown behind, blocked items, people over capacity, stale work, pull requests waiting for review, missing time logs, scope added mid-sprint. Good news is listed too. |

## Run it

You need [Node.js](https://nodejs.org) 22.12 or newer (Electron's own
requirement; the browser mode alone also runs on Node 20). There are two
ways to run it; both show the same screens and do the same things.

**As a desktop app (Electron)**

```
npm install
npm start
```

**In your browser**

```
npm run web
```

or double-click `start-web.cmd` on Windows. This starts a small local server
and opens `http://127.0.0.1:4173`. It has no dependencies, so it works even
without `npm install`, and nothing but Node itself runs. Use
`npm run web -- --port 4180` for another port and `--no-open` to skip
opening the browser. Stop it with Ctrl+C.

On first start choose **Explore with demo data** to look around with a
simulated team, or connect your organization straight away.

The browser mode is for you, on your own computer: the server listens on
127.0.0.1 only and answers only its own page. It is not a hosted,
multi-user site; each person runs their own copy with their own sign-in.

To build a ready-to-run copy of the desktop app:

```
npm run dist:win      # dist/SprintPilot-win32-x64/SprintPilot.exe
npm run dist:mac
npm run dist:linux
```

The result is a folder you can zip and hand to someone; there is no
installer. The build is unsigned, so Windows SmartScreen will warn on a
copy that was downloaded; a copy built on the same computer is not checked.

## Connect to Azure DevOps

1. Organization URL, for example `https://dev.azure.com/contoso`. For Azure
   DevOps Server use the collection URL (`https://server/tfs/DefaultCollection`)
   and pick the matching API version.
2. Sign in one of two ways:
   - **Personal access token** with scopes *Work Items (read and write)*,
     *Code (read)* and *Project and Team (read)*. Create it for this one
     organization. Microsoft is retiring tokens scoped to "All accessible
     organizations".
   - **Azure CLI sign-in**: run `az login` once; the app asks the CLI for a
     short-lived Microsoft Entra token and stores nothing. This works with
     Azure DevOps Services only (`https://dev.azure.com/...` or
     `https://<org>.visualstudio.com`); for Azure DevOps Server use a token.
3. Choose the project and team. The team decides which sprints, area paths
   and capacity are used, exactly as in Azure DevOps.

Where the token lives:

- **Desktop app:** encrypted with the operating system's credential store
  (DPAPI on Windows, Keychain on macOS).
- **Browser mode on Windows:** encrypted for your Windows user with DPAPI,
  through PowerShell. If PowerShell is unavailable or restricted, the token
  is kept in memory until you stop the server, and the Settings screen says
  so.
- **Browser mode elsewhere:** in memory until you stop the server.
- **Either mode:** set `SPRINTPILOT_PAT` (or `AZURE_DEVOPS_EXT_PAT`) in the
  environment and nothing is saved at all. Azure CLI sign-in never stores a
  token either.

In both modes the token stays out of the screens: every request to Azure
DevOps is made by `src/main/backend.js`, which only calls the organization
URL you entered and only with GET, POST and PATCH. More rules on where a
token may go:

- A saved token belongs to the organization URL it was entered with. If you
  change the URL, the token is not sent to the new one; Settings asks for a
  token for that organization.
- No token is sent over plain `http://`, where anyone on the network path
  could read it. Use the server's `https://` address. If a server has no
  https and the network is trusted, start SprintPilot with
  `SPRINTPILOT_ALLOW_HTTP=1` to accept that risk.
- When Azure DevOps asks the app to slow down (a `Retry-After` header), the
  app waits as asked, up to a minute, and retries a refused request once.

On a company network, the desktop app uses the system proxy and
certificates automatically. The browser mode's server does the same where
Node allows it: Node 22.15 or newer trusts the certificates Windows trusts,
and `HTTPS_PROXY` is honoured when it is set.

## How time tracking works

Azure DevOps has no per-person time log, only the Completed Work and
Remaining Work numbers on an item. SprintPilot fills that gap without any
extra server or extension:

- When you log time here, the app adds the hours to **Completed Work**,
  lowers **Remaining Work** (optional), and writes a one-line comment on the
  item: `Time logged: 1.5h on 2026-12-10 - review fixes`.
- The timesheet is rebuilt from each item's **history**, so it shows who
  logged what on which day for the whole team, including people who never
  open this app and just edit Completed Work in Azure DevOps.
- Work item types without a Completed Work field (PBIs, or tasks in an
  unmodified Scrum process) still work: the comment alone carries the entry.
- Optional setting for teams that only burn down Remaining Work: count each
  reduction as time spent. It is an estimate, so it is off by default.
- Undo on a time log writes a matching negative entry; history is never
  rewritten.
- An item's history is read up to its first 2,000 changes. Recent time on an
  item with a longer history is missing from the timesheet, and the Time
  view names those items.

Burndown and "added after the sprint started" are also derived from item
history, so they need no Analytics or reporting setup.

## Whose pull requests count

A project usually holds more than one team, so the Pull requests view, the
Overview and the alerts only count pull requests from people working in the
selected sprint: anyone who owns one of its items, has logged time on one,
or has capacity set for it. A pull request linked to one of the sprint's
items always counts, whoever raised it. On the Pull requests view,
"Everyone during the sprint" shows the rest for the same dates, and "All,
since the beginning" drops the sprint as well and loads every pull request
in the project (newest first, 5,000 at a time on very large projects).
"Between dates" shows every pull request created in the project from one
day to another, both days included, with no sprint or people filter; the
dates are remembered. Alerts stay limited to the sprint's people whichever
is chosen.

## Keyboard

`1`-`6` switch view, `T` log time, `R` refresh, `/` search, `[` `]` previous
and next sprint, `Ctrl`+click add to selection, `Shift`+click select a range,
`Esc` close or clear.

## What it does not do (yet)

- Create new work items or reorder the backlog. Use "Open in Azure DevOps"
  on any item for those.
- Pull requests hosted outside Azure Repos (for example GitHub).
- It was developed and tested against a built-in stand-in for the Azure
  DevOps REST API (the same one that powers demo mode, also served over
  HTTP to exercise the real network path). It has not been run against a
  live organization, so expect to report a rough edge or two on first
  connection, especially with heavily customized processes or older
  on-premises servers. Errors from Azure DevOps are shown as they arrive.

## Dependencies

The app itself has no npm dependencies at run time. Two packages are used
for development only:

| Package | Used for |
|---|---|
| `electron` | running the desktop app (`npm start`) |
| `@electron/packager` | building a copy of it (`npm run dist:*`) |

`npm audit` reports no known vulnerabilities for this set. Check again at
any time with `npm audit`; after pulling changes to `package.json`, run
`npm install` so the installed packages match.

The screens use Preact and htm from a single vendored file
(`src/renderer/vendor/preact-htm.js`). It is not managed by npm, so
`npm audit` does not cover it; replace the file to update it.

## Project layout

```
src/main/backend.js     settings, token and every call to Azure DevOps (shared by both modes)
src/main/main.js        desktop app: window, menus, notifications
src/main/preload.js     the narrow bridge exposed to the screens in the desktop app
src/main/guards.js      which page may use that bridge, which files app:// may serve
src/web/server.js       browser mode: local server on 127.0.0.1
src/web/secret.js       token encryption for browser mode on Windows
src/renderer/core/      ado.js (REST client), store.js (state and actions),
                        history.js (time log + burndown from item history),
                        health.js (alert rules), prstats.js (pull request roll-ups),
                        demo.js (simulated Azure DevOps)
src/renderer/views/     Overview, Board, Sprints, PullRequests, Time, Alerts, Settings
src/renderer/ui/        shared components and charts
scripts/package.mjs     builds the desktop app folder (npm run dist:*)
test/                   data-layer and browser-mode tests: npm test
```

The screens use Preact + htm, vendored in `src/renderer/vendor`, with no
build step. The typeface is B612 (SIL Open Font License), designed for
aircraft cockpit displays.

Alert thresholds, refresh interval and notifications are under **Settings**.
The alert rules themselves are plain functions in `core/health.js` if you
want to add your own.
