# Plan Board · dsh-plan-board

[中文](README.md) | **English**

Turn the goals, plans, finished work, and next steps you discuss with DeepSeek Harness (DSH) into a long-lived plan. You get a **Plan Board** page inside DSH and a **standalone, always-on-top desktop widget** for Windows.

![Plan Board desktop widget](docs/widget-preview.png)

> This is not a background bot that reads every conversation. Day-to-day updates are written by the assistant in your designated **primary planning conversation**. For complex plans, that assistant can use whatever cross-conversation memory or history search is configured in DSH, or ask you a few focused questions. If you just want the plan recorded, say "just record it, no suggestions".

## Features

- **Short-term and long-term goals**: title, reason, target date (only when you explicitly state one), status (active / paused / done / dropped), steps, and a "Do this now" focus.
- **Advice and notes live on the goal card**: for a complex plan, the assistant can look up relevant prior context and add 1–3 concrete suggestions, or ask key questions first. Advice (`advice`), ordinary notes (`note`), and confirmed decisions (`decision`) are kept separately. Open a goal card to read, edit, or delete them.
- **Edit directly in the widget**: add or edit goals, switch between short-term and long-term, add/edit/delete steps, mark steps done, set the focus, and undo the last change. Changes are written back to the same data immediately, so the DSH page and the standalone app always agree.
- **Every section can be collapsed**: short-term goals, long-term goals, and completed goals each fold as a section. Each shows up to 3 cards by default, with "Show N more" for the rest; completed history is never cut off.
- **Customizable appearance**: follow system, light, or dark theme; six preset accent colours plus a system colour picker. Settings are local and applied immediately.

| Goal details, advice, and notes | Appearance |
| --- | --- |
| ![Goal details with advice and notes](docs/widget-details.png) | ![Appearance settings](docs/widget-appearance.png) |

- **Automatic check when DSH starts**: whenever DSH starts and loads the plugin, it checks local data, writes a connection heartbeat, and queues a startup sync request to the primary planning conversation. The assistant then checks for anything missed and replies briefly without dumping the whole board.
- **Does not depend on DSH running**: the standalone desktop app has its own process, runtime, data folder, and shortcut. It remains usable for viewing and editing when DSH is closed; reopening DSH reconnects automatically and runs the startup check.
- **Local-first**: plan data, appearance, and connection state stay on this computer. There is no telemetry, and the widget opens no network port.

## Quick start

### Requirements

- DeepSeek Harness Desktop 0.3.x with plugin support (developed and verified on 0.3.0-rc.4).
- The standalone widget requires Windows 10/11; the DSH sidebar page itself is cross-platform.
- A stock Electron build for the widget. By default the plugin looks for `~/.dsh/electron/electron.exe` (usually present when DSH or `dsh-pet` installed the standalone Electron runtime). You can also set `DSH_PLAN_BOARD_ELECTRON` to an `electron.exe` whose directory contains `resources/default_app.asar`.

### Install

1. Clone the repository:

   ```powershell
   git clone https://github.com/Quietude04/dsh-plan-board.git
   ```

2. In DSH's plugin manager, choose **install from a local folder** and point it at the cloned `dsh-plan-board` directory, then enable the plugin. Alternatively use the local-plugin install command provided by your DSH version. After changing source files, install the plugin into the profile again so DSH does not keep running the previous snapshot.
3. Once enabled, **Plan Board** appears in DSH's left sidebar.
4. Open the desktop widget once: a **DSH 规划台** shortcut is created on your desktop and a Windows startup entry is added for the current user.

### Start your primary planning conversation

Open a conversation dedicated to planning and tell the assistant:

> Make this my primary planning conversation. I'll keep my plans here from now on.

Then talk normally about what you want to do, what you finished, and what comes next. For example:

- "I want to build a personal website: first list the pages, then rewrite the home page, and launch by the end of the month. It's a bit complex — help me think it through."
- "The page list is finished."
- "Next, let's rewrite the home-page copy."
- "Just record it, no suggestions: put this on hold until next month."

Open **DSH 规划台** on the desktop or **Plan Board** in DSH to see it. Only **assistant tool writes** are restricted to the primary planning conversation; direct edits in the widget or the DSH page count as your own actions and always save. Other conversations are read-only unless you explicitly ask to rebind.

