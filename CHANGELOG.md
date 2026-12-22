# Changelog

All notable changes to **dsh-rising** (日行) are documented here. The project follows [Semantic Versioning](https://semver.org/).

## 0.8.3 - 2026-12-22

### Fixed

- **Background quote timeout now fires reliably.** The per-attempt timeout timer is no longer unref'd while a model stream is pending, so a request cannot be cancelled by a prematurely empty event loop on Node 22 / Windows. The timer is still cleared in `finally` after every attempt. This also removes the four cancelled quote-generation tests in the Windows CI run and keeps the v0.8.2 behavior unchanged.

## 0.8.2 - 2026-12-22

### Changed

- **Encouragement refresh runs directly on DSH's default model in the background.** Pressing **换一批** (or the default reconnect refresh) now lets the plugin call `ctx.get('llm').stream(...)` with the provider and model from `agentDefaultModel.currentSelection()`. The request stays inside the plugin's file handshake: the main planning conversation receives no prompt, no placeholder reply, and no model turn is created for it. The retired `plan_quotes_refresh` tool is removed from tool registration and guidance. Generated text is parsed as JSON, validated for exactly 40 new mixed-language, non-duplicate sentences, and retried once on invalid output; failures are written back to the widget so the old sentences remain. Cancellation and shutdown abort the background stream.
- **Startup check is local only.** When DSH starts after the widget, the plugin still runs one lightweight local data check and retention cleanup, but it no longer sends a startup-sync request to the primary conversation. The Settings dialog no longer offers "notify the primary conversation on startup"; the widget reports the local result in its connection status. The existing rule remains: if the widget is already running when DSH opens, the plugin connects passively and changes no goals or encouragement.
- The encouragement panel's pending/status copy, widget connection copy, and README files describe the direct background model call and local-only startup check. Documentation screenshots were refreshed for the new settings and picker wording.

### Tests

- 71 Node unit tests, syntax checks, and the isolated widget UI check pass locally. Coverage includes local-only startup checks with zero conversation calls, direct default-model selection, JSON extraction from fenced or wrapped output, one retry after invalid output, timeout/cancellation, stale or failed response handling, and widget UI pending/error states without any "notify primary conversation" setting.

## 0.8.1 - 2026-12-22

### Changed

- **Encouragement refresh is online-only**: while DSH is disconnected, the widget keeps the last saved encouragement list and current sentence at startup and when **换一批** is pressed. It no longer recombines a local batch of fragments offline; the button explains that the saved sentences were kept and that DSH is needed to update them.
- Clicking the encouraging sentence on the summary row cycles to the next saved sentence without opening the encouragement panel; the toolbar **加油** button remains the way to open the picker.
- **Custom sentences use Delete instead of Favourite**: sentences added through **我自己** are placed in their own group with no favourite control; their heart is replaced by a delete (trash) button on both the list row and the current-sentence card. Deleting removes only that custom sentence and keeps the last saved recommendation list, favourites, and other custom sentences intact. The add button is now **添加**.
- **Consistent toolbar cursor**: every button on the **New goal** toolbar — including Cheer, Timer, Appearance, Settings, Undo, pressed, dragging, and disabled states — now uses the same default pointer cursor as **New goal**. The grab and grabbing hand cursors are removed.

### Tests

- 62 Node unit tests, syntax checks and the isolated widget UI check. The obsolete offline-fragment generator and its unit test were removed; UI coverage confirms that clicking the summary sentence cycles to the next saved sentence without opening the picker, pressing **换一批** while disconnected leaves `quotes.json`, the visible current sentence and the mounted dialog unchanged while showing the explanatory message, custom sentences show only a delete control and can be removed in place, and every toolbar button uses the default pointer cursor.

## 0.8.0 - 2026-12-22

### Changed

- **Completion dialog**: uses a shorter, uniform layout with two bold one-line prompts, each followed by its small explanatory line, aligned left edges, and tighter consistent spacing. The close button sits in the corner without crowding the text.
- **Goal deletion**: deleting a goal from either its card or its detail dialog now happens directly. The native confirmation dialog is gone; Undo restores the goal together with its check-in history.
- **Project name**: the GitHub repository, package name, DSH plugin name, page route `/api/plugins/dsh-rising`, client slot keys, runtime package and docs are now `dsh-rising`. The visible brand remains **日行 / Rising**. Existing `%APPDATA%\DSH PlanBoard\data` is copied once to `%APPDATA%\DSH Rising\data` without overwriting newer files; the old folder stays as a backup, transient bridge/log files are skipped, and the old `DSH-PlanBoard.vbs` startup script is cleaned up after the new one is written.
- The toolbar **加油** button stays beside **New goal** and remains draggable; the summary row keeps only the active count and the encouraging sentence.

### Added

- **换一批**: the encouragement panel can replace non-favourite recommended sentences with a fresh batch of 40 mixed Chinese and English sentences. While DSH is connected, the widget asks the primary planning conversation to generate them and submits them through the new `plan_quotes_refresh` tool; offline, the widget generates a batch locally. Favourites and personal sentences are kept and do not count toward the 40 new slots. Pending requests close on success, duplicate submission or stale timeout.
- **Encouragement groups**: sentences now live in **推荐 / 收藏 / 我自己**. Any sentence can be favourited. The **我自己** input adds a personal sentence, favourited by default and still removable from favourites; personal sentences remain in the panel when unfavourited. Built-in 30 Chinese + 10 English sentences become a first-run fallback; after a refresh the recommendation group contains generated sentences in mixed languages.
- **Connection handshake**: a widget writes a boot marker when it starts. If the widget is already running when DSH opens, DSH connects passively without sending a startup sync or changing encouragement. If DSH is already running when the widget starts, the primary conversation receives one startup check and one encouragement refresh; the same boot is never notified twice. A lightweight watcher handles both the boot marker and the encouragement request/response.

### Fixed

- Successful plan writes (actions, Undo, and cache clearing) now refresh the 500 ms poll cache in the same step as the immediate update. The next poll no longer sends a duplicate snapshot that rebuilds the whole board and can swallow a quick toolbar click or interrupt a drag being held.
- Tapping a favourite heart only toggles that row's heart state in place. It no longer rebuilds the modal, replaces its DOM nodes, jumps scroll or changes the current sentence. Refreshing a batch and the reconnect-triggered update also update existing lists in place.
- The favourite heart becomes a solid filled pink heart when selected. Old "30 Chinese + 10 English only" wording was removed.

### Tests

- 61 Node unit tests, syntax checks and the isolated widget UI check. New coverage includes v2 quote groups/custom sentences/refresh validation, offline generator determinism and mixed-language batches, DSH vs widget start ordering, pending quote requests, data-folder migration, the completion dialog's geometry and typography, and non-native deletion from both entry points with Undo.

## 0.7.0 - 2026-12-22

### Added

- **Toolbar drag ordering**: the plain-text **加油** button and the Timer, Appearance, Settings, and Undo buttons can be long-pressed and dragged into a new order. The held button lifts with a subtle tilt and follows the pointer; releasing drops it into the slot under the pointer. The fixed **New goal** button always stays first and cannot be moved or passed. The chosen order persists in `widget-state.json` and survives restarts, while a quick click still performs the button's normal action.
- **加油 is back on the toolbar row**: the plain-text **加油** control with no heart icon now sits beside **New goal** and can be dragged like the other toolbar buttons. The summary row shows only the active goal count and the clickable encouraging sentence. Clicking **加油** or the sentence opens the encouragement panel with 30 Chinese and 10 English sentences, favourites, and the reconnect auto-refresh switch.

### Fixed

- Holding a toolbar button no longer cancels as soon as the pointer drifts by a few pixels. The press threshold allows small hand movement while waiting for the hold, and once lifted the button follows the actual pointer coordinates, including at release.
- Dragging onto or near **New goal** snaps the dragged button right after it instead of before it. Dropping past the right end places the button last, and keyboard/Escape cancellation restores the original order.
- Undo and other disabled-style toolbar buttons remain draggable; they only block their normal click action.

### Tests

- 44 Node unit tests, syntax checks, and the isolated real-widget UI check pass locally. The new UI coverage includes quick-click preservation, a jittery hold that still lifts, pointer-following feedback, left/right/before-**New goal** drops, dragging the **加油** button itself, and persisted order, alongside the existing encouragement and timer coverage.
- Documentation now reports the actual unit-test total (44). Earlier 0.6.2 notes mistakenly said 45; that release's code and tests were unaffected.

## 0.6.2 - 2026-12-22

### Added

- A plain-text **加油** button sits inline with the encouragement sentence on the summary row. It opens an encouragement panel with 30 Chinese and 10 English sentences. Pick any sentence, with a heart inside the panel to favourite it. Reconnecting DSH refreshes a non-favourited sentence by default; the panel can turn "change to a new sentence when DSH reconnects" off, and a favourited sentence always stays put. The selection, favourites, and switch live in `quotes.json`.

### Changed

- Both the inline **加油** button and the encouragement sentence open the new panel. The **加油** control is plain text without an icon; favourite hearts live only beside individual sentences inside the panel.
- README, English README, screenshots, and tests were updated for the new interaction and the 0.6.2 version.

### Tests

- 45 Node unit tests, syntax checks, and the real-widget UI check pass locally. New coverage includes the encouragement model (selection, favourites, automatic refresh, and legacy-state repair), picker contents, favourite persistence, refresh-on-reconnect on/off behaviour, and the inline **加油** entry.

## 0.6.1 - 2026-12-22

### Changed

- Corrected the English brand name to **Rising**. This release changes only the English name, metadata, documentation, and locale; there are no functional changes from v0.6.0.

### Notes

- This version has passed 40 unit tests, syntax checks, and the real-widget UI check locally. GitHub Actions repeats the checks on a Windows runner for tag `v0.6.1`.

## 0.6.0 - 2026-12-22

### Added

- Daily check-ins are now part of the focus timer instead of a permanent control on every long-term goal. A normal long-term goal can proceed by steps with no check-in UI. Starting a countdown or pomodoro for a chosen long-term goal offers "also add this session to the goal's daily check-ins when it ends" (pre-ticked when that goal already has check-ins enabled). Finishing writes that day's check-in and enables check-ins when needed; cancel, plain timing, and stopwatch sessions never add a check-in. Cards show only the check-in day count; details show current streak, longest streak, total check-ins, and the recent 8-week calendar only for goals with check-ins enabled or history. Past dates can still be backfilled or removed (future dates are blocked), and check-ins can be turned off without losing history.
- Built-in focus timer with countdown, stopwatch, and pomodoro modes. Countdowns and pomodoros support 5 / 15 / 25 / 45 / 60 minute presets or a custom duration down to the second; pomodoro defaults to 25 minutes and auto-saves at zero. Timers can be paused, resumed, ended and saved, or cancelled. Start with pure timing, or link a goal and an optional unfinished step; history records mode, optional goal/step, label, time range, duration, outcome, and the daily check-in choice. Finishing never ticks a step or completes a goal. Older timer records can be deleted individually, or all at once with "Clear all"; these controls stay out of the way until a completed record exists.
- Focus statistics in goal details for goals with linked timer records: session count, total focus time, active days, a 7-day bar chart, and recent sessions. Statistics refresh when a timer finishes or a check-in changes.
- A click-to-expand floating ball in its own transparent window, with a direct button in the top bar. It is now a single Minimal Ring design; the earlier character and bubble skins have been removed, and saved legacy skin preferences are ignored. The compact ball shows remaining countdown time or elapsed stopwatch time, and clicking it expands view timer, start timer, and open board actions. Drag anywhere on the compact ball to move it.
- Top-edge auto-hide docking for the full widget, enabled by default and configurable in Settings. After the board is dragged to the top edge and released or the pointer moves away, the window slides quickly and completely above the screen edge and peeks back when the pointer reaches the top edge; no strip remains on screen. While docked or peeking, the board is always topmost even if the user had not pinned it, so other windows cannot cover the reveal edge; leaving the dock restores the saved pin preference. Times continue running and saving while docked.
- "Clear cache…" in Settings with independent categories for timer history, undo entries, activity history, and run logs. Clearing cache never touches goals, steps, advice, notes, or daily check-ins.
- A lightweight progress header: the summary line shows only how many goals are active, with a right-aligned, horizontally scrolling piece of encouragement beside it. The encouragement pool now has 30 sentences and clicking the line switches to the next one; per-card step progress stays on the cards.
- Goal deletion from the detail dialog, with an undo toast and full restore of steps, notes, and check-in history.
- New unit coverage for goal deletion, check-in storage and statistics, retention interaction, the configurable undo depth, legacy migration defaults, timer record deletion and clearing history, selective cache clearing, the dock topmost policy, and the timer model including pomodoro and the daily check-in flag; 40 Node unit tests in total. The real-widget UI check now covers settings, timer modes, daily check-in integration, focus statistics, timer record maintenance, cache clearing, deletion, undo, and the floating ball.

### Changed

- Renamed the user-facing brand to **日行** across the desktop widget, DSH page, window titles, plugin metadata, assistant guidance, desktop shortcut, and documentation. The English-facing name was revised in 0.6.1. The package name, `PlanBoard.exe`, application data folders, and startup helper keep their original internal names so existing data and upgrades continue to work. On upgrade the desktop shortcut is recreated as `DSH 日行.lnk` and the previous shortcut is removed automatically.
- The healthy startup status line now reads `已连接主对话 · 前方道路拥堵，但您仍在最优路线上` when the primary conversation is bound and the check finds nothing to report. Other statuses and fallback wording follow the same 日行 brand.
- Undo stack limit now defaults to 5 entries (previously 20) and can be changed from 1 to 20 in Settings.
- The Settings dialog now includes the top-edge docking switch, undo depth, startup-sync switch, and cache clearing, plus the existing retention, default-horizon, completion-prompt, version, and data-folder controls. The floating-ball switch lives in the top bar rather than Settings, and the duplicate ball-style selector has been removed. Appearance holds only the theme and accent colour; the top-bar theme button cycles directly through follow-system, light, and dark.
- The completion prompt copy is shorter: "还没" suppresses repeat prompts only for the same step set, and manual completion remains available at any time.
- Timer state and history are stored separately in `timer.json`; each timer record carries its daily check-in choice, and check-in data stays on the goal in `plan.json`.
- "Clear all" in the timer dialog now clears only the timer history immediately, keeps the timer dialog open, and never opens the selective Clear cache dialog. Settings → Clear cache still offers all four cache categories separately.
- README, English README, and screenshots document the new check-in, timer, floating-ball, and docking features.

### Fixed

- Modal dialogs no longer close when clicking a select, date input, or other non-button control inside them; only buttons with an explicit action close the modal.
- Timer auto-completion, linked daily check-in, and pause state survive widget restarts and DSH reconnects; timers tick in the main process even when the ball or board is hidden, and a missed finish is processed when the board reopens.
- The floating ball window is now genuinely transparent on every launch frame, including the first paint. The compact ball can be dragged from any point, remembers its position after the expanded card is dragged, and no longer jumps back on collapse.
- Goal and step edit dialogs now save against the version they opened with, so a stale edit keeps the dialog open and reports a conflict instead of silently overwriting newer data.
- The startup check can be turned off in Settings; a disabled choice survives restarts. Legacy data migration no longer forces Windows sign-in autostart back on after the user has changed it.
- A paused goal no longer offers "Do this now"; new goals always start as active, and their status can be changed after creation.

### Notes

- Released on 2026-12-22 after user acceptance. This version has passed 40 unit tests, syntax checks, and the real-widget UI check locally. GitHub Actions repeats the checks on a Windows runner for tag `v0.6.0`.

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
