# Changelog

All notable changes to **dsh-plan-board** are documented here. The project follows [Semantic Versioning](https://semver.org/).

## 0.3.0 - 2026-12-21

### Added

- Advice, notes, and confirmed decisions on goal cards (`goal.notes`), with `plan_note_add`, `plan_note_update`, and `plan_note_remove`.
- Planning guidance for the assistant: use available cross-conversation memory for complex plans, ask focused questions, give 1–3 concrete suggestions, and obey "just record it" requests without extra advice.
- A scrollable goal-detail view in the desktop widget showing steps, dates, advice, notes, and decisions, with add/edit/delete controls.
- Automatic startup sync check to the primary planning conversation, including a link to that conversation in the widget and DSH page.
- Connection heartbeat between DSH and the standalone widget, with visible connected/standalone state and a retry action.
- Bilingual documentation (`README.md`, `README.en.md`), fresh screenshots, changelog, and Windows CI.

### Changed

- Expanded the unit suite to 20 tests, including startup notifications, heartbeat advancement, note storage/undo, migration, shortcuts, and client entry.
- Cross-platform widget runtime resolution through `DSH_PLAN_BOARD_ELECTRON`, the DSH Electron cache, or the bundled Electron when run as an Electron process.
- Updated installation and architecture notes for public use.

## 0.2.0 - 2026-12-21

### Added

- Direct editing inside the desktop widget: goals, horizons, steps, completion, focus, undo, and deletion.
- Collapsible short-term, long-term, and completed sections; each shows up to three cards with an option to reveal the rest.
- Theme selection (system/light/dark), six preset accent colours, and a custom accent colour picker.
- DSH startup check and `bridge.json` heartbeat shared by the DSH page and the widget.
- Goal-detail link handling and in-app editing affordances.

### Changed

- Rebuilt the standalone widget as an app-owned Electron runtime under `%LOCALAPPDATA%\DSH PlanBoard\app`, with data under `%APPDATA%\DSH PlanBoard\data`.
- Replaced the PowerShell-bootstrap launch path with a console-free `wscript.exe → WMI → PlanBoard.exe` chain.
- Added desktop shortcut and Windows startup entry management, plus read-only copy migration from the legacy `%USERPROFILE%\.dsh\storages\dsh-plan-board` location.
- Widget polls `plan.json` and updates from both UI and assistant tool writes.

## 0.1.0 - 2026-12-21

### Added

- Initial DSH plugin: tools to create/update goals and steps, set focus, bind a primary planning conversation, and undo changes.
- DSH sidebar page showing goals, steps, completion history, and widget controls.
- Standalone Windows widget with a local data store, file locking, atomic writes, version checks, history, and undo stack.
- Legacy data migration and basic test suite.