## How it works

### How the primary conversation organises plans

- Before writing, the assistant reads the latest goals, steps, and binding with `plan_get`, then uses the current `version` to avoid duplicates or overwriting other changes.
- A complex, vague, or uncertain plan is not mechanically squeezed into one goal: the assistant first checks available cross-conversation memory/history, then gives grounded suggestions or asks you 1–3 key questions.
- When you say "just record it", "just note it down", or "no plan/suggestions needed", the assistant records only what you stated — no follow-up questions, no expansion, no advice.
- AI suggestions and decisions you confirmed are stored under different `kind` values; guesses are not recorded as facts.
- The assistant writes only when you state a goal, a completion, a change, or explicitly ask to organise a plan, and never rebinds the primary conversation on its own.

### Startup sync

When DSH starts, the plugin performs a local check and queues this request in the primary planning conversation:

> Run `plan_get` first. Check whether active goals have a next step, whether the focus is stale, and whether recent conversation contains completions or new plans you explicitly mentioned but that are not recorded yet. Add only what has evidence; if unsure, ask one short question; if nothing changed, reply "Checked, no changes needed".

- It is sent at most once per DSH process to avoid repeated interruptions.
- If no primary conversation is bound, the conversation is not ready yet, or DSH is restarting, the widget shows the reason while data remains readable and editable.
- The sync request goes only to the bound primary conversation; it does not scan all history in the background.
- The DSH process refreshes `bridge.json` every 5 seconds. The widget uses that heartbeat to show either "DSH connected" or "Standalone". When DSH closes, the widget keeps running; when DSH reopens, the connection returns automatically.

## Standalone desktop app

