# Changelog

All notable changes to **dsh-plan-board** are documented here. The project follows [Semantic Versioning](https://semver.org/).

## 0.5.0 - 2026-12-21

### Added

- A dedicated **Settings** dialog beside New goal and Appearance. It now holds completed-retention choices (7 / 15 / 30 / 60 / 90 / 180 / 365 days or never, plus a custom 7–3650-day input), the default short/long horizon for new goals, the completion-prompt switch, the running widget version, and an "Open data folder" button.
- Edit or clear a goal's target date directly in its detail dialog, without reopening the goal editor.
- The brand icon now follows the selected system accent colour, including its gradient and shadow.

### Changed

- The Appearance dialog is limited to theme and accent colour; completed retention has moved to Settings.
- New goals start with the saved default horizon.
- The widget runtime version is read from `package.json` instead of a hard-coded constant.
- README, English README, screenshots and the real-widget UI check cover the new Settings dialog, target-date editing and accent-following brand icon.

### Fixed

- Widget version labels and the DSH page no longer disagree after a release bump.

## 0.4.0 - 2026-12-21

### Added

- Configurable retention for ordinary completed goals: 90 days by default, with 30 / 90 / 180 / 365 days or never in the widget and DSH page (the `plan_retention_set` tool accepts 0 or 7–3650 days).
- Automatic cleanup of expired ordinary completed goals on DSH / widget startup, every 6 hours in the widget, and when retention changes. Cleanup writes `plan.cleanup-backup.json`, adds an undo entry, records `cleanup` metadata and history, and leaves favourited achievements untouched.
- Achievements: favourite a completed goal with `goal.favorite` / `plan_goal_update(favorite:true)`. Achievements have their own collapsible section, stay out of automatic cleanup, and can be unfavourited back to ordinary completed goals.
- Completion prompt: ticking the last unfinished step asks whether the goal is complete. "还没" records the current step-set signature so the same steps do not prompt again; adding or removing steps or changing status resets it. Choosing "已完成" moves the goal to Completed. Manual "Mark complete" is still available.
- `plan_retention_set`, `goal.update` favourite support, `settings.update`, and `completion.dismiss` in the data layer.
- New unit coverage for completion timestamps, favourites, retention cleanup / undo / backup, retention validation, legacy files, and completion-prompt suppression; 25 Node unit tests in total.
- Prominent AI attribution: README callout for **DeepSeek-V4.1-Flash (High) in DeepSeek Harness**, plus [AI-ATTRIBUTION.md](AI-ATTRIBUTION.md) with scope, reuse, and citation notes.
- Expanded real-widget DevTools check for modal dropdown / date controls, completion prompts, retention settings, achievements, the 3-card limit, and section labels.

### Changed

- Section labels shortened to 短期 / 长期 / 已完成 / 已放弃 / 成就; the goal-detail subtitle uses the shortened labels too.
- The assistant prompt now explicitly asks for independent, practical suggestions and a feasible staged plan; cross-conversation memory is optional background rather than a prerequisite. "只记录，不用建议" still suppresses advice.
- All sections, including completed history and achievements, show up to 3 cards by default with "展开其余" to reveal the rest.
- README and English README updated for v0.4.0; old plan files gain new fields in place without migration.

### Fixed

- The new / edit goal modal no longer closes when selecting a horizon, status, or date control inside it.
- The completion toast no longer covers the completion-prompt dialog.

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