- **Data folder**: `%APPDATA%\DSH PlanBoard\data\`
  - `plan.json`, `settings.json`, `widget-state.json`, `bridge.json`, `widget.log`, `launch-widget.log`
- **App folder**: `%LOCALAPPDATA%\DSH PlanBoard\app\`
  - `PlanBoard.exe`, its own `resources\app`, `user-data`, and logs
- **Desktop shortcut**: `Desktop\DSH 规划台.lnk`
- **Windows sign-in startup**: `DSH-PlanBoard.vbs` in the current user's Startup folder

The launch chain is `wscript.exe → WMI Win32_Process.Create → PlanBoard.exe`. `wscript.exe` is a GUI program and WMI launches the hidden standalone Electron process directly, so no PowerShell/console window appears. The widget is outside DSH's Windows Job, so closing DSH does not terminate it. Only one widget instance can run.

On first launch, the plugin copies an app-owned Electron runtime into its app folder (updated incrementally by content hash) and creates `PlanBoard.exe`. On the first 0.3+ load, legacy data is copied once into the new data folder: only copy, never overwrite existing new files, and keep the old folder as a backup. Migrating from the legacy version enables Windows sign-in autostart.

> If you launch `PlanBoard.exe` manually from a DSH integrated terminal whose environment contains `ELECTRON_RUN_AS_NODE=1` (tool shells may set it), Electron runs as Node and exits immediately. Desktop shortcuts, sign-in startup, and the plugin's own launch chain are not affected.

## Tools available to the assistant

| Tool | Purpose |
| --- | --- |
| `plan_get` | Read goals, steps, advice/notes, focus, and binding; read before writing |
| `plan_bind_here` | Make this conversation the primary planning conversation (only on the user's explicit request) |
| `plan_goal_add` | Create a short-term or long-term goal, optionally with initial steps |
| `plan_goal_update` | Change title, reason, target date, category, or status |
| `plan_step_add` | Add a step |
| `plan_step_update` | Change a step's title/note/order, or mark it done/not done |
| `plan_step_remove` | Remove a cancelled or mistakenly added step |
| `plan_focus_set` | Set or clear the "Do this now" focus |
| `plan_note_add` | Add advice, a note, or a confirmed decision to a goal card |
| `plan_note_update` | Edit one advice/note entry |
| `plan_note_remove` | Delete one advice/note entry |
| `plan_undo` | Undo the most recent plan change |

Advice and notes are stored as `goal.notes: [{ id, kind: 'advice' | 'note' | 'decision', text, createdAt, updatedAt }]`; a goal can hold up to 30 entries of up to 2000 characters each. Older plan files without `notes` load without migration.

## Data and interfaces

- DSH page route prefix: `/api/plugins/dsh-plan-board`
  - `GET /state`: plan, widget state, startup/connection information.
  - `POST /action`: add, edit, complete, undo, and advice/note actions from the page.
  - `POST /widget`: `open`, `close`, `setAutoWithDSH`, `setAutostart`.
- The widget reads and writes the same data in its own child process through Electron `preload`'s `window.planBoard`. It opens no network port.
- Every write validates the goal `version` and uses a file lock, atomic replacement, an undo stack (up to 20 steps), and history (up to 80 entries). A stale request receives a conflict error instead of silently overwriting newer changes.
- `bridge.json` stores the DSH PID, session ID, heartbeat, startup-check timestamp, check result, and notification result. If 45 seconds pass without a heartbeat, the widget shows standalone mode.

## Project layout

```text
dsh-plan-board/
├─ src/
│  ├─ index.js            # DSH plugin entry: tools, routes, prompt, startup sync
│  ├─ store.js            # Plan storage, versions, locks, undo, history
│  ├─ view.js             # Next-step recommendation, progress, view projection
│  ├─ paths.js            # Data paths, legacy migration, startup and shortcut paths
│  └─ widget-manager.js   # Standalone Electron runtime, launch, close, shortcuts
├─ widget/                # Electron widget: main process, preload, UI, styles
├─ assets/                # WMI launchers and shortcut scripts
├─ client.js              # The "Plan Board" page in DSH's sidebar
├─ tests/                 # 20 Node unit tests
├─ tools/                 # Real-widget smoke test and UI interaction check
├─ docs/                  # Screenshots
├─ CHANGELOG.md
└─ README.md / README.en.md
```

## Development and verification

Requires Node.js 22+.

```powershell
node --test tests\store.test.js tests\bridge.test.js tests\paths.test.js tests\client.test.js
npm run check
node tools\smoke-widget.mjs
Get-Process -Name PlanBoard -ErrorAction SilentlyContinue | Stop-Process -Force
node tools\ui-check.mjs
```

- **20 unit tests** cover storage, undo/conflicts, primary-conversation enforcement, advice and notes, startup notification and heartbeat, legacy migration, desktop shortcuts, and the client entry.
- **`tools/smoke-widget.mjs`** launches a real standalone widget with isolated data, runtime, and shortcuts under `.smoke-data`, and captures a screenshot through Electron.
- **`tools/ui-check.mjs`** drives the real widget over the DevTools protocol and verifies creating/editing goals, completing steps, collapsing every section, advice and notes, appearance, completed history, undo, connection state, and legacy migration.
- After changing source files, reinstall the plugin snapshot into the DSH profile. Otherwise DSH keeps running the previously installed copy.

## Versioning

This repository uses semantic versioning and `vX.Y.Z` tags. Changes for each version are recorded in [CHANGELOG.md](CHANGELOG.md). The current version is `0.3.0`, tagged `v0.3.0`. The `main` branch is kept runnable; every release must pass the unit tests and `npm run check`. GitHub Actions repeats these checks on a Windows runner.

Please open an Issue before starting a contribution so scope can be discussed, and describe test results in the pull request.

## Current limitations

- The standalone desktop widget is Windows-only; the DSH sidebar page is cross-platform.
- Automatic organising and advice still depend on the assistant in the primary planning conversation. Offline, the widget can edit and display plans but does not generate advice on its own.
- Startup sync sends one lightweight request; it does not scan everything automatically or invent facts that were never stated.
- Closing DSH does not close the widget. To quit it completely, click the × at the widget's top right.
- To uninstall completely: quit the widget, remove the plugin from DSH, then optionally delete `%APPDATA%\DSH PlanBoard`, `%LOCALAPPDATA%\DSH PlanBoard`, `DSH 规划台.lnk` on the desktop, and `DSH-PlanBoard.vbs` from the Startup folder.

## License

[MIT](LICENSE) © 2026 Quietude04
